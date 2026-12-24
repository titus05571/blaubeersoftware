import math
import numpy as np
import polars as pl
from simulation_engine.config import PROCESSED_DIR, RAW_DIR, raw_csv_paths
from simulation_engine.database.db_manager import get_db
from simulation_engine.ingestion.raw_parquet import raw_parquet_path
from simulation_engine.ingestion.smard_pipeline import run_smard_ingestion

MS4_PARQUET_PATH = PROCESSED_DIR / "ms4_15min.parquet"

SCENARIO_META = [
    ("min_2030", "2030 — Min (Langsam)", 2030, "Min", "Min 2030 [MW]"),
    ("mittel_2030", "2030 — Mittel (Plan / EEG)", 2030, "Mittel", "Mittel 2030 [MW]"),
    ("max_2030", "2030 — Max (Schnell)", 2030, "Max", "Max 2030 [MW]"),
    ("min_2045", "2045 — Min (Langsam)", 2045, "Min", "Min 2045 [MW]"),
    ("mittel_2045", "2045 — Mittel (Plan)", 2045, "Mittel", "Mittel 2045 [MW]"),
    ("max_2045", "2045 — Max (Schnell)", 2045, "Max", "Max 2045 [MW]"),
]


def _parse_mw_value(val: object) -> float:
    if val is None:
        return 0.0
    s = str(val).strip()
    if not s or s in ("-", "–", "—"):
        return 0.0
    if "," in s:
        s = s.replace(".", "").replace(",", ".")
    elif s.count(".") >= 1 and len(s.split(".")[-1]) == 3:
        s = s.replace(".", "")
    try:
        return float(s)
    except ValueError:
        return 0.0


def _parse_required_mw_value(val: object, *, source: str, year: int, column: str) -> float:
    text = str(val or "").strip()
    if not text or text in {"-", "–", "—"}:
        raise ValueError(f"Leistungswert fehlt in {source}: Jahr {year}, Spalte '{column}'.")
    normalized = text.replace(".", "").replace(",", ".") if "," in text else text
    if "," not in text and text.count(".") >= 1 and len(text.split(".")[-1]) == 3:
        normalized = text.replace(".", "")
    try:
        value = float(normalized)
    except ValueError as exc:
        raise ValueError(f"Ungueltiger Leistungswert '{text}' in {source}: Jahr {year}, Spalte '{column}'.") from exc
    if not math.isfinite(value) or value < 0:
        raise ValueError(f"Ungueltiger Leistungswert '{text}' in {source}: Jahr {year}, Spalte '{column}'.")
    return value


def load_installed_capacities() -> dict[int, dict[str, float]]:
    capacities: dict[int, dict[str, float]] = {}
    cap_files = [
        f for f in raw_csv_paths()
        if ("installiert" in f.name.lower() or "leistung" in f.name.lower()) and "studien" not in f.name.lower()
    ]
    if not cap_files:
        raise FileNotFoundError("Keine CSV-Datei mit installierter Leistung in workspace-data/01-raw gefunden.")
    for csv_path in cap_files:
        raw = pl.read_parquet(raw_parquet_path(csv_path))
        cols = {c.lstrip("\ufeff").strip(): c for c in raw.columns}

        # The newer Erzeugung/02_* file is a technology table. Historical
        # weather-year capacities come from the SMARD date-range CSV only.
        if not any(name.lower().startswith("datum von") for name in cols):
            continue

        def match_col(prefix: str, required: bool = True) -> str | None:
            for clean_name, orig_name in cols.items():
                if clean_name.lower().startswith(prefix.lower()):
                    return orig_name
            if required:
                raise KeyError("Spalte nicht gefunden: " + prefix)
            return None

        c_date = match_col("Datum von")
        c_bio = match_col("Biomasse")
        c_hydro = match_col("Wasserkraft")
        c_woff = match_col("Wind Offshore")
        c_won = match_col("Wind Onshore")
        c_pv = match_col("Photovoltaik")
        c_other = match_col("Sonstige Erneuerbare")

        for row in raw.iter_rows(named=True):
            date_str = str(row[c_date] or "").strip()
            if len(date_str) >= 10:
                yr = int(date_str[6:10])
                if 2016 <= yr <= 2025:
                    capacities[yr] = {
                        "pv": _parse_required_mw_value(row[c_pv], source=csv_path.name, year=yr, column=c_pv),
                        "wind_onshore": _parse_required_mw_value(row[c_won], source=csv_path.name, year=yr, column=c_won),
                        "wind_offshore": _parse_required_mw_value(row[c_woff], source=csv_path.name, year=yr, column=c_woff),
                        "biomass": _parse_required_mw_value(row[c_bio], source=csv_path.name, year=yr, column=c_bio),
                        "hydro": _parse_required_mw_value(row[c_hydro], source=csv_path.name, year=yr, column=c_hydro),
                        "other_ee": _parse_required_mw_value(row[c_other], source=csv_path.name, year=yr, column=c_other),
                    }
    if not capacities:
        raise ValueError("Die CSV-Dateien zur installierten Leistung enthalten keine Datenjahre 2016–2025.")
    return capacities


def _load_constant_2025_annual_generation() -> dict[str, float] | None:
    """Read the 2025 annual generation totals used unchanged in future scenarios."""
    matches = [
        f for f in raw_csv_paths()
        if f.name.lower().startswith("04_erzeugung_konstante_jahreserzeugung")
    ]
    if not matches:
        return None

    raw = pl.read_parquet(raw_parquet_path(matches[0]))
    cols = {c.lstrip("\ufeff").strip().lower(): c for c in raw.columns}
    tech_col = cols.get("technologie")
    energy_col = cols.get("jahreserzeugung_mwh")
    ref_year_col = cols.get("referenzjahr")
    if not tech_col or not energy_col:
        raise ValueError(f"Spalten Technologie/Jahreserzeugung_MWh fehlen in {matches[0].name}.")

    annual_generation: dict[str, float] = {}
    for row in raw.iter_rows(named=True):
        if ref_year_col and _parse_mw_value(row.get(ref_year_col)) != 2025:
            continue
        label = str(row.get(tech_col) or "").strip().lower()
        if "biomasse" in label or "biomass" in label:
            key = "biomass"
        elif "wasserkraft" in label or "hydro" in label:
            key = "hydro"
        elif "sonstige" in label:
            key = "other_ee"
        else:
            continue
        annual_generation[key] = _parse_mw_value(row.get(energy_col))

    if not annual_generation:
        return None
    missing_technologies = {"biomass", "hydro", "other_ee"} - annual_generation.keys()
    if missing_technologies:
        missing_labels = ", ".join(sorted(missing_technologies))
        raise ValueError(f"Referenzjahr 2025 fehlt fuer {missing_labels} in {matches[0].name}.")
    return annual_generation


def load_study_scenarios() -> list[dict]:
    csv_paths = raw_csv_paths()
    target_files = [f for f in csv_paths if f.name.lower().startswith("03_erzeugung_zielleistung")]
    row_map: dict[tuple[int, str], dict[str, float]] = {}
    legacy_row_map: dict[str, dict[str, float]] = {}

    def technology_key(label: str) -> str | None:
        value = label.strip().lower()
        if "photovoltaik" in value or value == "pv":
            return "pv"
        if "wind onshore" in value or "wind_onshore" in value:
            return "wind_onshore"
        if "wind offshore" in value or "wind_offshore" in value:
            return "wind_offshore"
        if "biomasse" in value or "biomass" in value:
            return "biomass"
        if "wasserkraft" in value or value == "hydro":
            return "hydro"
        if "sonstige" in value or value == "other_ee":
            return "other_ee"
        return None

    if target_files:
        raw = pl.read_parquet(raw_parquet_path(target_files[0]))
        for row in raw.iter_rows(named=True):
            try:
                year = int(_parse_mw_value(row.get("Zieljahr")))
            except (TypeError, ValueError):
                continue
            variant = (row.get("Szenario") or "").strip()
            key = technology_key(row.get("Technologie") or "")
            if key and variant:
                row_map.setdefault((year, variant.lower()), {})[key] = _parse_mw_value(row.get("Zielleistung_MW"))
    else:
        legacy_files = [f for f in csv_paths if "studien" in f.name.lower()]
        if not legacy_files:
            raise FileNotFoundError("Keine Erzeugungsszenarien in Erzeugung/03_Erzeugung_Zielleistung.csv oder studienziele.csv gefunden.")

        raw = pl.read_parquet(raw_parquet_path(legacy_files[0]))
        columns = raw.columns
        for row in raw.iter_rows(named=True):
            label = str(row.get(columns[0]) or "").strip().lower()
            values = {header: _parse_mw_value(row.get(header)) for header in columns[1:]}
            key = technology_key(label)
            if key:
                legacy_row_map[key] = values

    def required_target(year: int, variant: str, column: str, technology: str) -> float:
        value = (
            row_map.get((year, variant.lower()), {}).get(technology)
            if target_files
            else legacy_row_map.get(technology, {}).get(column)
        )
        if value is None:
            raise ValueError(
                f"Zielleistung fuer {technology} fehlt in der Erzeugungs-CSV: {year}, {variant}."
            )
        return value

    scenarios = []
    for sid, label, year, variant, col in SCENARIO_META:
        scenarios.append({
            "scenario_id": sid,
            "name": label,
            "target_year": year,
            "variant": variant,
            "p_inst_neu_mw": {
                tech: required_target(year, variant, col, tech)
                for tech in ("pv", "wind_onshore", "wind_offshore", "biomass", "hydro", "other_ee")
            },
        })
    return scenarios


def _resolve_scenario(scenario_id: str, scenarios: list[dict]) -> dict:
    """Findet ein MS4-Studienpaket ODER ein Szenario aus dem Szenario-Studio."""
    found = next((s for s in scenarios if s["scenario_id"] == scenario_id), None)
    if found:
        return found

    from simulation_engine.domain.scenario_simulator import list_all_scenarios

    capacities = load_installed_capacities()
    cap_2025 = capacities.get(2025)
    if cap_2025 is None:
        raise ValueError("Installierte Leistungen fuer 2025 fehlen in der SMARD-CSV.")
    for rec in list_all_scenarios():
        p = rec["params"]
        if p["scenario_id"] == scenario_id:
            return {
                "scenario_id": p["scenario_id"],
                "name": p["name"],
                "target_year": p["target_year"],
                "variant": "Szenario-Studio",
                "p_inst_neu_mw": {
                    "pv": float(p["pv_gw"]) * 1000.0,
                    "wind_onshore": float(p["wind_onshore_gw"]) * 1000.0,
                    "wind_offshore": float(p["wind_offshore_gw"]) * 1000.0,
                    "biomass": cap_2025["biomass"],
                    "hydro": cap_2025["hydro"],
                    "other_ee": cap_2025["other_ee"],
                },
            }
    raise KeyError(f"Szenario '{scenario_id}' wurde in den CSV- und Szenariodaten nicht gefunden.")


def get_complete_weather_years(capacities: dict[int, dict[str, float]]) -> list[int]:
    if not MS4_PARQUET_PATH.exists():
        run_smard_ingestion()
    if not MS4_PARQUET_PATH.exists():
        return []
    with get_db() as con:
        rows = con.execute(
            """
            SELECT year, COUNT(*) FROM read_parquet(?)
            WHERE year BETWEEN 2016 AND 2025
            GROUP BY year HAVING COUNT(*) >= 34000 ORDER BY year
            """,
            [MS4_PARQUET_PATH.as_posix()],
        ).fetchall()
    return [int(r[0]) for r in rows if int(r[0]) in capacities]


def _compute_year_frame(
    weather_year: int,
    p_neu: dict[str, float],
    p_alt_year: dict[str, float],
    p_cap_2025: dict[str, float],
    constant_annual_generation_mwh: dict[str, float] | None,
) -> tuple[dict, pl.DataFrame]:
    # PV & Wind: SF = P_neu / P_alt(Wetterjahr); Biomasse, Wasser & Sonstige: SF = 1 (Basis 2025)
    sf = {
        "pv": p_neu["pv"] / p_alt_year["pv"] if p_alt_year["pv"] > 0 else 0.0,
        "wind_onshore": p_neu["wind_onshore"] / p_alt_year["wind_onshore"] if p_alt_year["wind_onshore"] > 0 else 0.0,
        "wind_offshore": p_neu["wind_offshore"] / p_alt_year["wind_offshore"] if p_alt_year["wind_offshore"] > 0 else 0.0,
        "biomass": 1.0,
        "hydro": 1.0,
        "other_ee": 1.0,
    }

    with get_db() as con:
        cols = con.execute(
            """
            SELECT start_ms, end_ms, pv_mwh, wind_onshore_mwh, wind_offshore_mwh,
                   biomass_mwh, hydro_mwh, other_ee_mwh
            FROM read_parquet(?) WHERE year = ? ORDER BY start_ms
            """,
            [MS4_PARQUET_PATH.as_posix(), weather_year],
        ).fetchnumpy()

    e_pv = cols["pv_mwh"] * sf["pv"]
    e_won = cols["wind_onshore_mwh"] * sf["wind_onshore"]
    e_woff = cols["wind_offshore_mwh"] * sf["wind_offshore"]

    if constant_annual_generation_mwh is not None:
        n = len(cols["start_ms"])
        e_bio = np.full(n, constant_annual_generation_mwh.get("biomass", 0.0) / n)
        e_hydro = np.full(n, constant_annual_generation_mwh.get("hydro", 0.0) / n)
        e_other = np.full(n, constant_annual_generation_mwh.get("other_ee", 0.0) / n)
    else:
        e_bio = cols["biomass_mwh"]
        e_hydro = cols["hydro_mwh"]
        e_other = cols["other_ee_mwh"]

    e_ee = e_pv + e_won + e_woff + e_bio + e_hydro + e_other
    energies = {
        "pv": float(np.sum(e_pv)), "wind_onshore": float(np.sum(e_won)), "wind_offshore": float(np.sum(e_woff)),
        "biomass": float(np.sum(e_bio)), "hydro": float(np.sum(e_hydro)), "other_ee": float(np.sum(e_other)),
    }
    p_alt_display = {
        "pv": round(p_alt_year["pv"]), "wind_onshore": round(p_alt_year["wind_onshore"]),
        "wind_offshore": round(p_alt_year["wind_offshore"]), "biomass": round(p_cap_2025["biomass"]),
        "hydro": round(p_cap_2025["hydro"]), "other_ee": round(p_cap_2025["other_ee"]),
    }

    summary = {
        "weather_year": weather_year,
        "intervals": len(e_ee),
        "total_ee_twh": round(float(np.sum(e_ee)) / 1e6, 2),
        "min_power_gw": round(float(np.min(e_ee)) * 4 / 1000, 2),
        "max_power_gw": round(float(np.max(e_ee)) * 4 / 1000, 2),
        "sf": {k: round(v, 4) for k, v in sf.items()},
        "p_alt_mw": p_alt_display,
        "p_neu_mw": {k: round(v) for k, v in p_neu.items()},
        "energy_twh": {k: round(v / 1e6, 2) for k, v in energies.items()},
        "vlh_h": {k: round(energies[k] / p_neu[k]) if p_neu[k] > 0 else 0.0 for k in p_neu},
    }

    df = pl.DataFrame({
        "start_ms": cols["start_ms"], "end_ms": cols["end_ms"],
        "weather_year": np.full(len(e_ee), weather_year, dtype=np.int32),
        "pv_mwh": np.round(e_pv, 3), "wind_onshore_mwh": np.round(e_won, 3), "wind_offshore_mwh": np.round(e_woff, 3),
        "biomass_mwh": np.round(e_bio, 3), "hydro_mwh": np.round(e_hydro, 3), "other_ee_mwh": np.round(e_other, 3),
        "ee_total_mwh": np.round(e_ee, 3),
    })
    return summary, df


def _context():
    caps = load_installed_capacities()
    cap_2025 = caps.get(2025)
    if cap_2025 is None:
        raise ValueError("Installierte Leistungen fuer 2025 fehlen in der SMARD-CSV.")
    return (
        caps,
        load_study_scenarios(),
        get_complete_weather_years(caps),
        _load_constant_2025_annual_generation(),
        cap_2025,
    )


def evaluate_ms4_scenario(scenario_id: str, selected_weather_year: int | None = None) -> dict:
    caps, scenarios, valid_years, slots, cap25 = _context()
    if not valid_years:
        return {"ready": False, "message": "Bitte einmal auf 'CSVs neu einlesen' klicken."}

    scen = _resolve_scenario(scenario_id, scenarios)
    active_wy = selected_weather_year if selected_weather_year in valid_years else valid_years[0]

    comparison: list[dict] = []
    active_detail: dict | None = None
    for wy in valid_years:
        summary, _ = _compute_year_frame(wy, scen["p_inst_neu_mw"], caps[wy], cap25, slots)
        comparison.append(summary)
        if wy == active_wy:
            active_detail = summary

    weakest = min(comparison, key=lambda x: x["total_ee_twh"])
    return {
        "ready": True,
        "scenarios": scenarios,
        "available_weather_years": valid_years,
        "active_scenario": scen,
        "active_weather_year": active_wy,
        "weakest_ee_year": weakest["weather_year"],
        "detail": active_detail,
        "weather_check_all_years": comparison,
    }


def get_ms4_year_binary(scenario_id: str, weather_year: int) -> bytes:
    caps, scenarios, valid_years, slots, cap25 = _context()
    scen = _resolve_scenario(scenario_id, scenarios)
    wy = weather_year if weather_year in valid_years else valid_years[0]
    _, df = _compute_year_frame(wy, scen["p_inst_neu_mw"], caps[wy], cap25, slots)

    def gw(arr: np.ndarray) -> bytes:
        return np.ascontiguousarray(arr * 0.004, dtype="<f8").tobytes()

    return b"".join([
        np.ascontiguousarray(df["start_ms"].to_numpy(), dtype="<f8").tobytes(),
        np.ascontiguousarray(df["end_ms"].to_numpy(), dtype="<f8").tobytes(),
        gw(df["biomass_mwh"].to_numpy() + df["other_ee_mwh"].to_numpy()),
        gw(df["hydro_mwh"].to_numpy()),
        gw(df["wind_offshore_mwh"].to_numpy()),
        gw(df["wind_onshore_mwh"].to_numpy()),
        gw(df["pv_mwh"].to_numpy()),
    ])


def export_ms4_outputs_to_csv(scenario_id: str, weather_year: int | str) -> str:
    caps, scenarios, valid_years, slots, cap25 = _context()
    scen = _resolve_scenario(scenario_id, scenarios)

    years = valid_years if str(weather_year) == "all" else [int(weather_year)]
    frames = [_compute_year_frame(wy, scen["p_inst_neu_mw"], caps[wy], cap25, slots)[1] for wy in years if wy in caps]

    full = pl.concat(frames).unique(subset=["start_ms"], keep="first").sort("start_ms")
    fmt = full.with_columns(
        pl.from_epoch(pl.col("start_ms"), time_unit="ms").dt.strftime("%d.%m.%Y %H:%M").alias("Datum von"),
        pl.from_epoch(pl.col("end_ms"), time_unit="ms").dt.strftime("%d.%m.%Y %H:%M").alias("Datum bis"),
    )

    return fmt.select([
        "Datum von", "Datum bis",
        pl.col("weather_year").alias("Wetterjahr"),
        pl.col("pv_mwh").alias("Photovoltaik [MWh]"),
        pl.col("wind_onshore_mwh").alias("Wind Onshore [MWh]"),
        pl.col("wind_offshore_mwh").alias("Wind Offshore [MWh]"),
        pl.col("biomass_mwh").alias("Biomasse [MWh]"),
        pl.col("hydro_mwh").alias("Wasserkraft [MWh]"),
        pl.col("other_ee_mwh").alias("Sonstige Erneuerbare [MWh]"),
        pl.col("ee_total_mwh").alias("Gesamt_EE [MWh]"),
    ]).write_csv(separator=";")

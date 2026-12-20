from pathlib import Path
import numpy as np
import polars as pl
from simulation_engine.config import DATA_DIR, PROCESSED_DIR, RAW_DIR
from simulation_engine.database.db_manager import get_db
from simulation_engine.ingestion.raw_parquet import ensure_raw_parquet_cache
from simulation_engine.ingestion.smard_pipeline import run_smard_ingestion

EXPORTS_DIR = DATA_DIR / "05-exports"
MS4_PARQUET_PATH = PROCESSED_DIR / "ms4_15min.parquet"

def _raw_parquet_files() -> list[Path]:
    return sorted(ensure_raw_parquet_cache().csv_to_parquet.values())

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


def load_installed_capacities() -> dict[int, dict[str, float]]:
    capacities: dict[int, dict[str, float]] = {}
    if not RAW_DIR.exists():
        return capacities

    cap_files = [
        f for f in _raw_parquet_files()
        if ("installiert" in f.name.lower() or "leistung" in f.name.lower()) and "studien" not in f.name.lower()
    ]
    if not cap_files:
        return capacities
    for csv_path in cap_files:
        raw = pl.read_parquet(csv_path)
        cols = {c.lstrip("\ufeff").strip(): c for c in raw.columns}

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
                        "pv": _parse_mw_value(row[c_pv]),
                        "wind_onshore": _parse_mw_value(row[c_won]),
                        "wind_offshore": _parse_mw_value(row[c_woff]),
                        "biomass": _parse_mw_value(row[c_bio]),
                        "hydro": _parse_mw_value(row[c_hydro]),
                        "other_ee": _parse_mw_value(row[c_other]),
                    }
    return capacities


def _load_constant_2025_bio_hydro_slots() -> dict[str, tuple[float, float, float]] | None:
    """Liest die optionale 2025-Zeitreihe für Biomasse, Wasserkraft und sonstige EE."""
    if not RAW_DIR.exists():
        return None
    matches = [f for f in _raw_parquet_files() if "biomasse" in f.name.lower() and "wasser" in f.name.lower()]
    if not matches:
        return None

    raw = pl.read_parquet(matches[0])
    cols = {c.lstrip("\ufeff").strip(): c for c in raw.columns}

    def find_c(prefix: str) -> str | None:
        for clean_name, orig_name in cols.items():
            if clean_name.lower().startswith(prefix.lower()):
                return orig_name
        return None

    c_from = find_c("Datum von") or raw.columns[0]
    c_bio = find_c("Biomasse")
    c_hyd = find_c("Wasserkraft")
    c_oth = find_c("Sonstige Erneuerbare")

    slot_map: dict[str, tuple[float, float, float]] = {}
    for row in raw.iter_rows(named=True):
        ts = str(row[c_from] or "").strip()
        if len(ts) >= 16:
            key = ts[3:5] + "-" + ts[0:2] + " " + ts[11:16]
            if key not in slot_map:
                slot_map[key] = (
                    _parse_mw_value(row[c_bio]) if c_bio else 0.0,
                    _parse_mw_value(row[c_hyd]) if c_hyd else 0.0,
                    _parse_mw_value(row[c_oth]) if c_oth else 0.0,
                )
    return slot_map or None


def load_study_scenarios() -> list[dict]:
    parquet_files = [f for f in _raw_parquet_files() if "studien" in f.name.lower()] if RAW_DIR.exists() else []
    if not parquet_files:
        return []

    cap_2025 = load_installed_capacities().get(2025)
    if cap_2025 is None:
        return []
    raw = pl.read_parquet(parquet_files[0])
    headers = [header.strip() for header in raw.columns]

    row_map: dict[str, dict[str, float]] = {}
    for parts in raw.iter_rows():
        if not parts:
            continue
        label = str(parts[0] or "").lower()
        values = {
            headers[i]: _parse_mw_value(parts[i])
            for i in range(1, min(len(headers), len(parts)))
        }
        if "photovoltaik" in label or "(pv)" in label:
            row_map["pv"] = values
        elif "onshore" in label:
            row_map["wind_onshore"] = values
        elif "offshore" in label:
            row_map["wind_offshore"] = values

    return [
        {
            "scenario_id": sid,
            "name": label,
            "target_year": year,
            "variant": variant,
            "p_inst_neu_mw": {
                "pv": row_map.get("pv", {}).get(col, 0.0),
                "wind_onshore": row_map.get("wind_onshore", {}).get(col, 0.0),
                "wind_offshore": row_map.get("wind_offshore", {}).get(col, 0.0),
                "biomass": cap_2025["biomass"],
                "hydro": cap_2025["hydro"],
                "other_ee": cap_2025["other_ee"],
            },
        }
        for sid, label, year, variant, col in SCENARIO_META
    ]


def _resolve_scenario(scenario_id: str, scenarios: list[dict], cap_2025: dict[str, float]) -> dict:
    """Findet ein MS4-Studienpaket ODER ein Szenario aus dem Szenario-Studio."""
    found = next((s for s in scenarios if s["scenario_id"] == scenario_id), None)
    if found:
        return found

    from simulation_engine.domain.scenario_simulator import list_all_scenarios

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
    return scenarios[1]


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
    const_2025_slots: dict[str, tuple[float, float, float]] | None,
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

    if const_2025_slots is not None:
        slot_keys = pl.Series("ms", cols["start_ms"]).cast(pl.Datetime("ms")).dt.strftime("%m-%d %H:%M").to_list()
        n = len(slot_keys)
        e_bio = np.zeros(n)
        e_hydro = np.zeros(n)
        e_other = np.zeros(n)
        for i, sk in enumerate(slot_keys):
            vals = const_2025_slots.get(sk)
            if vals is None and sk.startswith("02-29 "):
                vals = const_2025_slots.get("02-28 " + sk[6:])
            if vals is not None:
                e_bio[i], e_hydro[i], e_other[i] = vals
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
    return (
        caps,
        load_study_scenarios(),
        get_complete_weather_years(caps),
        _load_constant_2025_bio_hydro_slots(),
        caps.get(2025),
    )


def evaluate_ms4_scenario(scenario_id: str, selected_weather_year: int | None = None) -> dict:
    caps, scenarios, valid_years, slots, cap25 = _context()
    if cap25 is None:
        return {"ready": False, "message": "Installierte Leistungen für 2025 fehlen. Bitte SMARD-CSVs neu einlesen."}
    if not valid_years:
        return {"ready": False, "message": "Bitte einmal auf 'CSVs neu einlesen' klicken."}

    scen = _resolve_scenario(scenario_id, scenarios, cap25)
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
    if cap25 is None:
        raise ValueError("Installierte Leistungen für 2025 fehlen. Bitte SMARD-CSVs neu einlesen.")
    if not valid_years:
        raise ValueError("Keine vollständigen Wetterjahre verfügbar. Bitte SMARD-CSVs neu einlesen.")
    scen = _resolve_scenario(scenario_id, scenarios, cap25)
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


def export_ms4_outputs_to_csv(scenario_id: str, weather_year: int | str) -> dict:
    caps, scenarios, valid_years, slots, cap25 = _context()
    if cap25 is None:
        raise ValueError("Installierte Leistungen für 2025 fehlen. Bitte SMARD-CSVs neu einlesen.")
    if not valid_years:
        raise ValueError("Keine vollständigen Wetterjahre verfügbar. Bitte SMARD-CSVs neu einlesen.")
    scen = _resolve_scenario(scenario_id, scenarios, cap25)

    years = valid_years if str(weather_year) == "all" else [int(weather_year)]
    frames = [_compute_year_frame(wy, scen["p_inst_neu_mw"], caps[wy], cap25, slots)[1] for wy in years if wy in caps]

    full = pl.concat(frames).unique(subset=["start_ms"], keep="first").sort("start_ms")
    fmt = full.with_columns(
        pl.from_epoch(pl.col("start_ms"), time_unit="ms").dt.strftime("%d.%m.%Y %H:%M").alias("Datum von"),
        pl.from_epoch(pl.col("end_ms"), time_unit="ms").dt.strftime("%d.%m.%Y %H:%M").alias("Datum bis"),
    )

    EXPORTS_DIR.mkdir(parents=True, exist_ok=True)
    out = EXPORTS_DIR / ("OUTPUT1_Erzeugung_" + scen["scenario_id"] + "_wetter_" + str(weather_year) + ".csv")
    fmt.select([
        "Datum von", "Datum bis",
        pl.col("weather_year").alias("Wetterjahr"),
        pl.col("pv_mwh").alias("Photovoltaik [MWh]"),
        pl.col("wind_onshore_mwh").alias("Wind Onshore [MWh]"),
        pl.col("wind_offshore_mwh").alias("Wind Offshore [MWh]"),
        pl.col("biomass_mwh").alias("Biomasse [MWh]"),
        pl.col("hydro_mwh").alias("Wasserkraft [MWh]"),
        pl.col("other_ee_mwh").alias("Sonstige Erneuerbare [MWh]"),
        pl.col("ee_total_mwh").alias("Gesamt_EE [MWh]"),
    ]).write_csv(out, separator=";")

    return {"status": "ok", "rows_exported": len(full), "output1_file": str(out)}

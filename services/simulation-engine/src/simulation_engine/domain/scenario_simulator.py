import json
import math
import numpy as np
import polars as pl
from pydantic import BaseModel
from simulation_engine.config import DATA_DIR, raw_csv_paths
from simulation_engine.database.db_manager import get_db
from simulation_engine.domain.generation_ms4 import (
    _compute_year_frame,
    _load_constant_2025_annual_generation,
    load_installed_capacities,
)
from simulation_engine.domain.storage_costs_service import get_cost_record_for_year
from simulation_engine.domain.generation_costs_service import calculate_generation_economics
from simulation_engine.domain.transparency_service import record_simulation, record_scenario_version
from simulation_engine.ingestion.raw_parquet import raw_parquet_path

SCENARIOS_DIR = DATA_DIR / "04-scenarios"


class StudioSimulationMetrics(BaseModel):
    total_demand_twh: float
    usable_ee_share_pct: float
    curtailment_twh: float
    unserved_gwh: float
    lol_hours: float
    system_total_cost_bn: float | None = None
    cost_eur_per_mwh: float | None = None


class ScenarioInput(BaseModel):
    scenario_id: str
    name: str
    target_year: int = 2030
    weather_year: int = 2023
    is_preset: bool = False
    justification: str = ""
    base_demand_twh: float = 520.0
    ev_millions: float = 12.0
    heat_pumps_millions: float = 5.5
    electrolysis_twh: float = 45.0
    flexibility_gw: float = 15.0
    pv_gw: float = 215.0
    wind_onshore_gw: float = 115.0
    wind_offshore_gw: float = 30.0
    biomass_gw: float = 8.77
    hydro_gw: float = 5.35
    utility_battery_share_pct: float = 45.0
    home_battery_share_pct: float = 55.0
    battery_power_gw: float = 60.0
    battery_gwh: float = 120.0
    battery_init_soc_pct: float = 50.0
    battery_min_soc_pct: float = 10.0
    phs_power_gw: float = 6.5
    phs_cap_gwh: float = 40.0
    electrolyzer_gw: float = 25.0
    seasonal_h2_twh: float = 20.0
    h2_init_soc_pct: float = 65.0
    seasonal_power_gw: float = 25.0
    reserve_gw: float = 55.0
    sector_coupling_share_pct: float = 24.0
    dsm_share_pct: float = 30.0
    dsm_window_hours: float = 24.0
    dsm_rebound_factor: float = 1.0
    wacc_pct: float = 6.0
    studio_metrics: StudioSimulationMetrics | None = None
    require_clean_data: bool = False


DEFAULT_PRESETS: list[ScenarioInput] = [
    ScenarioInput(
        scenario_id="bmwk-2030",
        name="2030 — BMWK / EEG Zielpfad",
        target_year=2030,
        weather_year=2023,
        is_preset=True,
        justification="EEG-Ausbaupfad 2030 mit Speicherkosten aus costs_2030_software_speicher.csv.",
        base_demand_twh=510.0,
        ev_millions=14.0,
        heat_pumps_millions=6.0,
        electrolysis_twh=45.0,
        pv_gw=215.0,
        wind_onshore_gw=115.0,
        wind_offshore_gw=30.0,
        utility_battery_share_pct=45.0,
        home_battery_share_pct=55.0,
        battery_power_gw=65.0,
        battery_gwh=135.0,
        electrolyzer_gw=25.0,
        seasonal_h2_twh=20.0,
        reserve_gw=65.0,
    ),
    ScenarioInput(
        scenario_id="agora-2030",
        name="2030 — Agora Referenz (Big 5)",
        target_year=2030,
        weather_year=2023,
        is_preset=True,
        justification="Agora-Referenz 2030 mit Speicherkosten aus costs_2030_software_speicher.csv.",
        base_demand_twh=505.0,
        ev_millions=12.0,
        heat_pumps_millions=5.0,
        electrolysis_twh=38.0,
        pv_gw=200.0,
        wind_onshore_gw=110.0,
        wind_offshore_gw=30.0,
        utility_battery_share_pct=45.0,
        home_battery_share_pct=55.0,
        battery_power_gw=45.0,
        battery_gwh=95.0,
        electrolyzer_gw=20.0,
        seasonal_h2_twh=14.0,
        reserve_gw=55.0,
    ),
    ScenarioInput(
        scenario_id="klimaneutral-2045",
        name="2045 — Klimaneutralität (100 % Pfad)",
        target_year=2045,
        weather_year=2023,
        is_preset=True,
        justification="Klimaneutralitätspfad 2045 mit Speicherkosten aus costs_2045_software_speicher.csv.",
        base_demand_twh=530.0,
        ev_millions=36.0,
        heat_pumps_millions=14.5,
        electrolysis_twh=180.0,
        pv_gw=400.0,
        wind_onshore_gw=165.0,
        wind_offshore_gw=70.0,
        utility_battery_share_pct=70.0,
        home_battery_share_pct=30.0,
        battery_power_gw=140.0,
        battery_gwh=380.0,
        electrolyzer_gw=55.0,
        seasonal_h2_twh=55.0,
        reserve_gw=85.0,
        sector_coupling_share_pct=48.0,
        dsm_share_pct=65.0,
    ),
]


def _annuity(wacc_pct: float, lifetime: float) -> float:
    n = float(lifetime)
    i = float(wacc_pct) / 100.0
    if i <= 1e-6:
        return 1.0 / n
    q = (1.0 + i) ** n
    return (i * q) / (q - 1.0)


def _merge_studio_metrics(result: dict, metrics: StudioSimulationMetrics) -> dict:
    studio_metrics = metrics.model_dump()
    result = {
        **result,
        "total_demand_twh": studio_metrics["total_demand_twh"],
        "ee_share_pct": studio_metrics["usable_ee_share_pct"],
        "curtailment_twh": studio_metrics["curtailment_twh"],
        "unserved_gwh": studio_metrics["unserved_gwh"],
        "lol_hours": studio_metrics["lol_hours"],
    }
    if studio_metrics["system_total_cost_bn"] is not None:
        result["system_total_cost_bn"] = studio_metrics["system_total_cost_bn"]
    if studio_metrics["cost_eur_per_mwh"] is not None:
        result["cost_eur_per_mwh"] = studio_metrics["cost_eur_per_mwh"]
    return result


def _load_real_netzlast_profile() -> np.ndarray:
    """Liest ausschliesslich das echte 15-Min-Lastprofil aus 01_Netzlast.csv (ohne Kostenbezug, ohne Fallback)."""
    files = [f for f in raw_csv_paths() if "netzlast" in f.name.lower()]
    if not files:
        raise FileNotFoundError("01_Netzlast.csv fehlt in workspace-data/01-raw/.")

    raw = pl.read_parquet(raw_parquet_path(files[0]))
    cols = {c.lstrip("\ufeff").strip().lower(): c for c in raw.columns}
    base_col = next(
        (v for k, v in cols.items() if k.startswith(("netzlast [mwh]", "netzlast_2025", "gesamt (netzlast)"))),
        None,
    )
    if base_col is None:
        raise KeyError("Netzlast-Spalte in 01_Netzlast.csv nicht gefunden.")

    s = pl.col(base_col).cast(pl.Utf8).str.strip_chars()
    num = pl.when(s.str.contains(",")).then(s.str.replace_all(r"\.", "").str.replace(",", ".")).otherwise(s)
    arr = raw.select(num.cast(pl.Float64, strict=False)).to_series().drop_nulls().to_numpy()
    if len(arr) == 0:
        raise ValueError("01_Netzlast.csv enthaelt keine gueltigen Lastwerte.")
    return arr


def simulate_scenario_15min(p: ScenarioInput) -> dict:
    dt = 0.25

    # 1. Speicherkosten & Wirkungsgrade AUSSCHLIESSLICH aus der echten costs_<target_year>_software_speicher.csv
    cost_rec = get_cost_record_for_year(p.target_year)
    techs = cost_rec["technologies"]
    u_b = techs["utility battery"]
    h_b = techs["home battery"]
    ptg_t = techs["electrolysis"]
    cav_t = techs["hydrogen storage underground"]
    gud_t = techs["hydrogen_reconversion_CCGT"]
    phs_t = techs["PHS"]

    w_u = max(0.0, min(1.0, p.utility_battery_share_pct / 100.0))
    w_h = 1.0 - w_u
    inv_p_bat = w_u * u_b["investment_power"] + w_h * h_b["investment_power"]
    inv_e_bat = w_u * u_b["investment_energy"] + w_h * h_b["investment_energy"]
    fom_bat = w_u * u_b["FOM"] + w_h * h_b["FOM"]
    vom_bat = w_u * u_b["VOM"] + w_h * h_b["VOM"]
    eta_bat = w_u * u_b["efficiency"] + w_h * h_b["efficiency"]
    life_p_bat = w_u * u_b["lifetime_power"] + w_h * h_b["lifetime_power"]
    life_e_bat = w_u * u_b["lifetime_energy"] + w_h * h_b["lifetime_energy"]

    # 2. Echte 15-Min-Erzeugung aus SMARD; konstante Jahresmengen kommen aus 04_Erzeugung_Konstante_Jahreserzeugung.csv.
    caps = load_installed_capacities()
    if p.weather_year not in caps or 2025 not in caps:
        raise ValueError(f"Installierte Leistung fuer {p.weather_year} bzw. 2025 fehlt in smard_installierte_leistung.csv.")
    cap25 = caps[2025]
    constant_annual_generation = _load_constant_2025_annual_generation()

    p_neu_mw = {
        "pv": p.pv_gw * 1000.0,
        "wind_onshore": p.wind_onshore_gw * 1000.0,
        "wind_offshore": p.wind_offshore_gw * 1000.0,
        "biomass": p.biomass_gw * 1000.0,
        "hydro": p.hydro_gw * 1000.0,
        "other_ee": cap25["other_ee"],
    }
    _, gen_df = _compute_year_frame(p.weather_year, p_neu_mw, caps[p.weather_year], cap25, constant_annual_generation)

    starts = gen_df["start_ms"].to_numpy()
    gen_pv = gen_df["pv_mwh"].to_numpy()
    gen_won = gen_df["wind_onshore_mwh"].to_numpy()
    gen_woff = gen_df["wind_offshore_mwh"].to_numpy()
    gen_bh = gen_df["biomass_mwh"].to_numpy() + gen_df["hydro_mwh"].to_numpy() + gen_df["other_ee_mwh"].to_numpy()
    ee_raw = gen_df["ee_total_mwh"].to_numpy()
    n = len(ee_raw)

    # 3. Echte 15-Min-Netzlast aus 01_Netzlast.csv skaliert auf Szenario-Verbrauch + Water-Filling DSM
    raw_load_prof = _load_real_netzlast_profile()
    if len(raw_load_prof) >= n:
        load_slice = raw_load_prof[:n]
    else:
        # Schalttag (35.136 vs. 35.040): letzten Tag sauber anfuegen
        extra = raw_load_prof[-(n - len(raw_load_prof)) :]
        load_slice = np.concatenate([raw_load_prof, extra])
    load_norm = load_slice / float(np.sum(load_slice))

    total_demand_twh = p.base_demand_twh + p.ev_millions * 2.6 + p.heat_pumps_millions * 4.5 + p.electrolysis_twh
    total_mwh = total_demand_twh * 1e6

    sec_share = max(0.05, min(0.65, p.sector_coupling_share_pct / 100.0))
    dsm_frac = max(0.0, min(0.9, p.dsm_share_pct / 100.0))
    classic_load = load_norm * (total_mwh * (1.0 - sec_share))

    hours = ((starts / 3600000.0) % 24.0)
    months = ((starts / (86400000.0 * 30.4375)) % 12.0)
    sec_w = (1.0 + 0.55 * np.cos((months - 0.5) / 12.0 * 2.0 * np.pi)) * (1.0 + 0.45 * np.exp(-((hours - 18.5) / 2.8) ** 2))
    sec_profile = (sec_w / np.sum(sec_w)) * (total_mwh * sec_share)

    fixed_load = classic_load + sec_profile * (1.0 - dsm_frac)
    flex_pool = sec_profile * dsm_frac
    demand = np.copy(fixed_load)

    block_q = max(4, int(round(p.dsm_window_hours * 4)))
    for s0 in range(0, n, block_q):
        s1 = min(n, s0 + block_q)
        b_flex = float(np.sum(flex_pool[s0:s1]))
        if b_flex > 0:
            shifted = b_flex * p.dsm_rebound_factor
            r_seg = fixed_load[s0:s1] - ee_raw[s0:s1]
            lo_w = float(np.min(r_seg))
            hi_w = float(np.max(r_seg)) + shifted / max(1, s1 - s0) + 1.0
            for _ in range(14):
                mid_w = 0.5 * (lo_w + hi_w)
                if float(np.sum(np.maximum(0.0, mid_w - r_seg))) < shifted:
                    lo_w = mid_w
                else:
                    hi_w = mid_w
            demand[s0:s1] += np.maximum(0.0, hi_w - r_seg)

    # 4. Speicher-Kaskade exakt nach Dokument 1.pdf & CSV-Wirkungsgraden (ohne fossilen Fallback!)
    bat_max = p.battery_gwh * 1000.0
    bat_min = bat_max * (p.battery_min_soc_pct / 100.0)
    bat_step = p.battery_power_gw * 1000.0 * dt
    bat_soc = max(bat_min, bat_max * (p.battery_init_soc_pct / 100.0))

    phs_max = p.phs_cap_gwh * 1000.0
    phs_step = p.phs_power_gw * 1000.0 * dt
    eta_phs = math.sqrt(phs_t["efficiency"])
    phs_soc = phs_max * 0.5

    h2_max = p.seasonal_h2_twh * 1e6
    ptg_gw = p.electrolyzer_gw
    ptg_step = ptg_gw * 1000.0 * dt
    gud_step = p.reserve_gw * 1000.0 * dt
    eta_ptg = ptg_t["efficiency"]
    eta_gud = gud_t["efficiency"]
    h2_soc = h2_max * (p.h2_init_soc_pct / 100.0)

    curt = bat_out = phs_out = ptg_in = h2_in = gud_out = unserved = 0.0
    lol_q = 0
    peak_uncovered_mw = 0.0
    cur_def_run = max_def_run = 0.0

    for r in (demand - ee_raw).tolist():
        if r < 0:
            cur_def_run = 0.0
            sur = -r
            if bat_max > 0 and bat_step > 0:
                ch_b = min(sur, bat_step, max(0.0, bat_max - bat_soc) / eta_bat)
                bat_soc += ch_b * eta_bat
                sur -= ch_b
            if phs_max > 0 and phs_step > 0 and sur > 0:
                ch_p = min(sur, phs_step, max(0.0, phs_max - phs_soc) / eta_phs)
                phs_soc += ch_p * eta_phs
                sur -= ch_p
            if h2_max > 0 and ptg_step > 0 and sur > 0:
                ch_h = min(sur, ptg_step, max(0.0, h2_max - h2_soc) / eta_ptg)
                h2_soc += ch_h * eta_ptg
                ptg_in += ch_h
                h2_in += ch_h * eta_ptg
                sur -= ch_h
            curt += sur
        elif r > 0:
            def_val = r
            if bat_max > 0 and bat_step > 0 and bat_soc > bat_min:
                dis_b = min(def_val, bat_step, (bat_soc - bat_min) * eta_bat)
                bat_soc -= dis_b / eta_bat
                bat_out += dis_b
                def_val -= dis_b
            if phs_max > 0 and phs_step > 0 and phs_soc > 0 and def_val > 0:
                dis_p = min(def_val, phs_step, phs_soc * eta_phs)
                phs_soc -= dis_p / eta_phs
                phs_out += dis_p
                def_val -= dis_p
            if gud_step > 0 and h2_soc > 0 and def_val > 0:
                dis_h = min(def_val, gud_step, h2_soc * eta_gud)
                h2_soc -= dis_h / eta_gud
                gud_out += dis_h
                def_val -= dis_h

            if def_val > 0.05:
                unserved += def_val
                lol_q += 1
                cur_def_run += def_val
                if cur_def_run > max_def_run:
                    max_def_run = cur_def_run
                if def_val / dt > peak_uncovered_mw:
                    peak_uncovered_mw = def_val / dt
            else:
                cur_def_run = 0.0
        else:
            cur_def_run = 0.0

    # 5. Speicherkosten EXAKT nach formula_hint der geladenen costs_<Jahr>_software_speicher.csv (0 % Fremd-/Fallback-Kosten!)
    bat_capex = (
        p.battery_power_gw * 1e6 * inv_p_bat * _annuity(p.wacc_pct, life_p_bat)
        + p.battery_gwh * 1e6 * inv_e_bat * _annuity(p.wacc_pct, life_e_bat)
    )
    bat_opex = p.battery_power_gw * 1e6 * inv_p_bat * (fom_bat / 100.0) + bat_out * vom_bat

    phs_capex = p.phs_power_gw * 1e6 * phs_t["investment"] * _annuity(p.wacc_pct, phs_t["lifetime"])
    phs_opex = p.phs_power_gw * 1e6 * phs_t["investment"] * (phs_t["FOM"] / 100.0) + phs_out * phs_t["VOM"]

    ptg_capex = ptg_gw * 1e6 * ptg_t["investment"] * _annuity(p.wacc_pct, ptg_t["lifetime"])
    ptg_opex = ptg_gw * 1e6 * ptg_t["investment"] * (ptg_t["FOM"] / 100.0) + ptg_in * ptg_t["VOM"]

    cav_capex = p.seasonal_h2_twh * 1e9 * cav_t["investment"] * _annuity(p.wacc_pct, cav_t["lifetime"])
    cav_opex = p.seasonal_h2_twh * 1e9 * cav_t["investment"] * (cav_t["FOM"] / 100.0) + h2_in * cav_t["VOM"]

    gud_capex = p.reserve_gw * 1e6 * gud_t["investment"] * _annuity(p.wacc_pct, gud_t["lifetime"])
    gud_opex = p.reserve_gw * 1e6 * gud_t["investment"] * (gud_t["FOM"] / 100.0) + gud_out * gud_t["VOM"]

    capex_bn = (bat_capex + phs_capex + ptg_capex + cav_capex + gud_capex) / 1e9
    opex_bn = (bat_opex + phs_opex + ptg_opex + cav_opex + gud_opex) / 1e9
    total_cost_bn = capex_bn + opex_bn

    # 5b. Erzeugungskosten (CAPEX auf Netto-Zubau, Annuitaeten, fixe/variable OPEX & Brennstoff)
    annual_gen_mwh = {
        "pv": float(np.sum(gen_pv)),
        "wind_onshore": float(np.sum(gen_won)),
        "wind_offshore": float(np.sum(gen_woff)),
        "biomass": float(np.sum(gen_df["biomass_mwh"].to_numpy())),
        "hydro": float(np.sum(gen_df["hydro_mwh"].to_numpy())),
        "other_ee": float(np.sum(gen_df["other_ee_mwh"].to_numpy())),
    }
    gen_econ = calculate_generation_economics(
        target_year=p.target_year,
        target_capacities_mw=p_neu_mw,
        annual_generation_mwh=annual_gen_mwh,
    )

    total_actual_mwh = float(np.sum(demand))
    lol_hours = lol_q * dt

    system_total_cost_bn = total_cost_bn + gen_econ["generation_total_cost_bn"]
    cost_per_mwh = (system_total_cost_bn * 1000.0) / max(1.0, total_actual_mwh / 1e6)
    total_demand_twh = total_actual_mwh / 1e6
    renewable_generated_twh = sum(annual_gen_mwh.values()) / 1e6
    renewable_used_twh = max(0.0, renewable_generated_twh - curt / 1e6)
    ee_share_pct = min(100.0, renewable_used_twh / max(0.001, total_demand_twh) * 100.0)

    return {
        "total_demand_twh": round(total_demand_twh, 1),
        "ee_share_pct": round(ee_share_pct, 1),
        "curtailment_twh": round(curt / 1e6, 1),
        "backup_twh": round(unserved / 1e6, 1),
        "unserved_gwh": round(unserved / 1e3, 2),
        "lol_hours": round(lol_hours, 2),
        "peak_backup_gw": round(peak_uncovered_mw / 1000.0, 1),
        "max_dunkelflaute_twh": round(max_def_run / 1e6, 2),
        "storage_supplied_twh": round((bat_out + phs_out + gud_out) / 1e6, 1),
        "capex_bn": round(capex_bn, 2),
        "opex_bn": round(opex_bn, 2),
        "total_cost_bn": round(total_cost_bn, 2),
        "storage_total_cost_bn": round(total_cost_bn, 2),
        "cost_eur_per_mwh": round(cost_per_mwh, 1),
        "generation_economics": gen_econ,
        "system_total_cost_bn": round(system_total_cost_bn, 2),
        "generation_split_twh": {
            "pv": round(float(np.sum(gen_pv)) / 1e6, 1),
            "wind_onshore": round(float(np.sum(gen_won)) / 1e6, 1),
            "wind_offshore": round(float(np.sum(gen_woff)) / 1e6, 1),
            "bio_hydro": round(float(np.sum(gen_bh)) / 1e6, 1),
        },
    }


def save_and_run_scenario(params: ScenarioInput) -> dict:
    result = simulate_scenario_15min(params)
    if params.studio_metrics is not None:
        result = _merge_studio_metrics(result, params.studio_metrics)
    SCENARIOS_DIR.mkdir(parents=True, exist_ok=True)
    scenario_params = params.model_dump(exclude={"studio_metrics", "require_clean_data"})
    audit = record_simulation(scenario_params, result, get_db)
    record = {"params": scenario_params, "result": result}
    (SCENARIOS_DIR / (params.scenario_id + ".json")).write_text(json.dumps(record, indent=2, ensure_ascii=False), encoding="utf-8")

    with get_db() as con:
        con.execute(
            """
            INSERT OR REPLACE INTO scenarios
            (scenario_id, name, target_year, is_preset, params_json, result_json)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            [
                params.scenario_id,
                params.name,
                params.target_year,
                params.is_preset,
                json.dumps(scenario_params, ensure_ascii=False),
                json.dumps(result, ensure_ascii=False),
            ],
        )
    record_scenario_version(scenario_params, result, audit["run_id"], get_db)
    record["audit"] = audit
    return record


def ensure_default_scenarios() -> None:
    with get_db() as con:
        cnt = con.execute("SELECT COUNT(*) FROM scenarios").fetchone()[0]
    if cnt == 0:
        for preset in DEFAULT_PRESETS:
            save_and_run_scenario(preset)


def list_all_scenarios() -> list[dict]:
    ensure_default_scenarios()
    with get_db() as con:
        rows = con.execute(
            "SELECT params_json, result_json FROM scenarios ORDER BY is_preset DESC, target_year ASC, name ASC"
        ).fetchall()
    return [
        {
            "params": ScenarioInput(**json.loads(row[0])).model_dump(exclude={"studio_metrics"}),
            "result": json.loads(row[1]),
        }
        for row in rows
    ]


def delete_scenario_by_id(scenario_id: str) -> None:
    with get_db() as con:
        con.execute("DELETE FROM scenarios WHERE scenario_id = ? AND is_preset = FALSE", [scenario_id])
    snap = SCENARIOS_DIR / (scenario_id + ".json")
    if snap.exists():
        snap.unlink()

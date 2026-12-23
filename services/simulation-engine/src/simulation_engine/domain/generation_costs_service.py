from pathlib import Path

import polars as pl

from simulation_engine.config import RAW_DIR, raw_csv_paths
from simulation_engine.ingestion.raw_parquet import raw_parquet_path

TECH_NAME_TO_KEY = {
    "photovoltaik": "pv",
    "pv": "pv",
    "wind onshore": "wind_onshore",
    "wind_onshore": "wind_onshore",
    "wind offshore": "wind_offshore",
    "wind_offshore": "wind_offshore",
    "biomasse": "biomass",
    "biomass": "biomass",
    "wasserkraft": "hydro",
    "hydro": "hydro",
    "sonstige ee": "other_ee",
    "sonstige erneuerbare": "other_ee",
    "other_ee": "other_ee",
}


def _to_float(val: str | None, default: float = 0.0) -> float:
    if val is None:
        return default
    cleaned = val.strip().replace(",", ".")
    if not cleaned or cleaned in ("-", "–", "_"):
        return default
    return float(cleaned)


def _annuity_from_real_wacc(wacc_real: float, lifetime_a: float) -> float:
    if lifetime_a <= 0:
        return 0.0
    if wacc_real <= 1e-6:
        return 1.0 / lifetime_a
    q = (1.0 + wacc_real) ** lifetime_a
    return (wacc_real * q) / (q - 1.0)


def _find_raw_csv(prefix: str) -> Path:
    if not RAW_DIR.exists():
        raise FileNotFoundError(f"Ordner {RAW_DIR} existiert nicht.")
    matches = [path for path in raw_csv_paths() if path.name.lower().startswith(prefix.lower())]
    if not matches:
        raise FileNotFoundError(f"Keine Datei mit Praefix '{prefix}' in {RAW_DIR} gefunden.")
    return matches[0]


def load_generation_cost_parameters(target_year: int) -> dict[str, dict[str, float]]:
    """Liest 01_Erzeugung_Kostenparameter.csv fuer das gewaehlte Zieljahr."""
    path = _find_raw_csv("01_Erzeugung_Kostenparameter")
    params: dict[str, dict[str, float]] = {}

    for row in pl.read_parquet(raw_parquet_path(path)).iter_rows(named=True):
        raw_tech = (row.get("Technologie") or "").strip().lower()
        tech_key = TECH_NAME_TO_KEY.get(raw_tech)
        if not tech_key:
            continue

        valid_from = int(_to_float(row.get("Gueltig_ab_Zieljahr"), 2000))
        valid_to = int(_to_float(row.get("Gueltig_bis_Zieljahr"), 2100))
        if not (valid_from <= target_year <= valid_to):
            continue

        params[tech_key] = {
            "label": (row.get("Technologie") or "").strip(),
            "capex_eur_kw": _to_float(row.get("CAPEX_EUR_pro_kW"), 0.0),
            "opex_fix_eur_kw_a": _to_float(row.get("Fixe_OPEX_EUR_pro_kW_a"), 0.0),
            "opex_var_eur_mwh": _to_float(row.get("Variable_OPEX_EUR_pro_MWh"), 0.0),
            "lifetime_a": _to_float(row.get("Nutzungsdauer_a"), 0.0),
            "wacc_real": _to_float(row.get("WACC_real"), 0.0),
        }

    return params


def load_generation_base_capacities_mw(base_year: int = 2026) -> dict[str, float]:
    """Liest die Referenz-Bestandsleistung (Standard: 2026) aus 02_Erzeugung_Bestandsleistung.csv in MW."""
    path = _find_raw_csv("02_Erzeugung_Bestandsleistung")
    base_mw: dict[str, float] = {}

    rows = pl.read_parquet(raw_parquet_path(path)).iter_rows(named=True)

    # Die aktuelle CSV hat eine Zeile pro Technologie. Nimm je Technologie
    # den juengsten Bestand, der nicht nach dem angefragten Basisjahr liegt.
    selected_by_tech: dict[str, tuple[int, float]] = {}
    for row in rows:
        raw_tech = (row.get("Technologie") or "").strip().lower()
        tech_key = TECH_NAME_TO_KEY.get(raw_tech)
        row_year = int(_to_float(row.get("Basisjahr") or row.get("Jahr"), 0.0))
        if tech_key and row_year <= base_year:
            current = selected_by_tech.get(tech_key)
            if current is None or row_year > current[0]:
                selected_by_tech[tech_key] = (row_year, _to_float(row.get("Bestandsleistung_MW"), 0.0))

    base_mw.update({tech: value for tech, (_, value) in selected_by_tech.items()})

    return base_mw


def load_fuel_parameters() -> dict[str, dict[str, float]]:
    """Liest Brennstoffpreis und Wirkungsgrad aus 05_Erzeugung_Brennstoffparameter.csv."""
    path = _find_raw_csv("05_Erzeugung_Brennstoffparameter")
    fuels: dict[str, dict[str, float]] = {}

    for row in pl.read_parquet(raw_parquet_path(path)).iter_rows(named=True):
        raw_tech = (row.get("Technologie") or "").strip().lower()
        tech_key = TECH_NAME_TO_KEY.get(raw_tech)
        if not tech_key:
            continue
        fuels[tech_key] = {
            "fuel_eur_mwh_th": _to_float(
                row.get("Brennstoffpreis_EUR_pro_MWh_th") or row.get("Brennstoff_EUR_pro_MWh_th"), 0.0
            ),
            "efficiency": _to_float(row.get("Wirkungsgrad") or row.get("Elektrischer_Wirkungsgrad"), 1.0),
        }

    return fuels


def calculate_generation_economics(
    target_year: int,
    target_capacities_mw: dict[str, float],
    annual_generation_mwh: dict[str, float],
    base_capacities_mw: dict[str, float] | None = None,
) -> dict:
    """
    Berechnet CAPEX (Netto-Zubau), jaehrliche Kapitalkosten (Annuitaeten),
    fixe & variable OPEX sowie Brennstoffkosten fuer die Stromerzeugung.
    """
    cost_params = load_generation_cost_parameters(target_year)
    fuel_params = load_fuel_parameters()
    base_mw = base_capacities_mw if base_capacities_mw is not None else load_generation_base_capacities_mw(2026)

    if not cost_params:
        return {
            "available": False,
            "message": f"Für das Zieljahr {target_year} fehlen Erzeugungskostenparameter in 01_Erzeugung_Kostenparameter.csv.",
            "generation_capex_total_bn": 0.0,
            "generation_annuity_bn": 0.0,
            "generation_opex_fix_bn": 0.0,
            "generation_opex_var_bn": 0.0,
            "generation_fuel_bn": 0.0,
            "generation_opex_bn": 0.0,
            "generation_total_cost_bn": 0.0,
            "by_technology": {},
        }

    total_capex_eur = 0.0
    total_annuity_eur_a = 0.0
    total_opex_fix_eur_a = 0.0
    total_opex_var_eur_a = 0.0
    total_fuel_eur_a = 0.0
    by_tech: dict[str, dict] = {}

    for tech_key, params in cost_params.items():
        p_ziel_mw = float(target_capacities_mw.get(tech_key, 0.0))
        p_basis_mw = float(base_mw.get(tech_key, 0.0))
        e_jahr_mwh = float(annual_generation_mwh.get(tech_key, 0.0))

        # 1. Netto-Zubau in kW (nur positiver Zubau verursacht CAPEX)
        zubau_mw = max(0.0, p_ziel_mw - p_basis_mw)
        zubau_kw = zubau_mw * 1000.0
        bestand_ziel_kw = p_ziel_mw * 1000.0

        # 2. Einmalige Investitionskosten (CAPEX) & jaehrliche Kapitalkosten (Annuitaet)
        capex_eur = zubau_kw * params["capex_eur_kw"]
        anf = _annuity_from_real_wacc(params["wacc_real"], params["lifetime_a"])
        annuity_eur_a = capex_eur * anf

        # 3. Fixe & variable Betriebskosten (OPEX)
        opex_fix_eur_a = bestand_ziel_kw * params["opex_fix_eur_kw_a"]
        opex_var_eur_a = e_jahr_mwh * params["opex_var_eur_mwh"]

        # 4. Brennstoffkosten (z. B. Biomasse)
        fuel_eur_a = 0.0
        if tech_key in fuel_params:
            eta = fuel_params[tech_key]["efficiency"]
            fuel_price = fuel_params[tech_key]["fuel_eur_mwh_th"]
            if eta > 0 and fuel_price > 0:
                fuel_eur_a = (e_jahr_mwh / eta) * fuel_price

        tech_total_eur_a = annuity_eur_a + opex_fix_eur_a + opex_var_eur_a + fuel_eur_a

        total_capex_eur += capex_eur
        total_annuity_eur_a += annuity_eur_a
        total_opex_fix_eur_a += opex_fix_eur_a
        total_opex_var_eur_a += opex_var_eur_a
        total_fuel_eur_a += fuel_eur_a

        by_tech[tech_key] = {
            "label": params["label"],
            "base_mw": round(p_basis_mw, 1),
            "target_mw": round(p_ziel_mw, 1),
            "added_mw": round(zubau_mw, 1),
            "capex_bn": round(capex_eur / 1e9, 3),
            "annuity_bn_a": round(annuity_eur_a / 1e9, 3),
            "opex_fix_bn_a": round(opex_fix_eur_a / 1e9, 3),
            "opex_var_bn_a": round(opex_var_eur_a / 1e9, 3),
            "fuel_bn_a": round(fuel_eur_a / 1e9, 3),
            "total_cost_bn_a": round(tech_total_eur_a / 1e9, 3),
        }

    total_opex_and_fuel_eur_a = total_opex_fix_eur_a + total_opex_var_eur_a + total_fuel_eur_a
    total_annual_cost_eur_a = total_annuity_eur_a + total_opex_and_fuel_eur_a

    return {
        "available": True,
        "generation_capex_total_bn": round(total_capex_eur / 1e9, 2),
        "generation_annuity_bn": round(total_annuity_eur_a / 1e9, 2),
        "generation_opex_fix_bn": round(total_opex_fix_eur_a / 1e9, 2),
        "generation_opex_var_bn": round(total_opex_var_eur_a / 1e9, 2),
        "generation_fuel_bn": round(total_fuel_eur_a / 1e9, 2),
        "generation_opex_bn": round(total_opex_and_fuel_eur_a / 1e9, 2),
        "generation_total_cost_bn": round(total_annual_cost_eur_a / 1e9, 2),
        "by_technology": by_tech,
    }

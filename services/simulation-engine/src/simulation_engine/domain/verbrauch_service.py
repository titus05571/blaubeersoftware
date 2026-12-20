"""Import and validation of the Blaubeerkuchen demand CSVs.

This module does not change the existing scenario simulator. A profile is a
sequence of quarter-hour energies (MWh), not an independently measured EV load.
The optional WP split uses temperature-derived weights for 2019 and 2025.
Legacy rest_mwh/rest_twh still include WP; use rest_ohne_wp_* for the new split.
"""
from __future__ import annotations

import calendar
import csv
import math
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from pathlib import Path

from fastapi import APIRouter, HTTPException, Query
from simulation_engine.config import RAW_DIR

router = APIRouter(prefix="/verbrauch", tags=["Stromverbrauch"])
FOLDER = RAW_DIR / "Verbrauch"
TARGETS = {2030: {"Min": 516, "Mittel": 609, "Max": 722},
           2045: {"Min": 552, "Mittel": 846, "Max": 993}}
YEARS = range(2015, 2026)
STEP_H = 0.25
TOL_TWH = 0.01
WP_PROFILE_YEARS = (2019, 2025)
WP_KEYS = tuple((y, s) for y in TARGETS for s in ("Min", "Mittel", "Max"))
WP_ENERGY_COLUMNS = [f"wp_{s.lower()}_{y}_mwh" for y, s in WP_KEYS]


def intervals(year: int) -> int:
    return (366 if calendar.isleap(year) else 365) * 96


def _delimiter(header: str) -> str:
    for sep in (";", "\t", ","):
        if sep in header:
            return sep
    raise ValueError("CSV-Trennzeichen im Kopf nicht erkannt.")


def _number(raw: str) -> float:
    t = raw.strip().replace("\u00a0", "").replace("\u202f", "").replace(" ", "")
    if "," in t:
        t = t.replace(".", "").replace(",", ".")
    result = float(t)
    if not math.isfinite(result) or result < 0:
        raise ValueError(f"Ungueltiger Zahlenwert: {raw!r}")
    return result


def _fraction(raw: str) -> float:
    s = raw.strip()
    v = _number(s[:-1]) / 100 if s.endswith("%") else _number(s)
    if not 0 <= v <= 1:
        raise ValueError("Anteil muss zwischen 0 und 1 liegen (oder mit % angegeben sein).")
    return v


def _open_table(path: Path):
    """Return a context-managed file; caller owns it."""
    return path.open("r", encoding="utf-8-sig", newline="")


def _signature(path: Path):
    st = path.stat()
    return str(path), st.st_mtime_ns, st.st_size


@lru_cache(maxsize=4)
def _read_profiles(path_text: str, mtime_ns: int, size: int, target_year: int):
    path = Path(path_text)
    if target_year not in TARGETS:
        raise ValueError("Zieljahr muss 2030 oder 2045 sein.")
    keys = [(y, s) for y in YEARS for s in ("Max", "Min", "Mittel")]
    expected = [f"{y}_{s}_{target_year}_MWh" for y, s in keys]
    result = {key: [] for key in keys}
    with _open_table(path) as f:
        first = f.readline()
        f.seek(0)
        reader = csv.reader(f, delimiter=_delimiter(first))
        header = [s.strip().casefold() for s in next(reader)]
        if len(header) != len(set(header)):
            raise ValueError("Doppelte Spaltennamen in " + path.name)
        missing = [c for c in expected if c.casefold() not in header]
        if missing:
            raise ValueError("Fehlende Verbrauchsspalten: " + ", ".join(missing))
        indices = [header.index(c.casefold()) for c in expected]
        for row_idx, row in enumerate(reader):
            if not row:
                raise ValueError(f"Leere CSV-Zeile {row_idx + 2}.")
            if len(row) != len(header):
                raise ValueError(f"CSV-Zeile {row_idx + 2}: falsche Spaltenanzahl.")
            for key, idx, name in zip(keys, indices, expected):
                raw = row[idx].strip()
                if row_idx >= intervals(key[0]):
                    if raw:
                        raise ValueError(f"{name}: Wert nach Jahresende, Zeile {row_idx + 2}.")
                    continue
                if not raw:
                    raise ValueError(f"{name}: fehlender Wert, Zeile {row_idx + 2}.")
                try:
                    result[key].append(_number(raw))
                except ValueError as exc:
                    raise ValueError(f"{name}, Zeile {row_idx + 2}: {exc}") from exc
    for (year, scenario), values in result.items():
        if len(values) != intervals(year):
            raise ValueError(f"{year}/{scenario}: {len(values)} statt {intervals(year)} Werte.")
        total = math.fsum(values) / 1e6
        if abs(total - TARGETS[target_year][scenario]) > TOL_TWH:
            raise ValueError(f"{year}/{scenario}: {total:.6f} TWh statt {TARGETS[target_year][scenario]} TWh.")
    return {k: tuple(v) for k, v in result.items()}


def load_profiles(target_year: int):
    if target_year not in TARGETS:
        raise ValueError("Zieljahr muss 2030 oder 2045 sein.")
    path = FOLDER / f"verbrauch_{target_year}.csv"
    return _read_profiles(*_signature(path), target_year)


@lru_cache(maxsize=4)
def _read_parameters(path_text: str, mtime_ns: int, size: int):
    result = {}
    with _open_table(Path(path_text)) as f:
        first = f.readline()
        f.seek(0)
        reader = csv.DictReader(f, delimiter=_delimiter(first))
        if reader.fieldnames != ["zieljahr", "szenario", "ev_anteil", "flex_anteil"]:
            raise ValueError("ev_parameter.csv: Kopf muss zieljahr;szenario;ev_anteil;flex_anteil lauten.")
        for row in reader:
            y = int(row["zieljahr"])
            s = row["szenario"].strip().capitalize()
            if y not in TARGETS or s not in TARGETS[y] or (y, s) in result:
                raise ValueError("EV-Parameter: unbekanntes oder doppeltes Szenario.")
            result[(y, s)] = (_fraction(row["ev_anteil"]), _fraction(row["flex_anteil"]))
    if set(result) != {(y, s) for y in TARGETS for s in TARGETS[y]}:
        raise ValueError("EV-Parameter fuer alle sechs Szenarien erforderlich.")
    return result


def load_parameters():
    return _read_parameters(*_signature(FOLDER / "ev_parameter.csv"))


# Wärmepumpen: nur die tatsächlich bereitgestellten Wetterprofiljahre.
# Andere Jahre behalten die bisherige EV/Rest-Aufteilung. Kein Ersatzwetter.
@lru_cache(maxsize=4)
def _read_wp_parameters(path_text: str, mtime_ns: int, size: int):
    result = {}
    with _open_table(Path(path_text)) as f:
        first = f.readline()
        f.seek(0)
        reader = csv.DictReader(f, delimiter=_delimiter(first))
        expected = ["zieljahr", "szenario", "anzahl_wp", "waermebedarf_kwh_pro_wp", "jaz"]
        if reader.fieldnames != expected:
            raise ValueError("wp_parameter.csv: Falscher CSV-Kopf.")
        for row in reader:
            if None in row or any(row[k] is None for k in expected):
                raise ValueError("wp_parameter.csv: Falsche Spaltenanzahl.")
            key = (int(row["zieljahr"]), row["szenario"].strip().capitalize())
            if key not in WP_KEYS or key in result:
                raise ValueError("WP-Parameter: unbekanntes oder doppeltes Szenario.")
            count = _number(row["anzahl_wp"])
            heat = _number(row["waermebedarf_kwh_pro_wp"])
            jaz = _number(row["jaz"])
            if not count.is_integer() or jaz <= 0:
                raise ValueError("WP-Parameter: Anlagenzahl muss ganzzahlig, JAZ positiv sein.")
            annual = count * heat / jaz / 1000
            if not math.isfinite(annual):
                raise ValueError("WP-Parameter: Jahresverbrauch nicht endlich.")
            result[key] = (int(count), heat, jaz, annual)
    if set(result) != set(WP_KEYS):
        raise ValueError("WP-Parameter fuer alle sechs Szenarien erforderlich.")
    return result


@lru_cache(maxsize=4)
def _read_wp_weights(path_text: str, mtime_ns: int, size: int, basis_year: int):
    """Pruefe UTC-Zeitstempel und normierte Form des Profils.

    Die sechs MWh-Spalten dokumentieren die exportierten Standard-Szenarien.
    Normierte Gewichte sind die Rechengrundlage, damit eine Aenderung der
    Anlagenzahl, des Waermebedarfs oder der JAZ nicht alte MWh-Werte verwendet.
    """
    if basis_year not in WP_PROFILE_YEARS:
        raise ValueError("Kein temperaturabhaengiges WP-Profil fuer dieses Basisjahr.")
    path = Path(path_text)
    n = intervals(basis_year)
    # Der Jahresbeginn in Deutschland liegt in MEZ (UTC+1).
    start = datetime(basis_year, 1, 1, tzinfo=timezone.utc) - timedelta(hours=1)
    weights = []
    observed = [[] for _ in WP_ENERGY_COLUMNS]
    expected_header = ["timestamp_utc", "profilgewicht", *WP_ENERGY_COLUMNS]
    with _open_table(path) as f:
        first = f.readline()
        f.seek(0)
        reader = csv.DictReader(f, delimiter=_delimiter(first))
        if reader.fieldnames != expected_header:
            raise ValueError(f"{path.name}: Falscher CSV-Kopf.")
        for i, row in enumerate(reader):
            if i >= n or None in row or any(row[k] is None for k in expected_header):
                raise ValueError(f"{path.name}: Falsche Zeilen-/Spaltenanzahl.")
            expected = (start + timedelta(minutes=15 * i)).strftime("%Y-%m-%dT%H:%M:%SZ")
            if row["timestamp_utc"] != expected:
                raise ValueError(f"{path.name}: UTC-Zeitstempel in Zeile {i+2} falsch. Erwartet {expected}.")
            weights.append(_number(row["profilgewicht"]))
            for column, values in zip(WP_ENERGY_COLUMNS, observed):
                values.append(_number(row[column]))
    if len(weights) != n or abs(math.fsum(weights) - 1.0) > 1e-9:
        raise ValueError(f"{path.name}: WP-Profil muss {n} Intervalle und Gewichtssumme 1 haben.")
    for column, values in zip(WP_ENERGY_COLUMNS, observed):
        annual = math.fsum(values)
        if annual <= 0 or any(abs(v - g * annual) > max(1e-6, abs(v)*1e-9)
                              for v, g in zip(values, weights)):
            raise ValueError(f"{path.name}: Standardspalte {column} stimmt nicht mit Profilform ueberein.")
    return tuple(weights)


def _wp_split(target_year: int, basis_year: int, scenario: str, total, ev: float):
    if basis_year not in WP_PROFILE_YEARS:
        return ({
            "wp_verfuegbar": False, "wp_status": "KEIN_WETTERPROFIL",
            "wp_profiljahr": None, "wp_zeitstempel_geprueft": False,
            "wp_twh": None, "wp_anteil": None, "wp_lastspitze_gw": None,
            "wp_anzahl": None, "wp_waermebedarf_kwh_pro_wp": None, "wp_jaz": None,
            "rest_ohne_wp_twh": None, "rest_ohne_wp_lastspitze_gw": None,
            "ev_max_anteil_mit_wp": None,
        }, None, None)
    count, heat, jaz, annual = _read_wp_parameters(*_signature(FOLDER / "wp_parameter.csv"))[(target_year, scenario)]
    weights = _read_wp_weights(*_signature(FOLDER / f"wp_{basis_year}.csv"), basis_year)
    if len(total) != len(weights):
        raise ValueError("WP- und Gesamtverbrauchsprofil haben unterschiedliche Intervallanzahl.")
    wp = [g * annual for g in weights]
    maximum_ev = 1.0
    rest = []
    for i, (v, h) in enumerate(zip(total, wp)):
        if v > 0:
            maximum_ev = min(maximum_ev, (v - h) / v)
        remainder = (v - v * ev) - h
        if remainder < -1e-8:
            raise ValueError(
                f"WP-/EV-Aufteilung nicht moeglich: negativer Restverbrauch im Intervall {i+1} "
                f"({basis_year}, {target_year} {scenario}). EV-Anteil oder WP-Jahresbedarf pruefen."
            )
        # Ausschliesslich numerische Rundungsreste nahe 0 korrigieren.
        rest.append(max(0.0, remainder))
    total_annual = math.fsum(total)
    wp_sum = math.fsum(wp)
    if abs(wp_sum - annual) > 0.1 or abs(math.fsum(rest) + total_annual * ev + wp_sum - total_annual) > 0.1:
        raise ValueError("WP-Jahresbilanz stimmt nicht.")
    return ({
        "wp_verfuegbar": True, "wp_status": "OK_TEMPERATURPROFIL",
        "wp_profiljahr": basis_year, "wp_zeitstempel_geprueft": True,
        "wp_twh": wp_sum / 1e6,
        "wp_anteil": wp_sum / total_annual,
        "wp_lastspitze_gw": max(wp) / STEP_H / 1000,
        "wp_anzahl": count, "wp_waermebedarf_kwh_pro_wp": heat, "wp_jaz": jaz,
        "rest_ohne_wp_twh": math.fsum(rest) / 1e6,
        "rest_ohne_wp_lastspitze_gw": max(rest) / STEP_H / 1000,
        "ev_max_anteil_mit_wp": max(0.0, maximum_ev),
    }, wp, rest)


def summary(target_year: int, basis_year: int, scenario: str, values, ev: float, flex: float, wp_info=None):
    twh = math.fsum(values) / 1e6
    ev_twh = twh * ev
    if wp_info is None:
        wp_info, _, _ = _wp_split(target_year, basis_year, scenario, values, ev)
    return {
        "zieljahr": target_year, "basisjahr": basis_year, "szenario": scenario,
        "intervalle": len(values), "zeitschritt_h": STEP_H,
        "soll_twh": TARGETS[target_year][scenario], "gesamt_twh": twh,
        "ev_anteil": ev, "flex_anteil": flex,
        "ev_twh": ev_twh, "rest_twh": twh - ev_twh,
        "ev_flex_twh": ev_twh * flex, "ev_unflex_twh": ev_twh * (1 - flex),
        "lastspitze_gw": max(values) / STEP_H / 1000,
        "min_last_gw": min(values) / STEP_H / 1000,
        "mittel_last_gw": math.fsum(values) / len(values) / STEP_H / 1000,
        "ev_lastspitze_gw": max(values) * ev / STEP_H / 1000,
        "status": "OK_JAHRESSUMME_UND_ANZAHL",
        "zeitstempel_geprueft": False,
        **wp_info,
    }


def validate(target_year: int):
    profiles = load_profiles(target_year)
    params = load_parameters()
    return {"zieljahr": target_year, "anzahl_szenarien": len(profiles),
            "zeitstempel_geprueft": False,
            "szenarien": [summary(target_year, y, s, v, *params[(target_year, s)])
                          for (y, s), v in profiles.items()]}


def get_profile(target_year: int, basis_year: int, scenario: str,
                ev_share: float | None = None, flex_share: float | None = None):
    scenario = scenario.strip().capitalize()
    if target_year not in TARGETS or basis_year not in YEARS or scenario not in TARGETS[target_year]:
        raise ValueError("Ungueltiges Zieljahr, Basisjahr oder Szenario.")
    total = load_profiles(target_year)[(basis_year, scenario)]
    ev, flex = load_parameters()[(target_year, scenario)]
    ev = ev if ev_share is None else ev_share
    flex = flex if flex_share is None else flex_share
    if not 0 <= ev <= 1 or not 0 <= flex <= 1:
        raise ValueError("Anteile muessen zwischen 0 und 1 liegen.")
    ev_series = [v * ev for v in total]
    flex_series = [v * flex for v in ev_series]
    wp_info, wp_series, rest_ohne_wp = _wp_split(target_year, basis_year, scenario, total, ev)
    return {"kennzahlen": summary(target_year, basis_year, scenario, total, ev, flex, wp_info),
            "einheit": "MWh je 15 Minuten", "index_start": 0,
            "gesamt_mwh": total, "ev_mwh": ev_series,
            # Rueckwaertskompatibel: bisheriger Rest enthaelt WP weiterhin.
            "rest_mwh": [v - e for v, e in zip(total, ev_series)],
            # Neue, getrennte Bilanz; None wenn kein Wetterprofil vorliegt.
            "wp_mwh": wp_series, "rest_ohne_wp_mwh": rest_ohne_wp,
            "ev_flex_mwh": flex_series,
            "ev_unflex_mwh": [e - f for e, f in zip(ev_series, flex_series)]}


@router.get("/validierung")
def validate_endpoint(zieljahr: int = Query(2030)):
    try:
        return validate(zieljahr)
    except (OSError, ValueError, TypeError, KeyError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.get("/profil")
def profile_endpoint(zieljahr: int = Query(2030), basisjahr: int = Query(2025),
                     szenario: str = Query("Mittel"),
                     ev_anteil: float | None = Query(None, ge=0, le=1),
                     flex_anteil: float | None = Query(None, ge=0, le=1)):
    try:
        return get_profile(zieljahr, basisjahr, szenario, ev_anteil, flex_anteil)
    except (OSError, ValueError, TypeError, KeyError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

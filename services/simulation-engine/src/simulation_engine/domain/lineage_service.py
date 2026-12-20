from pathlib import Path
import polars as pl
from simulation_engine.config import DATA_DIR, DB_PATH, PROCESSED_DIR, SMARD_PARQUET_PATH
from simulation_engine.ingestion.raw_parquet import ensure_raw_parquet_cache

MS4_PARQUET_PATH = PROCESSED_DIR / "ms4_15min.parquet"
EXPORTS_DIR = DATA_DIR / "05-exports"


def _parquet_row_count(path: Path) -> int:
    if not path.exists():
        return 0
    try:
        return int(pl.scan_parquet(path).select(pl.len()).collect().item())
    except Exception:
        return 0


def _csv_data_rows(files: list[Path]) -> int:
    total = 0
    for f in files:
        if f.exists():
            try:
                with f.open("rb") as fh:
                    total += max(0, sum(1 for _ in fh) - 1)
            except Exception:
                pass
    return total


def _raw_parquet_data_rows(files: list[Path], csv_to_parquet: dict[Path, Path]) -> int:
    return sum(
        _parquet_row_count(csv_to_parquet[csv_path])
        for csv_path in files
        if csv_path in csv_to_parquet
    )


def build_live_lineage_graph() -> dict:
    raw_cache = ensure_raw_parquet_cache()
    all_raw = sorted(raw_cache.csv_to_parquet)

    smard_gen = [f for f in all_raw if "smard_erzeugung" in f.name.lower()]
    smard_load = [f for f in all_raw if "smard_verbrauch" in f.name.lower()]
    hist_gen = [f for f in all_raw if "realisierte_erzeugung" in f.name.lower()]
    bio_2025 = [f for f in all_raw if "biomasse" in f.name.lower() and "wasser" in f.name.lower()]
    inst_cap = [f for f in all_raw if ("installiert" in f.name.lower() or "leistung" in f.name.lower()) and "studien" not in f.name.lower()]
    studien = [f for f in all_raw if "studien" in f.name.lower()]
    netzlast = [f for f in all_raw if "netzlast" in f.name.lower()]
    cost_csvs = [f for f in all_raw if "costs_" in f.name.lower() and "speicher" in f.name.lower()]

    smard_rows = _parquet_row_count(SMARD_PARQUET_PATH)
    ms4_rows = _parquet_row_count(MS4_PARQUET_PATH)
    export_files = sorted(EXPORTS_DIR.glob("*.csv")) if EXPORTS_DIR.exists() else []

    def fmt_int(n: int) -> str:
        return f"{n:,}".replace(",", ".")

    def make_node(
        nid: str,
        title: str,
        category: str,
        col: int,
        row: int,
        files: list[Path],
        intervals: int,
        custom_sub: str | None = None,
        target_mod: str | None = None,
    ) -> dict:
        existing_names = [f.name for f in files if f.exists()]
        sub = custom_sub if custom_sub is not None else (fmt_int(intervals) + " Intervalle" if intervals > 0 else "Bereit")
        return {
            "id": nid,
            "title": title,
            "subtitle": sub,
            "category": category,
            "column": col,
            "row": row,
            "files": existing_names,
            "rows": intervals,
            "targetModule": target_mod,
        }

    netz_rows = _raw_parquet_data_rows(netzlast, raw_cache.csv_to_parquet)
    bio_rows = _raw_parquet_data_rows(bio_2025, raw_cache.csv_to_parquet)

    nodes = [
        # Spalte 0: Rohdaten (ohne Dateigroessen!)
        make_node("raw_smard_gen", "SMARD Erzeugung (2020–2026)", "RAW", 0, 0, smard_gen, _raw_parquet_data_rows(smard_gen, raw_cache.csv_to_parquet)),
        make_node("raw_smard_load", "SMARD Verbrauch (2020–2026)", "RAW", 0, 1, smard_load, _raw_parquet_data_rows(smard_load, raw_cache.csv_to_parquet)),
        make_node("raw_hist_gen", "Historische Erzeugung (2016–2019)", "RAW", 0, 2, hist_gen, _raw_parquet_data_rows(hist_gen, raw_cache.csv_to_parquet)),
        make_node("raw_bio_2025", "Biomasse & Wasserkraft (2025)", "RAW", 0, 3, bio_2025, bio_rows),
        make_node("raw_inst_cap", "Installierte Leistung [MW]", "RAW", 0, 4, inst_cap, 0, "Jahreswerte 2016–2025"),
        make_node("raw_studien", "Studienziele (2030 & 2045)", "RAW", 0, 5, studien, 0, "Min · Mittel · Max"),
        make_node("raw_netzlast", "01_Netzlast.csv", "RAW", 0, 6, netzlast, netz_rows),
        make_node("raw_costs", "PyPSA Speicherkosten (2025–2050)", "RAW", 0, 7, cost_csvs, 0, f"{len(cost_csvs)} Zieljahre"),

        # Spalte 1: Aufbereitete Datenspeicher
        make_node("ds_smard_pq", "smard_15min.parquet", "DATASET", 1, 1, [SMARD_PARQUET_PATH], smard_rows),
        make_node("ds_ms4_pq", "ms4_15min.parquet (10 J.)", "DATASET", 1, 2, [MS4_PARQUET_PATH], ms4_rows),
        make_node("ds_duckdb", "blaubeer.duckdb", "DATASET", 1, 5, [DB_PATH], 0, "Szenario- & SQL-Engine"),

        # Spalte 2: Berechnungs- & Visualisierungsmodule
        {
            "id": "mod_analyse",
            "title": "Anteil EE (Ist-Analyse)",
            "subtitle": fmt_int(smard_rows) + " Intervalle",
            "category": "MODULE",
            "column": 2,
            "row": 0,
            "files": ["SmardAnalysisView.tsx"],
            "rows": smard_rows,
            "targetModule": "analyse",
        },
        {
            "id": "mod_erzeugung",
            "title": "Erzeugung (Skalierung)",
            "subtitle": fmt_int(ms4_rows) + " Intervalle",
            "category": "MODULE",
            "column": 2,
            "row": 2,
            "files": ["generation_ms4.py", "ErzeugungView.tsx"],
            "rows": ms4_rows,
            "targetModule": "erzeugung",
        },
        {
            "id": "mod_studio",
            "title": "Szenario-Studio",
            "subtitle": "Zentraler Parameter-Hub",
            "category": "MODULE",
            "column": 2,
            "row": 4,
            "files": ["scenario_simulator.py", "ScenarioStudioView.tsx"],
            "rows": netz_rows or 35040,
            "targetModule": "scenario-studio",
        },
        {
            "id": "mod_netzlast",
            "title": "Netzlastmodell",
            "subtitle": fmt_int(netz_rows or 35040) + " Intervalle",
            "category": "MODULE",
            "column": 2,
            "row": 6,
            "files": ["NetzlastView.tsx"],
            "rows": netz_rows or 35040,
            "targetModule": "netzlast",
        },
        {
            "id": "mod_dunkelflaute",
            "title": "Speicher & Dunkelflaute",
            "subtitle": fmt_int(netz_rows or 35040) + " Intervalle",
            "category": "MODULE",
            "column": 2,
            "row": 7,
            "files": ["dunkelflauteModel.ts", "DunkelflauteView.tsx"],
            "rows": netz_rows or 35040,
            "targetModule": "dunkelflaute",
        },

        # Spalte 3: Exporte
        make_node("out_exports", "CSV-Exporte (05-exports)", "OUTPUT", 3, 3, export_files, _csv_data_rows(export_files), f"{len(export_files)} Export-Dateien"),
    ]

    edges = [
        {"from": "raw_smard_gen", "to": "ds_smard_pq", "label": "Inner Join"},
        {"from": "raw_smard_load", "to": "ds_smard_pq", "label": "Netzlast"},
        {"from": "raw_smard_gen", "to": "ds_ms4_pq", "label": "2020–2025"},
        {"from": "raw_hist_gen", "to": "ds_ms4_pq", "label": "2016–2019"},
        {"from": "ds_smard_pq", "to": "ds_duckdb", "label": "SQL View"},
        {"from": "ds_smard_pq", "to": "mod_analyse", "label": "Binärstream"},
        {"from": "ds_ms4_pq", "to": "mod_erzeugung", "label": "10 Wetterjahre"},
        {"from": "raw_bio_2025", "to": "mod_erzeugung", "label": "Basis 2025 (SF=1)"},
        {"from": "raw_inst_cap", "to": "mod_erzeugung", "label": "P_alt"},
        {"from": "raw_studien", "to": "mod_erzeugung", "label": "Zielkorridor"},
        {"from": "ds_ms4_pq", "to": "mod_studio", "label": "Erzeugung"},
        {"from": "raw_netzlast", "to": "mod_studio", "label": "Lastprofil"},
        {"from": "raw_costs", "to": "mod_studio", "label": "Speicherkosten"},
        {"from": "ds_duckdb", "to": "mod_studio", "label": "Szenarien"},
        {"from": "mod_studio", "to": "mod_erzeugung", "label": "Aktives Szenario"},
        {"from": "mod_studio", "to": "mod_netzlast", "label": "Aktives Szenario"},
        {"from": "mod_studio", "to": "mod_dunkelflaute", "label": "Aktives Szenario"},
        {"from": "raw_netzlast", "to": "mod_netzlast", "label": "Basis 2025"},
        {"from": "raw_costs", "to": "mod_dunkelflaute", "label": "PyPSA CSV"},
        {"from": "mod_erzeugung", "to": "out_exports", "label": "15-Min Export"},
        {"from": "mod_studio", "to": "out_exports", "label": "Batterie-Mix CSV"},
    ]

    return {"nodes": nodes, "edges": edges}

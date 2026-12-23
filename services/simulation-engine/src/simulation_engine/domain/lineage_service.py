import csv
import json
from datetime import datetime
from pathlib import Path

import polars as pl

from simulation_engine.config import DATA_DIR, DB_PATH, PROCESSED_DIR, RAW_DIR, SMARD_PARQUET_PATH, raw_csv_paths
from simulation_engine.database.db_manager import get_db

MS4_PARQUET_PATH = PROCESSED_DIR / "ms4_15min.parquet"
RAW_PARQUET_DIR = PROCESSED_DIR / "raw-parquet"
RAW_PARQUET_MANIFEST = RAW_PARQUET_DIR / "_manifest.json"
EXPORTS_DIR = DATA_DIR / "05-exports"


def _fmt_size(num_bytes: int) -> str:
    if num_bytes <= 0:
        return "0 KB"
    if num_bytes >= 1024 * 1024:
        return str(round(num_bytes / (1024 * 1024), 2)).replace(".", ",") + " MB"
    return str(max(1, round(num_bytes / 1024))) + " KB"


def _display_path(path: Path) -> str:
    try:
        return path.relative_to(DATA_DIR).as_posix()
    except ValueError:
        return path.as_posix()


def _format_timestamp(timestamp: float | None) -> str:
    if timestamp is None:
        return "Unbekannt"
    return datetime.fromtimestamp(timestamp).astimezone().isoformat(timespec="minutes")


def _csv_delimiter(sample: str) -> str:
    lines = [line for line in sample.splitlines() if line.strip()][:20]
    return max((",", ";", "\t", "|"), key=lambda delimiter: sum(line.count(delimiter) for line in lines))


def _scan_files(files: list[Path]) -> tuple[list[Path], int, str, str]:
    existing: list[Path] = []
    total_bytes = 0
    latest_mtime: float | None = None
    for path in files:
        try:
            details = path.stat()
        except OSError:
            continue
        if not path.is_file():
            continue
        existing.append(path)
        total_bytes += details.st_size
        latest_mtime = max(latest_mtime or details.st_mtime, details.st_mtime)
    return existing, total_bytes, _fmt_size(total_bytes), _format_timestamp(latest_mtime)


def _csv_header_is_valid(path: Path) -> bool:
    try:
        with path.open("r", encoding="utf-8-sig", errors="replace", newline="") as handle:
            sample = handle.read(16 * 1024)
        if not sample.strip():
            return False
        delimiter = _csv_delimiter(sample)
        header = next(csv.reader(sample.splitlines()[:1], delimiter=delimiter), [])
        return len([cell for cell in header if cell.strip()]) >= 2
    except (OSError, UnicodeError, csv.Error):
        return False


def _csv_row_count(path: Path) -> int:
    try:
        with path.open("r", encoding="utf-8-sig", errors="replace", newline="") as handle:
            sample = handle.read(16 * 1024)
            if not sample:
                return 0
            delimiter = _csv_delimiter(sample)
            handle.seek(0)
            return max(0, sum(1 for _ in csv.reader(handle, delimiter=delimiter)) - 1)
    except (OSError, UnicodeError, csv.Error):
        return 0


def _file_is_valid(path: Path) -> bool:
    try:
        if path.stat().st_size <= 0:
            return False
        if path.suffix.lower() == ".csv":
            return _csv_header_is_valid(path)
        if path.suffix.lower() == ".png":
            with path.open("rb") as handle:
                return handle.read(8) == b"\x89PNG\r\n\x1a\n"
        return True
    except OSError:
        return False


def _parquet_row_count(path: Path) -> int:
    if not path.exists():
        return 0
    try:
        return int(pl.scan_parquet(path).select(pl.len()).collect().item())
    except Exception:
        return 0


def _parquet_years(path: Path) -> list[int]:
    if not path.exists():
        return []
    try:
        query = pl.scan_parquet(path)
        schema = query.collect_schema().names()
        year_column = "weather_year" if "weather_year" in schema else "year"
        return sorted(int(year) for year in query.select(year_column).unique().collect().to_series().to_list())
    except Exception:
        return []


def _path_status(path: Path, source_files: list[Path] | None = None) -> str:
    if not path.is_file():
        return "MISSING"
    try:
        target_mtime = path.stat().st_mtime
    except OSError:
        return "INVALID"
    sources = source_files or []
    if not sources:
        return "STALE"
    invalid = [source for source in sources if not _csv_header_is_valid(source)]
    if invalid:
        return "INVALID"
    source_mtimes = []
    for source in sources:
        try:
            source_mtimes.append(source.stat().st_mtime)
        except OSError:
            return "STALE"
    if source_mtimes and max(source_mtimes) > target_mtime:
        return "STALE"
    return "READY"


def _raw_cache_state(raw_files: list[Path]) -> tuple[str, int, int, str, list[str]]:
    if not raw_files:
        return "MISSING", 0, 0, "0 KB", ["Keine CSV-Eingaben im 01-raw-Verzeichnis gefunden."]

    try:
        manifest_value = json.loads(RAW_PARQUET_MANIFEST.read_text(encoding="utf-8"))
        manifest = manifest_value if isinstance(manifest_value, dict) else {}
    except (OSError, json.JSONDecodeError):
        manifest = {}

    expected_parquets: set[Path] = set()
    stale_sources: list[str] = []
    invalid_cache: list[str] = []
    total_bytes = 0
    present = 0
    for source in raw_files:
        relative = source.relative_to(RAW_DIR)
        parquet = (RAW_PARQUET_DIR / relative).with_suffix(".parquet")
        expected_parquets.add(parquet)
        try:
            stat = source.stat()
            current = {"size": stat.st_size, "mtime_ns": stat.st_mtime_ns, "ctime_ns": stat.st_ctime_ns}
            cached = parquet.stat()
            pl.scan_parquet(parquet).collect_schema()
        except OSError:
            stale_sources.append(_display_path(source))
            continue
        except Exception:
            invalid_cache.append(_display_path(parquet))
            continue
        present += 1
        total_bytes += cached.st_size
        if manifest.get(relative.as_posix()) != current:
            stale_sources.append(_display_path(source))

    orphaned = []
    if RAW_PARQUET_DIR.is_dir():
        orphaned = [p for p in RAW_PARQUET_DIR.rglob("*.parquet") if p not in expected_parquets]
    details: list[str] = []
    if stale_sources:
        details.append(str(len(stale_sources)) + " Eingabe(n) fehlen im Cache oder wurden seit der Konvertierung geaendert.")
        details.extend(stale_sources[:8])
    if orphaned:
        details.append(str(len(orphaned)) + " verwaiste Parquet-Cache-Datei(en) stammen von entfernten CSV-Eingaben.")
        details.extend(_display_path(path) for path in orphaned[:8])
    if invalid_cache:
        details.append(str(len(invalid_cache)) + " Parquet-Cache-Datei(en) sind unlesbar.")
        details.extend(invalid_cache[:8])
    if not manifest:
        details.append("Cache-Manifest fehlt oder ist unlesbar.")
    if not details:
        details.append("Alle aktuellen CSV-Eingaben stimmen mit ihren Parquet-Cache-Dateien und dem Manifest ueberein.")
    status = "INVALID" if not manifest or invalid_cache else "STALE" if stale_sources or orphaned else "READY"
    return status, present, len(stale_sources) + len(orphaned) + len(invalid_cache), _fmt_size(total_bytes), details


def _raw_group(path: Path) -> str:
    name = path.name.lower()
    relative = path.relative_to(RAW_DIR)
    folder = relative.parts[0].lower() if len(relative.parts) > 1 else ""
    if "smard_erzeugung" in name:
        return "raw_smard_gen"
    if "smard_verbrauch" in name:
        return "raw_smard_load"
    if "realisierte_erzeugung" in name:
        return "raw_hist_gen"
    if "netzlast" in name:
        return "raw_netzlast"
    if folder == "erzeugung" or "installierte_leistung" in name:
        return "raw_generation_costs"
    if folder == "verbrauch":
        return "raw_consumption_inputs"
    if folder == "speicher":
        return "raw_storage_costs"
    return "raw_other"


def _make_file_node(
    node_id: str,
    title: str,
    category: str,
    column: int,
    row: int,
    files: list[Path],
    *,
    rows: int = 0,
    status: str | None = None,
    details: list[str] | None = None,
) -> dict:
    existing, total_bytes, size, updated = _scan_files(files)
    invalid = [path for path in existing if not _file_is_valid(path)]
    node_status = status or ("MISSING" if not existing else "INVALID" if invalid else "READY")
    node_details = list(details or [])
    if invalid:
        node_details.append(str(len(invalid)) + " Datei(en) sind leer oder haben ein ungueltiges CSV/PNG-Format.")
        node_details.extend(_display_path(path) for path in invalid[:8])
    if existing:
        node_details.insert(0, str(len(existing)) + " Datei(en) geprueft · " + size)
    else:
        node_details.insert(0, "Keine passenden Dateien vorhanden.")

    if rows > 0:
        subtitle = f"{rows:,}".replace(",", ".") + " Zeilen · " + size
    elif len(existing) > 1:
        subtitle = str(len(existing)) + " Dateien · " + size
    else:
        subtitle = size
    return {
        "id": node_id,
        "title": title,
        "subtitle": subtitle if existing else "Keine Dateien gefunden",
        "category": category,
        "column": column,
        "row": row,
        "status": node_status,
        "files": [_display_path(path) for path in existing],
        "size": size,
        "rows": rows,
        "updatedAt": updated,
        "details": node_details,
        "targetModule": None,
    }


def _make_dataset_node(
    node_id: str,
    title: str,
    row: int,
    path: Path,
    sources: list[Path],
    *,
    rows: int = 0,
    details: list[str] | None = None,
) -> dict:
    status = _path_status(path, sources)
    if status == "READY" and rows <= 0:
        status = "INVALID"
    node = _make_file_node(
        node_id,
        title,
        "DATASET",
        1,
        row,
        [path],
        rows=rows,
        status=status,
        details=details,
    )
    if status == "STALE":
        newest_source = max((source.stat().st_mtime for source in sources if source.exists()), default=None)
        node["details"].append("Mindestens eine Quelldatei ist neuer als dieser Datensatz; Pipeline erneut ausfuehren.")
        if newest_source is not None:
            node["details"].append("Neueste Eingabe: " + _format_timestamp(newest_source))
    elif status == "INVALID":
        node["details"].append("Quelle oder Datensatz konnte bei der Pruefung nicht gelesen werden.")
    return node


def _database_node() -> dict:
    details: list[str] = []
    tables: list[str] = []
    scenario_rows = 0
    status = "MISSING"
    if DB_PATH.is_file():
        try:
            with get_db() as con:
                tables = [str(row[0]) + " (" + str(row[1]).lower() + ")" for row in con.execute(
                    "SELECT table_name, table_type FROM information_schema.tables WHERE table_schema = 'main' ORDER BY table_name"
                ).fetchall()]
                if any(table.startswith("scenarios ") for table in tables):
                    scenario_rows = int(con.execute("SELECT COUNT(*) FROM scenarios").fetchone()[0])
            status = "READY"
        except Exception as exc:
            status = "INVALID"
            details.append("DuckDB-Pruefung fehlgeschlagen: " + type(exc).__name__)
    else:
        details.append("DuckDB-Datei wurde noch nicht angelegt.")

    existing, _size_bytes, size, updated = _scan_files([DB_PATH])
    details.insert(0, str(len(tables)) + " Tabellen und Views geprueft · " + str(scenario_rows) + " Szenarien")
    details.extend(tables[:20])
    return {
        "id": "ds_duckdb",
        "title": "blaubeer.duckdb (SQL Engine)",
        "subtitle": str(len(tables)) + " Tabellen/Views · " + str(scenario_rows) + " Szenarien" if existing else "Noch nicht vorhanden",
        "category": "DATASET",
        "column": 1,
        "row": 4,
        "status": status,
        "files": [_display_path(path) for path in existing],
        "size": size,
        "rows": scenario_rows,
        "updatedAt": updated,
        "details": details,
        "targetModule": None,
    }


def _module_node(
    node_id: str,
    title: str,
    subtitle: str,
    row: int,
    target_module: str,
    files: list[str],
    upstream: list[dict],
    *,
    rows: int = 0,
    details: list[str] | None = None,
) -> dict:
    statuses = [node.get("status", "MISSING") for node in upstream]
    status = "INVALID" if "INVALID" in statuses else "MISSING" if "MISSING" in statuses else "STALE" if "STALE" in statuses else "READY"
    timestamps = [node.get("updatedAt", "Unbekannt") for node in upstream if node.get("updatedAt") not in (None, "Unbekannt")]
    return {
        "id": node_id,
        "title": title,
        "subtitle": subtitle,
        "category": "MODULE",
        "column": 2,
        "row": row,
        "status": status,
        "files": files,
        "size": "Live aus aktuellen Eingaben",
        "rows": rows,
        "updatedAt": max(timestamps, default="Unbekannt"),
        "details": details or [],
        "targetModule": target_module,
    }


def build_live_lineage_graph() -> dict:
    all_raw = raw_csv_paths()
    grouped: dict[str, list[Path]] = {}
    for path in all_raw:
        grouped.setdefault(_raw_group(path), []).append(path)

    raw_specs = [
        ("raw_smard_gen", "SMARD-Erzeugung", "SMARD_Daten/Erzeugung", 0),
        ("raw_smard_load", "SMARD-Verbrauch", "SMARD_Daten/Verbrauch", 1),
        ("raw_hist_gen", "Historische Erzeugung", "Erzeugung 2016–2019", 2),
        ("raw_generation_costs", "Erzeugungsannahmen und Kosten", "Bestand, Ziele, Validierung und Kostenparameter", 3),
        ("raw_netzlast", "Netzlast-Eingaben", "Gemessene und modellierte Lastprofile", 4),
        ("raw_consumption_inputs", "Verbrauchsparameter", "Verbrauch, E-Mobilitaet und Waermepumpen", 5),
        ("raw_storage_costs", "Speicherkosten", "Batterie, Wasserstoff und weitere Speicher", 6),
        ("raw_other", "Weitere Eingabedateien", "Sonstige CSV-Dateien aus 01-raw", 7),
    ]
    nodes: list[dict] = []
    raw_node_map: dict[str, dict] = {}
    for node_id, title, description, row in raw_specs:
        files = grouped.get(node_id, [])
        if node_id == "raw_other" and not files:
            continue
        node = _make_file_node(
            node_id,
            title,
            "RAW",
            0,
            row,
            files,
            details=[description],
        )
        raw_node_map[node_id] = node
        nodes.append(node)

    smard_gen = grouped.get("raw_smard_gen", [])
    smard_load = grouped.get("raw_smard_load", [])
    hist_gen = grouped.get("raw_hist_gen", [])
    netzlast = grouped.get("raw_netzlast", [])
    gen_params = grouped.get("raw_generation_costs", [])
    consumption_inputs = grouped.get("raw_consumption_inputs", [])
    storage_inputs = grouped.get("raw_storage_costs", [])
    smard_sources = smard_gen + smard_load
    ms4_sources = smard_gen + hist_gen

    smard_rows = _parquet_row_count(SMARD_PARQUET_PATH)
    ms4_rows = _parquet_row_count(MS4_PARQUET_PATH)
    weather_years = _parquet_years(MS4_PARQUET_PATH)
    expected_weather_years = set(range(2016, 2026))
    current_weather_years = sorted(expected_weather_years.intersection(weather_years))
    missing_years = sorted(expected_weather_years - set(weather_years))
    additional_years = sorted(set(weather_years) - expected_weather_years)
    cache_status, cache_files, cache_issues, cache_size, cache_details = _raw_cache_state(all_raw)
    raw_cache_node = {
        "id": "ds_raw_parquet",
        "title": "Rohdaten-Cache (CSV → Parquet)",
        "subtitle": str(cache_files) + " Cache-Dateien · " + str(cache_issues) + " Pruefhinweise · " + cache_size,
        "category": "DATASET",
        "column": 1,
        "row": 0,
        "status": cache_status,
        "files": [_display_path(RAW_PARQUET_MANIFEST)] if RAW_PARQUET_MANIFEST.exists() else [],
        "size": cache_size,
        "rows": 0,
        "updatedAt": _format_timestamp(RAW_PARQUET_MANIFEST.stat().st_mtime) if RAW_PARQUET_MANIFEST.exists() else "Unbekannt",
        "details": cache_details,
        "targetModule": None,
    }
    nodes.append(raw_cache_node)

    smard_node = _make_dataset_node(
        "ds_smard_pq",
        "smard_15min.parquet",
        1,
        SMARD_PARQUET_PATH,
        smard_sources,
        rows=smard_rows,
        details=["SMARD-Erzeugung und Verbrauch; " + str(smard_rows) + " gemeinsame Intervalle."],
    )
    ms4_details = ["Wetterjahre vorhanden: " + ", ".join(map(str, weather_years)) if weather_years else "Keine Wetterjahre lesbar."]
    if missing_years:
        ms4_details.append("Fehlende Wetterjahre im erwarteten Zeitraum 2016–2025: " + ", ".join(map(str, missing_years)))
        if ms4_details and ms4_details[0].startswith("Wetterjahre"):
            ms4_details.insert(0, "Wetterjahresbestand unvollstaendig.")
    if additional_years:
        ms4_details.append("Weitere Archivjahre ausserhalb der Automatik: " + ", ".join(map(str, additional_years)))
    ms4_node = _make_dataset_node(
        "ds_ms4_pq",
        "ms4_15min.parquet",
        2,
        MS4_PARQUET_PATH,
        ms4_sources,
        rows=ms4_rows,
        details=ms4_details,
    )
    if ms4_node["status"] == "READY" and missing_years:
        ms4_node["status"] = "STALE"
    ms4_node["subtitle"] = str(len(current_weather_years)) + "/10 Wetterjahre 2016–2025 · " + f"{ms4_rows:,}".replace(",", ".") + " Zeilen"
    database_node = _database_node()
    nodes.extend([smard_node, ms4_node, database_node])

    module_nodes = [
        _module_node("mod_analyse", "Anteil EE (Ist-Analyse)", "Zeitreihen aus SMARD", 0, "analyse", ["SmardAnalysisView.tsx"], [smard_node]),
        _module_node("mod_scenario_studio", "Szenario-Studio", "Szenarioparameter · Kosten · Simulation", 1, "scenario-studio", ["ScenarioStudioView.tsx", "scenario_simulator.py", "generation_costs_service.py"], [raw_cache_node, smard_node, ms4_node]),
        _module_node("mod_erzeugung", "Erzeugung (MS4 Skalierung)", "Aktueller Wetterjahresbestand 2016–2025", 2, "erzeugung", ["generation_ms4.py", "ErzeugungView.tsx"], [raw_cache_node, ms4_node], rows=ms4_rows),
        _module_node("mod_netzlast", "Netzlastmodell", "Gemessene Last und Verbrauchsprofile", 3, "netzlast", ["NetzlastView.tsx", "CsvNetzlastView.tsx"], [raw_cache_node, smard_node], rows=_csv_row_count(netzlast[0]) if netzlast else 0),
        {
            "id": "mod_dashboard",
            "title": "Dashboard (Uebersicht)",
            "subtitle": "Modulstatus und Ladefortschritt",
            "category": "MODULE",
            "column": 2,
            "row": 4,
            "status": "READY",
            "files": ["AppShell.tsx"],
            "size": "Moduluebersicht",
            "rows": 0,
            "updatedAt": _format_timestamp(max((path.stat().st_mtime for path in all_raw), default=None)),
            "details": ["Moduluebersicht; keine eigenen Rohdaten."],
            "targetModule": "dashboard",
        },
        _module_node("mod_dunkelflaute", "Speicher, Flexibilisierung & Dunkelflaute", "RLDC · Batterie · DSM · Wasserstoff-Backup", 5, "dunkelflaute", ["DunkelflauteView.tsx", "dunkelflauteModel.ts"], [raw_cache_node, smard_node, ms4_node], rows=smard_rows),
    ]
    nodes.extend(module_nodes)

    export_files = sorted(
        path for path in EXPORTS_DIR.rglob("*")
        if path.is_file() and path.suffix.lower() in {".csv", ".png"}
    ) if EXPORTS_DIR.exists() else []
    output_node = _make_file_node(
        "out_exports",
        "CSV- und PNG-Exporte",
        "OUTPUT",
        3,
        2,
        export_files,
        details=["Exporte im Projektordner 05-exports; frei gewaehlte Speicherorte werden vom Desktop erfasst."],
    )
    nodes.append(output_node)

    edges = [
        {"from": "raw_smard_gen", "to": "ds_raw_parquet", "label": "CSV → Parquet"},
        {"from": "raw_smard_load", "to": "ds_raw_parquet", "label": "CSV → Parquet"},
        {"from": "raw_hist_gen", "to": "ds_raw_parquet", "label": "CSV → Parquet"},
        {"from": "raw_generation_costs", "to": "ds_raw_parquet", "label": "CSV → Parquet"},
        {"from": "raw_netzlast", "to": "ds_raw_parquet", "label": "CSV → Parquet"},
        {"from": "raw_consumption_inputs", "to": "ds_raw_parquet", "label": "CSV → Parquet"},
        {"from": "raw_storage_costs", "to": "ds_raw_parquet", "label": "CSV → Parquet"},
        {"from": "raw_other", "to": "ds_raw_parquet", "label": "CSV → Parquet"},
        {"from": "raw_smard_gen", "to": "ds_smard_pq", "label": "Erzeugungszeitreihe"},
        {"from": "raw_smard_load", "to": "ds_smard_pq", "label": "Verbrauchszeitreihe"},
        {"from": "raw_smard_gen", "to": "ds_ms4_pq", "label": "Wetterjahre 2020–2025"},
        {"from": "raw_hist_gen", "to": "ds_ms4_pq", "label": "Wetterjahre 2016–2019"},
        {"from": "ds_smard_pq", "to": "ds_duckdb", "label": "SQL-View"},
        {"from": "ds_smard_pq", "to": "mod_analyse", "label": "Ist-Zeitreihe"},
        {"from": "ds_raw_parquet", "to": "mod_scenario_studio", "label": "Kosten, Parameter, Profile und Netzlast"},
        {"from": "ds_smard_pq", "to": "mod_scenario_studio", "label": "Dispatchprofile"},
        {"from": "ds_ms4_pq", "to": "mod_scenario_studio", "label": "Wetterjahr-Erzeugung"},
        {"from": "ds_raw_parquet", "to": "mod_erzeugung", "label": "Kapazitaeten und Annahmen"},
        {"from": "ds_ms4_pq", "to": "mod_erzeugung", "label": "Verfuegbare Wetterjahre"},
        {"from": "ds_raw_parquet", "to": "mod_netzlast", "label": "Netzlast und Verbrauchsprofile"},
        {"from": "ds_smard_pq", "to": "mod_netzlast", "label": "Gemessene Referenz"},
        {"from": "ds_raw_parquet", "to": "mod_dunkelflaute", "label": "Erzeugung, Speicher, Verbrauch und Lastprofil"},
        {"from": "ds_smard_pq", "to": "mod_dunkelflaute", "label": "Normprofile"},
        {"from": "ds_ms4_pq", "to": "mod_dunkelflaute", "label": "Wetterjahr-Erzeugung"},
        {"from": "mod_analyse", "to": "mod_dashboard", "label": "Modulstatus"},
        {"from": "mod_scenario_studio", "to": "mod_dashboard", "label": "Modulstatus"},
        {"from": "mod_erzeugung", "to": "mod_dashboard", "label": "Modulstatus"},
        {"from": "mod_netzlast", "to": "mod_dashboard", "label": "Modulstatus"},
        {"from": "mod_dunkelflaute", "to": "mod_dashboard", "label": "Modulstatus"},
        {"from": "mod_erzeugung", "to": "out_exports", "label": "CSV/PNG Export"},
        {"from": "mod_netzlast", "to": "out_exports", "label": "CSV/PNG Export"},
        {"from": "mod_dunkelflaute", "to": "out_exports", "label": "CSV/PNG Export"},
    ]
    if "raw_other" not in raw_node_map:
        edges = [edge for edge in edges if edge["from"] != "raw_other"]

    return {"nodes": nodes, "edges": edges}

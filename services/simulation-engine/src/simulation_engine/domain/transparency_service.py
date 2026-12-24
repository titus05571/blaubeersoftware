import hashlib
import json
import platform
import uuid
from datetime import datetime, timezone
from pathlib import Path

from simulation_engine.config import DATA_DIR, RAW_DIR, PROCESSED_DIR, raw_csv_paths
from simulation_engine.database.db_manager import get_db

RAW_PARQUET_DIR = PROCESSED_DIR / "raw-parquet"
RAW_PARQUET_MANIFEST = RAW_PARQUET_DIR / "_manifest.json"


def _file_fingerprint(path: Path) -> dict:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return {
        "path": path.relative_to(DATA_DIR).as_posix(),
        "size_bytes": path.stat().st_size,
        "sha256": digest.hexdigest(),
    }


def build_run_provenance(params: dict) -> dict:
    year = str(params.get("target_year", ""))
    sources = []
    for path in raw_csv_paths():
        name = path.name.lower()
        if (
            "netzlast" in name
            or "installiert" in name
            or "leistung" in name
            or name.startswith("04_erzeugung_konstante_jahreserzeugung")
            or ("costs_" + year in name and "software_speicher" in name)
            or "erzeugung" in name
        ):
            sources.append(_file_fingerprint(path))
    sources.sort(key=lambda item: item["path"])
    return {
        "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "scenario_id": params.get("scenario_id"),
        "target_year": params.get("target_year"),
        "weather_year": params.get("weather_year"),
        "data_resolution": "15 Minuten",
        "engine": "Blaubeer Python Engine",
        "python_version": platform.python_version(),
        "source_files": sources,
        "assumptions": [
            "Netzlast wird auf den Szenariojahresverbrauch normiert.",
            "Wetterprofile stammen aus dem ausgewählten historischen Wetterjahr.",
            "Installierte Leistungen einschließlich sonstiger EE werden aus den SMARD-CSV-Daten gelesen.",
        ],
    }


def record_simulation(params: dict, result: dict, db_context=get_db) -> dict:
    run_id = str(uuid.uuid4())
    provenance = build_run_provenance(params)
    provenance["run_id"] = run_id
    with db_context() as con:
        con.execute(
            "INSERT INTO simulation_runs (run_id, scenario_id, params_json, result_json, provenance_json) VALUES (?, ?, ?, ?, ?)",
            [run_id, params["scenario_id"], json.dumps(params, ensure_ascii=False), json.dumps(result, ensure_ascii=False), json.dumps(provenance, ensure_ascii=False)],
        )
    return {"run_id": run_id, "provenance": provenance}


def record_scenario_version(params: dict, result: dict, run_id: str, db_context=get_db) -> None:
    with db_context() as con:
        con.execute(
            "INSERT INTO scenario_versions (version_id, scenario_id, created_at, run_id, params_json, result_json) VALUES (?, ?, CURRENT_TIMESTAMP, ?, ?, ?)",
            [str(uuid.uuid4()), params["scenario_id"], run_id, json.dumps(params, ensure_ascii=False), json.dumps(result, ensure_ascii=False)],
        )


def list_scenario_history(scenario_id: str) -> list[dict]:
    with get_db() as con:
        rows = con.execute(
            "SELECT version_id, created_at, params_json, result_json, run_id FROM scenario_versions WHERE scenario_id = ? ORDER BY created_at DESC",
            [scenario_id],
        ).fetchall()
    return [{"version_id": row[0], "created_at": str(row[1]), "params": json.loads(row[2]), "result": json.loads(row[3]), "run_id": row[4]} for row in rows]


def get_run_report(run_id: str) -> dict | None:
    with get_db() as con:
        row = con.execute(
            "SELECT run_id, scenario_id, created_at, params_json, result_json, provenance_json FROM simulation_runs WHERE run_id = ?",
            [run_id],
        ).fetchone()
    if row is None:
        return None
    return {"run_id": row[0], "scenario_id": row[1], "created_at": str(row[2]), "params": json.loads(row[3]), "result": json.loads(row[4]), "provenance": json.loads(row[5])}


def build_data_quality_report() -> dict:
    try:
        manifest = json.loads(RAW_PARQUET_MANIFEST.read_text(encoding="utf-8"))
        if not isinstance(manifest, dict):
            manifest = {}
    except (OSError, json.JSONDecodeError):
        manifest = {}

    checks = []
    files = raw_csv_paths()
    if not files:
        checks.append({"severity": "error", "code": "no_raw_data", "message": "Keine CSV-Quelldaten in 01-raw gefunden."})
    for path in files:
        rel = path.relative_to(RAW_DIR).as_posix()
        parquet = (RAW_PARQUET_DIR / Path(rel)).with_suffix(".parquet")
        try:
            stat = path.stat()
            expected = {"size": stat.st_size, "mtime_ns": stat.st_mtime_ns, "ctime_ns": stat.st_ctime_ns}
            if stat.st_size == 0:
                checks.append({"severity": "error", "code": "empty_source", "file": rel, "message": "Quelldatei ist leer."})
            elif manifest.get(rel) != expected or not parquet.is_file():
                checks.append({"severity": "warning", "code": "stale_cache", "file": rel, "message": "Parquet-Kopie fehlt oder passt nicht zum aktuellen CSV-Stand."})
        except OSError as exc:
            checks.append({"severity": "error", "code": "unreadable_source", "file": rel, "message": str(exc)})

    critical_patterns = ("netzlast", "installiert", "leistung", "konstante_jahreserzeugung", "software_speicher")
    present_names = [path.name.lower() for path in files]
    for pattern in critical_patterns:
        if not any(pattern in name for name in present_names):
            checks.append({"severity": "error", "code": "missing_required_input", "file": pattern, "message": "Erforderliche Eingabegruppe fehlt."})

    if not checks:
        checks.append({"severity": "ok", "code": "inputs_ready", "message": f"{len(files)} CSV-Quelldateien vorhanden; Cache-Prüfung ohne Befund."})
    errors = sum(1 for check in checks if check["severity"] == "error")
    warnings = sum(1 for check in checks if check["severity"] == "warning")
    return {"checked_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "files_checked": len(files), "errors": errors, "warnings": warnings, "ready": errors == 0, "checks": checks}

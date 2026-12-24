import argparse
from threading import Lock, Thread
from contextlib import asynccontextmanager
from pathlib import Path

import numpy as np
import polars as pl
import uvicorn
from fastapi import FastAPI, HTTPException, Query, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel
from simulation_engine.config import PROCESSED_DIR, RAW_DIR, SMARD_PARQUET_PATH
from simulation_engine.database.db_manager import get_db, init_database
from simulation_engine.domain.generation_ms4 import (
    _compute_year_frame,
    _load_constant_2025_annual_generation,
    evaluate_ms4_scenario,
    export_ms4_outputs_to_csv,
    get_complete_weather_years,
    get_ms4_year_binary,
    load_installed_capacities,
    load_study_scenarios,
)
from simulation_engine.domain.generation_costs_service import calculate_generation_economics
from simulation_engine.domain.lineage_service import build_live_lineage_graph
from simulation_engine.domain.transparency_service import build_data_quality_report, get_run_report, list_scenario_history
from simulation_engine.domain.scenario_simulator import (
    ScenarioInput,
    delete_scenario_by_id,
    ensure_default_scenarios,
    list_all_scenarios,
    save_and_run_scenario,
)
from simulation_engine.domain.storage_costs_service import (
    UpdateBatteryMixRequest,
    load_all_storage_cost_years,
    update_battery_csv_mix,
)
from simulation_engine.domain.verbrauch_service import router as verbrauch_router
from simulation_engine.ingestion.raw_parquet import ensure_raw_parquet_cache
from simulation_engine.ingestion.smard_pipeline import run_smard_ingestion

REQUIRED_PARQUET_COLS = {"start_ms", "end_ms", "nuclear_filled", "generation_total_mwh", "consumption_mwh"}
FALLBACK_INGESTION_MARKER = PROCESSED_DIR / "fallback-ingestion-v1"
_STARTUP_STATE_LOCK = Lock()
_STARTUP_STATE: dict[str, str] = {"status": "starting", "error": ""}

# Parameter-/Kostentabellen des Arbeitspakets Erzeugungskosten sind KEINE Zeitreihen
NON_TIMESERIES_PREFIXES = (
    "01_erzeugung_",
    "02_erzeugung_",
    "03_erzeugung_",
    "04_erzeugung_",
    "05_erzeugung_",
    "06_erzeugung_",
)


def _is_timeseries_source(path: Path) -> bool:
    name = path.name.lower()
    if name.startswith(NON_TIMESERIES_PREFIXES):
        return False
    return (
        "smard_erzeugung" in name
        or "smard_verbrauch" in name
        or ("erzeugung" in name and not any(part in name for part in ("studien", "installiert", "leistung")))
    )


def _parquet_is_up_to_date() -> bool:
    if not SMARD_PARQUET_PATH.exists():
        return False
    schema_cols = set(pl.read_parquet_schema(SMARD_PARQUET_PATH).keys())
    return REQUIRED_PARQUET_COLS.issubset(schema_cols)


def _http_422(exc: Exception) -> HTTPException:
    return HTTPException(status_code=422, detail=f"{type(exc).__name__}: {exc}")


class GenerationEconomicsRequest(BaseModel):
    target_year: int
    weather_year: int
    target_capacities_mw: dict[str, float]


def _initialize_engine() -> None:
    try:
        cache_sync = ensure_raw_parquet_cache()
        changed_sources = (*cache_sync.converted_sources, *cache_sync.removed_sources)
        has_current_ingestion = FALLBACK_INGESTION_MARKER.exists()
        should_ingest = (
            any(_is_timeseries_source(path) for path in changed_sources)
            or not _parquet_is_up_to_date()
            or not has_current_ingestion
        )
        if should_ingest:
            result = run_smard_ingestion(cache_sync)
            if result.get("status") == "ok":
                PROCESSED_DIR.mkdir(parents=True, exist_ok=True)
                FALLBACK_INGESTION_MARKER.write_text("1", encoding="utf-8")
            else:
                init_database()
        else:
            init_database()
        ensure_default_scenarios()
    except Exception as exc:
        with _STARTUP_STATE_LOCK:
            _STARTUP_STATE["status"] = "error"
            _STARTUP_STATE["error"] = f"{type(exc).__name__}: {exc}"
        return

    with _STARTUP_STATE_LOCK:
        _STARTUP_STATE["status"] = "ok"
        _STARTUP_STATE["error"] = ""


@asynccontextmanager
async def lifespan(_app: FastAPI):
    with _STARTUP_STATE_LOCK:
        _STARTUP_STATE["status"] = "starting"
        _STARTUP_STATE["error"] = ""
    startup_thread = Thread(target=_initialize_engine, name="blaubeer-engine-init", daemon=True)
    startup_thread.start()
    yield


app = FastAPI(title="Blaubeer Python Engine", lifespan=lifespan)


@app.middleware("http")
async def reject_requests_while_starting(request, call_next):
    if request.url.path != "/health":
        with _STARTUP_STATE_LOCK:
            state = _STARTUP_STATE["status"]
            error = _STARTUP_STATE["error"]
        if state != "ok":
            detail = error or "Die lokale Engine initialisiert noch."
            return JSONResponse(
                status_code=503,
                content={"detail": detail, "ready": False},
            )
    return await call_next(request)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(verbrauch_router)


@app.get("/health")
def health_check():
    with _STARTUP_STATE_LOCK:
        status = _STARTUP_STATE["status"]
        error = _STARTUP_STATE["error"]
    return {
        "status": status,
        "ready": status == "ok",
        "error": error or None,
        "smard_loaded": SMARD_PARQUET_PATH.exists(),
    }


@app.post("/ingest-smard")
def trigger_smard_ingest():
    return run_smard_ingestion()


@app.get("/ist-analyse/meta")
def get_ist_analyse_meta(nuclear_zero_rule: bool = Query(default=True)):
    if not SMARD_PARQUET_PATH.exists():
        return {"loaded": False}
    where_clause = "" if nuclear_zero_rule else "WHERE nuclear_filled = 0"
    with get_db() as con:
        count_row = con.execute(
            "SELECT COUNT(*), COALESCE(MAX(consumption_mwh), 0), COALESCE(SUM(nuclear_filled), 0) "
            "FROM timeseries_smard_15min " + where_clause
        ).fetchone()
        years_rows = con.execute(
            "SELECT DISTINCT year FROM timeseries_smard_15min " + where_clause + " ORDER BY year"
        ).fetchall()
    return {
        "loaded": True,
        "count": int(count_row[0]),
        "hasConsumption": bool(count_row[1] > 0),
        "filledNuclearRows": 0,
        "skippedRows": 0,
        "availableYears": [int(r[0]) for r in years_rows],
    }


@app.get("/ist-analyse/binary")
def get_ist_analyse_binary(nuclear_zero_rule: bool = Query(default=True)):
    where_clause = "" if nuclear_zero_rule else "WHERE nuclear_filled = 0"
    with get_db() as con:
        cols = con.execute(
            """
            SELECT start_ms, end_ms, biomass_mwh, hydro_mwh, other_ee_mwh,
                   wind_offshore_mwh, wind_onshore_mwh, pv_mwh,
                   all_renewable_mwh, generation_total_mwh, consumption_mwh, nuclear_filled
            FROM timeseries_smard_15min
            """
            + where_clause
            + " ORDER BY start_ms"
        ).fetchnumpy()

    float_keys = [
        "start_ms", "end_ms", "biomass_mwh", "hydro_mwh", "other_ee_mwh",
        "wind_offshore_mwh", "wind_onshore_mwh", "pv_mwh",
        "all_renewable_mwh", "generation_total_mwh", "consumption_mwh",
    ]
    chunks = [np.ascontiguousarray(cols[k], dtype="<f8").tobytes() for k in float_keys]
    chunks.append(np.ascontiguousarray(cols["nuclear_filled"], dtype=np.uint8).tobytes())
    return Response(content=b"".join(chunks), media_type="application/octet-stream")


@app.get("/ms4/scenarios")
def get_ms4_scenarios():
    try:
        return {"scenarios": load_study_scenarios()}
    except Exception as exc:
        return {"scenarios": [], "error": str(exc)}


@app.get("/ms4/evaluate")
def get_ms4_evaluation(
    scenario_id: str = Query(default="mittel_2030"),
    weather_year: int | None = Query(default=None),
):
    try:
        return evaluate_ms4_scenario(scenario_id, weather_year)
    except Exception as exc:
        return {"ready": False, "message": str(exc)}


@app.get("/ms4/binary")
def get_ms4_binary(
    scenario_id: str = Query(default="mittel_2030"),
    weather_year: int = Query(default=2016),
):
    try:
        payload = get_ms4_year_binary(scenario_id, weather_year)
    except Exception as exc:
        raise _http_422(exc) from exc
    return Response(content=payload, media_type="application/octet-stream")


@app.post("/ms4/export-csv")
def post_ms4_export(
    scenario_id: str = Query(default="mittel_2030"),
    weather_year: str = Query(default="all"),
):
    try:
        return Response(
            content=export_ms4_outputs_to_csv(scenario_id, weather_year),
            media_type="text/csv",
        )
    except Exception as exc:
        raise _http_422(exc) from exc


@app.post("/generation-costs/evaluate")
def post_generation_costs_evaluate(req: GenerationEconomicsRequest):
    try:
        capacities = load_installed_capacities()
        available_years = get_complete_weather_years(capacities)
        if req.weather_year not in available_years:
            raise ValueError(f"Wetterjahr {req.weather_year} ist nicht verfügbar.")
        cap_2025 = capacities.get(2025)
        if cap_2025 is None:
            raise ValueError("Installierte Leistungen für 2025 fehlen.")
        target_capacities = dict(req.target_capacities_mw)
        target_capacities.setdefault("other_ee", cap_2025["other_ee"])

        _, generation = _compute_year_frame(
            req.weather_year,
            target_capacities,
            capacities[req.weather_year],
            cap_2025,
            _load_constant_2025_annual_generation(),
        )
        annual_generation_mwh = {
            "pv": float(generation["pv_mwh"].sum()),
            "wind_onshore": float(generation["wind_onshore_mwh"].sum()),
            "wind_offshore": float(generation["wind_offshore_mwh"].sum()),
            "biomass": float(generation["biomass_mwh"].sum()),
            "hydro": float(generation["hydro_mwh"].sum()),
            "other_ee": float(generation["other_ee_mwh"].sum()),
        }
        return calculate_generation_economics(
            target_year=req.target_year,
            target_capacities_mw=target_capacities,
            annual_generation_mwh=annual_generation_mwh,
        )
    except Exception as exc:
        raise _http_422(exc) from exc


@app.get("/netzlast/raw")
def get_netzlast_raw_csv():
    source = RAW_DIR / "01_Netzlast.csv"
    if source.is_file():
        return FileResponse(source, media_type="text/csv; charset=utf-8")
    return Response(status_code=404, content="01_Netzlast.csv nicht in 01-raw gefunden")


@app.get("/netzlast/verbrauch/2045")
def get_netzlast_2045_csv():
    source = RAW_DIR / "Verbrauch" / "verbrauch_2045.csv"
    if source.is_file():
        return FileResponse(source, media_type="text/csv; charset=utf-8")
    return Response(status_code=404, content="Verbrauch/verbrauch_2045.csv nicht gefunden")


@app.get("/scenarios")
def get_scenarios():
    return {"scenarios": list_all_scenarios()}


@app.post("/scenarios/simulate")
def post_simulate_scenario(payload: ScenarioInput):
    try:
        if payload.require_clean_data:
            quality = build_data_quality_report()
            if not quality["ready"]:
                raise HTTPException(status_code=409, detail={"message": "Datenpruefung hat kritische Befunde.", "quality": quality})
        return save_and_run_scenario(payload)
    except HTTPException:
        raise
    except Exception as exc:
        raise _http_422(exc) from exc


@app.delete("/scenarios/{scenario_id}")
def remove_scenario(scenario_id: str):
    delete_scenario_by_id(scenario_id)
    return {"status": "deleted"}


@app.get("/storage-costs")
def get_storage_costs():
    try:
        return load_all_storage_cost_years()
    except Exception as exc:
        raise _http_422(exc) from exc


@app.post("/storage-costs/update-csv")
def post_update_storage_csv(req: UpdateBatteryMixRequest):
    return update_battery_csv_mix(req.year, req.utility_share_pct)


@app.get("/platform/lineage")
def get_platform_lineage():
    return build_live_lineage_graph()


@app.get("/platform/data-quality")
def get_platform_data_quality():
    return build_data_quality_report()


@app.get("/scenarios/{scenario_id}/history")
def get_scenario_history(scenario_id: str):
    return {"versions": list_scenario_history(scenario_id)}


@app.get("/simulation-runs/{run_id}/report")
def get_simulation_run_report(run_id: str):
    report = get_run_report(run_id)
    if report is None:
        raise HTTPException(status_code=404, detail="Simulationslauf nicht gefunden.")
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8000)
    args = parser.parse_args()
    uvicorn.run(app, host="127.0.0.1", port=args.port, log_level="warning")

from pathlib import Path
import polars as pl
from simulation_engine.config import PROCESSED_DIR, RAW_DIR, SMARD_PARQUET_PATH
from simulation_engine.database.db_manager import init_database
from simulation_engine.ingestion.raw_parquet import RawParquetCacheSync, ensure_raw_parquet_cache

MS4_PARQUET_PATH = PROCESSED_DIR / "ms4_15min.parquet"
NON_TIMESERIES_ERZEUGUNG_PREFIXES = (
    "01_erzeugung_",
    "02_erzeugung_",
    "03_erzeugung_",
    "04_erzeugung_",
    "05_erzeugung_",
    "06_erzeugung_",
)

RENEWABLE_PREFIXES = [
    ("Biomasse", "biomass_mwh"),
    ("Wasserkraft", "hydro_mwh"),
    ("Sonstige Erneuerbare", "other_ee_mwh"),
    ("Wind Offshore", "wind_offshore_mwh"),
    ("Wind Onshore", "wind_onshore_mwh"),
    ("Photovoltaik", "pv_mwh"),
]

CONVENTIONAL_PREFIXES = [
    ("Kernenergie", "nuclear_mwh"),
    ("Braunkohle", "lignite_mwh"),
    ("Steinkohle", "hard_coal_mwh"),
    ("Erdgas", "gas_mwh"),
    ("Pumpspeicher", "pumped_storage_mwh"),
    ("Sonstige Konventionelle", "other_conv_mwh"),
]


def _find_col(columns: list[str], prefix: str) -> str | None:
    for col in columns:
        if col.lstrip("\ufeff").strip().lower().startswith(prefix.lower()):
            return col
    return None


def _is_ms4_generation_timeseries(path: Path) -> bool:
    name = path.name.lower()
    return (
        "erzeugung" in name
        and not any(part in name for part in ("installiert", "leistung", "studien"))
        and not name.startswith(NON_TIMESERIES_ERZEUGUNG_PREFIXES)
    )


def _parse_german_col(col_name: str) -> pl.Expr:
    cleaned = pl.col(col_name).cast(pl.Utf8).str.strip_chars()
    return (
        pl.when(cleaned.is_in(["", "-", "–", "—"]))
        .then(None)
        .otherwise(
            cleaned.str.replace_all(r"\.", "")
            .str.replace_all(",", ".")
            .cast(pl.Float64, strict=False)
        )
    )


def _extract_time_exprs(raw_df: pl.DataFrame) -> tuple[pl.Expr, pl.Expr]:
    col_from = _find_col(raw_df.columns, "Datum von")
    col_to = _find_col(raw_df.columns, "Datum bis")
    col_date = _find_col(raw_df.columns, "Datum")
    col_start = _find_col(raw_df.columns, "Anfang")
    col_end = _find_col(raw_df.columns, "Ende")

    if col_from and col_to:
        s_str = pl.col(col_from).cast(pl.Utf8).str.strip_chars()
        e_str = pl.col(col_to).cast(pl.Utf8).str.strip_chars()
    elif col_date and col_start and col_end:
        s_str = pl.col(col_date).cast(pl.Utf8).str.strip_chars() + pl.lit(" ") + pl.col(col_start).cast(pl.Utf8).str.strip_chars()
        e_str = pl.col(col_date).cast(pl.Utf8).str.strip_chars() + pl.lit(" ") + pl.col(col_end).cast(pl.Utf8).str.strip_chars()
    else:
        s_str = pl.col(raw_df.columns[0]).cast(pl.Utf8).str.strip_chars()
        e_str = pl.col(raw_df.columns[1]).cast(pl.Utf8).str.strip_chars()

    start_ms = s_str.str.to_datetime("%d.%m.%Y %H:%M", time_unit="ms", strict=False).dt.epoch("ms").alias("start_ms")
    end_ms = e_str.str.to_datetime("%d.%m.%Y %H:%M", time_unit="ms", strict=False).dt.epoch("ms").alias("end_ms")
    return start_ms, end_ms


def _normalize_single_gen_parquet(parquet_path: Path) -> pl.DataFrame:
    raw = pl.read_parquet(parquet_path)
    start_expr, end_expr = _extract_time_exprs(raw)
    exprs: list[pl.Expr] = [start_expr, end_expr]

    for prefix, alias in RENEWABLE_PREFIXES + CONVENTIONAL_PREFIXES:
        src_col = _find_col(raw.columns, prefix)
        if src_col:
            exprs.append(_parse_german_col(src_col).alias(alias))
        else:
            exprs.append(pl.lit(0.0).alias(alias))

    df = raw.select(exprs).filter(pl.col("start_ms").is_not_null())
    return df.with_columns(
        pl.when(pl.col("end_ms").is_null() | (pl.col("end_ms") <= pl.col("start_ms")))
        .then(pl.col("start_ms") + 900_000)
        .otherwise(pl.col("end_ms"))
        .alias("end_ms"),
        pl.lit(0).cast(pl.UInt8).alias("nuclear_filled"),
        pl.col("nuclear_mwh").fill_null(0.0).alias("nuclear_mwh"),
        pl.col("other_ee_mwh").fill_null(0.0).alias("other_ee_mwh"),
        pl.col("other_conv_mwh").fill_null(0.0).alias("other_conv_mwh"),
    )


def _finalize_gen_frame(df: pl.DataFrame) -> pl.DataFrame:
    core_ee_cols = ["biomass_mwh", "hydro_mwh", "wind_offshore_mwh", "wind_onshore_mwh", "pv_mwh"]
    clean = df.drop_nulls(core_ee_cols).with_columns(
        [pl.col(alias).fill_null(0.0) for _, alias in CONVENTIONAL_PREFIXES]
    )
    return (
        clean.with_columns(
            (
                pl.col("biomass_mwh")
                + pl.col("hydro_mwh")
                + pl.col("other_ee_mwh")
                + pl.col("wind_offshore_mwh")
                + pl.col("wind_onshore_mwh")
                + pl.col("pv_mwh")
            ).alias("all_renewable_mwh"),
            (
                pl.col("nuclear_mwh")
                + pl.col("lignite_mwh")
                + pl.col("hard_coal_mwh")
                + pl.col("gas_mwh")
                + pl.col("pumped_storage_mwh")
                + pl.col("other_conv_mwh")
            ).alias("conv_total_mwh"),
        )
        .with_columns(
            (pl.col("all_renewable_mwh") + pl.col("conv_total_mwh")).alias("generation_total_mwh"),
            pl.from_epoch(pl.col("start_ms"), time_unit="ms").dt.year().alias("year"),
        )
        .unique(subset=["start_ms"], keep="first")
        .sort("start_ms")
    )


def run_smard_ingestion(cache_sync: RawParquetCacheSync | None = None) -> dict:
    if not RAW_DIR.exists():
        return {"status": "missing_files", "message": "Ordner workspace-data/01-raw/ fehlt."}

    cache_sync = cache_sync or ensure_raw_parquet_cache()
    all_parquets = sorted(cache_sync.csv_to_parquet.values())

    # 1. Dateien NUR fuer Ist-Analyse: nur smard_erzeugung + smard_verbrauch (ohne Realisierte_Erzeugung_2016..2019!)
    ist_gen_files = [f for f in all_parquets if "smard_erzeugung" in f.name.lower()]
    ist_load_files = [f for f in all_parquets if "smard_verbrauch" in f.name.lower()]

    # 2. Dateien fuer Modul Erzeugung (MS4): ALLE Erzeugungs-Dateien (2016-2025)
    ms4_gen_files = [f for f in all_parquets if _is_ms4_generation_timeseries(f)]

    if not ist_gen_files and not ms4_gen_files:
        return {"status": "missing_files", "message": "Keine Erzeugungs-CSV in 01-raw/ gefunden."}

    PROCESSED_DIR.mkdir(parents=True, exist_ok=True)

    # --- A) PARQUET 1 BAUEN: smard_15min.parquet (NUR smard_erzeugung + smard_verbrauch fuer Ist-Analyse) ---
    target_ist_gen = ist_gen_files if ist_gen_files else ms4_gen_files
    ist_df = _finalize_gen_frame(
        pl.concat([_normalize_single_gen_parquet(f) for f in target_ist_gen], how="vertical_relaxed")
    ).filter(pl.col("generation_total_mwh") > 0)

    has_consumption = False
    if ist_load_files:
        load_frames: list[pl.DataFrame] = []
        for lf in ist_load_files:
            raw_l = pl.read_parquet(lf)
            v_col = _find_col(raw_l.columns, "Gesamt") or _find_col(raw_l.columns, "Netzlast")
            if v_col:
                s_expr, _ = _extract_time_exprs(raw_l)
                load_frames.append(
                    raw_l.select([s_expr, _parse_german_col(v_col).alias("consumption_mwh")]).drop_nulls()
                )
        if load_frames:
            load_df = pl.concat(load_frames, how="vertical_relaxed").unique(subset=["start_ms"], keep="first")
            # Inner Join stellt sicher, dass nur gemeinsame Intervalle in der Ist-Analyse landen.
            ist_df = ist_df.join(load_df, on="start_ms", how="inner").filter(pl.col("consumption_mwh") > 0)
            has_consumption = True

    if not has_consumption:
        ist_df = ist_df.with_columns(pl.lit(0.0).alias("consumption_mwh"))

    ist_df.sort("start_ms").write_parquet(SMARD_PARQUET_PATH, compression="zstd")

    # --- B) PARQUET 2 BAUEN: ms4_15min.parquet (ALLE 10 Wetterjahre 2016-2025 fuer Modul Erzeugung) ---
    if ms4_gen_files:
        ms4_df = _finalize_gen_frame(
            pl.concat([_normalize_single_gen_parquet(f) for f in ms4_gen_files], how="vertical_relaxed")
        )
        ms4_df.write_parquet(MS4_PARQUET_PATH, compression="zstd")

    init_database()

    return {
        "status": "ok",
        "rows_written": len(ist_df),
        "has_consumption": has_consumption,
        "files_merged": [f.with_suffix(".csv").name for f in ms4_gen_files],
        "filled_nuclear_rows": 0,
        "skipped_rows": 0,
        "raw_csvs_converted": len(cache_sync.converted_sources),
        "raw_parquet_dir": str(PROCESSED_DIR / "raw-parquet"),
    }

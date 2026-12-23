import csv
import json
import time
from dataclasses import dataclass
from pathlib import Path
from threading import Lock
from uuid import uuid4

import polars as pl

from simulation_engine.config import PROCESSED_DIR, RAW_DIR

RAW_PARQUET_DIR = PROCESSED_DIR / "raw-parquet"
MANIFEST_PATH = RAW_PARQUET_DIR / "_manifest.json"
_CACHE_SYNC_LOCK = Lock()


def _temporary_sibling_path(path: Path) -> Path:
    return path.with_name(f"{path.stem}.{uuid4().hex}.tmp{path.suffix}")


def _replace_with_retry(source: Path, target: Path) -> None:
    for attempt in range(6):
        try:
            source.replace(target)
            return
        except PermissionError:
            if attempt == 5:
                raise
            time.sleep(0.025 * (2**attempt))


@dataclass(frozen=True)
class RawParquetCacheSync:
    csv_to_parquet: dict[Path, Path]
    converted_sources: tuple[Path, ...]
    removed_sources: tuple[Path, ...]


def _read_manifest(manifest_path: Path = MANIFEST_PATH) -> dict[str, dict[str, int]]:
    try:
        value = json.loads(manifest_path.read_text(encoding="utf-8"))
        if isinstance(value, dict):
            return value
    except (OSError, json.JSONDecodeError):
        pass
    return {}


def _detect_separator(csv_path: Path) -> str:
    with csv_path.open("r", encoding="utf-8-sig", errors="replace", newline="") as fh:
        sample = fh.read(64 * 1024)

    try:
        return csv.Sniffer().sniff(sample, delimiters=",;\t|").delimiter
    except csv.Error:
        first_line = next((line for line in sample.splitlines() if line.strip()), "")
        return max((",", ";", "\t", "|"), key=first_line.count)


def _source_metadata(csv_path: Path) -> dict[str, int]:
    stat = csv_path.stat()
    return {
        "size": stat.st_size,
        "mtime_ns": stat.st_mtime_ns,
        "ctime_ns": stat.st_ctime_ns,
    }


def ensure_raw_parquet_cache() -> RawParquetCacheSync:
    """Convert all raw CSVs to mirrored Parquet files and refresh changed inputs."""
    with _CACHE_SYNC_LOCK:
        return _ensure_raw_parquet_cache(RAW_DIR, RAW_PARQUET_DIR, MANIFEST_PATH)


def raw_parquet_path(csv_path: Path) -> Path:
    """Return the up-to-date cache file corresponding to one raw CSV input."""
    source = Path(csv_path)
    try:
        relative = source.relative_to(RAW_DIR)
        raw_dir = RAW_DIR
        cache_dir = RAW_PARQUET_DIR
    except ValueError:
        # Also support alternate workspace roots used by tests and embedded engines.
        raw_dir = next((parent for parent in source.parents if parent.name == RAW_DIR.name), None)
        if raw_dir is None:
            raise ValueError(f"{source} liegt nicht unter einem {RAW_DIR.name}-Verzeichnis.")
        relative = source.relative_to(raw_dir)
        cache_dir = raw_dir.parent / PROCESSED_DIR.name / "raw-parquet"
    manifest_path = cache_dir / "_manifest.json"
    key = relative.as_posix()
    parquet_path = (cache_dir / relative).with_suffix(".parquet")
    metadata = _source_metadata(source)

    if not parquet_path.is_file() or _read_manifest(manifest_path).get(key) != metadata:
        with _CACHE_SYNC_LOCK:
            _ensure_raw_parquet_cache(raw_dir, cache_dir, manifest_path)
    if not parquet_path.is_file():
        raise FileNotFoundError(f"Parquet-Cache fuer {source.name} konnte nicht erstellt werden.")
    return parquet_path


def _ensure_raw_parquet_cache(
    raw_dir: Path = RAW_DIR,
    cache_dir: Path = RAW_PARQUET_DIR,
    manifest_path: Path = MANIFEST_PATH,
) -> RawParquetCacheSync:
    if not raw_dir.exists():
        return RawParquetCacheSync({}, (), ())

    csv_paths = sorted(raw_dir.rglob("*.csv"))
    previous_manifest = _read_manifest(manifest_path)
    current_manifest: dict[str, dict[str, int]] = {}
    csv_to_parquet: dict[Path, Path] = {}
    converted_sources: list[Path] = []

    for csv_path in csv_paths:
        relative = csv_path.relative_to(raw_dir)
        parquet_path = (cache_dir / relative).with_suffix(".parquet")
        key = relative.as_posix()
        metadata = _source_metadata(csv_path)
        current_manifest[key] = metadata
        csv_to_parquet[csv_path] = parquet_path

        if parquet_path.exists() and previous_manifest.get(key) == metadata:
            continue

        parquet_path.parent.mkdir(parents=True, exist_ok=True)
        temporary_path = _temporary_sibling_path(parquet_path)
        raw = pl.read_csv(
            csv_path,
            separator=_detect_separator(csv_path),
            infer_schema_length=0,
            encoding="utf8-lossy",
            try_parse_dates=False,
            truncate_ragged_lines=True,
        )
        try:
            raw.write_parquet(temporary_path, compression="zstd")
            _replace_with_retry(temporary_path, parquet_path)
        finally:
            temporary_path.unlink(missing_ok=True)
        converted_sources.append(csv_path)

    removed_sources = tuple(
        raw_dir / Path(key)
        for key in previous_manifest
        if key not in current_manifest
    )

    expected_parquets = {path.resolve() for path in csv_to_parquet.values()}
    if cache_dir.exists():
        for cached_path in cache_dir.rglob("*.parquet"):
            if cached_path.resolve() not in expected_parquets:
                cached_path.unlink(missing_ok=True)

    if current_manifest != previous_manifest:
        cache_dir.mkdir(parents=True, exist_ok=True)
        temporary_manifest = _temporary_sibling_path(manifest_path)
        try:
            temporary_manifest.write_text(
                json.dumps(current_manifest, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
            _replace_with_retry(temporary_manifest, manifest_path)
        finally:
            temporary_manifest.unlink(missing_ok=True)

    return RawParquetCacheSync(
        csv_to_parquet=csv_to_parquet,
        converted_sources=tuple(converted_sources),
        removed_sources=removed_sources,
    )

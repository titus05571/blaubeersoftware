import os
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[4]
DATA_DIR = Path(os.environ.get("BLAUBEER_DATA_DIR", str(REPO_ROOT / "workspace-data")))

RAW_DIR = DATA_DIR / "01-raw"
PROCESSED_DIR = DATA_DIR / "02-processed"
DB_PATH = DATA_DIR / "blaubeer.duckdb"
SMARD_PARQUET_PATH = PROCESSED_DIR / "smard_15min.parquet"


def raw_csv_paths() -> list[Path]:
    """Return CSV inputs below the configured raw-data directory."""
    if not RAW_DIR.is_dir():
        return []
    return sorted(RAW_DIR.rglob("*.csv"))

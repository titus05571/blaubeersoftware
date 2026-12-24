from contextlib import contextmanager
import time
import duckdb
from simulation_engine.config import DATA_DIR, DB_PATH, SMARD_PARQUET_PATH


_DB_CONNECT_RETRIES = 8


def _connect_with_retry():
    for attempt in range(_DB_CONNECT_RETRIES):
        try:
            return duckdb.connect(str(DB_PATH))
        except Exception as exc:
            message = str(exc).lower()
            is_file_lock = (
                type(exc).__name__ == "IOException"
                and ("cannot open file" in message or "lock" in message or "used by another process" in message)
            )
            if not is_file_lock or attempt == _DB_CONNECT_RETRIES - 1:
                raise
            time.sleep(min(0.15 * (2**attempt), 1.0))


@contextmanager
def get_db():
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    con = _connect_with_retry()
    try:
        yield con
    finally:
        con.close()


def init_database() -> None:
    with get_db() as con:
        con.execute("""
            CREATE TABLE IF NOT EXISTS scenarios (
                scenario_id VARCHAR PRIMARY KEY,
                name VARCHAR,
                target_year INTEGER,
                is_preset BOOLEAN,
                params_json VARCHAR,
                result_json VARCHAR,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """)

        con.execute("""
            CREATE TABLE IF NOT EXISTS scenario_versions (
                version_id VARCHAR PRIMARY KEY,
                scenario_id VARCHAR NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                params_json VARCHAR NOT NULL,
                result_json VARCHAR NOT NULL,
                run_id VARCHAR NOT NULL
            )
        """)
        con.execute("""
            CREATE TABLE IF NOT EXISTS simulation_runs (
                run_id VARCHAR PRIMARY KEY,
                scenario_id VARCHAR NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                params_json VARCHAR NOT NULL,
                result_json VARCHAR NOT NULL,
                provenance_json VARCHAR NOT NULL
            )
        """)

        if SMARD_PARQUET_PATH.exists():
            parquet_sql_path = SMARD_PARQUET_PATH.as_posix()
            con.execute(
                "CREATE OR REPLACE VIEW timeseries_smard_15min AS "
                "SELECT * FROM read_parquet('" + parquet_sql_path + "')"
            )

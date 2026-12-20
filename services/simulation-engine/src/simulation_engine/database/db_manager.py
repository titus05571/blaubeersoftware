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
            CREATE TABLE IF NOT EXISTS lineage_nodes (
                node_id VARCHAR PRIMARY KEY,
                label VARCHAR,
                node_type VARCHAR,
                row_count BIGINT,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """)
        con.execute("""
            CREATE TABLE IF NOT EXISTS lineage_edges (
                source_id VARCHAR,
                target_id VARCHAR,
                operation VARCHAR,
                PRIMARY KEY (source_id, target_id)
            )
        """)
        con.execute("""
            CREATE TABLE IF NOT EXISTS data_health_logs (
                dataset_id VARCHAR PRIMARY KEY,
                status VARCHAR,
                total_rows BIGINT,
                dash_values_cleaned BIGINT,
                gap_rows_dropped BIGINT,
                checked_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """)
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

        if SMARD_PARQUET_PATH.exists():
            parquet_sql_path = SMARD_PARQUET_PATH.as_posix()
            con.execute(
                "CREATE OR REPLACE VIEW timeseries_smard_15min AS "
                "SELECT * FROM read_parquet('" + parquet_sql_path + "')"
            )

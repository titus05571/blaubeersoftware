import json
import tempfile
import unittest
from contextlib import nullcontext
from pathlib import Path
from unittest.mock import patch

from simulation_engine.domain import scenario_simulator
from simulation_engine.domain.scenario_simulator import ScenarioInput, StudioSimulationMetrics, save_and_run_scenario


class _FakeConnection:
    def __init__(self) -> None:
        self.saved_params: dict | None = None

    def execute(self, _query: str, params=None):
        if params and len(params) >= 5 and isinstance(params[4], str):
            self.saved_params = json.loads(params[4])
        return self


class ScenarioStudioMetricsTests(unittest.TestCase):
    def test_save_uses_exact_studio_metrics_without_persisting_them_as_parameters(self) -> None:
        connection = _FakeConnection()
        params = ScenarioInput(
            scenario_id="metric-save",
            name="Metric save",
            target_year=2045,
            studio_metrics=StudioSimulationMetrics(
                total_demand_twh=868.9,
                usable_ee_share_pct=98.1,
                curtailment_twh=35.7,
                unserved_gwh=100,
                lol_hours=2,
                system_total_cost_bn=39.1,
                cost_eur_per_mwh=45,
            ),
        )
        simulated = {
            "total_demand_twh": 860.0,
            "ee_share_pct": 100.0,
            "curtailment_twh": 50.0,
            "unserved_gwh": 200,
            "lol_hours": 10,
            "system_total_cost_bn": 40.0,
            "cost_eur_per_mwh": 46.0,
            "generation_split_twh": {"pv": 400.0},
        }

        with tempfile.TemporaryDirectory() as temp_dir:
            with (
                patch.object(scenario_simulator, "SCENARIOS_DIR", Path(temp_dir)),
                patch.object(scenario_simulator, "get_db", return_value=nullcontext(connection)),
                patch.object(scenario_simulator, "simulate_scenario_15min", return_value=simulated),
            ):
                record = save_and_run_scenario(params)
            saved_file = json.loads((Path(temp_dir) / "metric-save.json").read_text(encoding="utf-8"))

        self.assertEqual(record["result"]["ee_share_pct"], 98.1)
        self.assertEqual(record["result"]["curtailment_twh"], 35.7)
        self.assertEqual(record["result"]["cost_eur_per_mwh"], 45.0)
        self.assertNotIn("studio_metrics", record["params"])
        self.assertNotIn("studio_metrics", connection.saved_params)
        self.assertNotIn("triangle_scores", record["result"])
        self.assertEqual(saved_file["result"]["ee_share_pct"], 98.1)


if __name__ == "__main__":
    unittest.main()

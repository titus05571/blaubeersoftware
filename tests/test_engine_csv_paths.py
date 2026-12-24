import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from simulation_engine.ingestion import raw_parquet
from simulation_engine.config import raw_csv_paths
from simulation_engine.domain import generation_costs_service, generation_ms4, lineage_service
from simulation_engine.domain.generation_costs_service import calculate_generation_economics
from simulation_engine.domain.lineage_service import build_live_lineage_graph
from simulation_engine.ingestion.smard_pipeline import _is_ms4_generation_timeseries
from simulation_engine.main import GenerationEconomicsRequest, post_generation_costs_evaluate, post_ms4_export
from simulation_engine.domain.scenario_simulator import ScenarioInput, simulate_scenario_15min


class EngineCsvPathTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.raw_dir = Path(self.temp_dir.name) / "01-raw"
        self.raw_dir.mkdir()

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    def test_raw_csv_paths_recurses_into_data_folders(self) -> None:
        nested_csv = self.raw_dir / "Erzeugung" / "03_Erzeugung_Zielleistung.csv"
        nested_csv.parent.mkdir()
        nested_csv.write_text("Zieljahr;Szenario;Technologie;Zielleistung_MW\n", encoding="utf-8")

        with patch("simulation_engine.config.RAW_DIR", self.raw_dir):
            self.assertEqual(raw_csv_paths(), [nested_csv])

    def test_study_targets_load_from_current_nested_csv(self) -> None:
        source = self.raw_dir / "Erzeugung" / "03_Erzeugung_Zielleistung.csv"
        source.parent.mkdir()
        technology_values = {
            "pv": ("Photovoltaik", 215000),
            "wind_onshore": ("Wind Onshore", 98000),
            "wind_offshore": ("Wind Offshore", 28000),
            "biomass": ("Biomasse", 8766),
            "hydro": ("Wasserkraft", 5350),
            "other_ee": ("Sonstige EE", 446),
        }
        rows = ["Zieljahr;Szenario;Technologie;Zielleistung_MW"]
        for _scenario_id, _label, year, variant, _legacy_column in generation_ms4.SCENARIO_META:
            rows.extend(f"{year};{variant};{label};{value}" for label, value in technology_values.values())
        source.write_text("\n".join(rows) + "\n", encoding="utf-8")

        with (
            patch("simulation_engine.config.RAW_DIR", self.raw_dir),
            patch("simulation_engine.domain.generation_ms4.RAW_DIR", self.raw_dir),
        ):
            scenarios = generation_ms4.load_study_scenarios()

        max_2030 = next(s for s in scenarios if s["scenario_id"] == "max_2030")
        self.assertEqual(max_2030["p_inst_neu_mw"]["pv"], 215000)
        self.assertEqual(max_2030["p_inst_neu_mw"]["wind_onshore"], 98000)
        self.assertEqual(max_2030["p_inst_neu_mw"]["other_ee"], 446)

    def test_installed_capacities_read_nested_smard_csv_and_skip_cost_baseline_table(self) -> None:
        smard_folder = self.raw_dir / "SMARD_Daten"
        smard_folder.mkdir()
        (smard_folder / "smard_installierte_leistung.csv").write_text(
            "Datum von;Datum bis;Biomasse [MW];Wasserkraft [MW];Wind Offshore [MW];Wind Onshore [MW];Photovoltaik [MW];Sonstige Erneuerbare [MW]\n"
            "01.01.2025;01.01.2026;8.700,00;5.350,00;9.215,00;63.192,00;86.408,00;446,00\n",
            encoding="utf-8",
        )
        generation_folder = self.raw_dir / "Erzeugung"
        generation_folder.mkdir()
        (generation_folder / "02_Erzeugung_Bestandsleistung.csv").write_text(
            "Technologie;Bestandsleistung_MW;Basisjahr\nPhotovoltaik;103260;2026\n",
            encoding="utf-8",
        )

        with (
            patch("simulation_engine.config.RAW_DIR", self.raw_dir),
            patch("simulation_engine.domain.generation_ms4.RAW_DIR", self.raw_dir),
        ):
            capacities = generation_ms4.load_installed_capacities()

        self.assertEqual(capacities[2025]["pv"], 86408.0)
        self.assertEqual(capacities[2025]["wind_onshore"], 63192.0)
        self.assertEqual(capacities[2025]["other_ee"], 446.0)
        self.assertEqual(sorted(capacities), [2025])

    def test_installed_capacities_require_other_renewables_csv_column(self) -> None:
        smard_folder = self.raw_dir / "SMARD_Daten"
        smard_folder.mkdir()
        (smard_folder / "smard_installierte_leistung.csv").write_text(
            "Datum von;Datum bis;Biomasse [MW];Wasserkraft [MW];Wind Offshore [MW];Wind Onshore [MW];Photovoltaik [MW]\n"
            "01.01.2025;01.01.2026;8.700,00;5.350,00;9.215,00;63.192,00;86.408,00\n",
            encoding="utf-8",
        )

        with (
            patch("simulation_engine.config.RAW_DIR", self.raw_dir),
            patch("simulation_engine.domain.generation_ms4.RAW_DIR", self.raw_dir),
        ):
            with self.assertRaisesRegex(KeyError, "Sonstige Erneuerbare"):
                generation_ms4.load_installed_capacities()

    def test_generation_cost_csvs_load_from_nested_folder_and_parse_current_columns(self) -> None:
        folder = self.raw_dir / "Erzeugung"
        folder.mkdir()
        (folder / "01_Erzeugung_Kostenparameter.csv").write_text(
            "Technologie;CAPEX_EUR_pro_kW;Fixe_OPEX_EUR_pro_kW_a;Variable_OPEX_EUR_pro_MWh;Nutzungsdauer_a;WACC_real;Gueltig_ab_Zieljahr;Gueltig_bis_Zieljahr\n"
            "Photovoltaik;1000;10;0;20;0.05;2030;2045\n"
            "Biomasse;2000;20;4;25;0.04;2030;2045\n",
            encoding="utf-8",
        )
        (folder / "02_Erzeugung_Bestandsleistung.csv").write_text(
            "Technologie;Bestandsleistung_MW;Basisjahr\nPhotovoltaik;10000;2026\nBiomasse;8000;2025\n",
            encoding="utf-8",
        )
        (folder / "05_Erzeugung_Brennstoffparameter.csv").write_text(
            "Technologie;Elektrischer_Wirkungsgrad;Brennstoffpreis_EUR_pro_MWh_th\nBiomasse;0.4;50\n",
            encoding="utf-8",
        )

        with (
            patch("simulation_engine.config.RAW_DIR", self.raw_dir),
            patch("simulation_engine.domain.generation_costs_service.RAW_DIR", self.raw_dir),
        ):
            base = generation_costs_service.load_generation_base_capacities_mw()
            result = calculate_generation_economics(
                2030,
                {"pv": 20000, "biomass": 10000},
                {"pv": 1_000_000, "biomass": 1_000_000},
            )

        self.assertEqual(base, {"pv": 10000.0, "biomass": 8000.0})
        self.assertEqual(result["by_technology"]["pv"]["added_mw"], 10000.0)
        self.assertEqual(result["by_technology"]["biomass"]["added_mw"], 2000.0)
        self.assertEqual(result["generation_fuel_bn"], 0.12)

    def test_annual_generation_csv_uses_nested_current_input(self) -> None:
        source = self.raw_dir / "Erzeugung" / "04_Erzeugung_Konstante_Jahreserzeugung.csv"
        source.parent.mkdir()
        source.write_text(
            "Technologie;Referenzjahr;Jahreserzeugung_MWh;Gueltig_ab_Zieljahr;Gueltig_bis_Zieljahr\n"
            "Biomasse;2025;35874137.3;2030;2045\n"
            "Wasserkraft;2025;14182885.5;2030;2045\n"
            "Sonstige EE;2025;953118.69;2030;2045\n",
            encoding="utf-8",
        )

        with patch("simulation_engine.config.RAW_DIR", self.raw_dir):
            values = generation_ms4._load_constant_2025_annual_generation()

        self.assertEqual(values, {"biomass": 35874137.3, "hydro": 14182885.5, "other_ee": 953118.69})

    def test_ms4_ingestion_skips_generation_parameter_csvs(self) -> None:
        self.assertFalse(_is_ms4_generation_timeseries(Path("01_Erzeugung_Kostenparameter.parquet")))
        self.assertFalse(_is_ms4_generation_timeseries(Path("03_Erzeugung_Zielleistung.parquet")))
        self.assertTrue(_is_ms4_generation_timeseries(Path("smard_erzeugung.parquet")))
        self.assertTrue(_is_ms4_generation_timeseries(Path("realisierte_erzeugung_2016.parquet")))

    def test_raw_parquet_sync_removes_orphaned_cache_files(self) -> None:
        source = self.raw_dir / "Erzeugung" / "new_input.csv"
        source.parent.mkdir()
        source.write_text("Technologie;Wert\nPV;1\n", encoding="utf-8")
        cache_dir = Path(self.temp_dir.name) / "02-processed" / "raw-parquet"
        orphan = cache_dir / "Erzeugung" / "deleted_input.parquet"
        orphan.parent.mkdir(parents=True)
        orphan.write_bytes(b"orphan")

        with (
            patch("simulation_engine.ingestion.raw_parquet.RAW_DIR", self.raw_dir),
            patch("simulation_engine.ingestion.raw_parquet.RAW_PARQUET_DIR", cache_dir),
            patch("simulation_engine.ingestion.raw_parquet.MANIFEST_PATH", cache_dir / "_manifest.json"),
        ):
            raw_parquet.ensure_raw_parquet_cache()

        self.assertFalse(orphan.exists())
        self.assertTrue((cache_dir / "Erzeugung" / "new_input.parquet").exists())

    def test_lineage_inventory_includes_nested_inputs_and_csv_png_exports(self) -> None:
        data_dir = Path(self.temp_dir.name) / "workspace-data"
        raw_dir = data_dir / "01-raw"
        processed_dir = data_dir / "02-processed"
        exports_dir = data_dir / "05-exports"
        inputs = {
            "Erzeugung/01_Erzeugung_Kostenparameter.csv",
            "Erzeugung/02_Erzeugung_Bestandsleistung.csv",
            "Erzeugung/03_Erzeugung_Zielleistung.csv",
            "Erzeugung/04_Erzeugung_Konstante_Jahreserzeugung.csv",
            "Erzeugung/05_Erzeugung_Brennstoffparameter.csv",
            "Erzeugung/06_Erzeugung_Validierung_Sollwerte.csv",
            "Speicher/costs_2030_software_speicher.csv",
            "Verbrauch/wp_parameter.csv",
            "01_Netzlast.csv",
        }
        for relative in inputs:
            path = raw_dir / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("Technologie;Wert\nPV;1\n", encoding="utf-8")
        exports_dir.mkdir(parents=True)
        (exports_dir / "Netzlast.csv").write_text("Zeit;Wert\n01.01.2025;1\n", encoding="utf-8")
        (exports_dir / "Dunkelflaute.png").write_bytes(b"\x89PNG\r\n\x1a\n")

        with (
            patch.object(lineage_service, "DATA_DIR", data_dir),
            patch.object(lineage_service, "RAW_DIR", raw_dir),
            patch.object(lineage_service, "PROCESSED_DIR", processed_dir),
            patch.object(lineage_service, "SMARD_PARQUET_PATH", processed_dir / "smard_15min.parquet"),
            patch.object(lineage_service, "MS4_PARQUET_PATH", processed_dir / "ms4_15min.parquet"),
            patch.object(lineage_service, "DB_PATH", data_dir / "blaubeer.duckdb"),
            patch.object(lineage_service, "RAW_PARQUET_DIR", processed_dir / "raw-parquet"),
            patch.object(lineage_service, "RAW_PARQUET_MANIFEST", processed_dir / "raw-parquet" / "_manifest.json"),
            patch.object(lineage_service, "EXPORTS_DIR", exports_dir),
            patch.object(lineage_service, "raw_csv_paths", side_effect=lambda: sorted(raw_dir.rglob("*.csv"))),
        ):
            graph = lineage_service.build_live_lineage_graph()

        raw_nodes = [node for node in graph["nodes"] if node["category"] == "RAW"]
        all_displayed_inputs = {file for node in raw_nodes for file in node["files"]}
        self.assertEqual(len(all_displayed_inputs), len(inputs))
        self.assertEqual(len(all_displayed_inputs), 9)
        export_node = next(node for node in graph["nodes"] if node["id"] == "out_exports")
        self.assertEqual({Path(file).name for file in export_node["files"]}, {"Netzlast.csv", "Dunkelflaute.png"})
        generation_inputs = next(node for node in raw_nodes if node["id"] == "raw_generation_costs")
        self.assertEqual(len(generation_inputs["files"]), 6)

    def test_lineage_marks_processed_data_stale_when_a_source_is_newer(self) -> None:
        source = self.raw_dir / "smard_erzeugung.csv"
        source.write_text("Datum;Erzeugung\n01.01.2025;1\n", encoding="utf-8")
        processed = Path(self.temp_dir.name) / "smard_15min.parquet"
        processed.write_bytes(b"cached")
        os.utime(processed, (1, 1))

        self.assertEqual(lineage_service._path_status(processed, [source]), "STALE")

    def test_ms4_export_endpoint_returns_csv_content_for_save_dialog(self) -> None:
        with patch("simulation_engine.main.export_ms4_outputs_to_csv", return_value="Zeitstempel;Leistung\n01.01.2016;1"):
            response = post_ms4_export(scenario_id="mittel_2030", weather_year="2016")

        self.assertEqual(response.media_type, "text/csv")
        self.assertEqual(response.body.decode("utf-8"), "Zeitstempel;Leistung\n01.01.2016;1")


class WeatherYearIntegrationTests(unittest.TestCase):
    def test_lineage_graph_has_module_targets_for_popup_contexts(self) -> None:
        graph = build_live_lineage_graph()
        module_targets = {node.get("targetModule") for node in graph["nodes"] if node["category"] == "MODULE"}

        self.assertTrue(
            {"dashboard", "analyse", "scenario-studio", "erzeugung", "netzlast", "dunkelflaute"}.issubset(module_targets)
        )
        self.assertNotIn("scenario-ranking", module_targets)
        self.assertIn(
            {"from": "ds_raw_parquet", "to": "mod_scenario_studio", "label": "Kosten, Parameter, Profile und Netzlast"},
            graph["edges"],
        )

    def test_ms4_automation_reports_all_ten_weather_years(self) -> None:
        result = generation_ms4.evaluate_ms4_scenario("mittel_2030")

        self.assertTrue(result["ready"])
        self.assertEqual(result["available_weather_years"], list(range(2016, 2026)))

    def test_ms4_csv_export_returns_the_selected_weather_year_data(self) -> None:
        contents = generation_ms4.export_ms4_outputs_to_csv("mittel_2030", 2016)
        header = contents.splitlines()[0]

        self.assertIn("Datum von", header)
        self.assertIn("Photovoltaik [MWh]", header)
        self.assertIn("Gesamt_EE [MWh]", header)
        self.assertGreater(len(contents.splitlines()), 30000)

    def test_scenario_simulation_includes_generation_costs_in_system_total(self) -> None:
        result = simulate_scenario_15min(
            ScenarioInput(scenario_id="cost-smoke-2016", name="Kostenprüfung", target_year=2030, weather_year=2016)
        )

        self.assertGreater(result["generation_economics"]["generation_total_cost_bn"], 0)
        self.assertAlmostEqual(
            result["system_total_cost_bn"],
            result["storage_total_cost_bn"] + result["generation_economics"]["generation_total_cost_bn"],
            places=2,
        )

    def test_scenario_generation_costs_follow_biomass_and_hydro_capacity_inputs(self) -> None:
        result = simulate_scenario_15min(
            ScenarioInput(
                scenario_id="cost-capacity-2016",
                name="Cost capacity check",
                target_year=2030,
                weather_year=2016,
                biomass_gw=12.3,
                hydro_gw=6.2,
            )
        )

        by_technology = result["generation_economics"]["by_technology"]
        self.assertEqual(by_technology["biomass"]["target_mw"], 12300.0)
        self.assertEqual(by_technology["hydro"]["target_mw"], 6200.0)

    def test_live_generation_cost_endpoint_evaluates_selected_weather_year(self) -> None:
        result = post_generation_costs_evaluate(
            GenerationEconomicsRequest(
                target_year=2030,
                weather_year=2016,
                target_capacities_mw={
                    "pv": 215000,
                    "wind_onshore": 98000,
                    "wind_offshore": 28000,
                    "biomass": 8766,
                    "hydro": 5350,
                },
            )
        )

        self.assertGreater(result["generation_total_cost_bn"], 0)
        self.assertGreater(result["by_technology"]["biomass"]["fuel_bn_a"], 0)


if __name__ == "__main__":
    unittest.main()

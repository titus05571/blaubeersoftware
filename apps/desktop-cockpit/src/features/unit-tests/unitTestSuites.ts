import { calculatePreloadProgress } from "../../components/layout/panel-lifecycle.mjs";
import type { ModuleId } from "../../components/layout/Sidebar";
import {
  aggregateSeries,
  buildChartModel,
  RENEWABLE_CARRIERS,
  type DbBinaryData,
} from "../baseline-analysis/smardDataModel";
import {
  computeBatteryMix,
  computeDerivedDemandMetrics,
  computeStaticStorageCosts,
  evaluateBatteryCRate,
  type YearCostRecord,
} from "../dunkelflaute/dunkelflauteModel";
import { evaluateScenario, type ParsedNetzlastData } from "../netzlast/netzlastModel";

export type CalculatorField = {
  key: string;
  label: string;
  initialValue: string;
  kind?: "number" | "text";
  unit?: string;
};

export type CalculationResult = {
  rows: Array<{ label: string; value: string }>;
  formula?: string;
  primary?: { label: string; value: number; unit: string };
};

export type ModuleCalculator = {
  id: string;
  title: string;
  description: string;
  note?: string;
  source: string;
  rounding: string;
  resultLabel: string;
  resultUnit: string;
  fields: CalculatorField[];
  calculate: (values: Record<string, string>, engineUrl: string) => Promise<CalculationResult> | CalculationResult;
};

const numberValue = (values: Record<string, string>, key: string): number => {
  const raw = values[key]?.trim();
  if (!raw) throw new Error(`„${key}“ darf nicht leer sein.`);
  const parsed = Number(raw.replace(",", "."));
  if (!Number.isFinite(parsed)) throw new Error(`„${key}“ muss eine gültige Zahl sein.`);
  return parsed;
};

const fmt = (value: number, digits = 2): string =>
  value.toLocaleString("de-DE", { maximumFractionDigits: digits });

function makeAnalysisBinary(values: Record<string, string>): DbBinaryData {
  const carrierValues = RENEWABLE_CARRIERS.map((carrier) => numberValue(values, carrier.id));
  const total = numberValue(values, "totalGenerationMwh");
  return {
    count: 1,
    hasConsumption: false,
    starts: Float64Array.from([0]),
    ends: Float64Array.from([900_000]),
    renewableCarriers: carrierValues.map((value) => Float64Array.from([value])),
    allRenewable: Float64Array.from([carrierValues.reduce((sum, value) => sum + value, 0)]),
    generationTotals: Float64Array.from([total]),
    consumptionTotals: Float64Array.from([0]),
    nuclearFilled: Uint8Array.from([0]),
    skippedRows: 0,
    filledNuclearRows: 0,
    availableYears: [],
  };
}

function testCostRecord(): YearCostRecord {
  return {
    year: 2030,
    csvFile: "Unit-Test-Kostenannahmen",
    defaultUtilitySharePct: 60,
    technologies: {
      "utility battery": { investment_power: 700, investment_energy: 300, efficiency: 0.9, FOM: 1.2, VOM: 1, lifetime_power: 15, lifetime_energy: 15 },
      "home battery": { investment_power: 900, investment_energy: 400, efficiency: 0.92, FOM: 1.5, VOM: 1.5, lifetime_power: 15, lifetime_energy: 15 },
      electrolysis: { investment: 800, FOM: 2, VOM: 2, efficiency: 0.7, lifetime: 20 },
      "hydrogen storage underground": { investment: 0.5, FOM: 1, VOM: 1, lifetime: 40 },
      "hydrogen storage compressor": { investment: 110, FOM: 4, "compression-electricity-input": 0.05, lifetime: 15 },
      hydrogen_reconversion_CCGT: { investment: 1_000, FOM: 3, VOM: 2, efficiency: 0.55, lifetime: 30 },
      OCGT: { investment: 581, FOM: 1.8, VOM: 6, efficiency: 0.41, lifetime: 25 },
      PHS: { investment: 1_200, FOM: 1, VOM: 1, efficiency: 0.8, lifetime: 50 },
    },
  };
}

async function postJson(engineUrl: string, route: string, body: unknown): Promise<Record<string, unknown>> {
  if (!engineUrl) throw new Error("Die lokale Engine ist noch nicht verbunden.");
  const response = await fetch(engineUrl + route, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) {
    const detail = typeof data.detail === "string" ? data.detail : `HTTP ${response.status}`;
    throw new Error(detail);
  }
  return data;
}

const moduleCalculators: Record<ModuleId, ModuleCalculator[]> = {
  dashboard: [
    {
      id: "preload-progress",
      title: "Modul-Ladefortschritt",
      description: "Prüft die Prozentrechnung, die das Dashboard für den Ladefortschritt verwendet.",
      source: "Manuelle Testwerte; Berechnungsfunktion aus panel-lifecycle.mjs",
      rounding: "Anzeige mit maximal 2 Dezimalstellen; Vergleich mit ungerundetem Prozentwert.",
      resultLabel: "Fortschritt",
      resultUnit: "%",
      fields: [
        { key: "ready", label: "Bereite Module", initialValue: "4", unit: "Module" },
        { key: "total", label: "Module insgesamt", initialValue: "6", unit: "Module" },
      ],
      calculate: (values) => {
        const ready = numberValue(values, "ready");
        const total = numberValue(values, "total");
        if (ready < 0 || total < 0) throw new Error("Modulanzahlen dürfen nicht negativ sein.");
        const percent = calculatePreloadProgress(ready, total);
        return {
          rows: [
            { label: "Fortschritt", value: `${fmt(percent)} %` },
            { label: "Noch offen", value: `${fmt(Math.max(0, total - ready), 0)} Module` },
          ],
          formula: "min(100, max(0, bereit / gesamt × 100))",
          primary: { label: "Fortschritt", value: percent, unit: "%" },
        };
      },
    },
  ],
  analyse: [
    {
      id: "renewable-share",
      title: "Erneuerbaren-Anteil berechnen",
      description: "Die eingegebenen 15-Minuten-Werte laufen durch dieselbe Aggregation und Diagramm-Berechnung wie in der Ist-Analyse.",
      source: "Manuelle Testwerte; Modellfunktionen aus smardDataModel.ts",
      rounding: "Anzeige mit maximal 2 Dezimalstellen; Anteil im Vergleich ungerundet.",
      resultLabel: "Erneuerbaren-Anteil",
      resultUnit: "%",
      fields: [
        { key: "biomass", label: "Biomasse", initialValue: "100", unit: "MWh" },
        { key: "hydro", label: "Wasserkraft", initialValue: "50", unit: "MWh" },
        { key: "otherRenewable", label: "Sonstige EE", initialValue: "50", unit: "MWh" },
        { key: "windOffshore", label: "Wind Offshore", initialValue: "200", unit: "MWh" },
        { key: "windOnshore", label: "Wind Onshore", initialValue: "200", unit: "MWh" },
        { key: "pv", label: "Photovoltaik", initialValue: "100", unit: "MWh" },
        { key: "totalGenerationMwh", label: "Gesamterzeugung", initialValue: "1000", unit: "MWh" },
      ],
      calculate: (values) => {
        const raw = makeAnalysisBinary(values);
        const series = aggregateSeries(raw, "raw", "generation");
        const model = buildChartModel(series, new Set(RENEWABLE_CARRIERS.map((carrier) => carrier.id)), "none");
        return {
          rows: [
            { label: "Erneuerbare Erzeugung", value: `${fmt(model.selectedRenewable[0])} MWh` },
            { label: "Erneuerbaren-Anteil", value: `${fmt(model.shares[0])} %` },
            { label: "Diagramm-Achsenmaximum", value: `${fmt(model.yAxisMax, 0)} %` },
          ],
          formula: "Summe(EE-Technologien) / Gesamterzeugung × 100",
          primary: { label: "Erneuerbaren-Anteil", value: model.shares[0], unit: "%" },
        };
      },
    },
  ],
  "scenario-studio": [
    {
      id: "scenario-demand",
      title: "Szenario-Strombedarf ableiten",
      description: "Berechnet Grundbedarf, EV, Wärmepumpen, Industrie-H₂ und DSM-Leistungsgrenze mit der Funktion aus dem Szenario-Studio.",
      source: "Manuelle Testwerte; computeDerivedDemandMetrics aus dunkelflauteModel.ts, wie im Szenario-Studio verwendet",
      rounding: "Anzeige mit maximal 2 Dezimalstellen; Differenzen aus ungerundetem Gesamtbedarf.",
      resultLabel: "Gesamtbedarf",
      resultUnit: "TWh",
      fields: [
        { key: "base", label: "Grundbedarf", initialValue: "505", unit: "TWh" },
        { key: "ev", label: "Elektrofahrzeuge", initialValue: "12", unit: "Mio." },
        { key: "heatPumps", label: "Wärmepumpen", initialValue: "5", unit: "Mio." },
        { key: "hydrogen", label: "Industrie-H₂", initialValue: "38", unit: "TWh" },
        { key: "dsm", label: "DSM-Anteil", initialValue: "30", unit: "%" },
      ],
      calculate: (values) => {
        const metrics = computeDerivedDemandMetrics(
          numberValue(values, "base"),
          numberValue(values, "ev"),
          numberValue(values, "heatPumps"),
          numberValue(values, "hydrogen"),
          numberValue(values, "dsm")
        );
        return {
          rows: [
            { label: "Gesamtbedarf", value: `${fmt(metrics.totalDemandTwh)} TWh` },
            { label: "EV-Bedarf", value: `${fmt(metrics.evTwh)} TWh` },
            { label: "Wärmepumpen-Bedarf", value: `${fmt(metrics.hpTwh)} TWh` },
            { label: "Flexible Sektoren", value: `${fmt(metrics.flexSectorSharePct)} %` },
            { label: "DSM-Leistungsgrenze", value: `${fmt(metrics.dsmMaxPowerGw)} GW` },
          ],
          formula: "Grundbedarf + EV + Wärmepumpen + Industrie-H₂",
          primary: { label: "Gesamtbedarf", value: metrics.totalDemandTwh, unit: "TWh" },
        };
      },
    },
  ],
  erzeugung: [
    {
      id: "generation-economics",
      title: "Erzeugungskosten berechnen",
      description: "Ruft die Kostenberechnung des Erzeugungsmoduls mit den eingegebenen Ziel-Leistungen auf.",
      source: "Lokale Python-Engine und workspace-data/01-raw/Erzeugung CSVs; Wetterjahrdaten aus SMARD-Parquet",
      rounding: "Kosten der Engine sind auf 0,01 Mrd. € gerundet; Sollwertabweichung wird gegen den gelieferten Wert berechnet.",
      resultLabel: "Jährliche Gesamtkosten",
      resultUnit: "Mrd. €",
      fields: [
        { key: "targetYear", label: "Zieljahr", initialValue: "2030" },
        { key: "weatherYear", label: "Wetterjahr", initialValue: "2016" },
        { key: "pv", label: "Photovoltaik", initialValue: "215000", unit: "MW" },
        { key: "windOnshore", label: "Wind Onshore", initialValue: "98000", unit: "MW" },
        { key: "windOffshore", label: "Wind Offshore", initialValue: "28000", unit: "MW" },
        { key: "biomass", label: "Biomasse", initialValue: "8766", unit: "MW" },
        { key: "hydro", label: "Wasserkraft", initialValue: "5350", unit: "MW" },
      ],
      calculate: async (values, engineUrl) => {
        const result = await postJson(engineUrl, "/generation-costs/evaluate", {
          target_year: numberValue(values, "targetYear"),
          weather_year: numberValue(values, "weatherYear"),
          target_capacities_mw: {
            pv: numberValue(values, "pv"),
            wind_onshore: numberValue(values, "windOnshore"),
            wind_offshore: numberValue(values, "windOffshore"),
            biomass: numberValue(values, "biomass"),
            hydro: numberValue(values, "hydro"),
          },
        });
        const byTechnology = result.by_technology as Record<string, { total_cost_bn_a?: number }> | undefined;
        return {
          rows: [
            { label: "Jährliche Gesamtkosten", value: `${fmt(Number(result.generation_total_cost_bn ?? 0))} Mrd. €` },
            { label: "Annuität", value: `${fmt(Number(result.generation_annuity_bn ?? 0))} Mrd. €` },
            { label: "Fixe OPEX", value: `${fmt(Number(result.generation_opex_fix_bn ?? 0))} Mrd. €` },
            { label: "Variable OPEX", value: `${fmt(Number(result.generation_opex_var_bn ?? 0))} Mrd. €` },
            { label: "Brennstoff", value: `${fmt(Number(result.generation_fuel_bn ?? 0))} Mrd. €` },
            { label: "Technologien berechnet", value: String(Object.keys(byTechnology ?? {}).length) },
          ],
          formula: "Zubau-Kapitalkosten + fixe OPEX + variable OPEX + Brennstoffkosten",
          primary: { label: "Jährliche Gesamtkosten", value: Number(result.generation_total_cost_bn ?? 0), unit: "Mrd. €" },
        };
      },
    },
  ],
  netzlast: [
    {
      id: "netzlast-scaling",
      title: "Netzlastprofil skalieren",
      description: "Testet die Szenario-Skalierung und Spitzenlastberechnung mit einem frei eingegebenen Lastprofil.",
      source: "Manuell eingegebenes Lastprofil; evaluateScenario aus netzlastModel.ts",
      rounding: "Anzeige mit maximal 2 Dezimalstellen; Abweichung aus ungerundeten Werten.",
      resultLabel: "Spitzenlast",
      resultUnit: "MWh",
      fields: [
        { key: "loads", label: "Lastwerte (mit Semikolon getrennt)", initialValue: "100;120;90", kind: "text", unit: "MWh je Intervall" },
        { key: "baseTwh", label: "Basis-Jahresverbrauch", initialValue: "0.00031", unit: "TWh" },
        { key: "targetTwh", label: "Ziel-Jahresverbrauch", initialValue: "0.0004", unit: "TWh" },
      ],
      calculate: (values) => {
        const loadText = values.loads.trim();
        if (!loadText) throw new Error("Bitte mindestens einen Lastwert eingeben.");
        const loadParts = loadText.split(";").map((part) => part.trim());
        if (loadParts.some((part) => !part)) throw new Error("Zwischen Semikolons darf kein Lastwert fehlen.");
        const loadValues = loadParts.map((part) => Number(part.replace(",", ".")));
        if (loadValues.length === 0 || loadValues.some((value) => !Number.isFinite(value) || value < 0)) {
          throw new Error("Bitte Lastwerte als nichtnegative Zahlen mit Semikolon trennen.");
        }
        const baseTwh = numberValue(values, "baseTwh");
        const targetTwh = numberValue(values, "targetTwh");
        if (baseTwh <= 0) throw new Error("Der Basis-Jahresverbrauch muss größer als 0 sein.");
        const loads = Float64Array.from(loadValues);
        const data: ParsedNetzlastData = {
          count: loads.length,
          sourceLabel: "Manuelle Testwerte",
          starts: Float64Array.from(loadValues.map((_, index) => index * 900_000)),
          ends: Float64Array.from(loadValues.map((_, index) => (index + 1) * 900_000)),
          load2025Mwh: loads,
          csvMin2030Mwh: null,
          csvMittel2030Mwh: null,
          csvMax2030Mwh: null,
          sumLoaded2025Twh: baseTwh,
          peakIdx: loadValues.reduce((best, value, index) => value > loadValues[best] ? index : best, 0),
          meta: {
            baseYearTwh: baseTwh, minTwh: 516, mittelTwh: 609, maxTwh: 722,
            sfMin: 1, sfMittel: 1, sfMax: 1, packages: [],
          },
        };
        const result = evaluateScenario(data, { preset: "custom", targetTwh }, "Test");
        return {
          rows: [
            { label: "Skalierungsfaktor", value: fmt(result.sf, 4) },
            { label: "Skalierte Lastwerte", value: `${Array.from(result.seriesMwh).map((value) => fmt(value)).join("; ")} MWh` },
            { label: "Spitzenlast", value: `${fmt(result.peakMwh)} MWh / ${fmt(result.peakGw)} GW` },
            { label: "Änderung zum Basisjahr", value: `${fmt(result.deltaVs2025Twh)} TWh (${fmt(result.deltaVs2025Pct)} %)` },
          ],
          formula: "Ziel-TWh / Basis-TWh × Lastwert",
          primary: { label: "Spitzenlast", value: result.peakMwh, unit: "MWh" },
        };
      },
    },
  ],
  dunkelflaute: [
    {
      id: "battery-c-rate",
      title: "Batterie-C-Rate und Speicherdauer",
      description: "Verwendet dieselbe Plausibilitätsfunktion wie das Speicher- und Dunkelflautenmodul.",
      source: "Manuelle Testwerte; evaluateBatteryCRate aus dunkelflauteModel.ts",
      rounding: "Anzeige der C-Rate auf 3 Dezimalstellen und Dauer auf 2; Vergleich ungerundet.",
      resultLabel: "C-Rate",
      resultUnit: "C",
      fields: [
        { key: "power", label: "Batterieleistung", initialValue: "20", unit: "GW" },
        { key: "capacity", label: "Batteriekapazität", initialValue: "40", unit: "GWh" },
      ],
      calculate: (values) => {
        const result = evaluateBatteryCRate(numberValue(values, "power"), numberValue(values, "capacity"));
        return {
          rows: [
            { label: "C-Rate", value: `${fmt(result.cRate, 3)} C` },
            { label: "Speicherdauer", value: `${fmt(result.durationHours)} Stunden` },
            { label: "Plausibilität", value: result.warning ?? "Keine Warnung" },
          ],
          formula: "C-Rate = GW / GWh · Dauer = GWh / GW",
          primary: { label: "C-Rate", value: result.cRate, unit: "C" },
        };
      },
    },
    {
      id: "storage-costs",
      title: "Jährliche Speicherkosten",
      description: "Berechnet Fixkosten mit der Speicherkostenfunktion. Die Kostenannahmen sind als Testdatensatz sichtbar festgelegt.",
      note: "Testannahmen: Großbatterie 700 €/kW + 300 €/kWh, FOM 1,2 %, η 0,90, Laufzeit 15 a; Heimbatterie 900 €/kW + 400 €/kWh, FOM 1,5 %, η 0,92, 15 a; Elektrolyseur 800 €/kW, FOM 2 %, η 0,70, 20 a; Kompressor 110 €/kW, FOM 4 %, 15 a; H₂-Kaverne 0,5 €/kWh, FOM 1 %, 40 a; Rückverstromung 1.000 €/kW, FOM 3 %, 30 a; PHS 1.200 €/kW, FOM 1 %, 50 a.",
      source: "Manuelle Testwerte plus der in diesem Rechenprüfer angezeigte Testkostensatz",
      rounding: "Ausgabewerte maximal 2 Dezimalstellen; Abweichung auf ungerundetem Mrd.-€-Wert.",
      resultLabel: "Gesamte Fixkosten pro Jahr",
      resultUnit: "Mrd. €",
      fields: [
        { key: "batteryPower", label: "Batterieleistung", initialValue: "60", unit: "GW" },
        { key: "batteryCapacity", label: "Batteriekapazität", initialValue: "120", unit: "GWh" },
        { key: "utilityShare", label: "Großbatterie-Anteil", initialValue: "45", unit: "%" },
        { key: "electrolyzer", label: "Elektrolyseur", initialValue: "25", unit: "GW" },
        { key: "h2Capacity", label: "H₂-Speicher", initialValue: "20", unit: "TWh" },
        { key: "reconversion", label: "H₂-Rückverstromung", initialValue: "55", unit: "GW" },
        { key: "wacc", label: "WACC", initialValue: "6", unit: "%" },
      ],
      calculate: (values) => {
        const record = testCostRecord();
        const mix = computeBatteryMix(record, numberValue(values, "utilityShare"));
        const costs = computeStaticStorageCosts(record, {
          batteryPowerGw: numberValue(values, "batteryPower"),
          batteryCapGwh: numberValue(values, "batteryCapacity"),
          utilityBatterySharePct: numberValue(values, "utilityShare"),
          electrolyzerGw: numberValue(values, "electrolyzer"),
          h2CapTwh: numberValue(values, "h2Capacity"),
          h2ReconversionGw: numberValue(values, "reconversion"),
          waccPct: numberValue(values, "wacc"),
        });
        return {
          rows: [
            { label: "Batterie CAPEX gemischt", value: `${fmt(mix.invPowerEurKw)} €/kW` },
            { label: "Batterie-Wirkungsgrad (Roundtrip)", value: `${fmt(mix.etaRteAc * 100)} %` },
            { label: "Batteriekosten pro Jahr", value: `${fmt(costs.batteryAnnualMioEur)} Mio. €` },
            { label: "Gesamte Fixkosten pro Jahr", value: `${fmt(costs.totalStaticStorageAnnualBnEur)} Mrd. €` },
          ],
          formula: "Annuität aus WACC/Laufzeit + fixe Betriebskosten",
          primary: { label: "Gesamte Fixkosten pro Jahr", value: costs.totalStaticStorageAnnualBnEur, unit: "Mrd. €" },
        };
      },
    },
  ],
};

export function getCalculatorsForModule(moduleId: ModuleId): ModuleCalculator[] {
  return moduleCalculators[moduleId];
}

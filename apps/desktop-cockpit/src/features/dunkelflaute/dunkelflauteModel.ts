import { evaluateScenario, fetchNetzlastFromDuckDb } from "../netzlast/netzlastModel";
import type { ScenarioRecord } from "../scenario-studio/ScenarioStudioView";
import { getCachedEngineResource } from "../../shared/engineResourceCache";

export type CostYearNumber = number;
export type TechCostParams = Record<string, number>;

export type CostCsvRow = {
  technology: string;
  parameter: string;
  value: number;
  unit: string;
  source: string;
  further_description: string;
  software_status: string;
  cost_component: string;
  formula_hint: string;
};

export type YearCostRecord = {
  year: number;
  csvFile: string;
  defaultUtilitySharePct: number;
  rows?: CostCsvRow[];
  technologies: {
    "utility battery": TechCostParams;
    "home battery": TechCostParams;
    electrolysis: TechCostParams;
    "hydrogen storage underground": TechCostParams;
    "hydrogen storage compressor"?: TechCostParams;
    hydrogen_reconversion_CCGT: TechCostParams;
    OCGT?: TechCostParams;
    PHS: TechCostParams;
    [key: string]: TechCostParams | undefined;
  };
};

export type StorageCostCatalog = {
  years: number[];
  data: Record<string, YearCostRecord>;
};

export type BatteryMixMetrics = {
  utilityWeight: number;
  homeWeight: number;
  utilitySharePct: number;
  homeSharePct: number;
  invPowerEurKw: number;
  invEnergyEurKwh: number;
  fomPct: number;
  vomEurMwh: number;
  etaOneWay: number;
  etaRteAc: number;
  lifetimePowerY: number;
  lifetimeEnergyY: number;
};

export type DerivedDemandMetrics = {
  baseTwh: number;
  evTwh: number;
  hpTwh: number;
  industryH2Twh: number;
  flexSectorTwh: number;
  totalDemandTwh: number;
  flexSectorSharePct: number;
  totalSectorSharePct: number;
  dsmMaxPowerGw: number;
};

export type BatteryCRateAssessment = {
  cRate: number;
  durationHours: number;
  warning: string | null;
};

export type StaticStorageCosts = {
  batteryUtilityAnnualMioEur: number;
  batteryHomeAnnualMioEur: number;
  batteryAnnualMioEur: number;
  phsAnnualMioEur: number;
  electrolysisAnnualMioEur: number;
  h2CompressorAnnualMioEur: number;
  h2CavernAnnualMioEur: number;
  h2GuDAnnualMioEur: number;
  capexAnnualBnEur: number;
  fomAnnualBnEur: number;
  totalStaticStorageAnnualBnEur: number;
};

export type StorageScenarioParams = {
  id: string;
  name: string;
  targetYear: number;
  baseDemandTwh: number;
  evMillions: number;
  heatPumpsMillions: number;
  industryH2Twh: number;
  demandTwh: number;
  pvGw: number;
  windOnGw: number;
  windOffGw: number;
  batteryPowerGw: number;
  batteryCapGwh: number;
  utilityBatterySharePct: number;
  batteryMinSocPct: number;
  electrolyzerGw: number;
  h2CapTwh: number;
  h2InitSocPct: number;
  h2ReconversionGw: number;
  h2ImportPriceEurMwh: number;
  dsmSharePct: number;
  dsmWindowHours: number;
  dsmMaxPowerOverrideGw?: number;
  netImportMaxGw: number;
  importElectricityPriceEurMwh: number;
  autoSizeBackupOcgt: boolean;
  backupGasPriceEurMwhTh: number;
  co2PriceEurPerTon: number;
  waccPct: number;
};

export type WeatherYearSeries = {
  weatherYear: number;
  count: number;
  starts: Float64Array;
  ends: Float64Array;
  bioOtherGw: Float64Array;
  hydroGw: Float64Array;
  windOffRefGw: Float64Array;
  windOnRefGw: Float64Array;
  pvRefGw: Float64Array;
  refPvCapGw: number;
  refWindOnCapGw: number;
  refWindOffCapGw: number;
};

export type CostBreakdown = {
  batteryAnnualMioEur: number;
  batteryUtilityAnnualMioEur: number;
  batteryHomeAnnualMioEur: number;
  phsAnnualMioEur: number;
  electrolysisAnnualMioEur: number;
  h2CompressorAnnualMioEur: number;
  h2CavernAnnualMioEur: number;
  h2GuDAnnualMioEur: number;
  h2ReplenishmentAnnualMioEur: number;
  backupOcgtAnnualMioEur: number;
  crossBorderImportAnnualMioEur: number;
  capexAnnualBnEur: number;
  opexAnnualBnEur: number;
  totalStorageAnnualBnEur: number;
  totalSystemFlexAndBackupAnnualBnEur: number;
};

export type SimulationResult = {
  count: number;
  demandArr: Float64Array;
  eeRawArr: Float64Array;
  resBeforeFlex: Float64Array;
  resAfterFlex: Float64Array;
  batterySocPct: Float64Array;
  h2SocPct: Float64Array;
  totalDemandTwh: number;
  derivedFlexibleSectorSharePct: number;
  derivedTotalSectorSharePct: number;
  dsmMaxPowerGw: number;
  grossEeTwh: number;
  curtailedTwh: number;
  curtailedPct: number;
  batteryDischargedTwh: number;
  phsDischargedTwh: number;
  h2ProducedTwh: number;
  h2CompressorElecTwh: number;
  h2ReconvertedTwh: number;
  h2StartTwh: number;
  h2EndTwh: number;
  h2MinTwh: number;
  h2MaxTwh: number;
  h2CavernSwingTwh: number;
  requiredSeasonalH2Twh: number;
  h2NetBalanceTwh: number;
  h2NetImportTwh: number;
  crossBorderImportTwh: number;
  unservedDeficitTwh: number;
  residualCo2MioTons: number;
  usableEeSharePct: number;
  peakBackupGw: number;
  peakBackupIdx: number;
  peakBackupTimestampMs: number;
  grossPeakFirmNeedGw: number;
  grossPeakFirmTimestampMs: number;
  domesticFirmPeakGw: number;
  annualFirmEnergyTwh: number;
  grossMax7dDeficitTwh: number;
  grossMax14dDeficitTwh: number;
  grossMax14dH2NeedTwh: number;
  grossMax14dStartIdx: number;
  grossMax14dTimestampMs: number;
  max7dDeficitTwh: number;
  maxConsecutiveDeficitHours: number;
  dunkelflauteStartIdx: number;
  batteryCRate: number;
  batteryDurationHours: number;
  warnings: string[];
  batteryMix: BatteryMixMetrics;
  costs: CostBreakdown;
};

export type WeatherYearSummary = {
  weatherYear: number;
  usableEeSharePct: number;
  grossEeTwh: number;
  curtailedTwh: number;
  annualFirmEnergyTwh: number;
  domesticFirmPeakGw: number;
  grossPeakFirmNeedGw: number;
  grossPeakFirmTimestampMs: number;
  peakBackupOcgtGw: number;
  requiredSeasonalH2Twh: number;
  grossMax14dDeficitTwh: number;
  grossMax14dH2NeedTwh: number;
  grossMax14dTimestampMs: number;
  h2CavernSwingTwh: number;
};

export type WeatherYearExtremes = {
  count: number;
  worst: WeatherYearSummary;
  average: WeatherYearSummary;
  best: WeatherYearSummary;
  meanUsableEeSharePct: number;
  maxReservePower: WeatherYearSummary;
  maxStorageCapacity: WeatherYearSummary;
  all: WeatherYearSummary[];
};

// Feste Systemkonstanten (bewusst ohne Regler im Studio)
export const BATTERY_INIT_SOC_PCT = 50;
export const BATTERY_SYSTEM_FOM_PCT = 1.5;
export const PHS_EXISTING_POWER_GW = 6.5;
export const PHS_EXISTING_CAP_GWH = 40.0;
export const DSM_REBOUND_FACTOR = 1.0;
const DSM_MAX_POWER_FACTOR = 2.5;
export const INDUSTRY_H2_TARGET_FLH = 4000; // Auslegung auf 4.000 Vollbenutzungsstunden/Jahr (netzdienlicher Betrieb)
export const GREEN_BACKUP_FUEL_MIN_EUR_MWH_TH = 110; // Klimaneutrales grünes Gas/H2 für OCGT ab 2045 [€/MWh_th]

// Block-1-Kennwerte für automatische Sektorkopplung & reale DSM-Flottenleistung
const EV_TWH_PER_MILLION = 2.6;
const HP_TWH_PER_MILLION = 4.5;
const EV_FLEX_GW_PER_MILLION = 2.75; // 11 kW Wallbox * 25 % Verfügbarkeit
const HP_FLEX_GW_PER_MILLION = 1.8;  // 3,0 kW_el * 60 % Gleichzeitigkeit
const GAS_CO2_T_PER_MWH_TH = 0.198;  // PyPSA stöchiometrischer Erdgasfaktor

const DEFAULT_H2_COMPRESSOR: TechCostParams = {
  investment: 110.2557,
  FOM: 4.0,
  "compression-electricity-input": 0.05,
  lifetime: 15,
};

const DEFAULT_OCGT: TechCostParams = {
  investment: 581.3949,
  FOM: 1.7795,
  VOM: 6.0111,
  efficiency: 0.41,
  lifetime: 25,
};

export function snapToCostYear(yr: number, availableYears: number[] = [2025, 2030, 2040, 2045, 2050]): number {
  return availableYears.reduce((best, cur) => (Math.abs(cur - yr) < Math.abs(best - yr) ? cur : best), availableYears[0]);
}

export function annuityFactor(waccPct: number, lifetimeYears: number): number {
  const n = Math.max(1, lifetimeYears);
  const i = waccPct / 100;
  if (i <= 1e-6) return 1 / n;
  const q = Math.pow(1 + i, n);
  return (i * q) / (q - 1);
}

export function defaultCo2PriceForYear(year: number): number {
  if (year >= 2045) return 250;
  if (year >= 2040) return 200;
  if (year >= 2030) return 130;
  return 80;
}

/** Leitet Gesamtverbrauch, Sektorkopplungsanteile und reale DSM-Leistungsgrenze direkt aus Block 1 ab. */
export function computeDerivedDemandMetrics(
  baseDemandTwh: number,
  evMillions: number,
  heatPumpsMillions: number,
  industryH2Twh: number,
  dsmSharePct: number
): DerivedDemandMetrics {
  const baseTwh = Math.max(0, baseDemandTwh);
  const evTwh = Math.max(0, evMillions) * EV_TWH_PER_MILLION;
  const hpTwh = Math.max(0, heatPumpsMillions) * HP_TWH_PER_MILLION;
  const indTwh = Math.max(0, industryH2Twh);
  const flexSectorTwh = evTwh + hpTwh;
  const totalDemandTwh = baseTwh + flexSectorTwh + indTwh;
  const dsmFrac = Math.max(0, Math.min(0.9, dsmSharePct / 100));
  const dsmMaxPowerGw =
    (Math.max(0, evMillions) * EV_FLEX_GW_PER_MILLION + Math.max(0, heatPumpsMillions) * HP_FLEX_GW_PER_MILLION) * dsmFrac;

  return {
    baseTwh,
    evTwh,
    hpTwh,
    industryH2Twh: indTwh,
    flexSectorTwh,
    totalDemandTwh,
    flexSectorSharePct: totalDemandTwh > 0 ? (flexSectorTwh / totalDemandTwh) * 100 : 0,
    totalSectorSharePct: totalDemandTwh > 0 ? ((flexSectorTwh + indTwh) / totalDemandTwh) * 100 : 0,
    dsmMaxPowerGw,
  };
}

/** Prüft die Batterie-Auslegung (C-Rate & Speicherdauer) für Studio- und Dunkelflauten-Hinweise. */
export function evaluateBatteryCRate(batteryPowerGw: number, batteryCapGwh: number): BatteryCRateAssessment {
  const cRate = batteryCapGwh > 0 ? batteryPowerGw / batteryCapGwh : 0;
  const durationHours = batteryPowerGw > 0 ? batteryCapGwh / batteryPowerGw : 0;
  let warning: string | null = null;

  if (batteryPowerGw > 0 && batteryCapGwh > 0) {
    if (cRate > 1.5) {
      warning = `Batterie C-Rate (${cRate.toFixed(2)} C / ${durationHours.toFixed(2)} h) unrealistisch hoch (> 1,5 C).`;
    } else if (cRate < 0.1) {
      warning = `Batterie C-Rate (${cRate.toFixed(2)} C / ${durationHours.toFixed(1)} h) ungewöhnlich niedrig (< 0,1 C).`;
    }
  } else if ((batteryPowerGw > 0) !== (batteryCapGwh > 0)) {
    warning = "Batterieleistung oder -kapazität ist 0, während der andere Wert > 0 ist.";
  }

  return { cRate, durationHours, warning };
}

/** Berechnet alle battery-Parameter aus einem einzigen Großbatterie-Anteil [%] und den Rohdaten der CSV. */
export function computeBatteryMix(yearRec: YearCostRecord, utilitySharePct: number): BatteryMixMetrics {
  const clampedUtilPct = Math.max(0, Math.min(100, utilitySharePct));
  const wUtil = clampedUtilPct / 100;
  const wHome = 1 - wUtil;
  const u = yearRec.technologies["utility battery"];
  const h = yearRec.technologies["home battery"];

  const mix = (key: string) => wUtil * u[key] + wHome * h[key];
  const etaOneWay = mix("efficiency");

  return {
    utilityWeight: wUtil,
    homeWeight: wHome,
    utilitySharePct: Math.round(clampedUtilPct * 10) / 10,
    homeSharePct: Math.round((100 - clampedUtilPct) * 10) / 10,
    invPowerEurKw: mix("investment_power"),
    invEnergyEurKwh: mix("investment_energy"),
    fomPct: mix("FOM"),
    vomEurMwh: mix("VOM"),
    etaOneWay,
    etaRteAc: etaOneWay * etaOneWay,
    lifetimePowerY: mix("lifetime_power"),
    lifetimeEnergyY: mix("lifetime_energy"),
  };
}

/**
 * Einheitliche Berechnung der fixen Jahreskosten (CAPEX-Annuität + FOM) aller Speicherkomponenten.
 * Wird sowohl in ScenarioStudioView (Live-Vorschau) als auch in runQuarterHourSimulation verwendet.
 */
export function computeStaticStorageCosts(
  costRec: YearCostRecord,
  cfg: {
    batteryPowerGw: number;
    batteryCapGwh: number;
    utilityBatterySharePct: number;
    electrolyzerGw: number;
    h2CapTwh: number;
    h2ReconversionGw: number;
    waccPct: number;
  }
): StaticStorageCosts {
  const batMix = computeBatteryMix(costRec, cfg.utilityBatterySharePct);
  const uBat = costRec.technologies["utility battery"];
  const hBat = costRec.technologies["home battery"];
  const phsTech = costRec.technologies.PHS;
  const ptgTech = costRec.technologies.electrolysis;
  const compTech = costRec.technologies["hydrogen storage compressor"] ?? DEFAULT_H2_COMPRESSOR;
  const cavTech = costRec.technologies["hydrogen storage underground"];
  const gudTech = costRec.technologies.hydrogen_reconversion_CCGT;

  const batPkW = Math.max(0, cfg.batteryPowerGw) * 1e6;
  const batEkWh = Math.max(0, cfg.batteryCapGwh) * 1e6;
  const anfBatP = annuityFactor(cfg.waccPct, batMix.lifetimePowerY);
  const anfBatE = annuityFactor(cfg.waccPct, batMix.lifetimeEnergyY);
  const effBatFomRate = Math.max(batMix.fomPct, BATTERY_SYSTEM_FOM_PCT) / 100;

  const batUtilCapex =
    batMix.utilityWeight * (batPkW * uBat.investment_power * anfBatP + batEkWh * uBat.investment_energy * anfBatE);
  const batHomeCapex =
    batMix.homeWeight * (batPkW * hBat.investment_power * anfBatP + batEkWh * hBat.investment_energy * anfBatE);
  const batUtilFom = batMix.utilityWeight * (batPkW * uBat.investment_power + batEkWh * uBat.investment_energy) * effBatFomRate;
  const batHomeFom = batMix.homeWeight * (batPkW * hBat.investment_power + batEkWh * hBat.investment_energy) * effBatFomRate;

  // Fester PHS-Bestand (6,5 GW): abgeschriebener Bestand -> CAPEX = 0, nur laufende FOM
  const phsCapex = 0;
  const phsFom = PHS_EXISTING_POWER_GW * 1e6 * phsTech.investment * (phsTech.FOM / 100);

  // Stromspeicher-Elektrolyseur (getrennt von Industrie-H2)
  const ptgPkW = Math.max(0, cfg.electrolyzerGw) * 1e6;
  const ptgCapex = ptgPkW * ptgTech.investment * annuityFactor(cfg.waccPct, ptgTech.lifetime);
  const ptgFom = ptgPkW * ptgTech.investment * (ptgTech.FOM / 100);

  // H2-Kavernenkompressor (dimensioniert auf H2-Nennausgangsleistung des Elektrolyseurs)
  const compPkWH2 = ptgPkW * ptgTech.efficiency;
  const compCapex = compPkWH2 * compTech.investment * annuityFactor(cfg.waccPct, compTech.lifetime);
  const compFom = compPkWH2 * compTech.investment * (compTech.FOM / 100);

  // H2-Salzkaverne
  const cavEkWh = Math.max(0, cfg.h2CapTwh) * 1e9;
  const cavCapex = cavEkWh * cavTech.investment * annuityFactor(cfg.waccPct, cavTech.lifetime);
  const cavFom = cavEkWh * cavTech.investment * (cavTech.FOM / 100);

  // H2-GuD Rückverstromung
  const gudPkW = Math.max(0, cfg.h2ReconversionGw) * 1e6;
  const gudCapex = gudPkW * gudTech.investment * annuityFactor(cfg.waccPct, gudTech.lifetime);
  const gudFom = gudPkW * gudTech.investment * (gudTech.FOM / 100);

  const capexSumEur = batUtilCapex + batHomeCapex + phsCapex + ptgCapex + compCapex + cavCapex + gudCapex;
  const fomSumEur = batUtilFom + batHomeFom + phsFom + ptgFom + compFom + cavFom + gudFom;

  return {
    batteryUtilityAnnualMioEur: (batUtilCapex + batUtilFom) / 1e6,
    batteryHomeAnnualMioEur: (batHomeCapex + batHomeFom) / 1e6,
    batteryAnnualMioEur: (batUtilCapex + batHomeCapex + batUtilFom + batHomeFom) / 1e6,
    phsAnnualMioEur: (phsCapex + phsFom) / 1e6,
    electrolysisAnnualMioEur: (ptgCapex + ptgFom) / 1e6,
    h2CompressorAnnualMioEur: (compCapex + compFom) / 1e6,
    h2CavernAnnualMioEur: (cavCapex + cavFom) / 1e6,
    h2GuDAnnualMioEur: (gudCapex + gudFom) / 1e6,
    capexAnnualBnEur: capexSumEur / 1e9,
    fomAnnualBnEur: fomSumEur / 1e9,
    totalStaticStorageAnnualBnEur: (capexSumEur + fomSumEur) / 1e9,
  };
}

export function buildParamsFromStudioScenario(
  rec: ScenarioRecord | undefined,
  catalog: StorageCostCatalog
): StorageScenarioParams {
  const p = rec?.params;
  const targetYear = snapToCostYear(p?.target_year ?? 2030, catalog.years);
  const defaultUtil = catalog.data[String(targetYear)].defaultUtilitySharePct;

  const baseDemandTwh = p?.base_demand_twh ?? 505;
  const evMillions = p?.ev_millions ?? 12;
  const heatPumpsMillions = p?.heat_pumps_millions ?? 5;
  const industryH2Twh = p?.electrolysis_twh ?? 38;
  const dsmSharePct = p?.dsm_share_pct ?? 30;
  const derived = computeDerivedDemandMetrics(baseDemandTwh, evMillions, heatPumpsMillions, industryH2Twh, dsmSharePct);

  return {
    id: p?.scenario_id ?? "studio",
    name: p?.name ?? "Szenario",
    targetYear,
    baseDemandTwh,
    evMillions,
    heatPumpsMillions,
    industryH2Twh,
    demandTwh: derived.totalDemandTwh,
    pvGw: p?.pv_gw ?? 215,
    windOnGw: p?.wind_onshore_gw ?? 115,
    windOffGw: p?.wind_offshore_gw ?? 30,
    batteryPowerGw: p?.battery_power_gw ?? 60,
    batteryCapGwh: p?.battery_gwh ?? 120,
    utilityBatterySharePct: p?.utility_battery_share_pct ?? defaultUtil,
    batteryMinSocPct: p?.battery_min_soc_pct ?? 10,
    electrolyzerGw: p?.electrolyzer_gw ?? p?.seasonal_power_gw ?? 25,
    h2CapTwh: p?.seasonal_h2_twh ?? 20,
    h2InitSocPct: p?.h2_init_soc_pct ?? 65,
    h2ReconversionGw: p?.reserve_gw ?? 55,
    h2ImportPriceEurMwh: p?.h2_import_price_eur_mwh ?? 100,
    dsmSharePct,
    dsmWindowHours: p?.dsm_window_hours ?? 24,
    dsmMaxPowerOverrideGw: p?.dsm_max_power_gw,
    netImportMaxGw: p?.net_import_max_gw ?? 12,
    importElectricityPriceEurMwh: p?.import_price_eur_mwh ?? 120,
    autoSizeBackupOcgt: p?.auto_size_backup_ocgt ?? true,
    backupGasPriceEurMwhTh: p?.backup_gas_price_eur_mwh_th ?? 35,
    co2PriceEurPerTon: p?.co2_price_eur_per_ton ?? defaultCo2PriceForYear(targetYear),
    waccPct: p?.wacc_pct ?? 6.0,
  };
}

export async function fetchStorageCostCatalog(engineUrl: string): Promise<StorageCostCatalog> {
  return getCachedEngineResource(engineUrl, "storage-cost-catalog", async () => {
  const res = await fetch(engineUrl + "/storage-costs");
  if (!res.ok) throw new Error("costs_<Jahr>_software_speicher.csv konnten nicht geladen werden.");
  return res.json();
  });
}

export async function fetchAvailableWeatherYearsAndRef(engineUrl: string): Promise<{
  years: number[];
  refPvGw: number;
  refWindOnGw: number;
  refWindOffGw: number;
  scenarios?: Array<{
    scenario_id: string;
    name: string;
    target_year: number;
    p_inst_neu_mw: { pv: number; wind_onshore: number; wind_offshore: number };
  }>;
}> {
  return getCachedEngineResource(engineUrl, "ms4-evaluation:mittel_2030", async () => {
    const res = await fetch(engineUrl + "/ms4/evaluate?scenario_id=mittel_2030");
    const data = await res.json();
    if (!data.ready) throw new Error(data.message || "SMARD-Erzeugungsdaten fehlen.");
    const mw = data.detail.p_neu_mw;
    return {
      years: data.available_weather_years,
      refPvGw: mw.pv / 1000,
      refWindOnGw: mw.wind_onshore / 1000,
      refWindOffGw: mw.wind_offshore / 1000,
      scenarios: data.scenarios,
    };
  });
}

export async function fetchRealWeatherYearSeries(
  engineUrl: string,
  weatherYear: number,
  refCaps: { refPvGw: number; refWindOnGw: number; refWindOffGw: number }
): Promise<WeatherYearSeries> {
  return getCachedEngineResource(engineUrl, "ms4-weather-series:" + String(weatherYear), async () => {
  const res = await fetch(engineUrl + "/ms4/binary?scenario_id=mittel_2030&weather_year=" + String(weatherYear));
  if (!res.ok) throw new Error("Zeitreihe fuer Wetterjahr " + String(weatherYear) + " konnte nicht geladen werden.");
  const buf = await res.arrayBuffer();
  const count = Math.floor(buf.byteLength / 56);
  const f64 = count * 8;
  return {
    weatherYear,
    count,
    starts: new Float64Array(buf, 0 * f64, count),
    ends: new Float64Array(buf, 1 * f64, count),
    bioOtherGw: new Float64Array(buf, 2 * f64, count),
    hydroGw: new Float64Array(buf, 3 * f64, count),
    windOffRefGw: new Float64Array(buf, 4 * f64, count),
    windOnRefGw: new Float64Array(buf, 5 * f64, count),
    pvRefGw: new Float64Array(buf, 6 * f64, count),
    refPvCapGw: refCaps.refPvGw,
    refWindOnCapGw: refCaps.refWindOnGw,
    refWindOffCapGw: refCaps.refWindOffGw,
  };
  });
}

export async function fetchRealNetzlastMwh(engineUrl: string): Promise<Float64Array> {
  return getCachedEngineResource(engineUrl, "simulation-netzlast-mwh", async () => {
  const parsed = await fetchNetzlastFromDuckDb(engineUrl);
  if (!parsed || parsed.count === 0) throw new Error("01_Netzlast.csv konnte nicht geladen werden.");
  return evaluateScenario(parsed, { preset: "2025", targetTwh: parsed.meta.baseYearTwh }, "").seriesMwh;
  });
}

function findMaxWindowSum(arr: Float64Array, windowSteps: number): { maxSum: number; startIdx: number } {
  const n = arr.length;
  if (n === 0 || windowSteps <= 0) return { maxSum: 0, startIdx: 0 };
  const win = Math.min(n, windowSteps);
  let sum = 0;
  for (let i = 0; i < win; i += 1) sum += Math.max(0, arr[i]);
  let maxSum = sum;
  let startIdx = 0;
  for (let i = win; i < n; i += 1) {
    sum += Math.max(0, arr[i]) - Math.max(0, arr[i - win]);
    if (sum > maxSum) {
      maxSum = sum;
      startIdx = i - win + 1;
    }
  }
  return { maxSum, startIdx };
}

export function runQuarterHourSimulation(
  gen: WeatherYearSeries,
  rawNetzlastMwh: Float64Array,
  p: StorageScenarioParams,
  costRec: YearCostRecord
): SimulationResult {
  const n = gen.count;
  const dt = 0.25;
  const warnings: string[] = [];

  const batMix = computeBatteryMix(costRec, p.utilityBatterySharePct);
  const phsTech = costRec.technologies.PHS;
  const ptgTech = costRec.technologies.electrolysis;
  const compTech = costRec.technologies["hydrogen storage compressor"] ?? DEFAULT_H2_COMPRESSOR;
  const cavTech = costRec.technologies["hydrogen storage underground"];
  const gudTech = costRec.technologies.hydrogen_reconversion_CCGT;
  const ocgtTech = costRec.technologies.OCGT ?? DEFAULT_OCGT;

  // Batterie C-Rate Plausibilitätscheck
  const cRateInfo = evaluateBatteryCRate(p.batteryPowerGw, p.batteryCapGwh);
  if (cRateInfo.warning) warnings.push(cRateInfo.warning);

  // 1. Echte 15-Min-Erzeugung (GW * 250 = MWh je Viertelstunde)
  const pvRatio = gen.refPvCapGw > 0 ? p.pvGw / gen.refPvCapGw : 0;
  const wonRatio = gen.refWindOnCapGw > 0 ? p.windOnGw / gen.refWindOnCapGw : 0;
  const woffRatio = gen.refWindOffCapGw > 0 ? p.windOffGw / gen.refWindOffCapGw : 0;

  const ee = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    const totalGw =
      gen.pvRefGw[i] * pvRatio +
      gen.windOnRefGw[i] * wonRatio +
      gen.windOffRefGw[i] * woffRatio +
      gen.bioOtherGw[i] +
      gen.hydroGw[i];
    ee[i] = totalGw * 250.0;
  }

  // 2. Lastaufbau direkt aus Block 1 (automatische Sektorkopplung + flexible Industrie-H2-Elektrolyse)
  const derived = computeDerivedDemandMetrics(
    p.baseDemandTwh,
    p.evMillions,
    p.heatPumpsMillions,
    p.industryH2Twh,
    p.dsmSharePct
  );

  let rawLoadSum = 0;
  for (let i = 0; i < n; i += 1) rawLoadSum += rawNetzlastMwh[i % rawNetzlastMwh.length];
  const classicScale = rawLoadSum > 0 ? (derived.baseTwh * 1e6) / rawLoadSum : 0;
  const industryH2FlatMwhPerStep = n > 0 ? (derived.industryH2Twh * 1e6) / n : 0;

  const w = new Float64Array(n);
  let wSum = 0;
  for (let i = 0; i < n; i += 1) {
    const d = new Date(gen.starts[i]);
    const hr = d.getUTCHours() + d.getUTCMinutes() / 60;
    w[i] =
      (1 + 0.55 * Math.cos(((d.getUTCMonth() - 0.5) / 12) * Math.PI * 2)) *
      (1 + 0.45 * Math.exp(-Math.pow((hr - 18.5) / 2.8, 2)));
    wSum += w[i];
  }

  const dsmFrac = Math.max(0, Math.min(0.9, p.dsmSharePct / 100));
  const fixed = new Float64Array(n);
  const flex = new Float64Array(n);
  const resBefore = new Float64Array(n);

  for (let i = 0; i < n; i += 1) {
    const baseVal = rawNetzlastMwh[i % rawNetzlastMwh.length] * classicScale;
    const secVal = wSum > 0 ? (w[i] / wSum) * (derived.flexSectorTwh * 1e6) : 0;
    fixed[i] = baseVal + secVal * (1 - dsmFrac);
    flex[i] = secVal * dsmFrac;
    resBefore[i] = fixed[i] + flex[i] + industryH2FlatMwhPerStep - ee[i];
  }

  const dsmMaxPowerGw =
    p.dsmMaxPowerOverrideGw !== undefined ? Math.max(0, p.dsmMaxPowerOverrideGw) : derived.dsmMaxPowerGw;
  const dsmFleetStepCapMwh = dsmMaxPowerGw * 1000 * dt;

  const demand = new Float64Array(n);
  const blockQ = Math.max(1, Math.round(p.dsmWindowHours * 4));

  if (blockQ <= 1 || dsmFrac <= 0 || derived.flexSectorTwh <= 0) {
    for (let i = 0; i < n; i += 1) demand[i] = fixed[i] + flex[i];
  } else {
    // Leistungsbegrenztes, zweistufig überlappendes Water-Filling (verhindert 23:45-Uhr-Nadeln & Blockkanten)
    const capArr = new Float64Array(n);
    const workFlex = new Float64Array(n);

    for (let s0 = 0; s0 < n; s0 += blockQ) {
      const s1 = Math.min(n, s0 + blockQ);
      const segLen = Math.max(1, s1 - s0);
      let segSum = 0;
      for (let i = s0; i < s1; i += 1) {
        const wf = flex[i] * DSM_REBOUND_FACTOR;
        workFlex[i] = wf;
        segSum += wf;
      }
      const segMean = segSum / segLen;
      const blockCap =
        dsmFleetStepCapMwh > 0
          ? Math.min(dsmFleetStepCapMwh, segMean * DSM_MAX_POWER_FACTOR)
          : segMean * DSM_MAX_POWER_FACTOR;
      for (let i = s0; i < s1; i += 1) {
        capArr[i] = Math.max(workFlex[i], blockCap);
      }
    }

    const waterFillSegment = (s0: number, s1: number) => {
      if (s1 <= s0) return;
      let targetEnergy = 0;
      let capSum = 0;
      let loW = Infinity;
      let hiW = -Infinity;

      for (let i = s0; i < s1; i += 1) {
        targetEnergy += workFlex[i];
        capSum += capArr[i];
        const r = fixed[i] - ee[i];
        if (r < loW) loW = r;
        const rTop = r + capArr[i];
        if (rTop > hiW) hiW = rTop;
      }

      if (targetEnergy <= 1e-9) {
        for (let i = s0; i < s1; i += 1) workFlex[i] = 0;
        return;
      }
      if (targetEnergy >= capSum - 1e-9) {
        for (let i = s0; i < s1; i += 1) workFlex[i] = capArr[i];
        return;
      }

      for (let it = 0; it < 44; it += 1) {
        const mid = 0.5 * (loW + hiW);
        let acc = 0;
        for (let i = s0; i < s1; i += 1) {
          const add = mid - (fixed[i] - ee[i]);
          if (add > 0) acc += add > capArr[i] ? capArr[i] : add;
        }
        if (acc < targetEnergy) loW = mid;
        else hiW = mid;
      }

      const waterLevel = 0.5 * (loW + hiW);
      for (let i = s0; i < s1; i += 1) {
        const add = waterLevel - (fixed[i] - ee[i]);
        if (add <= 0) workFlex[i] = 0;
        else if (add >= capArr[i]) workFlex[i] = capArr[i];
        else workFlex[i] = add;
      }
    };

    const segQ = Math.max(2, Math.round((blockQ * 2) / 3));
    const offset = Math.max(1, Math.floor(segQ / 2));

    for (let s0 = 0; s0 < n; s0 += segQ) {
      waterFillSegment(s0, Math.min(n, s0 + segQ));
    }
    for (let s0 = offset; s0 < n; s0 += segQ) {
      waterFillSegment(s0, Math.min(n, s0 + segQ));
    }

    for (let i = 0; i < n; i += 1) {
      demand[i] = fixed[i] + workFlex[i];
    }
  }

  // 2b. Netzdienliche Einsatzplanung der Industrie-H2-Elektrolyse (globales Water-Filling über das Jahr)
  const targetIndH2Mwh = derived.industryH2Twh * 1e6;
  if (targetIndH2Mwh > 1e-9 && n > 0) {
    const totalHours = n * dt;
    const effFlh = Math.min(totalHours, INDUSTRY_H2_TARGET_FLH);
    const indStepCapMwh = (targetIndH2Mwh / effFlh) * dt;
    const capSum = indStepCapMwh * n;

    if (targetIndH2Mwh >= capSum - 1e-9) {
      for (let i = 0; i < n; i += 1) demand[i] += indStepCapMwh;
    } else {
      let loW = Infinity;
      let hiW = -Infinity;
      for (let i = 0; i < n; i += 1) {
        const r = demand[i] - ee[i];
        if (r < loW) loW = r;
        const rTop = r + indStepCapMwh;
        if (rTop > hiW) hiW = rTop;
      }

      for (let it = 0; it < 50; it += 1) {
        const mid = 0.5 * (loW + hiW);
        let acc = 0;
        for (let i = 0; i < n; i += 1) {
          const add = mid - (demand[i] - ee[i]);
          if (add > 0) acc += add > indStepCapMwh ? indStepCapMwh : add;
        }
        if (acc < targetIndH2Mwh) loW = mid;
        else hiW = mid;
      }

      const waterLevel = 0.5 * (loW + hiW);
      for (let i = 0; i < n; i += 1) {
        const add = waterLevel - (demand[i] - ee[i]);
        if (add > 0) {
          demand[i] += add >= indStepCapMwh ? indStepCapMwh : add;
        }
      }
    }
  }

  // 3. Speicher-, Kompressor- & Import-Kaskade
  const batMaxMwh = p.batteryCapGwh * 1000;
  const batMinMwh = batMaxMwh * (p.batteryMinSocPct / 100);
  const batStepMax = p.batteryPowerGw * 1000 * dt;
  const etaBat = batMix.etaOneWay;
  let batSoc = Math.max(batMinMwh, batMaxMwh * (BATTERY_INIT_SOC_PCT / 100));

  const phsMaxMwh = PHS_EXISTING_CAP_GWH * 1000;
  const phsStepMax = PHS_EXISTING_POWER_GW * 1000 * dt;
  const etaPhs = Math.sqrt(phsTech.efficiency);
  let phsSoc = phsMaxMwh * 0.5;

  const h2MaxMwh = p.h2CapTwh * 1e6;
  const ptgStepMax = p.electrolyzerGw * 1000 * dt;
  const gudStepMax = p.h2ReconversionGw * 1000 * dt;
  const etaPtg = ptgTech.efficiency;
  const etaGud = gudTech.efficiency;
  const compElecPerH2 = compTech["compression-electricity-input"] ?? 0.05;
  const kComp = 1 + etaPtg * compElecPerH2;

  const h2StartMwh = h2MaxMwh * (p.h2InitSocPct / 100);
  let h2Soc = h2StartMwh;
  let h2MinMwh = h2StartMwh;
  let h2MaxMwhObs = h2StartMwh;

  // Unbegrenzter physikalischer saisonaler H2-Speicherbedarf (Sequent-Peak-Drawdown in MWh_th)
  let reqH2CumMwh = 0;
  let reqH2PeakMwh = 0;
  let reqH2MaxDrawdownMwh = 0;

  const importStepMax = Math.max(0, p.netImportMaxGw) * 1000 * dt;

  const resAfter = new Float64Array(n);
  const grossAfterShortTerm = new Float64Array(n);
  const batPct = new Float64Array(n);
  const h2Pct = new Float64Array(n);

  let grossEe = 0;
  let curt = 0;
  let batDis = 0;
  let phsDis = 0;
  let ptgElecIn = 0;
  let compElecIn = 0;
  let h2In = 0;
  let gudElecOut = 0;
  let crossBorderImportMwh = 0;
  let unserved = 0;
  let peakBackupMw = 0;
  let peakBackupIdx = 0;
  let grossPeakFirmNeedMw = 0;
  let grossPeakFirmIdx = 0;
  let domesticFirmPeakMw = 0;
  let curConsec = 0;
  let maxConsec = 0;

  for (let i = 0; i < n; i += 1) {
    grossEe += ee[i];
    const r = demand[i] - ee[i];
    if (r < 0) {
      curConsec = 0;
      let sur = -r;
      if (batMaxMwh > 0 && batStepMax > 0) {
        const ch = Math.min(sur, batStepMax, Math.max(0, batMaxMwh - batSoc) / etaBat);
        batSoc += ch * etaBat;
        sur -= ch;
      }
      if (phsMaxMwh > 0 && phsStepMax > 0 && sur > 0) {
        const chP = Math.min(sur, phsStepMax, Math.max(0, phsMaxMwh - phsSoc) / etaPhs);
        phsSoc += chP * etaPhs;
        sur -= chP;
      }
      if (ptgStepMax > 0 && sur > 0) {
        // Unbegrenzter Sequent-Peak-Zufluss (unabhängig von aktueller Kavernengröße)
        const potElecToPtg = Math.min(sur / kComp, ptgStepMax);
        reqH2CumMwh += potElecToPtg * etaPtg;
        if (reqH2CumMwh > reqH2PeakMwh) reqH2PeakMwh = reqH2CumMwh;
      }
      if (ptgStepMax > 0 && h2MaxMwh > 0 && sur > 0) {
        const elecToPtg = Math.min(sur / kComp, ptgStepMax, Math.max(0, h2MaxMwh - h2Soc) / etaPtg);
        const h2Gain = elecToPtg * etaPtg;
        const elecToComp = h2Gain * compElecPerH2;
        h2Soc += h2Gain;
        if (h2Soc > h2MaxMwhObs) h2MaxMwhObs = h2Soc;
        ptgElecIn += elecToPtg;
        compElecIn += elecToComp;
        h2In += h2Gain;
        sur = Math.max(0, sur - elecToPtg - elecToComp);
      }
      curt += sur;
      resAfter[i] = -sur;
    } else if (r > 0) {
      let def = r;
      if (batMaxMwh > 0 && batStepMax > 0 && batSoc > batMinMwh) {
        const dis = Math.min(def, batStepMax, (batSoc - batMinMwh) * etaBat);
        batSoc -= dis / etaBat;
        batDis += dis;
        def -= dis;
      }
      if (phsMaxMwh > 0 && phsStepMax > 0 && phsSoc > 0 && def > 0) {
        const disP = Math.min(def, phsStepMax, phsSoc * etaPhs);
        phsSoc -= disP / etaPhs;
        phsDis += disP;
        def -= disP;
      }

      // Physische Dunkelflauten-Restlast nach Kurzzeitspeichern (vor H2-GuD, Import & OCGT)
      grossAfterShortTerm[i] = def;
      if (def / dt > grossPeakFirmNeedMw) {
        grossPeakFirmNeedMw = def / dt;
        grossPeakFirmIdx = i;
      }

      // Unbegrenzter Sequent-Peak-Abfluss (Inlandsbedarf nach Kurzzeitspeichern & Stromimport)
      const netDefForSeasonalMwh = Math.max(0, def - importStepMax);
      if (etaGud > 0 && netDefForSeasonalMwh > 0) {
        reqH2CumMwh -= netDefForSeasonalMwh / etaGud;
        const dd = reqH2PeakMwh - reqH2CumMwh;
        if (dd > reqH2MaxDrawdownMwh) reqH2MaxDrawdownMwh = dd;
      }

      let disH2 = 0;
      if (gudStepMax > 0 && h2Soc > 0 && def > 0) {
        disH2 = Math.min(def, gudStepMax, h2Soc * etaGud);
        h2Soc -= disH2 / etaGud;
        if (h2Soc < h2MinMwh) h2MinMwh = h2Soc;
        gudElecOut += disH2;
        def -= disH2;
      }
      if (importStepMax > 0 && def > 0) {
        const imp = Math.min(def, importStepMax);
        crossBorderImportMwh += imp;
        def -= imp;
      }

      const domFirmMw = (disH2 + def) / dt;
      if (domFirmMw > domesticFirmPeakMw) {
        domesticFirmPeakMw = domFirmMw;
      }

      resAfter[i] = def;
      unserved += def;
      if (def > 0.05) {
        curConsec += 1;
        if (curConsec > maxConsec) maxConsec = curConsec;
        if (def / dt > peakBackupMw) {
          peakBackupMw = def / dt;
          peakBackupIdx = i;
        }
      } else {
        curConsec = 0;
      }
    } else {
      curConsec = 0;
    }
    batPct[i] = batMaxMwh > 0 ? (batSoc / batMaxMwh) * 100 : 0;
    h2Pct[i] = h2MaxMwh > 0 ? (h2Soc / h2MaxMwh) * 100 : 0;
  }

  // Zyklische H2-Jahresbilanz (1.1. vs. 31.12.)
  const h2EndMwh = h2Soc;
  const h2NetBalanceMwh = h2EndMwh - h2StartMwh;
  const h2NetImportMwh = Math.max(0, h2StartMwh - h2EndMwh);
  const h2CavernSwingMwh = Math.max(0, h2MaxMwhObs - h2MinMwh);

  // Kritischste Dunkelflautenfenster: Netto (7d OCGT) sowie Brutto (7d & 14d vor H2-GuD/Import/OCGT)
  const net7d = findMaxWindowSum(resAfter, 672);
  const gross7d = findMaxWindowSum(grossAfterShortTerm, 672);
  const gross14d = findMaxWindowSum(grossAfterShortTerm, 1344);
  const grossMax14dH2NeedTwh = etaGud > 0 ? gross14d.maxSum / 1e6 / etaGud : 0;

  // 4. Kostenberechnung: Gemeinsame Fixkosten + variable Betriebskosten, H2-Ausgleich, OCGT/CO2 & Importe
  const staticCosts = computeStaticStorageCosts(costRec, {
    batteryPowerGw: p.batteryPowerGw,
    batteryCapGwh: p.batteryCapGwh,
    utilityBatterySharePct: p.utilityBatterySharePct,
    electrolyzerGw: p.electrolyzerGw,
    h2CapTwh: p.h2CapTwh,
    h2ReconversionGw: p.h2ReconversionGw,
    waccPct: p.waccPct,
  });

  const uBat = costRec.technologies["utility battery"];
  const hBat = costRec.technologies["home battery"];
  const batUtilVomEur = batMix.utilityWeight * batDis * uBat.VOM;
  const batHomeVomEur = batMix.homeWeight * batDis * hBat.VOM;
  const phsVomEur = phsDis * phsTech.VOM;
  const ptgVomEur = ptgElecIn * ptgTech.VOM;
  const cavVomEur = h2In * cavTech.VOM;
  const gudVomEur = gudElecOut * gudTech.VOM;
  const storageVomEur = batUtilVomEur + batHomeVomEur + phsVomEur + ptgVomEur + cavVomEur + gudVomEur;

  const h2ReplenishmentEur = h2NetImportMwh * Math.max(0, p.h2ImportPriceEurMwh);

  const ocgtPkW = p.autoSizeBackupOcgt ? peakBackupMw * 1000 : 0;
  const backupCapexEur = ocgtPkW * ocgtTech.investment * annuityFactor(p.waccPct, ocgtTech.lifetime);
  const backupFomEur = ocgtPkW * ocgtTech.investment * (ocgtTech.FOM / 100);
  const backupVomEur = unserved * ocgtTech.VOM;
  const backupFuelMwhTh = ocgtTech.efficiency > 0 ? unserved / ocgtTech.efficiency : 0;

  // Ab 2045 klimaneutraler Brennstoff (grünes Gas/H2) zu realistischen Kosten statt fossilem Erdgas
  const effectiveBackupFuelPriceEurMwhTh =
    p.targetYear >= 2045
      ? Math.max(p.backupGasPriceEurMwhTh, p.h2ImportPriceEurMwh, GREEN_BACKUP_FUEL_MIN_EUR_MWH_TH)
      : Math.max(0, p.backupGasPriceEurMwhTh);
  const backupFuelEur = backupFuelMwhTh * effectiveBackupFuelPriceEurMwhTh;
  const gasCo2Factor = p.targetYear >= 2045 ? 0 : GAS_CO2_T_PER_MWH_TH;
  const residualCo2Tons = backupFuelMwhTh * gasCo2Factor;
  const backupCo2Eur = residualCo2Tons * Math.max(0, p.co2PriceEurPerTon);
  const backupTotalEur = backupCapexEur + backupFomEur + backupVomEur + backupFuelEur + backupCo2Eur;

  // Jährlichen H2-Importbedarf transparent inkl. Kosten ausweisen
  if (h2NetImportMwh > 50_000) {
    warnings.push(
      `Jährlicher H2-Importbedarf: ${(h2NetImportMwh / 1e6).toFixed(2)} TWh_th/a (${Math.round(h2ReplenishmentEur / 1e6)} Mio. €/a bei ${Math.round(p.h2ImportPriceEurMwh)} €/MWh) – Kaverne endet am 31.12. unter Startwert.`
    );
  }
  if (peakBackupMw / 1000 > 0.5) {
    const fuelHint =
      p.targetYear >= 2045
        ? ` (grüner Brennstoff: ${Math.round(effectiveBackupFuelPriceEurMwhTh)} €/MWh_th, 0 t CO₂)`
        : "";
    warnings.push(
      `Zusätzliches Backup-Kraftwerk (OCGT) von ${(peakBackupMw / 1000).toFixed(1)} GW über H2-GuD & Importe hinaus erforderlich${fuelHint}.`
    );
  }

  const crossBorderImportEur = crossBorderImportMwh * Math.max(0, p.importElectricityPriceEurMwh);

  const storageCapexBn = staticCosts.capexAnnualBnEur;
  const storageOpexBn = staticCosts.fomAnnualBnEur + (storageVomEur + h2ReplenishmentEur) / 1e9;
  const totalStorageBn = storageCapexBn + storageOpexBn;
  const totalSystemBn = totalStorageBn + (backupTotalEur + crossBorderImportEur) / 1e9;

  let totalDemand = 0;
  for (let i = 0; i < n; i += 1) totalDemand += demand[i];
  const h2ImportElecEquivMwh = Math.min(gudElecOut, h2NetImportMwh * etaGud);
  const domesticEeServed = Math.max(0, totalDemand - unserved - crossBorderImportMwh - h2ImportElecEquivMwh);

  return {
    count: n,
    demandArr: demand,
    eeRawArr: ee,
    resBeforeFlex: resBefore,
    resAfterFlex: resAfter,
    batterySocPct: batPct,
    h2SocPct: h2Pct,
    totalDemandTwh: totalDemand / 1e6,
    derivedFlexibleSectorSharePct: derived.flexSectorSharePct,
    derivedTotalSectorSharePct: derived.totalSectorSharePct,
    dsmMaxPowerGw,
    grossEeTwh: grossEe / 1e6,
    curtailedTwh: curt / 1e6,
    curtailedPct: grossEe > 0 ? (curt / grossEe) * 100 : 0,
    batteryDischargedTwh: batDis / 1e6,
    phsDischargedTwh: phsDis / 1e6,
    h2ProducedTwh: h2In / 1e6,
    h2CompressorElecTwh: compElecIn / 1e6,
    h2ReconvertedTwh: gudElecOut / 1e6,
    h2StartTwh: h2StartMwh / 1e6,
    h2EndTwh: h2EndMwh / 1e6,
    h2MinTwh: h2MinMwh / 1e6,
    h2MaxTwh: h2MaxMwhObs / 1e6,
    h2CavernSwingTwh: h2CavernSwingMwh / 1e6,
    requiredSeasonalH2Twh: reqH2MaxDrawdownMwh / 1e6,
    h2NetBalanceTwh: h2NetBalanceMwh / 1e6,
    h2NetImportTwh: h2NetImportMwh / 1e6,
    crossBorderImportTwh: crossBorderImportMwh / 1e6,
    unservedDeficitTwh: unserved / 1e6,
    residualCo2MioTons: residualCo2Tons / 1e6,
    usableEeSharePct: totalDemand > 0 ? (domesticEeServed / totalDemand) * 100 : 0,
    peakBackupGw: peakBackupMw / 1000,
    peakBackupIdx,
    peakBackupTimestampMs: gen.starts[peakBackupIdx] ?? gen.starts[0],
    grossPeakFirmNeedGw: grossPeakFirmNeedMw / 1000,
    grossPeakFirmTimestampMs: gen.starts[grossPeakFirmIdx] ?? gen.starts[0],
    domesticFirmPeakGw: domesticFirmPeakMw / 1000,
    annualFirmEnergyTwh: (gudElecOut + unserved) / 1e6,
    grossMax7dDeficitTwh: gross7d.maxSum / 1e6,
    grossMax14dDeficitTwh: gross14d.maxSum / 1e6,
    grossMax14dH2NeedTwh,
    grossMax14dStartIdx: gross14d.startIdx,
    grossMax14dTimestampMs: gen.starts[gross14d.startIdx] ?? gen.starts[0],
    max7dDeficitTwh: net7d.maxSum / 1e6,
    maxConsecutiveDeficitHours: maxConsec * dt,
    dunkelflauteStartIdx: net7d.startIdx,
    batteryCRate: cRateInfo.cRate,
    batteryDurationHours: cRateInfo.durationHours,
    warnings,
    batteryMix: batMix,
    costs: {
      batteryAnnualMioEur: staticCosts.batteryAnnualMioEur + (batUtilVomEur + batHomeVomEur) / 1e6,
      batteryUtilityAnnualMioEur: staticCosts.batteryUtilityAnnualMioEur + batUtilVomEur / 1e6,
      batteryHomeAnnualMioEur: staticCosts.batteryHomeAnnualMioEur + batHomeVomEur / 1e6,
      phsAnnualMioEur: staticCosts.phsAnnualMioEur + phsVomEur / 1e6,
      electrolysisAnnualMioEur: staticCosts.electrolysisAnnualMioEur + ptgVomEur / 1e6,
      h2CompressorAnnualMioEur: staticCosts.h2CompressorAnnualMioEur,
      h2CavernAnnualMioEur: staticCosts.h2CavernAnnualMioEur + cavVomEur / 1e6,
      h2GuDAnnualMioEur: staticCosts.h2GuDAnnualMioEur + gudVomEur / 1e6,
      h2ReplenishmentAnnualMioEur: h2ReplenishmentEur / 1e6,
      backupOcgtAnnualMioEur: backupTotalEur / 1e6,
      crossBorderImportAnnualMioEur: crossBorderImportEur / 1e6,
      capexAnnualBnEur: storageCapexBn,
      opexAnnualBnEur: storageOpexBn,
      totalStorageAnnualBnEur: totalStorageBn,
      totalSystemFlexAndBackupAnnualBnEur: totalSystemBn,
    },
  };
}

/**
 * Ermittelt über alle geladenen Wetterjahre automatisch:
 * - schlechtes Wetterjahr (niedrigster nutzbarer EE-Anteil)
 * - mittleres Wetterjahr (nächstgelegen zum 10-Jahres-Ø des nutzbaren EE-Anteils)
 * - optimales Wetterjahr (höchster nutzbarer EE-Anteil)
 * - Jahr mit dem größten Reserveleistungsbedarf (Inland)
 * - Jahr mit dem größten benötigten saisonalen H2-Speicherbedarf (Sequent-Peak)
 */
export function analyzeWeatherYearExtremes(
  seriesList: WeatherYearSeries[],
  rawNetzlastMwh: Float64Array,
  params: StorageScenarioParams,
  costRec: YearCostRecord
): WeatherYearExtremes | null {
  if (seriesList.length === 0) return null;

  const all: WeatherYearSummary[] = seriesList.map((series) => {
    const res = runQuarterHourSimulation(series, rawNetzlastMwh, params, costRec);
    return {
      weatherYear: series.weatherYear,
      usableEeSharePct: res.usableEeSharePct,
      grossEeTwh: res.grossEeTwh,
      curtailedTwh: res.curtailedTwh,
      annualFirmEnergyTwh: res.annualFirmEnergyTwh,
      domesticFirmPeakGw: res.domesticFirmPeakGw,
      grossPeakFirmNeedGw: res.grossPeakFirmNeedGw,
      grossPeakFirmTimestampMs: res.grossPeakFirmTimestampMs,
      peakBackupOcgtGw: res.peakBackupGw,
      requiredSeasonalH2Twh: res.requiredSeasonalH2Twh,
      grossMax14dDeficitTwh: res.grossMax14dDeficitTwh,
      grossMax14dH2NeedTwh: res.grossMax14dH2NeedTwh,
      grossMax14dTimestampMs: res.grossMax14dTimestampMs,
      h2CavernSwingTwh: res.h2CavernSwingTwh,
    };
  });

  const worst = all.reduce((a, b) =>
    b.usableEeSharePct < a.usableEeSharePct - 1e-6 ||
    (Math.abs(b.usableEeSharePct - a.usableEeSharePct) <= 1e-6 && b.annualFirmEnergyTwh > a.annualFirmEnergyTwh)
      ? b
      : a
  );
  const best = all.reduce((a, b) =>
    b.usableEeSharePct > a.usableEeSharePct + 1e-6 ||
    (Math.abs(b.usableEeSharePct - a.usableEeSharePct) <= 1e-6 && b.annualFirmEnergyTwh < a.annualFirmEnergyTwh)
      ? b
      : a
  );

  const meanUsableEeSharePct = all.reduce((acc, item) => acc + item.usableEeSharePct, 0) / all.length;
  const meanAnnualFirmEnergyTwh = all.reduce((acc, item) => acc + item.annualFirmEnergyTwh, 0) / all.length;
  const average = all.reduce((a, b) => {
    const diffA = Math.abs(a.usableEeSharePct - meanUsableEeSharePct);
    const diffB = Math.abs(b.usableEeSharePct - meanUsableEeSharePct);
    if (diffB < diffA - 1e-6) return b;
    if (Math.abs(diffB - diffA) <= 1e-6) {
      return Math.abs(b.annualFirmEnergyTwh - meanAnnualFirmEnergyTwh) <
        Math.abs(a.annualFirmEnergyTwh - meanAnnualFirmEnergyTwh)
        ? b
        : a;
    }
    return a;
  });

  const maxReservePower = all.reduce((a, b) => (b.domesticFirmPeakGw > a.domesticFirmPeakGw ? b : a));
  const maxStorageCapacity = all.reduce((a, b) => (b.requiredSeasonalH2Twh > a.requiredSeasonalH2Twh ? b : a));

  return {
    count: all.length,
    worst,
    average,
    best,
    meanUsableEeSharePct,
    maxReservePower,
    maxStorageCapacity,
    all,
  };
}

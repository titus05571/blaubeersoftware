import { H2 } from "@blueprintjs/core";
import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import { FONT } from "../baseline-analysis/smardDataModel";
import { getActiveScenario, finiteOrDefault } from "./scenarioStudioModel";
import {
  BATTERY_INIT_SOC_PCT,
  DSM_REBOUND_FACTOR,
  PHS_EXISTING_CAP_GWH,
  PHS_EXISTING_POWER_GW,
  buildParamsFromStudioScenario,
  computeBatteryMix,
  computeDerivedDemandMetrics,
  computeStaticStorageCosts,
  defaultCo2PriceForYear,
  evaluateBatteryCRate,
  fetchRealNetzlastMwh,
  fetchRealWeatherYearSeries,
  fetchAvailableWeatherYearsAndRef,
  fetchStorageCostCatalog,
  snapToCostYear,
  type StorageCostCatalog,
  type WeatherYearSeries,
} from "../dunkelflaute/dunkelflauteModel";
import { useQuarterHourSimulation } from "../dunkelflaute/useSimulationTasks";
import VerbrauchCsvBlock, { type CsvStatus } from "./VerbrauchCsvBlock";
import { clearEngineResourceCache } from "../../shared/engineResourceCache";
import { saveJsonWithDialog } from "../../shared/fileExport";

export type ScenarioParams = {
  scenario_id: string;
  name: string;
  target_year: number;
  weather_year: number;
  is_preset: boolean;
  justification: string;
  base_demand_twh: number;
  ev_millions: number;
  heat_pumps_millions: number;
  electrolysis_twh: number;
  flexibility_gw: number;
  pv_gw: number;
  wind_onshore_gw: number;
  wind_offshore_gw: number;
  biomass_gw: number;
  hydro_gw: number;
  battery_gwh: number;
  battery_power_gw: number;
  utility_battery_share_pct?: number;
  home_battery_share_pct?: number;
  battery_init_soc_pct?: number;
  battery_min_soc_pct?: number;
  phs_power_gw?: number;
  phs_cap_gwh?: number;
  electrolyzer_gw?: number;
  seasonal_h2_twh: number;
  h2_init_soc_pct?: number;
  seasonal_power_gw: number;
  reserve_gw: number;
  h2_import_price_eur_mwh?: number;
  sector_coupling_share_pct?: number;
  dsm_share_pct?: number;
  dsm_window_hours?: number;
  dsm_rebound_factor?: number;
  dsm_max_power_gw?: number;
  net_import_max_gw?: number;
  import_price_eur_mwh?: number;
  auto_size_backup_ocgt?: boolean;
  backup_gas_price_eur_mwh_th?: number;
  co2_price_eur_per_ton?: number;
  wacc_pct?: number;
  verbrauch_szenario?: "Min" | "Mittel" | "Max";
  verbrauch_basisjahr?: number;
  verbrauch_ev_anteil?: number | null;
  verbrauch_flex_anteil?: number | null;
};

export type ScenarioResult = {
  total_demand_twh: number;
  ee_share_pct: number;
  curtailment_twh: number;
  backup_twh: number;
  unserved_gwh: number;
  lol_hours: number;
  peak_backup_gw: number;
  max_dunkelflaute_twh: number;
  storage_supplied_twh: number;
  capex_bn: number;
  opex_bn: number;
  total_cost_bn: number;
  storage_total_cost_bn?: number;
  system_total_cost_bn?: number;
  cost_eur_per_mwh: number;
  generation_economics?: GenerationEconomics;
  generation_split_twh: { pv: number; wind_onshore: number; wind_offshore: number; bio_hydro: number };
  verbrauch?: {
    gesamt_twh?: number;
    lastspitze_gw?: number;
    ev_anteil?: number;
    flex_anteil?: number;
    wp_twh?: number | null;
    zeitstempel_geprueft?: boolean;
  };
};

export type GenerationEconomics = {
  available?: boolean;
  message?: string;
  generation_capex_total_bn: number;
  generation_annuity_bn: number;
  generation_opex_fix_bn: number;
  generation_opex_var_bn: number;
  generation_fuel_bn: number;
  generation_opex_bn: number;
  generation_total_cost_bn: number;
  by_technology: Record<string, {
    label: string;
    base_mw: number;
    target_mw: number;
    added_mw: number;
    capex_bn: number;
    annuity_bn_a: number;
    opex_fix_bn_a: number;
    opex_var_bn_a: number;
    fuel_bn_a: number;
    total_cost_bn_a: number;
  }>;
};

export type ScenarioRecord = {
  params: ScenarioParams;
  result: ScenarioResult;
  audit?: { run_id: string; provenance: { source_files: Array<{ path: string; sha256: string; size_bytes: number }>; assumptions: string[]; created_at: string } };
};

type QualityReport = { ready: boolean; errors: number; warnings: number; checked_at: string; checks: Array<{ severity: string; code?: string; message: string; file?: string }> };
type ScenarioVersion = { version_id: string; created_at: string; run_id: string; params: ScenarioParams; result: ScenarioResult };

type StudyTargetPkg = {
  scenario_id: string;
  name: string;
  target_year: number;
  p_inst_neu_mw: { pv: number; wind_onshore: number; wind_offshore: number };
};

type Props = {
  engineUrl: string;
  isActive?: boolean;
  scenarios: ScenarioRecord[];
  activeScenarioId: string;
  onSelectScenario: (id: string) => void;
  onScenarioSaved: (saved: ScenarioRecord) => void;
  onScenarioDeleted: (deletedId: string) => void;
  onReady?: () => void;
};

const CARD: CSSProperties = { background: "#ffffff", border: "1px solid #e2e8f0", borderRadius: 10, padding: "10px 14px" };
const BTN: CSSProperties = { padding: "5px 10px", fontSize: 12, borderRadius: 6, border: "1px solid #cbd5e1", background: "#fff", cursor: "pointer", fontWeight: 600, fontFamily: FONT };
const INFO_STRIP: CSSProperties = { fontSize: 11, color: "#475569", background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 6, padding: "4px 8px" };
const fmt1 = (v: number) => v.toLocaleString("de-DE", { maximumFractionDigits: 1 });
const fmt2 = (v: number) => v.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmt0 = (v: number) => v.toLocaleString("de-DE", { maximumFractionDigits: 0 });
const num = finiteOrDefault;

function SliderRow({
  label, value, min, max, step = 1, unit, onChange,
}: {
  label: string; value: number; min: number; max: number; step?: number; unit: string; onChange: (v: number) => void;
}) {
  const [editingValue, setEditingValue] = useState(false);
  const [inputValue, setInputValue] = useState(String(value));

  useEffect(() => {
    if (!editingValue) setInputValue(String(value));
  }, [value, editingValue]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 1 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, fontSize: 11.5, color: "#334155" }}>
        <span>{label}</span>
        <label style={{ display: "flex", alignItems: "center", gap: 4, color: "#0f172a", fontWeight: 700, whiteSpace: "nowrap" }}>
          <input
            type="number"
            aria-label={label + " direkt eingeben"}
            min={min}
            max={max}
            step={step}
            value={editingValue ? inputValue : String(value)}
            onFocus={(event) => {
              setEditingValue(true);
              setInputValue(String(value));
              event.currentTarget.select();
            }}
            onChange={(event) => {
              setInputValue(event.currentTarget.value);
              const nextValue = event.currentTarget.valueAsNumber;
              if (Number.isFinite(nextValue)) onChange(nextValue);
            }}
            onBlur={() => {
              const parsed = Number(inputValue.replace(",", "."));
              if (Number.isFinite(parsed)) onChange(parsed);
              setInputValue(String(Number.isFinite(parsed) ? parsed : value));
              setEditingValue(false);
            }}
            style={{ width: 82, boxSizing: "border-box", padding: "2px 4px", border: "1px solid #cbd5e1", borderRadius: 5, color: "#0f172a", font: "inherit", textAlign: "right" }}
          />
          <span>{unit}</span>
        </label>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        style={{ width: "100%", height: 14, margin: 0, accentColor: "#2563eb", cursor: "pointer" }}
      />
    </div>
  );
}

export default function ScenarioStudioView({
  engineUrl,
  isActive = true,
  scenarios,
  activeScenarioId,
  onSelectScenario,
  onScenarioSaved,
  onScenarioDeleted,
  onReady,
}: Props) {
  const activeRecord = getActiveScenario(scenarios, activeScenarioId);
  const [draft, setDraft] = useState<ScenarioParams | null>(activeRecord ? activeRecord.params : null);
  const [liveResult, setLiveResult] = useState<ScenarioResult | null>(activeRecord ? activeRecord.result : null);
  const [studyTargets, setStudyTargets] = useState<StudyTargetPkg[]>([]);
  const [weatherYears, setWeatherYears] = useState<number[]>([2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025]);
  const [weatherYearsConfirmed, setWeatherYearsConfirmed] = useState(false);
  const [csvConsumptionStatus, setCsvConsumptionStatus] = useState<CsvStatus>({ ready: false });
  const [costCatalog, setCostCatalog] = useState<StorageCostCatalog | null>(null);
  const [refCaps, setRefCaps] = useState<{ refPvGw: number; refWindOnGw: number; refWindOffGw: number } | null>(null);
  const [netzlastMwh, setNetzlastMwh] = useState<Float64Array | null>(null);
  const [genSeries, setGenSeries] = useState<WeatherYearSeries | null>(null);
  const [costError, setCostError] = useState<string>("");
  const [csvNote, setCsvNote] = useState<string>("");
  const [isDirty, setIsDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [strictDataQuality, setStrictDataQuality] = useState(false);
  const [qualityReport, setQualityReport] = useState<QualityReport | null>(null);
  const [history, setHistory] = useState<ScenarioVersion[]>([]);
  const [runAudit, setRunAudit] = useState<ScenarioRecord["audit"]>();
  const [showHistory, setShowHistory] = useState(false);
  const [auditMessage, setAuditMessage] = useState("");
  const [initialLoads, setInitialLoads] = useState({ evaluation: false, costs: false, netzlast: false, generation: false });
  const [generationCostState, setGenerationCostState] = useState<{
    key: string;
    data?: GenerationEconomics;
    error?: string;
    loading?: boolean;
  } | null>(null);

  useEffect(() => {
    if (!engineUrl) return;
    let cancelled = false;

    fetchAvailableWeatherYearsAndRef(engineUrl)
      .then((d) => {
        if (cancelled) return;
        if (d.scenarios) setStudyTargets(d.scenarios);
        if (d.years.length) {
          setWeatherYears(d.years);
          setWeatherYearsConfirmed(true);
        }
        setRefCaps({ refPvGw: d.refPvGw, refWindOnGw: d.refWindOnGw, refWindOffGw: d.refWindOffGw });
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setInitialLoads((state) => ({ ...state, evaluation: true }));
      });

    fetchStorageCostCatalog(engineUrl)
      .then((cat) => !cancelled && setCostCatalog(cat))
      .catch((err) => !cancelled && setCostError(String(err)))
      .finally(() => {
        if (!cancelled) setInitialLoads((state) => ({ ...state, costs: true }));
      });

    fetchRealNetzlastMwh(engineUrl)
      .then((nl) => !cancelled && setNetzlastMwh(nl))
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setInitialLoads((state) => ({ ...state, netzlast: true }));
      });

    return () => {
      cancelled = true;
    };
  }, [engineUrl]);

  useEffect(() => {
    if (!engineUrl || !initialLoads.evaluation || initialLoads.generation) return;
    if (!refCaps || !weatherYearsConfirmed || weatherYears.length === 0) {
      setInitialLoads((state) => (state.generation ? state : { ...state, generation: true }));
      return;
    }

    let cancelled = false;
    const effWy = weatherYears.includes(draft?.weather_year ?? 2023)
      ? draft?.weather_year ?? 2023
      : weatherYears[weatherYears.length - 1] ?? 2023;
    fetchRealWeatherYearSeries(engineUrl, effWy, refCaps)
      .then((series) => !cancelled && setGenSeries(series))
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setInitialLoads((state) => (state.generation ? state : { ...state, generation: true }));
      });
    return () => {
      cancelled = true;
    };
  }, [engineUrl, initialLoads.evaluation, initialLoads.generation, refCaps, weatherYearsConfirmed, weatherYears, draft?.weather_year]);

  useEffect(() => {
    if (activeRecord) {
      setDraft({ ...activeRecord.params });
      setLiveResult(activeRecord.result);
      setIsDirty(false);
    }
  }, [activeRecord?.params.scenario_id, activeRecord]);

  const draftWeatherYear = draft?.weather_year ?? 2023;
  useEffect(() => {
    if (!refCaps || !initialLoads.generation) return;
    const effectiveYear = weatherYears.includes(draftWeatherYear)
      ? draftWeatherYear
      : weatherYears[weatherYears.length - 1] ?? 2023;
    if (genSeries?.weatherYear === effectiveYear) return;
    let cancelled = false;
    fetchRealWeatherYearSeries(engineUrl, effectiveYear, refCaps)
      .then((series) => !cancelled && setGenSeries(series))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [engineUrl, draftWeatherYear, refCaps, weatherYears, initialLoads.generation, genSeries?.weatherYear]);

  useEffect(() => {
    if (!engineUrl) return;
    let cancelled = false;
    fetch(engineUrl + "/platform/data-quality")
      .then((response) => response.json())
      .then((report: QualityReport) => { if (!cancelled) setQualityReport(report); })
      .catch(() => { if (!cancelled) setQualityReport(null); });
    return () => { cancelled = true; };
  }, [engineUrl]);

  useEffect(() => {
    if (!engineUrl || !activeRecord) return;
    let cancelled = false;
    fetch(engineUrl + "/scenarios/" + encodeURIComponent(activeRecord.params.scenario_id) + "/history")
      .then((response) => response.json())
      .then(async (value: { versions?: ScenarioVersion[] }) => {
        if (cancelled) return;
        const versions = value.versions ?? [];
        setHistory(versions);
        if (versions[0]) {
          const reportResponse = await fetch(engineUrl + "/simulation-runs/" + encodeURIComponent(versions[0].run_id) + "/report");
          if (reportResponse.ok && !cancelled) {
            const report = await reportResponse.json();
            setRunAudit({ run_id: report.run_id, provenance: report.provenance });
          }
        } else {
          setRunAudit(undefined);
        }
      })
      .catch(() => { if (!cancelled) setHistory([]); });
    return () => { cancelled = true; };
  }, [engineUrl, activeRecord?.params.scenario_id, activeRecord?.result]);

  // Identische 15-Min-Simulation wie im Modul "Speicher & Dunkelflaute" (live bei jeder Regleränderung)
  const liveSimInputs = useMemo(() => {
    if (!draft || !liveResult || !costCatalog || !genSeries || !netzlastMwh) return null;
    const sp = buildParamsFromStudioScenario({ params: draft, result: liveResult }, costCatalog);
    const rec = costCatalog.data[String(sp.targetYear)];
    if (!rec) return null;
    return { sp, rec };
  }, [draft, liveResult, costCatalog, genSeries, netzlastMwh]);

  const liveTask = useQuarterHourSimulation(
    genSeries,
    netzlastMwh,
    isActive ? liveSimInputs?.sp ?? null : null,
    isActive ? liveSimInputs?.rec ?? null : null,
  );
  const liveSimulation = liveTask?.result ?? null;
  const liveTaskPending = Boolean(isActive && liveSimInputs && (!liveTask || liveTask.pending || liveTask.params !== liveSimInputs.sp || liveTask.gen !== genSeries));

  const liveSim = useMemo(() => {
    if (!liveTask || !liveSimulation) return null;
    const sim = liveSimulation;
    const appliedParams = liveTask.params;
    const appliedGen = liveTask.gen;
    let lolSteps = 0;
    for (let i = 0; i < sim.count; i += 1) {
      if (sim.resAfterFlex[i] > 0.05) lolSteps += 1;
    }

    const pvRatio = appliedGen.refPvCapGw > 0 ? appliedParams.pvGw / appliedGen.refPvCapGw : 0;
    const wonRatio = appliedGen.refWindOnCapGw > 0 ? appliedParams.windOnGw / appliedGen.refWindOnCapGw : 0;
    const woffRatio = appliedGen.refWindOffCapGw > 0 ? appliedParams.windOffGw / appliedGen.refWindOffCapGw : 0;
    let pvMwh = 0;
    let wonMwh = 0;
    let woffMwh = 0;
    let bioHydroMwh = 0;
    for (let i = 0; i < appliedGen.count; i += 1) {
      pvMwh += appliedGen.pvRefGw[i] * pvRatio * 250.0;
      wonMwh += appliedGen.windOnRefGw[i] * wonRatio * 250.0;
      woffMwh += appliedGen.windOffRefGw[i] * woffRatio * 250.0;
      bioHydroMwh += (appliedGen.bioOtherGw[i] + appliedGen.hydroGw[i]) * 250.0;
    }

    return {
      sim,
      lolHours: lolSteps * 0.25,
      storageSuppliedTwh: sim.batteryDischargedTwh + sim.phsDischargedTwh + sim.h2ReconvertedTwh,
      genSplitTwh: {
        pv: pvMwh / 1e6,
        wind_onshore: wonMwh / 1e6,
        wind_offshore: woffMwh / 1e6,
        bio_hydro: bioHydroMwh / 1e6,
      },
    };
  }, [liveSimulation, liveTask?.params, liveTask?.gen]);

  const generationCostRequestKey = draft
    ? JSON.stringify({
        target_year: draft.target_year,
        weather_year: draft.weather_year,
        target_capacities_mw: {
          pv: draft.pv_gw * 1000,
          wind_onshore: draft.wind_onshore_gw * 1000,
          wind_offshore: draft.wind_offshore_gw * 1000,
          biomass: draft.biomass_gw * 1000,
          hydro: draft.hydro_gw * 1000,
        },
      })
    : "";
  const hasLiveSimulation = Boolean(liveSim);

  useEffect(() => {
    if (!engineUrl || !generationCostRequestKey || !hasLiveSimulation) return;
    const controller = new AbortController();
    const requestKey = generationCostRequestKey;
    const timer = window.setTimeout(() => {
      setGenerationCostState({ key: requestKey, loading: true });
      fetch(engineUrl + "/generation-costs/evaluate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: requestKey,
        signal: controller.signal,
      })
        .then(async (res) => {
          const body = await res.json();
          if (!res.ok) throw new Error(typeof body?.detail === "string" ? body.detail : "Erzeugungskosten konnten nicht berechnet werden.");
          return body as GenerationEconomics;
        })
        .then((data) => {
          if (!controller.signal.aborted) setGenerationCostState({ key: requestKey, data });
        })
        .catch((cause) => {
          if (!controller.signal.aborted) {
            setGenerationCostState({ key: requestKey, error: cause instanceof Error ? cause.message : String(cause) });
          }
        });
    }, 140);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [engineUrl, generationCostRequestKey, hasLiveSimulation]);

  const currentGenerationCostState = generationCostState?.key === generationCostRequestKey ? generationCostState : null;
  const generationEconomics = currentGenerationCostState?.data ?? (!isDirty ? liveResult?.generation_economics : undefined);

  useEffect(() => {
    if (activeRecord && Object.values(initialLoads).every(Boolean)) onReady?.();
  }, [activeRecord, initialLoads, onReady]);

  const updateCsvConsumptionStatus = useCallback((status: CsvStatus) => {
    setCsvConsumptionStatus((prev) =>
      prev.ready === status.ready && prev.gesamtTwh === status.gesamtTwh ? prev : status,
    );
  }, []);

  if (costError) {
    return <div style={{ padding: 24, color: "#dc2626", fontWeight: 600 }}>Kostendatei-Fehler: {costError}</div>;
  }
  if (!draft || !liveResult || !costCatalog) {
    return <div style={{ padding: 24 }}>Lade Szenarien &amp; Original-Kostendateien (costs_*.csv) …</div>;
  }

  const availableCostYears = costCatalog.years;
  const cYear = snapToCostYear(draft.target_year, availableCostYears);
  const costRec = costCatalog.data[String(cYear)];

  const update = <K extends keyof ScenarioParams>(key: K, val: ScenarioParams[K]) => {
    setDraft((prev) => (prev ? { ...prev, [key]: val } : prev));
    setIsDirty(true);
  };

  const patchCsvConsumption = (patch: Partial<ScenarioParams>) => {
    setDraft((prev) => (prev ? { ...prev, ...patch } : prev));
    setIsDirty(true);
  };

  const handleTargetYearChange = (yr: number) => {
    const defaultUtil = costCatalog.data[String(yr)].defaultUtilitySharePct;
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            target_year: yr,
            utility_battery_share_pct: defaultUtil,
            home_battery_share_pct: Math.round((100 - defaultUtil) * 10) / 10,
            co2_price_eur_per_ton: defaultCo2PriceForYear(yr),
          }
        : prev
    );
    setIsDirty(true);
  };

  // Einziger zusammengefasster Batterie-Mix-Regler (Großbatterien <-> Heimspeicher = 100 %)
  const handleBatteryMixChange = (val: number) => {
    const u = Math.round(Math.max(0, Math.min(100, val)) * 10) / 10;
    setDraft((prev) =>
      prev ? { ...prev, utility_battery_share_pct: u, home_battery_share_pct: Math.round((100 - u) * 10) / 10 } : prev
    );
    setIsDirty(true);
  };

  // Hält Stromspeicher-Elektrolyse im Frontend (electrolyzer_gw) & Backend (seasonal_power_gw) exakt synchron
  const handleElectrolyzerPowerChange = (gw: number) => {
    setDraft((prev) => (prev ? { ...prev, electrolyzer_gw: gw, seasonal_power_gw: gw } : prev));
    setIsDirty(true);
  };

  const handleWriteMixToCsv = async () => {
    const utilPct = num(draft.utility_battery_share_pct, costRec.defaultUtilitySharePct);
    setCsvNote("Schreibe Batterie-Mix in " + costRec.csvFile + " …");
    try {
      const res = await fetch(engineUrl + "/storage-costs/update-csv", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ year: cYear, utility_share_pct: utilPct }),
      });
      const info = await res.json();
      if (info.status === "ok") {
        clearEngineResourceCache(engineUrl);
        setCostCatalog(await fetchStorageCostCatalog(engineUrl));
        setCsvNote("CSV aktualisiert: " + String(info.updated_in_raw || info.exported_to));
      } else {
        setCsvNote("CSV-Update meldete: " + String(info.message || info.status));
      }
    } catch (e) {
      setCsvNote("Fehler beim CSV-Schreiben: " + String(e));
    }
  };

  const applyStudyTarget = (pkg: StudyTargetPkg) => {
    const validYr = snapToCostYear(pkg.target_year, availableCostYears);
    const defaultUtil = costCatalog.data[String(validYr)].defaultUtilitySharePct;
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            target_year: validYr,
            utility_battery_share_pct: defaultUtil,
            home_battery_share_pct: Math.round((100 - defaultUtil) * 10) / 10,
            co2_price_eur_per_ton: defaultCo2PriceForYear(validYr),
            pv_gw: Math.round(pkg.p_inst_neu_mw.pv / 1000),
            wind_onshore_gw: Math.round(pkg.p_inst_neu_mw.wind_onshore / 1000),
            wind_offshore_gw: Math.round(pkg.p_inst_neu_mw.wind_offshore / 1000),
          }
        : prev
    );
    setIsDirty(true);
  };

  const handleClone = () => {
    setDraft({ ...draft, scenario_id: "custom-" + String(Date.now()).slice(-6), name: draft.name + " (Variante)", is_preset: false });
    setIsDirty(true);
  };

  // Automatisch aus Block 1 abgeleitete Sektorkopplung & DSM-Flottenleistung
  const dsmShare = num(draft.dsm_share_pct, 30);
  const derivedDemand = computeDerivedDemandMetrics(
    draft.base_demand_twh,
    draft.ev_millions,
    draft.heat_pumps_millions,
    draft.electrolysis_twh,
    dsmShare
  );

  const utilShare = num(draft.utility_battery_share_pct, costRec.defaultUtilitySharePct);
  const batMix = computeBatteryMix(costRec, utilShare);
  const cRateInfo = evaluateBatteryCRate(draft.battery_power_gw, draft.battery_gwh);

  const ptgGw = num(draft.electrolyzer_gw, draft.seasonal_power_gw);
  const wacc = num(draft.wacc_pct, 6.0);
  const h2ImportPrice = num(draft.h2_import_price_eur_mwh, 100);
  const netImportMaxGw = num(draft.net_import_max_gw, 12);
  const co2Price = num(draft.co2_price_eur_per_ton, defaultCo2PriceForYear(cYear));
  const autoSizeOcgt = draft.auto_size_backup_ocgt ?? true;

  // Fallback-Fixkosten, solange die Zeitreihe beim Erststart noch kurz nachlädt
  const staticCosts = computeStaticStorageCosts(costRec, {
    batteryPowerGw: draft.battery_power_gw,
    batteryCapGwh: draft.battery_gwh,
    utilityBatterySharePct: utilShare,
    electrolyzerGw: ptgGw,
    h2CapTwh: draft.seasonal_h2_twh,
    h2ReconversionGw: draft.reserve_gw,
    waccPct: wacc,
  });

  const handleSave = async () => {
    setSaving(true);
    try {
      const payload: ScenarioParams = {
        ...(draft.is_preset
          ? { ...draft, scenario_id: "custom-" + String(Date.now()).slice(-6), name: draft.name + " (Eigene Variante)", is_preset: false }
          : draft),
        target_year: cYear,
        utility_battery_share_pct: batMix.utilitySharePct,
        home_battery_share_pct: batMix.homeSharePct,
        battery_init_soc_pct: BATTERY_INIT_SOC_PCT,
        phs_power_gw: PHS_EXISTING_POWER_GW,
        phs_cap_gwh: PHS_EXISTING_CAP_GWH,
        electrolyzer_gw: ptgGw,
        seasonal_power_gw: ptgGw,
        h2_import_price_eur_mwh: h2ImportPrice,
        sector_coupling_share_pct: Math.round(derivedDemand.flexSectorSharePct * 10) / 10,
        dsm_share_pct: dsmShare,
        dsm_window_hours: num(draft.dsm_window_hours, 24),
        dsm_rebound_factor: DSM_REBOUND_FACTOR,
        net_import_max_gw: netImportMaxGw,
        import_price_eur_mwh: num(draft.import_price_eur_mwh, 120),
        auto_size_backup_ocgt: autoSizeOcgt,
        backup_gas_price_eur_mwh_th: num(draft.backup_gas_price_eur_mwh_th, 35),
        co2_price_eur_per_ton: co2Price,
        wacc_pct: wacc,
      };
      const liveSystemCostBn = liveSim && generationEconomics && generationEconomics.available !== false
        ? liveSim.sim.costs.totalSystemFlexAndBackupAnnualBnEur + generationEconomics.generation_total_cost_bn
        : null;
      const requestBody = {
        ...payload,
        require_clean_data: strictDataQuality,
        ...(liveSim ? {
          studio_metrics: {
            total_demand_twh: liveSim.sim.totalDemandTwh,
            usable_ee_share_pct: liveSim.sim.usableEeSharePct,
            curtailment_twh: liveSim.sim.curtailedTwh,
            unserved_gwh: liveSim.sim.unservedDeficitTwh * 1000,
            lol_hours: liveSim.lolHours,
            ...(liveSystemCostBn !== null ? {
              system_total_cost_bn: liveSystemCostBn,
              cost_eur_per_mwh: liveSim.sim.totalDemandTwh > 0
                ? (liveSystemCostBn * 1000) / liveSim.sim.totalDemandTwh
                : 0,
            } : {}),
          },
        } : {}),
      };
      const res = await fetch(engineUrl + "/scenarios/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(requestBody),
      });
      if (!res.ok) {
        const errorBody = await res.json().catch(() => ({}));
        throw new Error(typeof errorBody.detail === "string" ? errorBody.detail : "Speichern fehlgeschlagen: " + JSON.stringify(errorBody.detail ?? errorBody));
      }
      const saved: ScenarioRecord = await res.json();
      setRunAudit(saved.audit);
      setAuditMessage("");

      const syncedResult: ScenarioResult = liveSim
        ? {
            ...saved.result,
            total_demand_twh: liveSim.sim.totalDemandTwh,
            ee_share_pct: liveSim.sim.usableEeSharePct,
            curtailment_twh: liveSim.sim.curtailedTwh,
            backup_twh: liveSim.sim.unservedDeficitTwh,
            unserved_gwh: liveSim.sim.unservedDeficitTwh * 1000,
            lol_hours: liveSim.lolHours,
            peak_backup_gw: liveSim.sim.peakBackupGw,
            max_dunkelflaute_twh: liveSim.sim.max7dDeficitTwh,
            storage_supplied_twh: liveSim.storageSuppliedTwh,
            capex_bn: liveSim.sim.costs.capexAnnualBnEur,
            opex_bn: liveSim.sim.costs.opexAnnualBnEur,
            total_cost_bn: liveSim.sim.costs.totalSystemFlexAndBackupAnnualBnEur,
            storage_total_cost_bn: liveSim.sim.costs.totalStorageAnnualBnEur,
            system_total_cost_bn:
              liveSim.sim.costs.totalSystemFlexAndBackupAnnualBnEur + (saved.result.generation_economics?.generation_total_cost_bn ?? 0),
            cost_eur_per_mwh:
              liveSim.sim.totalDemandTwh > 0
                ? ((liveSim.sim.costs.totalSystemFlexAndBackupAnnualBnEur + (saved.result.generation_economics?.generation_total_cost_bn ?? 0)) * 1e9) / (liveSim.sim.totalDemandTwh * 1e6)
                : saved.result.cost_eur_per_mwh,
            generation_split_twh: liveSim.genSplitTwh,
          }
        : saved.result;

      // Behalte neue Studio-Felder auch dann bei, falls das Backend sie noch nicht im Pydantic-Response zurückspiegelt
      const mergedSaved: ScenarioRecord = {
        ...saved,
        result: syncedResult,
        params: {
          ...payload,
          ...saved.params,
          utility_battery_share_pct: saved.params.utility_battery_share_pct ?? payload.utility_battery_share_pct,
          home_battery_share_pct: saved.params.home_battery_share_pct ?? payload.home_battery_share_pct,
          battery_init_soc_pct: BATTERY_INIT_SOC_PCT,
          phs_power_gw: PHS_EXISTING_POWER_GW,
          phs_cap_gwh: PHS_EXISTING_CAP_GWH,
          electrolyzer_gw: saved.params.electrolyzer_gw ?? payload.electrolyzer_gw,
          seasonal_power_gw: saved.params.seasonal_power_gw ?? payload.seasonal_power_gw,
          h2_import_price_eur_mwh: saved.params.h2_import_price_eur_mwh ?? payload.h2_import_price_eur_mwh,
          dsm_rebound_factor: DSM_REBOUND_FACTOR,
          net_import_max_gw: saved.params.net_import_max_gw ?? payload.net_import_max_gw,
          import_price_eur_mwh: saved.params.import_price_eur_mwh ?? payload.import_price_eur_mwh,
          auto_size_backup_ocgt: saved.params.auto_size_backup_ocgt ?? payload.auto_size_backup_ocgt,
          backup_gas_price_eur_mwh_th: saved.params.backup_gas_price_eur_mwh_th ?? payload.backup_gas_price_eur_mwh_th,
          co2_price_eur_per_ton: saved.params.co2_price_eur_per_ton ?? payload.co2_price_eur_per_ton,
        },
      };

      setDraft(mergedSaved.params);
      setLiveResult(mergedSaved.result);
      setIsDirty(false);
      onScenarioSaved(mergedSaved);
      const qualityResponse = await fetch(engineUrl + "/platform/data-quality");
      if (qualityResponse.ok) setQualityReport(await qualityResponse.json());
    } catch (error) {
      setAuditMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (draft.is_preset) return;
    await fetch(engineUrl + "/scenarios/" + draft.scenario_id, { method: "DELETE" });
    onScenarioDeleted(draft.scenario_id);
  };

  const exportRunReport = async (runId: string) => {
    const response = await fetch(engineUrl + "/simulation-runs/" + encodeURIComponent(runId) + "/report");
    if (!response.ok) throw new Error("Der Prüfbericht konnte nicht geladen werden.");
    const report = await response.json();
    setRunAudit({ run_id: report.run_id, provenance: report.provenance });
    await saveJsonWithDialog("Simulations-Prüfbericht speichern", `Pruefbericht_${runId.slice(0, 8)}.json`, { ...report, quality: qualityReport }, "scenario-studio");
  };

  const r = liveResult;
  const sim = liveSim?.sim ?? null;
  const eeSharePct = sim ? sim.usableEeSharePct : r.ee_share_pct;
  const curtailTwh = sim ? sim.curtailedTwh : r.curtailment_twh;
  const lolHours = liveSim ? liveSim.lolHours : r.lol_hours;
  const maxDfTwh = sim ? sim.max7dDeficitTwh : r.max_dunkelflaute_twh;
  const peakBackupGw = sim ? sim.peakBackupGw : r.peak_backup_gw;
  const unservedTwh = sim ? sim.unservedDeficitTwh : r.backup_twh;
  const genSplit = liveSim ? liveSim.genSplitTwh : r.generation_split_twh;
  const storageSuppliedTwh = liveSim ? liveSim.storageSuppliedTwh : r.storage_supplied_twh;
  const storageTotalBn = sim ? sim.costs.totalStorageAnnualBnEur : staticCosts.totalStaticStorageAnnualBnEur;
  const systemFlexBackupBn = sim ? sim.costs.totalSystemFlexAndBackupAnnualBnEur : staticCosts.totalStaticStorageAnnualBnEur;
  const generationTotalBn = generationEconomics?.available === false ? undefined : generationEconomics?.generation_total_cost_bn;
  const systemTotalBn = generationTotalBn === undefined ? undefined : systemFlexBackupBn + generationTotalBn;

  return (
    <div style={{ padding: "12px 20px", height: "100%", boxSizing: "border-box", display: "flex", flexDirection: "column", gap: 10, fontFamily: FONT, color: "#0f172a", overflow: "hidden" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, flexShrink: 0 }}>
        <H2 style={{ margin: 0, fontSize: 17 }}>Szenario-Studio</H2>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <select
            value={draft.scenario_id}
            onChange={(e) => onSelectScenario(e.target.value)}
            style={{ padding: "5px 10px", borderRadius: 6, border: "1px solid #93c5fd", background: "#eff6ff", fontWeight: 700, fontSize: 12, maxWidth: 360 }}
          >
            {!scenarios.some((s) => s.params.scenario_id === draft.scenario_id) && (
              <option value={draft.scenario_id}>{draft.name} (ungespeichert)</option>
            )}
            {scenarios.map((s) => (
              <option key={s.params.scenario_id} value={s.params.scenario_id}>
                {s.params.is_preset ? "Vorlage: " : "Szenario: "}
                {s.params.name}
              </option>
            ))}
          </select>
          <button type="button" onClick={handleClone} style={BTN}>+ Als Variante abzweigen</button>
          {!draft.is_preset && (
            <button type="button" onClick={handleDelete} style={{ ...BTN, borderColor: "#fecaca", background: "#fef2f2", color: "#dc2626" }}>Löschen</button>
          )}
          <button
            type="button"
            onClick={handleSave}
            disabled={saving || liveTaskPending}
            style={{ ...BTN, border: "none", background: isDirty ? "#2563eb" : "#0f172a", color: "#fff" }}
          >
            {saving ? "Simuliere …" : liveTaskPending ? "Berechne …" : isDirty ? "▶ Simulieren & speichern" : "✓ Gespeichert"}
          </button>
        </div>
      </div>

      <div style={{ ...CARD, display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, fontSize: 11.5 }}>
        <strong>Datenprüfung</strong>
        <span style={{ color: qualityReport?.ready ? "#15803d" : "#b45309" }}>
          {qualityReport ? `${qualityReport.errors} kritische Befunde · ${qualityReport.warnings} Hinweise` : "Prüfung nicht verfügbar"}
        </span>
        <label style={{ display: "flex", alignItems: "center", gap: 5, color: "#334155" }}>
          <input type="checkbox" checked={strictDataQuality} onChange={(event) => setStrictDataQuality(event.target.checked)} />
          Bei kritischen Datenfehlern blockieren
        </label>
        <span role="status" aria-live="polite" style={{ minWidth: 130, color: "#64748b" }}>
          {liveTaskPending ? "Live-Ergebnis wird aktualisiert …" : ""}
        </span>
        <button type="button" onClick={() => setShowHistory((value) => !value)} style={BTN}>
          {showHistory ? "Versionsverlauf ausblenden" : `Versionsverlauf (${history.length})`}
        </button>
        {(runAudit ?? activeRecord?.audit) && (
          <button type="button" style={BTN} onClick={() => void exportRunReport((runAudit ?? activeRecord?.audit)!.run_id)}>Prüfbericht exportieren</button>
        )}
        {(runAudit ?? activeRecord?.audit) && <details style={{ flexBasis: "100%", color: "#475569" }}>
          <summary>Lauf {(runAudit ?? activeRecord?.audit)!.run_id.slice(0, 8)} · {(runAudit ?? activeRecord?.audit)!.provenance.source_files.length} Quellen · Modellannahmen</summary>
          {(runAudit ?? activeRecord?.audit)!.provenance.assumptions.map((assumption) => <div key={assumption}>• {assumption}</div>)}
          {(runAudit ?? activeRecord?.audit)!.provenance.source_files.map((source) => <div key={source.path}>{source.path} · SHA-256 {source.sha256}</div>)}
        </details>}
        {qualityReport?.checks.some((check) => check.severity !== "ok") && (
          <details style={{ flexBasis: "100%", color: "#475569" }}>
            <summary>Prüfbefunde anzeigen</summary>
            {qualityReport.checks.filter((check) => check.severity !== "ok").map((check, index) => (
              <div key={`${check.code ?? check.message}-${index}`}>{check.severity.toUpperCase()}: {check.file ? `${check.file} · ` : ""}{check.message}</div>
            ))}
          </details>
        )}
        {showHistory && <div style={{ flexBasis: "100%", borderTop: "1px solid #e2e8f0", paddingTop: 7 }}>
          {history.length === 0 ? "Für dieses Szenario gibt es noch keinen gespeicherten Lauf." : history.map((version, index) => (
            <div key={version.version_id} style={{ display: "flex", flexWrap: "wrap", gap: 8, padding: "3px 0", color: "#475569" }}>
              <strong>Version {history.length - index}</strong><span>{version.created_at}</span><span>Lauf {version.run_id.slice(0, 8)}</span>
              <button type="button" style={{ ...BTN, padding: "2px 6px" }} onClick={() => void exportRunReport(version.run_id)}>Bericht</button>
              {index < history.length - 1 && <span>Änderungen zu vorheriger Version: {Object.keys(version.params).filter((key) => JSON.stringify(version.params[key as keyof ScenarioParams]) !== JSON.stringify(history[index + 1].params[key as keyof ScenarioParams])).join(", ") || "keine Parameteränderung"}</span>}
            </div>
          ))}
        </div>}
      </div>
      {auditMessage && <div role="alert" style={{ background: "#fef2f2", border: "1px solid #fecaca", color: "#991b1b", borderRadius: 7, padding: "6px 10px", fontSize: 11.5 }}>{auditMessage}</div>}

      {csvNote && (
        <div style={{ background: "#dcfce7", color: "#166534", padding: "4px 12px", borderRadius: 6, fontSize: 11.5, fontWeight: 600, flexShrink: 0 }}>
          {csvNote}
        </div>
      )}

      {sim && sim.warnings.length > 0 && (
        <div style={{ background: "#fffbeb", border: "1px solid #fde68a", color: "#92400e", borderRadius: 8, padding: "6px 12px", fontSize: 11.5, display: "flex", flexWrap: "wrap", gap: "4px 16px", flexShrink: 0 }}>
          {sim.warnings.map((w, idx) => (
            <span key={idx}>⚠ {w}</span>
          ))}
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: 10, flexShrink: 0 }}>
        <div style={{ ...CARD, background: eeSharePct >= 79.95 ? "#f0fdf4" : "#eff6ff", borderColor: eeSharePct >= 79.95 ? "#bbf7d0" : "#bfdbfe" }}>
          <div style={{ fontSize: 11, color: "#475569" }}>Nutzbarer EE-Anteil (Inland)</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: eeSharePct >= 79.95 ? "#16a34a" : "#1d4ed8" }}>{fmt1(eeSharePct)} %</div>
          <div style={{ fontSize: 11, color: "#64748b" }}>Abregelung {fmt1(curtailTwh)} TWh</div>
        </div>
        <div style={CARD}>
          <div style={{ fontSize: 11, color: "#475569" }}>Versorgungssicherheit</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: lolHours === 0 ? "#16a34a" : "#dc2626" }}>
            {lolHours === 0 ? "100 % gedeckt" : fmt1(lolHours) + " h Lücke"}
          </div>
          <div style={{ fontSize: 11, color: "#64748b" }}>
            Max. 7d-Defizit {fmt1(maxDfTwh)} TWh{sim ? ` (${fmt1(sim.maxConsecutiveDeficitHours)} h)` : ""}
          </div>
        </div>
        <div style={CARD}>
          <div style={{ fontSize: 11, color: "#475569" }}>Gesamtverbrauch (Block 1)</div>
          <div style={{ fontSize: 20, fontWeight: 800 }}>{fmt1(derivedDemand.totalDemandTwh)} TWh</div>
          <div style={{ fontSize: 11, color: "#64748b" }}>
            Sektor: {fmt1(derivedDemand.totalSectorSharePct)} % (EV+WP {fmt1(derivedDemand.flexSectorSharePct)} %)
          </div>
        </div>
        <div style={CARD}>
          <div style={{ fontSize: 11, color: "#475569" }}>Zusatz-Backup OCGT (Spitze)</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: peakBackupGw > 0 ? "#dc2626" : "#16a34a" }}>{fmt1(peakBackupGw)} GW</div>
          <div style={{ fontSize: 11, color: "#64748b" }}>
            {fmt1(unservedTwh)} TWh OCGT{sim ? ` · Imp ${fmt1(sim.crossBorderImportTwh)} TWh` : " Restdefizit"}
          </div>
        </div>
        <div style={{ ...CARD, background: "#f5f3ff", borderColor: "#ddd6fe" }}>
          <div style={{ fontSize: 11, color: "#6d28d9" }}>Speicher- / Systemkosten ({cYear})</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: "#5b21b6" }}>{fmt2(storageTotalBn)} Mrd. €/a</div>
          <div style={{ fontSize: 11, color: "#4c1d95" }}>
            {sim ? (
              <>Inkl. OCGT/CO₂/Imp: <strong>{fmt2(systemFlexBackupBn)} Mrd. €</strong></>
            ) : (
              "Lade 15-Min-Zeitreihe …"
            )}
          </div>
        </div>
      </div>

      <div style={{ flex: 1, minHeight: 0, display: "grid", gridTemplateColumns: "1.38fr 0.62fr", gap: 10, overflow: "hidden" }}>
        <div style={{ overflowY: "auto", display: "flex", flexDirection: "column", gap: 10, paddingRight: 4 }}>
          {/* Metadaten */}
          <div style={{ ...CARD, display: "grid", gridTemplateColumns: "2fr 1fr 1fr", gap: 10 }}>
            <label style={{ fontSize: 11.5, color: "#475569" }}>
              Name
              <input
                type="text"
                value={draft.name}
                onChange={(e) => update("name", e.target.value)}
                style={{ width: "100%", marginTop: 3, padding: "5px 8px", borderRadius: 6, border: "1px solid #cbd5e1", fontWeight: 600, boxSizing: "border-box" }}
              />
            </label>
            <label style={{ fontSize: 11.5, color: "#475569" }}>
              Zieljahr (Kosten-CSV)
              <select
                value={cYear}
                onChange={(e) => handleTargetYearChange(Number(e.target.value))}
                style={{ width: "100%", marginTop: 3, padding: "5px 8px", borderRadius: 6, border: "1px solid #cbd5e1" }}
              >
                {availableCostYears.map((y) => (
                  <option key={y} value={y}>{y} ({costCatalog.data[String(y)].csvFile})</option>
                ))}
              </select>
            </label>
            <label style={{ fontSize: 11.5, color: "#475569" }}>
              Wetterjahr
              <select
                value={draft.weather_year}
                onChange={(e) => {
                  const year = Number(e.target.value);
                  setDraft((prev) => prev ? { ...prev, weather_year: year, verbrauch_basisjahr: year } : prev);
                  setIsDirty(true);
                }}
                style={{ width: "100%", marginTop: 3, padding: "5px 8px", borderRadius: 6, border: "1px solid #cbd5e1" }}
              >
                {weatherYears.map((y) => <option key={y} value={y}>{y}</option>)}
              </select>
            </label>
          </div>

          {/* Block 1 & Block 2 */}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <div style={{ ...CARD, display: "flex", flexDirection: "column", gap: 6 }}>
              <strong style={{ fontSize: 12.5 }}>1. Verbrauch &amp; Sektorkopplung (gibt DSM-Pool vor)</strong>
              <SliderRow label="Grundverbrauch (klassisch)" value={draft.base_demand_twh} min={420} max={620} step={5} unit="TWh" onChange={(v) => update("base_demand_twh", v)} />
              <SliderRow label="Elektroautos (2,6 TWh / Mio.)" value={draft.ev_millions} min={1} max={42} step={0.5} unit="Mio." onChange={(v) => update("ev_millions", v)} />
              <SliderRow label="Wärmepumpen (4,5 TWh / Mio.)" value={draft.heat_pumps_millions} min={1} max={18} step={0.5} unit="Mio." onChange={(v) => update("heat_pumps_millions", v)} />
              <SliderRow label="Industrie-H₂ Direktbedarf (kein Stromspeicher)" value={draft.electrolysis_twh} min={0} max={250} step={5} unit="TWh" onChange={(v) => update("electrolysis_twh", v)} />
              <div style={INFO_STRIP}>
                Automatisch berechnet: <strong>{fmt1(derivedDemand.totalDemandTwh)} TWh</strong> gesamt ·{" "}
                EV+WP <strong>{fmt1(derivedDemand.flexSectorTwh)} TWh ({fmt1(derivedDemand.flexSectorSharePct)} %)</strong> ·{" "}
                Industrie-H₂ <strong>{fmt1(derivedDemand.industryH2Twh)} TWh</strong> (netzdienlich, 4.000 Vbh/a)
              </div>
              <div style={{ borderTop: "1px solid #e2e8f0", paddingTop: 7, display: "flex", flexDirection: "column", gap: 6 }}>
                <strong style={{ fontSize: 12 }}>CSV-Verbrauchsprofil für das Netzlastmodul</strong>
                {cYear === 2030 || cYear === 2045 ? (
                  <VerbrauchCsvBlock
                    engineUrl={engineUrl}
                    draft={draft}
                    csvWeatherYears={weatherYears}
                    weatherYearsConfirmed={weatherYearsConfirmed}
                    csvCostYears={availableCostYears}
                    onPatch={patchCsvConsumption}
                    onStatus={updateCsvConsumptionStatus}
                  />
                ) : (
                  <div style={{ fontSize: 11.5, color: "#64748b" }}>
                    Für {cYear} liegt kein Verbrauchs-CSV-Profil vor. Das Netzlastmodul kann die Profile 2030 und 2045 weiterhin separat anzeigen.
                  </div>
                )}
                {(cYear === 2030 || cYear === 2045) && !csvConsumptionStatus.ready && (
                  <div role="status" style={{ fontSize: 11, color: "#64748b" }}>
                    CSV-Prüfung läuft oder ist nicht verfügbar; das bestehende Szenariomodell bleibt nutzbar.
                  </div>
                )}
              </div>
            </div>

            <div style={{ ...CARD, display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 4 }}>
                <strong style={{ fontSize: 12.5 }}>2. Erneuerbare Energien</strong>
                {studyTargets.length > 0 && (
                  <select
                    value=""
                    onChange={(e) => {
                      const found = studyTargets.find((st) => st.scenario_id === e.target.value);
                      if (found) applyStudyTarget(found);
                    }}
                    style={{ padding: "2px 6px", fontSize: 11, borderRadius: 5, border: "1px solid #93c5fd", background: "#eff6ff", color: "#1d4ed8", fontWeight: 600 }}
                  >
                    <option value="" disabled>Werte aus Studienzielen …</option>
                    {studyTargets.map((st) => (
                      <option key={st.scenario_id} value={st.scenario_id}>{st.name}</option>
                    ))}
                  </select>
                )}
              </div>
              <SliderRow label="Photovoltaik" value={draft.pv_gw} min={80} max={500} step={1} unit="GW" onChange={(v) => update("pv_gw", v)} />
              <SliderRow label="Wind Onshore" value={draft.wind_onshore_gw} min={60} max={220} step={1} unit="GW" onChange={(v) => update("wind_onshore_gw", v)} />
              <SliderRow label="Wind Offshore" value={draft.wind_offshore_gw} min={8} max={90} step={1} unit="GW" onChange={(v) => update("wind_offshore_gw", v)} />
              <SliderRow label="Biomasse (Basis 2025)" value={draft.biomass_gw} min={4} max={16} step={0.1} unit="GW" onChange={(v) => update("biomass_gw", v)} />
              <SliderRow label="Wasserkraft (Basis 2025)" value={draft.hydro_gw} min={3} max={8} step={0.1} unit="GW" onChange={(v) => update("hydro_gw", v)} />
            </div>
          </div>

          {/* Einziger zusammengefasster Batterie-Mix-Regler */}
          <div style={{ ...CARD, background: "#f8fafc", borderColor: "#cbd5e1", display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
              <strong style={{ fontSize: 12.5 }}>Batterie-Mix (Großbatterien ↔ Heimspeicher = 100 %) · {costRec.csvFile}</strong>
              <button
                type="button"
                onClick={handleWriteMixToCsv}
                style={{ ...BTN, padding: "4px 10px", fontSize: 11.5, background: "#2563eb", color: "#fff", border: "none" }}
              >
                Mix in CSV speichern
              </button>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, color: "#334155" }}>
                <span>Großbatterien (utility): <strong style={{ color: "#1d4ed8" }}>{fmt1(batMix.utilitySharePct)} %</strong></span>
                <span>Heimspeicher (home): <strong style={{ color: "#6d28d9" }}>{fmt1(batMix.homeSharePct)} %</strong></span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                step={0.5}
                value={batMix.utilitySharePct}
                onChange={(e) => handleBatteryMixChange(Number(e.target.value))}
                style={{ width: "100%", height: 14, margin: 0, accentColor: "#2563eb", cursor: "pointer" }}
              />
            </div>
            <div style={{ fontSize: 11, color: "#475569", display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
              <span>Mix CAPEX (CSV): <strong>{fmt2(batMix.invPowerEurKw)} €/kW · {fmt2(batMix.invEnergyEurKwh)} €/kWh</strong></span>
              <span>AC-RTE: <strong>{fmt1(batMix.etaRteAc * 100)} %</strong></span>
            </div>
          </div>

          {/* Block 3 & Block 4 */}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <div style={{ ...CARD, display: "flex", flexDirection: "column", gap: 6 }}>
              <strong style={{ fontSize: 12.5 }}>3. Kurzzeitspeicher (Batterie &amp; fester PHS-Bestand)</strong>
              <SliderRow label="Batterieleistung gesamt" value={draft.battery_power_gw} min={0} max={200} step={5} unit="GW" onChange={(v) => update("battery_power_gw", v)} />
              <SliderRow label="Batteriekapazität gesamt" value={draft.battery_gwh} min={0} max={600} step={10} unit="GWh" onChange={(v) => update("battery_gwh", v)} />
              <SliderRow label="Min-SoC (Tiefenentladeschutz / DoD)" value={num(draft.battery_min_soc_pct, 10)} min={0} max={30} step={5} unit="%" onChange={(v) => update("battery_min_soc_pct", v)} />
              <div style={INFO_STRIP}>
                C-Rate: <strong>{fmt2(cRateInfo.cRate)} C ({fmt1(cRateInfo.durationHours)} h)</strong> · Start-SoC fest: <strong>{BATTERY_INIT_SOC_PCT} %</strong>
                <br />
                PHS-Bestand DE (fest, nur OPEX): <strong>{fmt1(PHS_EXISTING_POWER_GW)} GW / {fmt0(PHS_EXISTING_CAP_GWH)} GWh</strong>
              </div>
              {cRateInfo.warning && (
                <div style={{ fontSize: 11, color: "#92400e", background: "#fffbeb", border: "1px solid #fde68a", borderRadius: 6, padding: "4px 8px", fontWeight: 600 }}>
                  ⚠ {cRateInfo.warning}
                </div>
              )}
            </div>

            <div style={{ ...CARD, display: "flex", flexDirection: "column", gap: 6 }}>
              <strong style={{ fontSize: 12.5 }}>4. Langzeitspeicher (Stromspeicher-H₂ &amp; CCGT)</strong>
              <SliderRow label="Stromspeicher-Elektrolyse (PtG, nur Überschuss)" value={ptgGw} min={0} max={100} step={2} unit="GW" onChange={handleElectrolyzerPowerChange} />
              <SliderRow label="H₂-Kavernenkapazität (Salzkaverne)" value={draft.seasonal_h2_twh} min={0} max={100} step={1} unit="TWh" onChange={(v) => update("seasonal_h2_twh", v)} />
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                <SliderRow label="H₂-Start 1. Jan" value={num(draft.h2_init_soc_pct, 65)} min={0} max={100} step={5} unit="%" onChange={(v) => update("h2_init_soc_pct", v)} />
                <SliderRow label="H₂-CCGT Leistung" value={draft.reserve_gw} min={0} max={120} step={2} unit="GW" onChange={(v) => update("reserve_gw", v)} />
              </div>
              <SliderRow label="H₂-Importpreis (Ausgleich bei Jahres-Unterdeckung)" value={h2ImportPrice} min={50} max={200} step={5} unit="€/MWh" onChange={(v) => update("h2_import_price_eur_mwh", v)} />
            </div>
          </div>

          {/* Block 5: Flexibilisierung (DSM), Stromimporte & Backup-Wirtschaftlichkeit */}
          <div style={{ ...CARD, display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
              <strong style={{ fontSize: 12.5 }}>5. Flexibilisierung (DSM), Stromimporte &amp; Wirtschaftlichkeit</strong>
              <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, color: "#334155", cursor: "pointer", fontWeight: 600 }}>
                <input
                  type="checkbox"
                  checked={autoSizeOcgt}
                  onChange={(e) => update("auto_size_backup_ocgt", e.target.checked)}
                  style={{ accentColor: "#2563eb", cursor: "pointer" }}
                />
                Rest-Spitze als OCGT-Zusatzbackup einpreisen
              </label>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: 10 }}>
              <SliderRow label="DSM-Anteil (EV+WP)" value={dsmShare} min={0} max={90} step={5} unit="%" onChange={(v) => update("dsm_share_pct", v)} />
              <SliderRow label="DSM-Fenster" value={num(draft.dsm_window_hours, 24)} min={1} max={24} step={1} unit="h" onChange={(v) => update("dsm_window_hours", v)} />
              <SliderRow label="Netto-Import (Nachbarn)" value={netImportMaxGw} min={0} max={25} step={1} unit="GW" onChange={(v) => update("net_import_max_gw", v)} />
              <SliderRow label="CO₂-Preis (Backup)" value={co2Price} min={0} max={350} step={10} unit="€/t" onChange={(v) => update("co2_price_eur_per_ton", v)} />
              <SliderRow label="WACC Zinssatz" value={wacc} min={1} max={12} step={0.5} unit="%" onChange={(v) => update("wacc_pct", v)} />
            </div>
            <div style={INFO_STRIP}>
              Abgeleitete DSM-Flottenleistung (aus Block 1): <strong>{fmt1(derivedDemand.dsmMaxPowerGw)} GW</strong> ·{" "}
              Rebound-Faktor fest: <strong>{fmt1(DSM_REBOUND_FACTOR)}</strong> ·{" "}
              H₂-Kompressor: <strong>5 % Hilfsstrom + CAPEX/OPEX aktiv</strong>
              {cYear >= 2045 && (
                <> · Ab 2045: <strong>grüner Backup-Brennstoff (≥ 110 €/MWh_th, 0 t CO₂)</strong></>
              )}
            </div>
          </div>

          {/* Block 6 */}
          <div style={{ ...CARD, display: "flex", flexDirection: "column", gap: 5 }}>
            <strong style={{ fontSize: 12.5 }}>6. Begründung &amp; Studienbezug</strong>
            <textarea
              rows={2}
              value={draft.justification}
              onChange={(e) => update("justification", e.target.value)}
              placeholder="Studienbezug & Annahmen …"
              style={{ width: "100%", padding: 8, borderRadius: 6, border: "1px solid #cbd5e1", fontSize: 12, fontFamily: FONT, boxSizing: "border-box", resize: "vertical" }}
            />
          </div>
        </div>

        {/* Rechte Spalte: Energetische Jahresbilanz & vollständige Speicherkosten (100 % synchron zu Speicher & Dunkelflaute) */}
        <div style={{ overflowY: "auto", display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ ...CARD, fontSize: 12, display: "grid", gap: 6, color: "#334155" }}>
            <strong style={{ fontSize: 13, color: "#0f172a" }}>Energetische Jahresbilanz (15-Min-Sim)</strong>
            <div style={{ display: "flex", justifyContent: "space-between" }}><span>Photovoltaik</span><strong>{fmt1(genSplit.pv)} TWh</strong></div>
            <div style={{ display: "flex", justifyContent: "space-between" }}><span>Wind Onshore</span><strong>{fmt1(genSplit.wind_onshore)} TWh</strong></div>
            <div style={{ display: "flex", justifyContent: "space-between" }}><span>Wind Offshore</span><strong>{fmt1(genSplit.wind_offshore)} TWh</strong></div>
            <div style={{ display: "flex", justifyContent: "space-between" }}><span>Biomasse &amp; Wasser (2025)</span><strong>{fmt1(genSplit.bio_hydro)} TWh</strong></div>
            <div style={{ display: "flex", justifyContent: "space-between", borderTop: "1px solid #f1f5f9", paddingTop: 5 }}>
              <span>Abgabe aus Speichern</span><strong>{fmt1(storageSuppliedTwh)} TWh</strong>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>Abregelung (Überschuss)</span><strong>{fmt1(curtailTwh)} TWh</strong>
            </div>
            {sim && (
              <>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span>Stromimporte (Nachbarn)</span><strong>{fmt1(sim.crossBorderImportTwh)} TWh</strong>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", color: sim.h2NetImportTwh > 0.05 ? "#b45309" : "#15803d" }}>
                  <span>H₂-Importbedarf (Kaverne)</span>
                  <strong>{fmt2(sim.h2NetImportTwh)} TWh_th/a</strong>
                </div>
              </>
            )}
          </div>

          <div style={{ ...CARD, fontSize: 12, display: "grid", gap: 6, color: "#334155" }}>
            <div>
              <strong style={{ fontSize: 13, color: "#0f172a", display: "block" }}>Speicher- &amp; Backup-Kosten (CSV + Sim)</strong>
              <span style={{ fontSize: 11, color: "#64748b" }}>Quelle: {costRec.csvFile} (WACC {fmt1(wacc)} %)</span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>Batterie-Mix (System-FOM 1,5 %)</span>
              <strong>{fmt0(sim ? sim.costs.batteryAnnualMioEur : staticCosts.batteryAnnualMioEur)} Mio. €/a</strong>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "#64748b", paddingLeft: 10 }}>
              <span>↳ Großbatterien ({fmt1(batMix.utilitySharePct)} %)</span>
              <span>{fmt0(sim ? sim.costs.batteryUtilityAnnualMioEur : staticCosts.batteryUtilityAnnualMioEur)} Mio. €/a</span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "#64748b", paddingLeft: 10 }}>
              <span>↳ Heimspeicher privat ({fmt1(batMix.homeSharePct)} %)</span>
              <span>{fmt0(sim ? sim.costs.batteryHomeAnnualMioEur : staticCosts.batteryHomeAnnualMioEur)} Mio. €/a</span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>Pumpspeicher (Bestand, nur OPEX)</span>
              <strong>{fmt0(sim ? sim.costs.phsAnnualMioEur : staticCosts.phsAnnualMioEur)} Mio. €/a</strong>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>Elektrolyse (Stromspeicher-PtG)</span>
              <strong>{fmt0(sim ? sim.costs.electrolysisAnnualMioEur : staticCosts.electrolysisAnnualMioEur)} Mio. €/a</strong>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>H₂-Kompressor (Kavernen-Verdichtung)</span>
              <strong>{fmt0(sim ? sim.costs.h2CompressorAnnualMioEur : staticCosts.h2CompressorAnnualMioEur)} Mio. €/a</strong>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>H₂-Kaverne (underground)</span>
              <strong>{fmt0(sim ? sim.costs.h2CavernAnnualMioEur : staticCosts.h2CavernAnnualMioEur)} Mio. €/a</strong>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>H₂-CCGT Rückverstromung</span>
              <strong>{fmt0(sim ? sim.costs.h2GuDAnnualMioEur : staticCosts.h2GuDAnnualMioEur)} Mio. €/a</strong>
            </div>
            {sim && (
              <div style={{ display: "flex", justifyContent: "space-between", color: sim.costs.h2ReplenishmentAnnualMioEur > 0 ? "#b45309" : "#334155" }}>
                <span>H₂-Importbedarf (Ausgleich)</span>
                <strong>{fmt0(sim.costs.h2ReplenishmentAnnualMioEur)} Mio. €/a</strong>
              </div>
            )}
            <div style={{ display: "flex", justifyContent: "space-between", borderTop: "2px solid #e2e8f0", paddingTop: 6, color: "#5b21b6", fontSize: 13 }}>
              <strong>Summe Speicherkosten</strong>
              <strong>{fmt2(storageTotalBn)} Mrd. €/a</strong>
            </div>
            {sim && (
              <>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5 }}>
                  <span>+ OCGT-Backup &amp; CO₂</span>
                  <strong>{fmt0(sim.costs.backupOcgtAnnualMioEur)} Mio. €/a</strong>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5 }}>
                  <span>+ Stromimporte (Nachbarn)</span>
                  <strong>{fmt0(sim.costs.crossBorderImportAnnualMioEur)} Mio. €/a</strong>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", borderTop: "1px solid #ddd6fe", paddingTop: 5, color: "#4c1d95", fontSize: 13 }}>
                  <strong>Systemkosten (Speicher + Backup)</strong>
                  <strong>{fmt2(systemFlexBackupBn)} Mrd. €/a</strong>
                </div>
              </>
            )}
          </div>

          <div style={{ ...CARD, fontSize: 12, display: "grid", gap: 6, color: "#334155" }}>
              <strong style={{ display: "block", marginBottom: 5, color: "#0f172a" }}>Erzeugungskosten (CSV, annuitätisch)</strong>
              <span style={{ fontSize: 11, color: "#64748b" }}>Quelle: {costRec.csvFile} · Zieljahr {cYear} · WACC {fmt1(wacc)} %</span>
              {generationEconomics?.available === false ? (
                <div role="status" style={{ color: "#92400e", fontSize: 11.5 }}>{generationEconomics.message ?? "Erzeugungskostenparameter für dieses Zieljahr fehlen."}</div>
              ) : generationEconomics ? (
                <>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5 }}>
                    <span>CAPEX Netto-Zubau (einmalig)</span><strong>{fmt2(generationEconomics.generation_capex_total_bn)} Mrd. €</strong>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5 }}>
                    <span>Kapitalkosten (Annuität)</span><strong>{fmt2(generationEconomics.generation_annuity_bn)} Mrd. €/a</strong>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5 }}>
                    <span>Fixe OPEX</span><strong>{fmt2(generationEconomics.generation_opex_fix_bn)} Mrd. €/a</strong>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5 }}>
                    <span>Variable OPEX</span><strong>{fmt2(generationEconomics.generation_opex_var_bn)} Mrd. €/a</strong>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5 }}>
                    <span>Brennstoff</span><strong>{fmt2(generationEconomics.generation_fuel_bn)} Mrd. €/a</strong>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", borderTop: "1px solid #ddd6fe", paddingTop: 5, marginTop: 4, color: "#5b21b6", fontSize: 12.5 }}>
                    <strong>Summe Erzeugungskosten</strong><strong>{fmt2(generationEconomics.generation_total_cost_bn)} Mrd. €/a</strong>
                  </div>
                </>
              ) : (
                <div role={currentGenerationCostState?.error ? "alert" : "status"} style={{ color: currentGenerationCostState?.error ? "#b91c1c" : "#64748b", fontSize: 11.5 }}>
                  {currentGenerationCostState?.error ?? "Berechne Erzeugungskosten für Wetterjahr " + draft.weather_year + " …"}
                </div>
              )}
              <div style={{ display: "flex", justifyContent: "space-between", borderTop: "2px solid #e2e8f0", paddingTop: 6, marginTop: 6, color: "#0f172a", fontSize: 13 }}>
                <strong>Gesamtsystem inkl. Erzeugung</strong>
                <strong>{systemTotalBn === undefined ? "…" : fmt2(systemTotalBn) + " Mrd. €/a"}</strong>
              </div>
          </div>
        </div>
      </div>
    </div>
  );
}

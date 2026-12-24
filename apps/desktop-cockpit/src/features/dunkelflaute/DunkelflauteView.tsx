import { H2 } from "@blueprintjs/core";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from "react";
import * as d3 from "d3";
import ScenarioBadge from "../../components/layout/ScenarioBadge";
import { fileNameFromPath, saveCanvasPngWithDialog, saveCsvWithDialog } from "../../shared/fileExport";
import { FONT, formatDate } from "../baseline-analysis/smardDataModel";
import type { ScenarioRecord } from "../scenario-studio/ScenarioStudioView";
import {
  BATTERY_INIT_SOC_PCT,
  PHS_EXISTING_CAP_GWH,
  PHS_EXISTING_POWER_GW,
  buildParamsFromStudioScenario,
  fetchAvailableWeatherYearsAndRef,
  fetchRealNetzlastMwh,
  fetchRealWeatherYearSeries,
  fetchStorageCostCatalog,
  type StorageCostCatalog,
  type WeatherYearSeries,
} from "./dunkelflauteModel";
import { useQuarterHourSimulation, useScenarioComparisons, useWeatherYearExtremes } from "./useSimulationTasks";

type ViewTab = "rldc" | "timeseries" | "comparison";
type Hover = { x: number; y: number; w: number; h: number };

const M = { left: 64, right: 28, top: 28, bottom: 42 };
const shortDate = d3.utcFormat("%d.%m. %H:%M");
const shortDay = d3.utcFormat("%d.%m.%Y");
const f1 = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const f2 = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const f0 = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 0 });

const CARD: CSSProperties = { background: "#ffffff", borderRadius: 10, border: "1px solid #e2e8f0", padding: "10px 14px" };
const BTN: CSSProperties = { padding: "5px 10px", fontSize: 12, fontFamily: FONT, borderRadius: 6, border: "1px solid #cbd5e1", background: "#fff", color: "#1e293b", cursor: "pointer", fontWeight: 600 };
const TAB: CSSProperties = { ...BTN, background: "#eff6ff", borderColor: "#93c5fd", color: "#1d4ed8", fontWeight: 700 };

export default function DunkelflauteView({
  engineUrl,
  isActive = true,
  scenario,
  activeStudioScenario,
  scenarios = [],
  onEditInStudio = () => {},
  onReady,
}: {
  engineUrl: string;
  isActive?: boolean;
  scenario?: ScenarioRecord;
  activeStudioScenario?: ScenarioRecord;
  scenarios?: ScenarioRecord[];
  onEditInStudio?: () => void;
  onReady?: () => void;
}) {
  const activeScen = scenario ?? activeStudioScenario;

  const [catalog, setCatalog] = useState<StorageCostCatalog | null>(null);
  const [validYears, setValidYears] = useState<number[]>([]);
  const [refCaps, setRefCaps] = useState<{ refPvGw: number; refWindOnGw: number; refWindOffGw: number } | null>(null);
  const [netzlastMwh, setNetzlastMwh] = useState<Float64Array | null>(null);
  const [genSeries, setGenSeries] = useState<WeatherYearSeries | null>(null);
  const [errorMsg, setErrorMsg] = useState<string>("");

  const [weatherYear, setWeatherYear] = useState<number>(activeScen?.params.weather_year ?? 2023);
  const [tab, setTab] = useState<ViewTab>("rldc");
  const [tsStart, setTsStart] = useState(0);
  const [hover, setHover] = useState<Hover | null>(null);
  const [exportMessage, setExportMessage] = useState("");
  const [exporting, setExporting] = useState(false);

  // Cache aller 10 Wetterjahre für die automatische Extremjahr-Erkennung
  const [weatherCache, setWeatherCache] = useState<Record<number, WeatherYearSeries>>({});
  const weatherCacheRef = useRef<Record<number, WeatherYearSeries>>({});
  const [scanProgress, setScanProgress] = useState<{ done: number; total: number } | null>(null);
  const [weatherScanComplete, setWeatherScanComplete] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    setErrorMsg("");
    Promise.all([
      fetchStorageCostCatalog(engineUrl),
      fetchAvailableWeatherYearsAndRef(engineUrl),
      fetchRealNetzlastMwh(engineUrl),
    ])
      .then(([cat, wyMeta, nl]) => {
        if (cancelled) return;
        setCatalog(cat);
        setValidYears(wyMeta.years);
        setRefCaps({ refPvGw: wyMeta.refPvGw, refWindOnGw: wyMeta.refWindOnGw, refWindOffGw: wyMeta.refWindOffGw });
        setNetzlastMwh(nl);
      })
      .catch((err) => !cancelled && setErrorMsg(String(err)));
    return () => {
      cancelled = true;
    };
  }, [engineUrl]);

  useEffect(() => {
    if (activeScen?.params.weather_year !== undefined) {
      setWeatherYear(activeScen.params.weather_year);
    }
  }, [activeScen?.params.scenario_id, activeScen?.params.weather_year]);

  // Lädt das aktiv gewählte Wetterjahr sofort (bzw. direkt aus dem Cache)
  useEffect(() => {
    if (!refCaps || validYears.length === 0) return;
    let cancelled = false;
    const effectiveWeatherYear = validYears.includes(weatherYear)
      ? weatherYear
      : validYears[validYears.length - 1] ?? 2023;
    const cached = weatherCacheRef.current[effectiveWeatherYear];
    if (cached) {
      setGenSeries(cached);
      return;
    }
    fetchRealWeatherYearSeries(engineUrl, effectiveWeatherYear, refCaps)
      .then((s) => {
        if (cancelled) return;
        weatherCacheRef.current[s.weatherYear] = s;
        setGenSeries(s);
        setWeatherCache((prev) => (prev[s.weatherYear] ? prev : { ...prev, [s.weatherYear]: s }));
      })
      .catch((err) => !cancelled && setErrorMsg(String(err)));
    return () => {
      cancelled = true;
    };
  }, [engineUrl, weatherYear, refCaps, validYears]);

  const hasGenSeries = genSeries !== null;

  // Lädt alle übrigen Wetterjahre im Hintergrund sequenziell nach, sobald das erste Jahr steht
  useEffect(() => {
    if (!isActive || !refCaps || !hasGenSeries || validYears.length === 0) return;
    const missing = validYears.filter((y) => !weatherCacheRef.current[y]);
    if (missing.length === 0) {
      setScanProgress(null);
      setWeatherScanComplete(true);
      return;
    }

    let cancelled = false;
    setWeatherScanComplete(false);
    const alreadyDone = validYears.length - missing.length;
    setScanProgress({ done: alreadyDone, total: validYears.length });

    (async () => {
      for (let idx = 0; idx < missing.length; idx += 1) {
        if (cancelled) return;
        const y = missing[idx];
        try {
          const s = await fetchRealWeatherYearSeries(engineUrl, y, refCaps);
          if (cancelled) return;
          weatherCacheRef.current[y] = s;
          setWeatherCache((prev) => (prev[y] ? prev : { ...prev, [y]: s }));
          setScanProgress({ done: alreadyDone + idx + 1, total: validYears.length });
        } catch {
          // Einzelne fehlende Jahre überspringen, restliche weiter auswerten
        }
      }
      if (!cancelled) {
        setScanProgress(null);
        setWeatherScanComplete(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [engineUrl, isActive, refCaps, validYears, hasGenSeries]);

  const params = useMemo(() => (catalog ? buildParamsFromStudioScenario(activeScen, catalog) : null), [activeScen, catalog]);
  const activeCostRec = catalog && params ? catalog.data[String(params.targetYear)] : null;

  const sim = useQuarterHourSimulation(isActive ? genSeries : null, netzlastMwh, params, activeCostRec)?.result ?? null;

  const exportCsv = async () => {
    if (!sim || !genSeries) return;
    setExporting(true);
    setExportMessage("");
    try {
      const rows: unknown[][] = [[
        "Zeitstempel", "Netzlast [MWh/15 min]", "EE-Einspeisung [MWh/15 min]",
        "Residuallast vor Flex [MWh/15 min]", "Residuallast nach Flex [MWh/15 min]",
        "Batterie-Ladezustand [%]", "H2-Ladezustand [%]",
      ]];
      for (let i = 0; i < sim.count; i += 1) {
        rows.push([
          new Date(genSeries.starts[i]).toISOString(), sim.demandArr[i], sim.eeRawArr[i],
          sim.resBeforeFlex[i], sim.resAfterFlex[i], sim.batterySocPct[i], sim.h2SocPct[i],
        ]);
      }
      const path = await saveCsvWithDialog(
        "Speicher- und Dunkelflaute-Ergebnis als CSV speichern",
        "Speicher_Dunkelflaute_" + (activeScen?.params.scenario_id ?? "szenario") + "_wetter_" + genSeries.weatherYear + ".csv",
        rows,
        "dunkelflaute",
      );
      if (path) setExportMessage("CSV gespeichert: " + fileNameFromPath(path));
    } catch (error) {
      setExportMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setExporting(false);
    }
  };

  const exportPng = async () => {
    const canvas = canvasRef.current;
    if (!canvas || !genSeries) return;
    setExporting(true);
    setExportMessage("");
    try {
      const path = await saveCanvasPngWithDialog(
        "Speicher- und Dunkelflaute-Diagramm als PNG speichern",
        "Speicher_Dunkelflaute_" + (activeScen?.params.scenario_id ?? "szenario") + "_wetter_" + genSeries.weatherYear + ".png",
        canvas,
        "dunkelflaute",
      );
      if (path) setExportMessage("PNG gespeichert: " + fileNameFromPath(path));
    } catch (error) {
      setExportMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setExporting(false);
    }
  };

  // Automatische 10-Jahres-Auswertung (Schlechtes, Mittleres, Optimales, Max. Reserveleistung, Max. Speicherkapazität)
  const loadedSeries = useMemo(
    () => validYears.map((year) => weatherCache[year]).filter((series): series is WeatherYearSeries => Boolean(series)),
    [validYears, weatherCache],
  );
  const weatherExtremes = useWeatherYearExtremes(isActive && weatherScanComplete, loadedSeries, netzlastMwh, params, activeCostRec);

  useEffect(() => {
    if (errorMsg || (catalog && genSeries && netzlastMwh)) onReady?.();
  }, [errorMsg, catalog, genSeries, netzlastMwh, onReady]);

  const rldc = useMemo(() => {
    if (!sim) return null;
    return {
      before: Float64Array.from(sim.resBeforeFlex, (v) => (v * 4) / 1000).sort((a, b) => b - a),
      after: Float64Array.from(sim.resAfterFlex, (v) => (v * 4) / 1000).sort((a, b) => b - a),
    };
  }, [sim]);

  const compareInputs = useMemo(() => {
    if (!catalog) return [];
    const list = scenarios.length > 0 ? scenarios : activeScen ? [activeScen] : [];
    return list.slice(0, 10).flatMap((s) => {
      const sp = buildParamsFromStudioScenario(s, catalog);
      const cRec = catalog.data[String(sp.targetYear)];
      return cRec ? [{ id: sp.id, name: sp.name, params: sp, costRec: cRec }] : [];
    });
  }, [scenarios, activeScen, catalog]);
  const compareResults = useScenarioComparisons(isActive && tab === "comparison" ? compareInputs : [], isActive && tab === "comparison" ? genSeries : null, netzlastMwh);
  const allCompareList = useMemo(() => {
    const resultById = new Map(compareResults.map((item) => [item.id, item]));
    return compareInputs.flatMap((input) => {
      const result = resultById.get(input.id);
      return result ? [{ sp: input.params, res: result.res }] : [];
    });
  }, [compareInputs, compareResults]);

  useEffect(() => {
    if (sim) {
      setTsStart(Math.max(0, Math.min(sim.dunkelflauteStartIdx, Math.max(0, sim.count - 672))));
    }
  }, [sim?.dunkelflauteStartIdx, sim?.count]);

  useEffect(() => {
    setHover(null);
  }, [tab]);

  const isHoverInPlot = useMemo(() => {
    if (!hover) return false;
    const pw = hover.w - M.left - M.right;
    const ph = hover.h - M.top - M.bottom;
    return hover.x >= M.left && hover.x <= M.left + pw && hover.y >= M.top && hover.y <= M.top + ph;
  }, [hover]);

  const tooltip = useMemo(() => {
    if (!hover || !isHoverInPlot || !sim || !genSeries || !rldc) return null;
    const pw = Math.max(1, hover.w - M.left - M.right);
    const rel = Math.max(0, Math.min(1, (hover.x - M.left) / pw));

    if (tab === "rldc") {
      const i = Math.max(0, Math.min(sim.count - 1, Math.round(rel * (sim.count - 1))));
      const pct = (i / Math.max(1, sim.count - 1)) * 100;
      const hrs = (i / Math.max(1, sim.count)) * 8760;
      const beforeGw = rldc.before[i];
      const afterGw = rldc.after[i];
      const deltaGw = beforeGw - afterGw;
      return {
        title: `RLDC: ${f1.format(pct)} % der Zeit (~${f0.format(hrs)} h/a)`,
        rows: [
          ["Vor Flexibilisierung", `${f1.format(beforeGw)} GW`, "#cbd5e1"],
          ["Nach DSM, Bat, PHS, H₂ & Import", `${f1.format(afterGw)} GW`, "#60a5fa"],
          ["Glättung durch Flex", `${deltaGw >= 0 ? "−" : "+"}${f1.format(Math.abs(deltaGw))} GW`, deltaGw >= 0 ? "#4ade80" : "#f87171"],
        ],
      };
    }
    if (tab === "timeseries") {
      const win = Math.min(sim.count, 672);
      const s0 = Math.max(0, Math.min(tsStart, sim.count - win));
      const i = Math.max(s0, Math.min(s0 + win - 1, s0 + Math.round(rel * Math.max(1, win - 1))));
      const loadGw = (sim.demandArr[i] * 4) / 1000;
      const unshiftedLoadGw = ((sim.resBeforeFlex[i] + sim.eeRawArr[i]) * 4) / 1000;
      const flexDeltaGw = loadGw - unshiftedLoadGw;
      const r = (sim.resAfterFlex[i] * 4) / 1000;
      return {
        title: formatDate(new Date(genSeries.starts[i])),
        rows: [
          ["Netzlast (inkl. Flex)", `${f1.format(loadGw)} GW`, "#f8fafc"],
          ["↳ Flex-Shift (DSM + Ind.-H₂)", `${flexDeltaGw >= 0 ? "+" : "−"}${f1.format(Math.abs(flexDeltaGw))} GW`, "#93c5fd"],
          ["EE-Einspeisung", `${f1.format((sim.eeRawArr[i] * 4) / 1000)} GW`, "#4ade80"],
          r >= 0
            ? ["Ungedecktes OCGT-Defizit", `${f1.format(r)} GW`, "#fb923c"]
            : ["Abregelung (Curtailment)", `${f1.format(-r)} GW`, "#facc15"],
          ["SoC Batterie / H₂-Kaverne", `${f1.format(sim.batterySocPct[i])} % / ${f1.format(sim.h2SocPct[i])} %`, "#60a5fa"],
        ],
      };
    }
    if (allCompareList.length === 0) return null;
    const c = allCompareList[Math.max(0, Math.min(allCompareList.length - 1, Math.floor(rel * allCompareList.length)))];
    return {
      title: c.sp.name,
      rows: [
        ["Nutzbarer EE-Anteil (Inland)", `${f1.format(c.res.usableEeSharePct)} %`, "#4ade80"],
        ["Speicherkosten (CSV)", `${f2.format(c.res.costs.totalStorageAnnualBnEur)} Mrd. €/a`, "#c084fc"],
        ["Systemkosten inkl. OCGT/CO₂/Imp", `${f2.format(c.res.costs.totalSystemFlexAndBackupAnnualBnEur)} Mrd. €/a`, "#e9d5ff"],
        ["Batterie Groß / Heim", `${f0.format(c.res.costs.batteryUtilityAnnualMioEur)} / ${f0.format(c.res.costs.batteryHomeAnnualMioEur)} Mio. €`, "#93c5fd"],
        ["Zusatz-Backup OCGT", `${f1.format(c.res.peakBackupGw)} GW (${f1.format(c.res.residualCo2MioTons)} Mt CO₂)`, "#fb923c"],
        ["H₂-Import / Stromimport", `${f1.format(c.res.h2NetImportTwh)} / ${f1.format(c.res.crossBorderImportTwh)} TWh`, "#fcd34d"],
      ],
    };
  }, [hover, isHoverInPlot, sim, genSeries, rldc, tab, tsStart, allCompareList]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap || !sim || !genSeries || !rldc) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const draw = () => {
      const r = wrap.getBoundingClientRect();
      const w = Math.max(200, r.width);
      const h = Math.max(150, r.height);
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.font = "11px " + FONT;
      const pw = Math.max(10, w - M.left - M.right);
      const ph = Math.max(10, h - M.top - M.bottom);

      if (tab === "rldc") {
        const n = sim.count;
        const yMax = Math.max(20, rldc.before[0] * 1.08, rldc.after[0] * 1.08);
        const yMin = Math.min(-20, rldc.before[n - 1] * 1.08, rldc.after[n - 1] * 1.08);
        const xPos = (i: number) => M.left + (i / Math.max(1, n - 1)) * pw;
        const yPos = (v: number) => M.top + ((yMax - v) / Math.max(1, yMax - yMin)) * ph;

        for (const tk of d3.scaleLinear().domain([yMin, yMax]).nice().ticks(6)) {
          const py = yPos(tk);
          if (py < M.top - 1 || py > M.top + ph + 1) continue;
          ctx.strokeStyle = tk === 0 ? "#94a3b8" : "#e5e7eb";
          ctx.lineWidth = tk === 0 ? 1.2 : 1;
          ctx.beginPath();
          ctx.moveTo(M.left, py);
          ctx.lineTo(M.left + pw, py);
          ctx.stroke();
          ctx.fillStyle = "#64748b";
          ctx.textAlign = "right";
          ctx.fillText(`${tk} GW`, M.left - 8, py + 3);
        }

        const step = Math.max(1, Math.floor(n / 900));
        const area = (fn: (v: number) => number, col: string) => {
          ctx.beginPath();
          ctx.moveTo(xPos(0), yPos(0));
          for (let i = 0; i < n; i += step) ctx.lineTo(xPos(i), yPos(fn(rldc.after[i])));
          ctx.lineTo(xPos(n - 1), yPos(fn(rldc.after[n - 1])));
          ctx.lineTo(xPos(n - 1), yPos(0));
          ctx.closePath();
          ctx.fillStyle = col;
          ctx.fill();
        };
        area((v) => Math.max(0, v), "rgba(239,68,68,0.16)");
        area((v) => Math.min(0, v), "rgba(234,179,8,0.22)");

        ctx.save();
        ctx.setLineDash([5, 4]);
        ctx.strokeStyle = "#64748b";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        for (let i = 0; i < n; i += step) (i === 0 ? ctx.moveTo : ctx.lineTo).call(ctx, xPos(i), yPos(rldc.before[i]));
        ctx.lineTo(xPos(n - 1), yPos(rldc.before[n - 1]));
        ctx.stroke();
        ctx.restore();

        ctx.strokeStyle = "#2563eb";
        ctx.lineWidth = 2.3;
        ctx.beginPath();
        for (let i = 0; i < n; i += step) (i === 0 ? ctx.moveTo : ctx.lineTo).call(ctx, xPos(i), yPos(rldc.after[i]));
        ctx.lineTo(xPos(n - 1), yPos(rldc.after[n - 1]));
        ctx.stroke();

        ctx.textAlign = "left";
        ctx.fillStyle = "#64748b";
        ctx.fillText("- - Vor Flexibilisierung", M.left + 8, M.top - 9);
        ctx.fillStyle = "#2563eb";
        ctx.fillText("— Nach DSM, Batterie, PHS, H₂ & Import (rot: OCGT-Defizit | gelb: Abregelung)", M.left + 148, M.top - 9);

        ctx.fillStyle = "#64748b";
        ctx.textAlign = "center";
        for (const pct of [0, 20, 40, 60, 80, 100]) {
          ctx.fillText(`${pct} % der Zeit`, M.left + (pct / 100) * pw, M.top + ph + 22);
        }
      } else if (tab === "timeseries") {
        const win = Math.min(sim.count, 672);
        const s0 = Math.max(0, Math.min(tsStart, sim.count - win));
        let max = 20;
        for (let i = s0; i < s0 + win; i += 1) {
          max = Math.max(max, (sim.demandArr[i] * 4) / 1000, (sim.eeRawArr[i] * 4) / 1000);
        }
        max *= 1.1;
        const xPos = (i: number) => M.left + ((i - s0) / Math.max(1, win - 1)) * pw;
        const yPos = (v: number) => M.top + ((max - v) / max) * ph;

        for (const tk of d3.scaleLinear().domain([0, max]).nice().ticks(5)) {
          const py = yPos(tk);
          if (py < M.top - 1 || py > M.top + ph + 1) continue;
          ctx.strokeStyle = "#e5e7eb";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(M.left, py);
          ctx.lineTo(M.left + pw, py);
          ctx.stroke();
          ctx.fillStyle = "#64748b";
          ctx.textAlign = "right";
          ctx.fillText(`${tk} GW`, M.left - 8, py + 3);
        }

        ctx.beginPath();
        ctx.moveTo(xPos(s0), yPos(0));
        for (let i = s0; i < s0 + win; i += 1) ctx.lineTo(xPos(i), yPos((sim.eeRawArr[i] * 4) / 1000));
        ctx.lineTo(xPos(s0 + win - 1), yPos(0));
        ctx.closePath();
        ctx.fillStyle = "rgba(22,163,74,0.18)";
        ctx.fill();

        const stroke = (arr: Float64Array, col: string, clampZero = false) => {
          ctx.strokeStyle = col;
          ctx.lineWidth = 1.9;
          ctx.beginPath();
          for (let i = s0; i < s0 + win; i += 1) {
            const v = clampZero ? Math.max(0, (arr[i] * 4) / 1000) : (arr[i] * 4) / 1000;
            (i === s0 ? ctx.moveTo : ctx.lineTo).call(ctx, xPos(i), yPos(v));
          }
          ctx.stroke();
        };
        stroke(sim.eeRawArr, "#16a34a");
        stroke(sim.demandArr, "#0f172a");
        stroke(sim.resAfterFlex, "#dc2626", true);

        ctx.textAlign = "left";
        ctx.fillStyle = "#16a34a";
        ctx.fillText("■ EE-Einspeisung", M.left + 8, M.top - 9);
        ctx.fillStyle = "#0f172a";
        ctx.fillText("— Netzlast inkl. Flex", M.left + 125, M.top - 9);
        ctx.fillStyle = "#dc2626";
        ctx.fillText("— Ungedecktes OCGT-Defizit", M.left + 260, M.top - 9);

        ctx.fillStyle = "#64748b";
        ctx.textAlign = "center";
        const step = Math.max(1, Math.floor(win / 7));
        for (let i = s0; i < s0 + win; i += step) {
          ctx.fillText(shortDate(new Date(genSeries.starts[i])), xPos(i), M.top + ph + 22);
        }
      } else if (tab === "comparison") {
        const slot = pw / Math.max(1, allCompareList.length);
        const bw = Math.min(64, slot * 0.54);
        const yPos = (v: number) => M.top + ((105 - v) / 105) * ph;

        for (const pct of [0, 20, 40, 60, 80, 100]) {
          const py = yPos(pct);
          if (py < M.top - 1 || py > M.top + ph + 1) continue;
          ctx.strokeStyle = pct === 80 ? "#16a34a" : "#e5e7eb";
          ctx.lineWidth = pct === 80 ? 1.8 : 1;
          ctx.beginPath();
          ctx.moveTo(M.left, py);
          ctx.lineTo(M.left + pw, py);
          ctx.stroke();
          ctx.fillStyle = pct === 80 ? "#15803d" : "#64748b";
          ctx.textAlign = "right";
          ctx.fillText(`${pct} %`, M.left - 8, py + 3);
        }

        allCompareList.forEach((c, i) => {
          const val = Math.min(100, c.res.usableEeSharePct);
          const cx = M.left + (i + 0.5) * slot;
          const top = yPos(val);
          const isCur = c.sp.id === params?.id;
          ctx.fillStyle = val >= 79.95 ? "#16a34a" : isCur ? "#2563eb" : "#94a3b8";
          ctx.fillRect(cx - bw / 2, top, bw, yPos(0) - top);
          ctx.fillStyle = "#0f172a";
          ctx.textAlign = "center";
          ctx.font = "700 11px " + FONT;
          ctx.fillText(`${f1.format(val)} %`, cx, top - 6);
          ctx.font = "10.5px " + FONT;
          ctx.fillStyle = "#334155";
          ctx.fillText(c.sp.name.length > 16 ? c.sp.name.slice(0, 15) + "…" : c.sp.name, cx, M.top + ph + 16);
          ctx.fillStyle = "#7c3aed";
          ctx.fillText(`${f2.format(c.res.costs.totalStorageAnnualBnEur)} / ${f2.format(c.res.costs.totalSystemFlexAndBackupAnnualBnEur)} Mrd.`, cx, M.top + ph + 31);
        });
      }
    };

    const ro = new ResizeObserver(draw);
    ro.observe(wrap);
    draw();
    return () => ro.disconnect();
  }, [tab, sim, genSeries, rldc, tsStart, allCompareList, params?.id]);

  if (errorMsg) return <div style={{ padding: 24, color: "#dc2626", fontWeight: 600 }}>Datenfehler: {errorMsg}</div>;
  if (!activeScen) return <div style={{ padding: 24 }}><ScenarioBadge scenario={activeScen} onEditInStudio={onEditInStudio} /></div>;
  if (!catalog || !sim || !params || !activeCostRec || !genSeries) return <div style={{ padding: 24 }}>Lade Speicher, Flexibilisierung & Dunkelflaute …</div>;

  const goal = sim.usableEeSharePct >= 79.95;
  const h2Deficit = sim.h2NetImportTwh > 0.05;
  const maxTsStart = Math.max(0, sim.count - 672);
  const clampedPeakStart = Math.max(0, Math.min(sim.peakBackupIdx - 336, maxTsStart));

  const formatYearOption = (y: number): string => {
    if (!weatherExtremes || scanProgress) return `Wetterjahr ${y}`;
    const tags: string[] = [];
    if (weatherExtremes.worst.weatherYear === y) tags.push("Schlechtes Wetterjahr");
    if (weatherExtremes.average.weatherYear === y) tags.push("Mittleres Wetterjahr");
    if (weatherExtremes.best.weatherYear === y) tags.push("Optimales Wetterjahr");
    if (weatherExtremes.maxReservePower.weatherYear === y) tags.push("Max. GW");
    if (weatherExtremes.maxStorageCapacity.weatherYear === y) tags.push("Max. Speicher");
    return tags.length > 0 ? `Wetterjahr ${y} (${tags.join(", ")})` : `Wetterjahr ${y}`;
  };

  const pillStyle = (isSelected: boolean, bg: string, border: string, color: string): CSSProperties => ({
    display: "flex",
    alignItems: "center",
    gap: 6,
    padding: "4px 9px",
    borderRadius: 7,
    border: isSelected ? `2px solid ${color}` : `1px solid ${border}`,
    background: bg,
    color,
    fontSize: 11,
    fontFamily: FONT,
    cursor: "pointer",
    lineHeight: 1.2,
    whiteSpace: "nowrap",
  });

  return (
    <div style={{ padding: "12px 20px", height: "100%", boxSizing: "border-box", display: "flex", flexDirection: "column", gap: 9, fontFamily: FONT, color: "#0f172a", overflow: "hidden" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, flexShrink: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <H2 style={{ margin: 0, fontSize: 17 }}>Speicher, Flexibilisierung &amp; Dunkelflaute</H2>
          <ScenarioBadge scenario={activeScen} onEditInStudio={onEditInStudio} />
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span style={{ fontSize: 11.5, color: "#475569", background: "#f1f5f9", padding: "4px 9px", borderRadius: 6 }}>
            Kosten-CSV: <strong>{activeCostRec.csvFile}</strong>
          </span>
          <select
            value={genSeries.weatherYear}
            onChange={(e) => setWeatherYear(Number(e.target.value))}
            style={{ padding: "5px 10px", borderRadius: 6, border: "1px solid #cbd5e1", fontWeight: 700, fontSize: 12 }}
          >
            {validYears.map((y) => (
              <option key={y} value={y}>{formatYearOption(y)}</option>
            ))}
          </select>
          <button type="button" onClick={() => void exportCsv()} disabled={exporting} style={{ ...BTN, background: "#2563eb", color: "#fff", borderColor: "#2563eb", opacity: exporting ? 0.65 : 1 }}>CSV exportieren</button>
          <button type="button" onClick={() => void exportPng()} disabled={exporting} style={{ ...BTN, background: "#0f172a", color: "#fff", borderColor: "#0f172a", opacity: exporting ? 0.65 : 1 }}>PNG exportieren</button>
        </div>
      </div>

      {exportMessage && <div role="status" style={{ fontSize: 11, color: "#475569", flexShrink: 0 }}>{exportMessage}</div>}

      {sim.warnings.length > 0 && (
        <div style={{ background: "#fffbeb", border: "1px solid #fde68a", color: "#92400e", borderRadius: 8, padding: "6px 12px", fontSize: 11.5, display: "flex", flexWrap: "wrap", gap: "4px 16px", flexShrink: 0 }}>
          {sim.warnings.map((w, idx) => (
            <span key={idx}>⚠ {w}</span>
          ))}
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(6, 1fr)", gap: 10, flexShrink: 0 }}>
        <div style={{ ...CARD, background: goal ? "#f0fdf4" : "#eff6ff", borderColor: goal ? "#bbf7d0" : "#bfdbfe" }}>
          <div style={{ fontSize: 11, color: "#475569" }}>Nutzbarer EE-Anteil (Inland)</div>
          <div style={{ fontSize: 19, fontWeight: 800, color: goal ? "#16a34a" : "#1d4ed8" }}>{f1.format(sim.usableEeSharePct)} %</div>
          <div style={{ fontSize: 10.5, color: "#64748b" }}>
            Last {f1.format(sim.totalDemandTwh)} TWh · DSM max {f1.format(sim.dsmMaxPowerGw)} GW
          </div>
        </div>

        <div style={CARD}>
          <div style={{ fontSize: 11, color: "#64748b" }}>Abregelung (Curtailment)</div>
          <div style={{ fontSize: 19, fontWeight: 800, color: "#ca8a04" }}>{f1.format(sim.curtailedTwh)} TWh</div>
          <div style={{ fontSize: 10.5, color: "#64748b" }}>
            {f1.format(sim.curtailedPct)} % von {f0.format(sim.grossEeTwh)} TWh · Kompr. {f1.format(sim.h2CompressorElecTwh)} TWh
          </div>
        </div>

        <div style={CARD}>
          <div style={{ fontSize: 11, color: "#64748b" }}>Speicher- &amp; H₂-Beitrag</div>
          <div style={{ fontSize: 19, fontWeight: 800, color: "#0284c7" }}>
            {f1.format(sim.batteryDischargedTwh + sim.phsDischargedTwh + sim.h2ReconvertedTwh)} TWh
          </div>
          <div style={{ fontSize: 10.5, color: "#64748b" }}>
            Bat {f1.format(sim.batteryDischargedTwh)} · PHS {f1.format(sim.phsDischargedTwh)} · H₂ {f1.format(sim.h2ReconvertedTwh)} | Strom-Imp {f1.format(sim.crossBorderImportTwh)}
          </div>
        </div>

        <div onClick={() => { setTab("timeseries"); setTsStart(clampedPeakStart); }} style={{ ...CARD, cursor: "pointer" }} title="Klicken, um zum Spitzenzeitpunkt zu springen">
          <div style={{ fontSize: 11, color: "#64748b" }}>Zusatz-Backup OCGT (t_Peak)</div>
          <div style={{ fontSize: 19, fontWeight: 800, color: sim.peakBackupGw > 0 ? "#dc2626" : "#16a34a" }}>{f1.format(sim.peakBackupGw)} GW</div>
          <div style={{ fontSize: 10.5, color: "#64748b" }}>
            {sim.peakBackupGw > 0
              ? `${formatDate(new Date(sim.peakBackupTimestampMs))} · CO₂ ${f1.format(sim.residualCo2MioTons)} Mt`
              : "Vollständig gedeckt"}
          </div>
        </div>

        <div style={CARD}>
          <div style={{ fontSize: 11, color: "#64748b" }}>Dunkelflaute (7d) &amp; H₂-Bilanz</div>
          <div style={{ fontSize: 19, fontWeight: 800 }}>
            {f1.format(sim.max7dDeficitTwh)} TWh <span style={{ fontSize: 11, fontWeight: 600, color: "#64748b" }}>({f1.format(sim.maxConsecutiveDeficitHours)} h)</span>
          </div>
          <div style={{ fontSize: 10.5, color: h2Deficit ? "#b45309" : "#15803d", fontWeight: h2Deficit ? 600 : 500 }}>
            H₂: {f1.format(sim.h2StartTwh)} → {f1.format(sim.h2EndTwh)} TWh{h2Deficit ? ` (−${f1.format(sim.h2NetImportTwh)} Import)` : " (gedeckt)"}
          </div>
        </div>

        <div style={{ ...CARD, background: "#f5f3ff", borderColor: "#ddd6fe" }}>
          <div style={{ fontSize: 11, color: "#6d28d9" }}>Speicher- / Systemkosten ({params.targetYear})</div>
          <div style={{ fontSize: 19, fontWeight: 800, color: "#5b21b6" }}>{f2.format(sim.costs.totalStorageAnnualBnEur)} Mrd. €/a</div>
          <div style={{ fontSize: 10.5, color: "#4c1d95" }}>
            Inkl. OCGT/CO₂/Imp: <strong>{f2.format(sim.costs.totalSystemFlexAndBackupAnnualBnEur)} Mrd. €</strong>
          </div>
        </div>
      </div>

      {/* Automatische 10-Jahres-Wetterjahr-Auswertung */}
      <div style={{ ...CARD, padding: "7px 12px", display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8, flexShrink: 0, background: "#f8fafc" }}>
        <div style={{ fontSize: 11.5, fontWeight: 700, color: "#334155", display: "flex", alignItems: "center", gap: 6 }}>
          <span>Wetterjahr-Automatik ({weatherExtremes?.count ?? 0}/{validYears.length} Jahre):</span>
          {scanProgress && (
            <span style={{ fontSize: 10.5, fontWeight: 600, color: "#2563eb" }}>
              ⏳ lade {scanProgress.done}/{scanProgress.total} …
            </span>
          )}
        </div>

        {weatherExtremes && (
          <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
            <button
              type="button"
              onClick={() => setWeatherYear(weatherExtremes.worst.weatherYear)}
              style={pillStyle(genSeries.weatherYear === weatherExtremes.worst.weatherYear, "#fef2f2", "#fecaca", "#b91c1c")}
              title={`Schlechtes Wetterjahr (niedrigster EE-Anteil): ${weatherExtremes.worst.weatherYear} · EE ${f1.format(weatherExtremes.worst.usableEeSharePct)} % · Jahres-Reserve ${f1.format(weatherExtremes.worst.annualFirmEnergyTwh)} TWh_el · 14d-Dunkelflaute ${f1.format(weatherExtremes.worst.grossMax14dDeficitTwh)} TWh_el`}
            >
              <span>Schlechtes Wetterjahr:</span>
              <strong>{weatherExtremes.worst.weatherYear}</strong>
              <span>({f1.format(weatherExtremes.worst.usableEeSharePct)} % EE)</span>
            </button>

            <button
              type="button"
              onClick={() => setWeatherYear(weatherExtremes.average.weatherYear)}
              style={pillStyle(genSeries.weatherYear === weatherExtremes.average.weatherYear, "#f1f5f9", "#cbd5e1", "#334155")}
              title={`Mittleres Wetterjahr (nächstgelegen zum 10-Jahres-Ø von ${f1.format(weatherExtremes.meanUsableEeSharePct)} % EE): ${weatherExtremes.average.weatherYear} · EE ${f1.format(weatherExtremes.average.usableEeSharePct)} % · Jahres-Reserve ${f1.format(weatherExtremes.average.annualFirmEnergyTwh)} TWh_el`}
            >
              <span>Mittleres Wetterjahr:</span>
              <strong>{weatherExtremes.average.weatherYear}</strong>
              <span>({f1.format(weatherExtremes.average.usableEeSharePct)} % EE)</span>
            </button>

            <button
              type="button"
              onClick={() => setWeatherYear(weatherExtremes.best.weatherYear)}
              style={pillStyle(genSeries.weatherYear === weatherExtremes.best.weatherYear, "#f0fdf4", "#bbf7d0", "#15803d")}
              title={`Optimales Wetterjahr (höchster EE-Anteil): ${weatherExtremes.best.weatherYear} · EE ${f1.format(weatherExtremes.best.usableEeSharePct)} % · Brutto-EE ${f0.format(weatherExtremes.best.grossEeTwh)} TWh · Abregelung ${f1.format(weatherExtremes.best.curtailedTwh)} TWh`}
            >
              <span>Optimales Wetterjahr:</span>
              <strong>{weatherExtremes.best.weatherYear}</strong>
              <span>({f1.format(weatherExtremes.best.usableEeSharePct)} % EE)</span>
            </button>

            <button
              type="button"
              onClick={() => setWeatherYear(weatherExtremes.maxReservePower.weatherYear)}
              style={pillStyle(genSeries.weatherYear === weatherExtremes.maxReservePower.weatherYear, "#fff7ed", "#fed7aa", "#c2410c")}
              title={`Höchster Reserveleistungsbedarf am ${shortDay(new Date(weatherExtremes.maxReservePower.grossPeakFirmTimestampMs))}: ${f1.format(weatherExtremes.maxReservePower.domesticFirmPeakGw)} GW Inland (H₂-GuD + OCGT) · Autarkie-Spitze (0 GW Imp): ${f1.format(weatherExtremes.maxReservePower.grossPeakFirmNeedGw)} GW`}
            >
              <span>Max. Reserveleistung:</span>
              <strong>{weatherExtremes.maxReservePower.weatherYear}</strong>
              <span>({f1.format(weatherExtremes.maxReservePower.domesticFirmPeakGw)} GW)</span>
            </button>

            <button
              type="button"
              onClick={() => setWeatherYear(weatherExtremes.maxStorageCapacity.weatherYear)}
              style={pillStyle(genSeries.weatherYear === weatherExtremes.maxStorageCapacity.weatherYear, "#f0f9ff", "#bae6fd", "#0369a1")}
              title={`Größter saisonaler H₂-Speicherbedarf (Sequent-Peak unbegrenzt): ${f1.format(weatherExtremes.maxStorageCapacity.requiredSeasonalH2Twh)} TWh_th · Größte 14d-Dunkelflaute ab ${shortDay(new Date(weatherExtremes.maxStorageCapacity.grossMax14dTimestampMs))}: ${f1.format(weatherExtremes.maxStorageCapacity.grossMax14dDeficitTwh)} TWh_el (${f1.format(weatherExtremes.maxStorageCapacity.grossMax14dH2NeedTwh)} TWh_th)`}
            >
              <span>Max. Speicherkapazität:</span>
              <strong>{weatherExtremes.maxStorageCapacity.weatherYear}</strong>
              <span>({f1.format(weatherExtremes.maxStorageCapacity.requiredSeasonalH2Twh)} TWh_th)</span>
            </button>
          </div>
        )}
      </div>

      <div style={{ ...CARD, flex: 1, minHeight: 165, display: "flex", flexDirection: "column", gap: 8, overflow: "hidden" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", flexShrink: 0 }}>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <button type="button" onClick={() => setTab("rldc")} style={tab === "rldc" ? TAB : BTN}>Geordnete Jahresdauerlinie (RLDC)</button>
            <button type="button" onClick={() => setTab("timeseries")} style={tab === "timeseries" ? TAB : BTN}>15-Min-Zeitreihe &amp; Dunkelflaute</button>
            <button type="button" onClick={() => setTab("comparison")} style={tab === "comparison" ? TAB : BTN}>Szenariovergleich (% &amp; Mrd. €)</button>
          </div>
          {tab === "timeseries" && (
            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <button type="button" onClick={() => setTsStart(Math.max(0, Math.min(sim.dunkelflauteStartIdx, maxTsStart)))} style={BTN}>7d-Dunkelflaute</button>
              <button type="button" onClick={() => setTsStart(clampedPeakStart)} style={BTN}>Spitzenpunkt</button>
              <input type="range" min={0} max={maxTsStart} value={tsStart} onChange={(e) => setTsStart(Number(e.target.value))} style={{ width: 150, accentColor: "#2563eb" }} />
            </div>
          )}
        </div>

        <div
          ref={wrapRef}
          onMouseMove={(e: ReactMouseEvent<HTMLDivElement>) => {
            const r = wrapRef.current?.getBoundingClientRect();
            if (r) setHover({ x: e.clientX - r.left, y: e.clientY - r.top, w: r.width, h: r.height });
          }}
          onMouseLeave={() => setHover(null)}
          style={{ position: "relative", flex: 1, minHeight: 0, cursor: "crosshair" }}
        >
          <canvas ref={canvasRef} style={{ width: "100%", height: "100%", display: "block" }} />

          {isHoverInPlot && hover && tab !== "comparison" && (
            <div
              style={{
                position: "absolute",
                left: hover.x,
                top: M.top,
                bottom: M.bottom,
                width: 1,
                borderLeft: "1px dashed rgba(100,116,139,0.65)",
                pointerEvents: "none",
              }}
            />
          )}

          {tooltip && hover && (
            <div
              style={{
                position: "absolute",
                top: Math.max(8, Math.min(hover.y - 12, Math.max(8, hover.h - 195))),
                left: hover.x > hover.w * 0.56 ? Math.max(8, hover.x - 295) : Math.min(Math.max(8, hover.w - 290), hover.x + 14),
                width: 282,
                background: "rgba(15,23,42,0.96)",
                color: "#f8fafc",
                borderRadius: 8,
                padding: "9px 12px",
                boxShadow: "0 8px 20px rgba(0,0,0,0.25)",
                pointerEvents: "none",
                zIndex: 5,
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 5, borderBottom: "1px solid #334155", paddingBottom: 4 }}>{tooltip.title}</div>
              {tooltip.rows.map(([label, value, color]) => (
                <div key={label} style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 11, marginBottom: 2 }}>
                  <span style={{ color: "#cbd5e1" }}>{label}</span>
                  <strong style={{ color, textAlign: "right" }}>{value}</strong>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div style={{ ...CARD, display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: "4px 16px", fontSize: 11, color: "#334155", flexShrink: 0 }}>
        <span>
          <strong style={{ color: "#6d28d9" }}>Batterie-Mix ({params.targetYear}):</strong>{" "}
          {f1.format(sim.batteryMix.utilitySharePct)} % Groß / {f1.format(sim.batteryMix.homeSharePct)} % Heim ·{" "}
          C-Rate {f2.format(sim.batteryCRate)} C ({f1.format(sim.batteryDurationHours)} h) · Start-SoC {BATTERY_INIT_SOC_PCT} % ·{" "}
          PHS Bestand {f1.format(PHS_EXISTING_POWER_GW)} GW / {f0.format(PHS_EXISTING_CAP_GWH)} GWh · Sektor {f1.format(sim.derivedTotalSectorSharePct)} %
        </span>
        <span>
          <strong>Kosten/a (Mio. €):</strong>{" "}
          Bat {f0.format(sim.costs.batteryAnnualMioEur)} <em>(Groß {f0.format(sim.costs.batteryUtilityAnnualMioEur)} / Heim {f0.format(sim.costs.batteryHomeAnnualMioEur)})</em> ·{" "}
          PHS {f0.format(sim.costs.phsAnnualMioEur)} · PtG {f0.format(sim.costs.electrolysisAnnualMioEur)} ·{" "}
          Kompr. {f0.format(sim.costs.h2CompressorAnnualMioEur)} · Kav {f0.format(sim.costs.h2CavernAnnualMioEur)} ·{" "}
          GuD {f0.format(sim.costs.h2GuDAnnualMioEur)} · H₂-Imp {f0.format(sim.costs.h2ReplenishmentAnnualMioEur)} ·{" "}
          OCGT/CO₂ {f0.format(sim.costs.backupOcgtAnnualMioEur)} · Strom-Imp {f0.format(sim.costs.crossBorderImportAnnualMioEur)}
        </span>
      </div>
    </div>
  );
}

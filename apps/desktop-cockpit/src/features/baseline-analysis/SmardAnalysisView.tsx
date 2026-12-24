import { Code, H2 } from "@blueprintjs/core";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import * as d3 from "d3";
import { clearEngineResourceCache } from "../../shared/engineResourceCache";
import {
  AGGREGATION_OPTIONS,
  FONT,
  RENEWABLE_CARRIERS,
  SMOOTHING_OPTIONS,
  aggregateSeries,
  buildChartModel,
  clamp,
  computeViewportSummary,
  formatCsvDecimal,
  formatDate,
  formatEnergyAuto,
  formatFileDate,
  formatInputDateTime,
  formatNumber,
  formatPercent,
  formatTickDate,
  formatTime,
  lowerBound,
  parseInputDateTime,
  parseInputDateTimeSec,
  queryExtremes,
  unpackBinaryFromDuckDb,
  upperBound,
  type AggregationLevel,
  type ChartViewMode,
  type DbBinaryData,
  type DbMetaResponse,
  type Extremes,
  type ReferenceBasis,
  type RenewableCarrierId,
  type SmoothingWindow,
  type ViewportSummary,
} from "./smardDataModel";

type SmardAnalysisViewProps = {
  engineUrl: string;
  onReady?: () => void;
  width?: number;
  height?: number;
  marginTop?: number;
  marginRight?: number;
  marginBottom?: number;
  marginLeft?: number;
};

function drawRoundedRect(ctx: CanvasRenderingContext2D, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(r, 0);
  ctx.lineTo(w - r, 0);
  ctx.quadraticCurveTo(w, 0, w, r);
  ctx.lineTo(w, h - r);
  ctx.quadraticCurveTo(w, h, w - r, h);
  ctx.lineTo(r, h);
  ctx.quadraticCurveTo(0, h, 0, h - r);
  ctx.lineTo(0, r);
  ctx.quadraticCurveTo(0, 0, r, 0);
  ctx.closePath();
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

const BTN_STYLE: React.CSSProperties = {
  padding: "5px 10px",
  fontSize: 12,
  fontFamily: FONT,
  borderRadius: 6,
  border: "1px solid #cbd5e1",
  background: "#ffffff",
  color: "#1e293b",
  cursor: "pointer",
  lineHeight: 1.3,
};

const SELECT_STYLE: React.CSSProperties = {
  padding: "5px 8px",
  fontSize: 12,
  fontFamily: FONT,
  borderRadius: 6,
  border: "1px solid #cbd5e1",
  background: "#ffffff",
  color: "#1e293b",
};

const INPUT_STYLE: React.CSSProperties = {
  padding: "4px 8px",
  fontSize: 12,
  fontFamily: FONT,
  borderRadius: 6,
  border: "1px solid #cbd5e1",
  background: "#ffffff",
  color: "#1e293b",
};

export default function SmardAnalysisView({
  engineUrl,
  onReady,
  width = 900,
  marginTop = 30,
  marginRight = 30,
  marginBottom = 60,
  marginLeft = 65,
}: SmardAnalysisViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartCanvasRef = useRef<HTMLCanvasElement>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement>(null);

  const resetZoomRef = useRef<(() => void) | null>(null);
  const zoomToRangeRef = useRef<((fromMs: number, toMs: number) => void) | null>(null);
  const savedViewportRef = useRef<{ min: number; max: number; isZoomed: boolean } | null>(null);

  const [rawData, setRawData] = useState<DbBinaryData | null>(null);
  const [notLoadedYet, setNotLoadedYet] = useState(false);
  const [loading, setLoading] = useState(true);
  const [ingesting, setIngesting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [nuclearRuleEnabled] = useState(true);
  const [basis, setBasis] = useState<ReferenceBasis>("consumption");
  const [aggregation, setAggregation] = useState<AggregationLevel>("raw");
  const [smoothing, setSmoothing] = useState<SmoothingWindow>("none");
  const [viewMode, setViewMode] = useState<ChartViewMode>("stacked");
  const [selectedCarriers, setSelectedCarriers] = useState<Set<RenewableCarrierId>>(
    () => new Set(RENEWABLE_CARRIERS.map((c) => c.id))
  );

  const [rangeFromInput, setRangeFromInput] = useState("");
  const [rangeToInput, setRangeToInput] = useState("");
  const [rangeInputError, setRangeInputError] = useState<string | null>(null);
  const [viewportSummary, setViewportSummary] = useState<ViewportSummary | null>(null);

  const fetchFromDuckDb = useCallback(async () => {
    if (!engineUrl) return;
    setLoading(true);
    setError(null);
    try {
      const param = "?nuclear_zero_rule=" + String(nuclearRuleEnabled);
      const metaRes = await fetch(engineUrl + "/ist-analyse/meta" + param);
      if (!metaRes.ok) throw new Error("Metadaten aus DuckDB nicht erreichbar.");
      const meta: DbMetaResponse = await metaRes.json();

      if (!meta.loaded || meta.count === 0) {
        setNotLoadedYet(true);
        setRawData(null);
        return;
      }

      setNotLoadedYet(false);
      const binRes = await fetch(engineUrl + "/ist-analyse/binary" + param);
      if (!binRes.ok) throw new Error("Binärdaten aus DuckDB konnten nicht geladen werden.");
      const buffer = await binRes.arrayBuffer();
      const unpacked = unpackBinaryFromDuckDb(buffer, meta);
      setRawData(unpacked);
      if (!unpacked.hasConsumption) setBasis("generation");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, [engineUrl, nuclearRuleEnabled]);

  useEffect(() => {
    void fetchFromDuckDb();
  }, [fetchFromDuckDb]);

  useEffect(() => {
    if (!loading) onReady?.();
  }, [loading, onReady]);

  const handleIngest = async () => {
    if (!engineUrl) return;
    setIngesting(true);
    setError(null);
    try {
      const res = await fetch(engineUrl + "/ingest-smard", { method: "POST" });
      const info = await res.json();
      if (info.status !== "ok") {
        setError(info.message || "SMARD-Import fehlgeschlagen.");
      } else {
        clearEngineResourceCache(engineUrl);
        await fetchFromDuckDb();
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setIngesting(false);
    }
  };

  const effectiveBasis: ReferenceBasis =
    basis === "consumption" && rawData?.hasConsumption ? "consumption" : "generation";

  const aggregatedSeries = useMemo(() => {
    if (!rawData) return null;
    return aggregateSeries(rawData, aggregation, effectiveBasis);
  }, [rawData, aggregation, effectiveBasis]);

  const model = useMemo(() => {
    if (!aggregatedSeries) return null;
    return buildChartModel(aggregatedSeries, selectedCarriers, smoothing);
  }, [aggregatedSeries, selectedCarriers, smoothing]);

  useEffect(() => {
    const container = containerRef.current;
    const chartCanvas = chartCanvasRef.current;
    const overlayCanvas = overlayCanvasRef.current;
    if (!model || !container || !chartCanvas || !overlayCanvas) return;

    const chartCtx = chartCanvas.getContext("2d");
    const overlayCtx = overlayCanvas.getContext("2d");
    if (!chartCtx || !overlayCtx) return;

    const { series, shares, yAxisMax, selectedRenewable, smoothedShares, activeCarrierIndices } = model;
    const { times, ends, coverageEnds, segmentIds, isolated, totals, renewableCarriers, count } = series;

    let cssWidth = 1;
    let cssHeight = 1;
    let left = 0;
    let right = 1;
    let top = 0;
    let bottom = 1;
    let plotWidth = 1;
    let plotHeight = 1;
    let rasterScaleX = 1;
    let rasterScaleY = 1;

    let transform = d3.zoomIdentity;
    let disposed = false;
    let interacting = false;
    let initializedViewport = false;
    let animationFrame = 0;
    let summaryTimeout = 0;
    let lastSummaryTime = 0;
    let chartDirty = true;
    let overlayDirty = true;
    let mouse: { x: number; y: number } | null = null;
    let prevHoverIndex = -1;
    let prevHoverTransform = transform;

    const extrema: Extremes = { min: -1, max: -1 };
    const selectedIndices = [0, 0, 0, 0];
    const markerIndices: number[] = [];

    let domainMin = times[0];
    let domainMax = Math.max(times[count - 1], ends[count - 1]);
    if (domainMin === domainMax) {
      const pad = Math.max((ends[0] - domainMin) / 2, 30_000);
      domainMin -= pad;
      domainMax += pad;
    }

    const domainSpan = Math.max(1, domainMax - domainMin);
    const maxZoomFactor = Math.max(40, Math.ceil(domainSpan / Math.max(1, Math.min(domainSpan, 2 * 3_600_000))));
    const baseX = d3.scaleUtc().domain([new Date(domainMin), new Date(domainMax)]);
    let x = baseX.copy();
    let visibleMin = domainMin;
    let visibleMax = domainMax;
    let pxPerMs = 1;

    const xPos = (ts: number) => left + (ts - visibleMin) * pxPerMs;
    const yPos = (sh: number) => bottom - (clamp(sh, 0, yAxisMax) / yAxisMax) * plotHeight;
    const timeAtPx = (px: number) => visibleMin + (px - left) / pxPerMs;

    function updateVisibleScale() {
      x = transform.rescaleX(baseX);
      const dom = x.domain();
      visibleMin = dom[0].getTime();
      visibleMax = dom[1].getTime();
      pxPerMs = plotWidth / Math.max(1, visibleMax - visibleMin);
    }

    function emitSummary(syncInputs: boolean) {
      if (disposed) return;
      savedViewportRef.current = { min: visibleMin, max: visibleMax, isZoomed: transform.k > 1.001 };
      setViewportSummary(computeViewportSummary(model!, visibleMin, visibleMax, transform.k));
      if (syncInputs) {
        setRangeFromInput(formatInputDateTime(new Date(clamp(visibleMin, domainMin, domainMax))));
        setRangeToInput(formatInputDateTime(new Date(clamp(visibleMax, domainMin, domainMax))));
        setRangeInputError(null);
      }
    }

    function scheduleSummary(immediate: boolean) {
      if (disposed) return;
      if (summaryTimeout !== 0) {
        window.clearTimeout(summaryTimeout);
        summaryTimeout = 0;
      }
      const now = performance.now();
      if (immediate || now - lastSummaryTime >= 90) {
        lastSummaryTime = now;
        emitSummary(immediate);
      } else {
        summaryTimeout = window.setTimeout(() => {
          summaryTimeout = 0;
          lastSummaryTime = performance.now();
          emitSummary(false);
        }, 90);
      }
    }

    function prepCtx(ctx: CanvasRenderingContext2D, canvas: HTMLCanvasElement) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(rasterScaleX, 0, 0, rasterScaleY, 0, 0);
    }

    function drawHistogram(visStart: number, visEnd: number) {
      const ctx = chartCtx!;
      const binCount = 21;
      const bins = new Uint32Array(binCount);
      const n = Math.max(0, visEnd - visStart);

      for (let i = visStart; i < visEnd; i += 1) {
        const s = Math.max(0, shares[i]);
        const b = s >= 100 ? 20 : Math.min(19, Math.floor(s / 5));
        bins[b] += 1;
      }

      let maxPct = 10;
      for (let b = 0; b < binCount; b += 1) {
        const pct = n > 0 ? (bins[b] / n) * 100 : 0;
        if (pct > maxPct) maxPct = pct;
      }
      const yMax = Math.ceil(maxPct / 5) * 5;

      ctx.save();
      ctx.strokeStyle = "#e5e7eb";
      ctx.font = "12px " + FONT;
      ctx.fillStyle = "#6b7280";
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";

      for (let step = 0; step <= 5; step += 1) {
        const val = (yMax / 5) * step;
        const py = bottom - (val / yMax) * plotHeight;
        ctx.beginPath();
        ctx.moveTo(left, py);
        ctx.lineTo(right, py);
        ctx.stroke();
        ctx.fillText(formatNumber.format(val) + " %", left - 8, py);
      }

      const slotW = plotWidth / binCount;
      const barW = Math.max(4, slotW * 0.76);

      for (let b = 0; b < binCount; b += 1) {
        const pct = n > 0 ? (bins[b] / n) * 100 : 0;
        const barH = (pct / yMax) * plotHeight;
        ctx.fillStyle = b >= 16 ? "#16a34a" : "#2563eb";
        ctx.fillRect(left + b * slotW + (slotW - barW) / 2, bottom - barH, barW, barH);
        if (b % 2 === 0) {
          ctx.fillStyle = "#475569";
          ctx.font = "11px " + FONT;
          ctx.textAlign = "center";
          ctx.fillText(b === 20 ? ">100%" : String(b * 5) + "%", left + (b + 0.5) * slotW, bottom + 20);
        }
      }

      const x80 = left + 16 * slotW;
      ctx.strokeStyle = "#15803d";
      ctx.lineWidth = 1.8;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(x80, top);
      ctx.lineTo(x80, bottom);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = "#15803d";
      ctx.font = "600 11px " + FONT;
      ctx.textAlign = "left";
      ctx.fillText("80 %-Schwelle (Ziel 2030)", x80 + 6, top + 14);
      ctx.restore();
    }

    function drawAxes() {
      const ctx = chartCtx!;
      ctx.save();
      ctx.lineWidth = 1;
      ctx.strokeStyle = "#e5e7eb";
      ctx.beginPath();
      for (let v = 0; v <= yAxisMax; v += 20) {
        const py = yPos(v);
        ctx.moveTo(left, py);
        ctx.lineTo(right, py);
      }
      ctx.stroke();

      ctx.strokeStyle = "#6b7280";
      ctx.beginPath();
      ctx.moveTo(left, top);
      ctx.lineTo(left, bottom);
      ctx.lineTo(right, bottom);
      ctx.stroke();

      ctx.font = "12px " + FONT;
      ctx.fillStyle = "#6b7280";
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      for (let v = 0; v <= yAxisMax; v += 20) {
        const py = yPos(v);
        ctx.beginPath();
        ctx.moveTo(left - 6, py);
        ctx.lineTo(left, py);
        ctx.stroke();
        ctx.fillText(String(v) + " %", left - 10, py);
      }

      const ticks = x.ticks(Math.max(2, Math.min(10, Math.floor(plotWidth / 115))));
      ctx.font = "11px " + FONT;
      ctx.textAlign = "center";
      ctx.textBaseline = "alphabetic";
      for (const tick of ticks) {
        const px = xPos(tick.getTime());
        if (px < left - 0.5 || px > right + 0.5) continue;
        ctx.beginPath();
        ctx.moveTo(px, bottom);
        ctx.lineTo(px, bottom + 6);
        ctx.stroke();
        ctx.fillText(formatTime(tick), px, bottom + 20);
        ctx.fillText(formatTickDate(tick), px, bottom + 36);
      }
      ctx.restore();
    }

    function drawLineSeries(visStart: number, visEnd: number, from: number, to: number) {
      const ctx = chartCtx!;
      markerIndices.length = 0;
      ctx.strokeStyle = "#2563eb";
      ctx.lineWidth = smoothedShares ? 1.6 : 2.4;
      ctx.globalAlpha = smoothedShares ? 0.55 : 1;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.beginPath();

      let prevIdx = -1;
      function emit(idx: number) {
        if (idx < 0 || idx === prevIdx) return;
        const px = xPos(times[idx]);
        const py = yPos(shares[idx]);
        if (prevIdx < 0 || segmentIds[prevIdx] !== segmentIds[idx]) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
        if ((count <= 200 || isolated[idx] === 1) && px >= left - 4 && px <= right + 4) {
          markerIndices.push(idx);
        }
        prevIdx = idx;
      }

      const pixelBuckets = Math.max(1, Math.ceil(plotWidth));
      if (to - from <= pixelBuckets * 2) {
        for (let i = from; i < to; i += 1) emit(i);
      } else {
        if (from < visStart) emit(from);
        let cursor = visStart;
        for (let b = 0; b < pixelBuckets && cursor < visEnd; b += 1) {
          const bRight = left + ((b + 1) / pixelBuckets) * plotWidth;
          const next = b === pixelBuckets - 1 ? visEnd : lowerBound(times, timeAtPx(bRight), cursor, visEnd);
          if (next <= cursor) continue;
          if (next - cursor <= 4) {
            for (let i = cursor; i < next; i += 1) emit(i);
          } else {
            queryExtremes(model!, cursor, next, extrema);
            selectedIndices[0] = cursor;
            selectedIndices[1] = extrema.min;
            selectedIndices[2] = extrema.max;
            selectedIndices[3] = next - 1;
            selectedIndices.sort((a, z) => a - z);
            for (let i = 0; i < 4; i += 1) emit(selectedIndices[i]);
          }
          cursor = next;
        }
        if (visEnd < to) emit(visEnd);
      }
      ctx.stroke();
      ctx.globalAlpha = 1;

      if (markerIndices.length > 0) {
        ctx.beginPath();
        for (const idx of markerIndices) {
          const px = xPos(times[idx]);
          const py = yPos(shares[idx]);
          ctx.moveTo(px + 3.5, py);
          ctx.arc(px, py, 3.5, 0, Math.PI * 2);
        }
        ctx.fillStyle = "#2563eb";
        ctx.fill();
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }

    // Exakt deine Original-Logik fuer Gestapelte Flaechen (Praefixsummen-Pixel-Buckets + dunkle Oberkontur)
    function drawStackedSeries(visStart: number, visEnd: number, from: number, to: number) {
      const ctx = chartCtx!;
      const activeCount = activeCarrierIndices.length;
      if (activeCount === 0) return;

      type StackSample = { px: number; segId: number; carrierShares: number[] };
      const samples: StackSample[] = [];
      const pixelBuckets = Math.max(1, Math.ceil(plotWidth));

      function pushExactSample(idx: number) {
        const tot = totals[idx];
        const carrierShares = activeCarrierIndices.map((cIdx) =>
          tot > 0 ? (renewableCarriers[cIdx][idx] / tot) * 100 : 0
        );
        samples.push({ px: xPos(times[idx]), segId: segmentIds[idx], carrierShares });
      }

      if (to - from <= pixelBuckets * 2) {
        for (let idx = from; idx < to; idx += 1) pushExactSample(idx);
      } else {
        if (from < visStart) pushExactSample(from);
        let cursor = visStart;

        for (let bucket = 0; bucket < pixelBuckets && cursor < visEnd; bucket += 1) {
          const bucketRight = left + ((bucket + 1) / pixelBuckets) * plotWidth;
          const next =
            bucket === pixelBuckets - 1
              ? visEnd
              : lowerBound(times, timeAtPx(bucketRight), cursor, visEnd);
          if (next <= cursor) continue;

          let subStart = cursor;
          while (subStart < next) {
            const seg = segmentIds[subStart];
            let subEnd = subStart + 1;
            while (subEnd < next && segmentIds[subEnd] === seg) subEnd += 1;

            const sumTot = series.prefixTotal[subEnd] - series.prefixTotal[subStart];
            const midTime = (times[subStart] + times[subEnd - 1]) / 2;
            const carrierShares = activeCarrierIndices.map((cIdx) =>
              sumTot > 0
                ? ((series.prefixCarriers[cIdx][subEnd] - series.prefixCarriers[cIdx][subStart]) / sumTot) * 100
                : 0
            );
            samples.push({ px: xPos(midTime), segId: seg, carrierShares });
            subStart = subEnd;
          }
          cursor = next;
        }
        if (visEnd < to) pushExactSample(visEnd);
      }

      let runStart = 0;
      while (runStart < samples.length) {
        const seg = samples[runStart].segId;
        let runEnd = runStart + 1;
        while (runEnd < samples.length && samples[runEnd].segId === seg) runEnd += 1;

        const runLen = runEnd - runStart;
        const cumulativePct = new Float64Array(runLen);
        const prevY = new Float64Array(runLen).fill(bottom);

        if (runLen === 1) {
          const s = samples[runStart];
          let acc = 0;
          for (let c = 0; c < activeCount; c += 1) {
            const nextAcc = acc + s.carrierShares[c];
            const y0 = yPos(acc);
            const y1 = yPos(nextAcc);
            ctx.fillStyle = RENEWABLE_CARRIERS[activeCarrierIndices[c]].color;
            ctx.fillRect(s.px - 2, y1, 4, Math.max(1, y0 - y1));
            acc = nextAcc;
          }
        } else {
          for (let c = 0; c < activeCount; c += 1) {
            const currY = new Float64Array(runLen);
            for (let k = 0; k < runLen; k += 1) {
              cumulativePct[k] += samples[runStart + k].carrierShares[c];
              currY[k] = yPos(cumulativePct[k]);
            }
            ctx.beginPath();
            ctx.moveTo(samples[runStart].px, currY[0]);
            for (let k = 1; k < runLen; k += 1) ctx.lineTo(samples[runStart + k].px, currY[k]);
            for (let k = runLen - 1; k >= 0; k -= 1) ctx.lineTo(samples[runStart + k].px, prevY[k]);
            ctx.closePath();

            ctx.fillStyle = RENEWABLE_CARRIERS[activeCarrierIndices[c]].color;
            ctx.globalAlpha = 0.82;
            ctx.fill();
            ctx.globalAlpha = 1;
            prevY.set(currY);
          }

          // Obere dunkle Abschlusslinie fuer gestochen scharfe Kontur
          ctx.beginPath();
          ctx.moveTo(samples[runStart].px, prevY[0]);
          for (let k = 1; k < runLen; k += 1) ctx.lineTo(samples[runStart + k].px, prevY[k]);
          ctx.strokeStyle = "#0f172a";
          ctx.lineWidth = 1.3;
          ctx.stroke();
        }
        runStart = runEnd;
      }
    }

    function drawSmoothingLine(from: number, to: number) {
      if (!smoothedShares || from >= to) return;
      const ctx = chartCtx!;
      const step = Math.max(1, Math.floor((to - from) / (Math.max(1, Math.ceil(plotWidth)) * 2)));
      ctx.beginPath();
      let prevIdx = -1;
      for (let idx = from; idx < to; idx += step) {
        const px = xPos(times[idx]);
        const py = yPos(smoothedShares[idx]);
        if (prevIdx < 0 || segmentIds[prevIdx] !== segmentIds[idx]) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
        prevIdx = idx;
      }
      if (prevIdx !== to - 1) {
        const last = to - 1;
        if (prevIdx < 0 || segmentIds[prevIdx] !== segmentIds[last]) ctx.moveTo(xPos(times[last]), yPos(smoothedShares[last]));
        else ctx.lineTo(xPos(times[last]), yPos(smoothedShares[last]));
      }
      ctx.strokeStyle = "#dc2626";
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    function drawChart() {
      prepCtx(chartCtx!, chartCanvas!);
      const visStart = lowerBound(times, visibleMin);
      const visEnd = upperBound(times, visibleMax);

      if (viewMode === "histogram") {
        drawHistogram(visStart, visEnd);
        return;
      }

      drawAxes();
      const from = Math.max(0, visStart - 1);
      const to = Math.min(count, visEnd + 1);
      if (from >= to) return;

      chartCtx!.save();
      chartCtx!.beginPath();
      chartCtx!.rect(left, top, plotWidth, plotHeight);
      chartCtx!.clip();

      if (viewMode === "stacked") drawStackedSeries(visStart, visEnd, from, to);
      else drawLineSeries(visStart, visEnd, from, to);
      if (smoothedShares) drawSmoothingLine(from, to);

      chartCtx!.restore();
    }

    function getHoverIndex(): number {
      if (!mouse || interacting || viewMode === "histogram") return -1;
      if (mouse.x < left || mouse.x > right || mouse.y < top || mouse.y > bottom) return -1;
      const ts = timeAtPx(mouse.x);
      if (ts < times[0] || ts >= coverageEnds[count - 1]) return -1;

      const after = upperBound(times, ts);
      const before = after - 1;
      if (before >= 0 && after < count && ts >= coverageEnds[before] && ts < times[after]) return -1;

      let idx: number;
      if (before < 0) idx = 0;
      else if (after >= count) idx = count - 1;
      else if (aggregation !== "raw" && ts < coverageEnds[before]) idx = before;
      else idx = ts - times[before] <= times[after] - ts ? before : after;

      const px = xPos(times[idx]);
      return px >= left && px <= right ? idx : -1;
    }

    // Exakt dein detailliertes Original-Tooltip mit allen Farb-Quadraten & Einzelanteilen
    function drawOverlay(force = false) {
      const index = getHoverIndex();
      if (!force && index === prevHoverIndex && prevHoverTransform === transform) return;
      prevHoverIndex = index;
      prevHoverTransform = transform;

      const ctx = overlayCtx!;
      prepCtx(ctx, overlayCanvas!);
      if (index < 0) return;

      const shareVal = shares[index];
      const px = xPos(times[index]);
      const py = yPos(shareVal);

      ctx.save();
      ctx.beginPath();
      ctx.rect(left, top, plotWidth, plotHeight);
      ctx.clip();
      ctx.strokeStyle = "#64748b";
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(px, top);
      ctx.lineTo(px, bottom);
      ctx.moveTo(left, py);
      ctx.lineTo(right, py);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.beginPath();
      ctx.arc(px, py, 5, 0, Math.PI * 2);
      ctx.fillStyle = "#2563eb";
      ctx.fill();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();

      const hasSmoothing = smoothedShares !== null;
      const showBreakdown = viewMode === "stacked" || activeCarrierIndices.length < RENEWABLE_CARRIERS.length;
      const breakdownRows = showBreakdown ? activeCarrierIndices.length : 0;
      const nucFilled = false;

      const tw = Math.min(325, cssWidth - 16);
      const th =
        118 +
        (hasSmoothing ? 20 : 0) +
        (breakdownRows > 0 ? 10 + breakdownRows * 17 : 0) +
        (nucFilled ? 24 : 0);

      const prefX = px + 14 + tw > right ? px - tw - 14 : px + 14;
      const tx = clamp(prefX, 8, Math.max(8, cssWidth - tw - 8));
      const ty = clamp(py - th - 12, 8, Math.max(8, cssHeight - th - 8));

      ctx.save();
      ctx.translate(tx, ty);
      drawRoundedRect(ctx, tw, th, 6);
      ctx.fillStyle = "rgba(15, 23, 42, 0.96)";
      ctx.fill();

      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      const textW = Math.max(1, tw - 24);
      let cursorY = 20;

      ctx.font = "12px " + FONT;
      ctx.fillStyle = "#cbd5e1";
      ctx.fillText("Von: " + formatDate(new Date(times[index])), 12, cursorY, textW);
      cursorY += 19;
      ctx.fillText("Bis: " + formatDate(new Date(ends[index])), 12, cursorY, textW);
      cursorY += 23;

      ctx.font = "600 13px " + FONT;
      ctx.fillStyle = "#ffffff";
      ctx.fillText("Anteil: " + formatNumber.format(shareVal) + " %", 12, cursorY, textW);
      cursorY += 20;

      if (hasSmoothing && smoothedShares) {
        ctx.font = "12px " + FONT;
        ctx.fillStyle = "#fca5a5";
        ctx.fillText("Gleitender Ø: " + formatNumber.format(smoothedShares[index]) + " %", 12, cursorY, textW);
        cursorY += 20;
      }

      ctx.font = "12px " + FONT;
      ctx.fillStyle = "#cbd5e1";
      ctx.fillText("Erneuerbar (Auswahl): " + formatNumber.format(selectedRenewable[index]) + " MWh", 12, cursorY, textW);
      cursorY += 20;
      ctx.fillText(
        (effectiveBasis === "consumption" ? "Gesamtverbrauch: " : "Gesamt: ") + formatNumber.format(totals[index]) + " MWh",
        12,
        cursorY,
        textW
      );
      cursorY += 16;

      if (breakdownRows > 0) {
        cursorY += 6;
        const tot = totals[index];
        for (let i = activeCarrierIndices.length - 1; i >= 0; i -= 1) {
          const cIdx = activeCarrierIndices[i];
          const meta = RENEWABLE_CARRIERS[cIdx];
          const val = renewableCarriers[cIdx][index];
          const pct = tot > 0 ? (val / tot) * 100 : 0;

          ctx.fillStyle = meta.color;
          ctx.fillRect(12, cursorY - 8, 8, 8);
          ctx.font = "11px " + FONT;
          ctx.fillStyle = "#e2e8f0";
          ctx.fillText(
            meta.label + ": " + formatPercent.format(pct) + " % (" + formatNumber.format(val) + " MWh)",
            25,
            cursorY,
            textW - 14
          );
          cursorY += 17;
        }
      }

      if (nucFilled) {
        cursorY += 6;
        ctx.font = "11px " + FONT;
        ctx.fillStyle = "#fbbf24";
        ctx.fillText('Kernenergie: „-“ als 0 MWh ergänzt', 12, cursorY, textW);
      }
      ctx.restore();
    }

    function scheduleDraw(redrawChart: boolean) {
      if (disposed) return;
      chartDirty = chartDirty || redrawChart;
      overlayDirty = true;
      if (animationFrame !== 0) return;

      animationFrame = requestAnimationFrame(() => {
        animationFrame = 0;
        if (disposed) return;
        const forceOv = chartDirty;
        if (chartDirty) {
          chartDirty = false;
          updateVisibleScale();
          drawChart();
        }
        if (overlayDirty) {
          overlayDirty = false;
          drawOverlay(forceOv);
        }
      });
    }

    const selection = d3.select(overlayCanvas);
    const zoom = d3
      .zoom<HTMLCanvasElement, unknown>()
      .scaleExtent([1, maxZoomFactor])
      .clickDistance(4)
      .filter((ev: Event) => {
        const input = ev as MouseEvent;
        if (input.button && ev.type !== "wheel") return false;
        if (input.ctrlKey && ev.type !== "wheel") return false;
        const [px, py] = d3.pointer(ev, overlayCanvas);
        return px >= left && px <= right && py >= top && py <= bottom;
      })
      .on("start.chart", () => {
        interacting = true;
        mouse = null;
        scheduleDraw(false);
      })
      .on("zoom.chart", (ev: d3.D3ZoomEvent<HTMLCanvasElement, unknown>) => {
        transform = ev.transform;
        mouse = null;
        updateVisibleScale();
        scheduleDraw(true);
        scheduleSummary(false);
      })
      .on("end.chart", () => {
        interacting = false;
        scheduleSummary(true);
      });

    function buildTransform(fromMs: number, toMs: number): d3.ZoomTransform {
      const cFrom = clamp(fromMs, domainMin, domainMax);
      const cTo = clamp(toMs, domainMin, domainMax);
      if (cTo - cFrom >= domainSpan * 0.999 || cTo <= cFrom) return d3.zoomIdentity;
      const x0 = baseX(new Date(cFrom));
      const x1 = baseX(new Date(cTo));
      const k = clamp(plotWidth / Math.max(1e-6, x1 - x0), 1, maxZoomFactor);
      const tx = clamp((left + right) / 2 - k * ((x0 + x1) / 2), right * (1 - k), left * (1 - k));
      return d3.zoomIdentity.translate(tx, top * (1 - k)).scale(k);
    }

    zoomToRangeRef.current = (f: number, t: number) => {
      mouse = null;
      selection.call(zoom.transform, buildTransform(f, t));
      scheduleSummary(true);
    };
    resetZoomRef.current = () => {
      mouse = null;
      savedViewportRef.current = null;
      selection.call(zoom.transform, d3.zoomIdentity);
      scheduleSummary(true);
    };

    selection.call(zoom).on("dblclick.zoom", null).on("dblclick.reset", (ev: MouseEvent) => {
      ev.preventDefault();
      resetZoomRef.current?.();
    });

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerType === "touch" || ev.buttons !== 0 || interacting) {
        if (mouse) {
          mouse = null;
          scheduleDraw(false);
        }
        return;
      }
      const [px, py] = d3.pointer(ev, overlayCanvas);
      mouse = { x: px, y: py };
      scheduleDraw(false);
    };
    const onLeave = () => {
      mouse = null;
      scheduleDraw(false);
    };
    overlayCanvas.addEventListener("pointermove", onMove, { passive: true });
    overlayCanvas.addEventListener("pointerleave", onLeave, { passive: true });

    function resize() {
      if (disposed) return;
      const bounds = container!.getBoundingClientRect();
      const nextW = Math.max(1, bounds.width);
      const nextH = Math.max(1, bounds.height);
      const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
      const pw = Math.max(1, Math.round(nextW * dpr));
      const ph = Math.max(1, Math.round(nextH * dpr));
      if (cssWidth === nextW && cssHeight === nextH && chartCanvas!.width === pw && chartCanvas!.height === ph) return;

      const oldCenter = (visibleMin + visibleMax) / 2;
      cssWidth = nextW;
      cssHeight = nextH;
      left = Math.min(Math.max(0, marginLeft), cssWidth * 0.35);
      right = cssWidth - Math.min(Math.max(0, marginRight), cssWidth * 0.2);
      top = Math.min(Math.max(0, marginTop), cssHeight * 0.2);
      bottom = cssHeight - Math.min(Math.max(0, marginBottom), cssHeight * 0.35);
      plotWidth = Math.max(1, right - left);
      plotHeight = Math.max(1, bottom - top);
      rasterScaleX = pw / cssWidth;
      rasterScaleY = ph / cssHeight;

      chartCanvas!.width = pw;
      chartCanvas!.height = ph;
      overlayCanvas!.width = pw;
      overlayCanvas!.height = ph;
      baseX.range([left, right]);
      zoom.extent([[left, top], [right, bottom]]).translateExtent([[left, top], [right, bottom]]);

      let nextT: d3.ZoomTransform;
      if (!initializedViewport) {
        initializedViewport = true;
        nextT = savedViewportRef.current?.isZoomed
          ? buildTransform(savedViewportRef.current.min, savedViewportRef.current.max)
          : d3.zoomIdentity;
      } else {
        const k = transform.k;
        const tx = clamp((left + right) / 2 - k * baseX(new Date(oldCenter)), right * (1 - k), left * (1 - k));
        nextT = d3.zoomIdentity.translate(tx, top * (1 - k)).scale(k);
      }
      mouse = null;
      selection.call(zoom.transform, nextT);
      scheduleDraw(true);
      scheduleSummary(true);
    }

    const ro = new ResizeObserver(resize);
    ro.observe(container);
    window.addEventListener("resize", resize, { passive: true });
    resize();

    return () => {
      disposed = true;
      if (animationFrame !== 0) cancelAnimationFrame(animationFrame);
      if (summaryTimeout !== 0) window.clearTimeout(summaryTimeout);
      ro.disconnect();
      window.removeEventListener("resize", resize);
      overlayCanvas.removeEventListener("pointermove", onMove);
      overlayCanvas.removeEventListener("pointerleave", onLeave);
    };
  }, [model, viewMode, aggregation, effectiveBasis, marginTop, marginRight, marginBottom, marginLeft]);

  const handleToggleCarrier = (id: RenewableCarrierId) => {
    setSelectedCarriers((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        if (next.size === 1) return prev;
        next.delete(id);
      } else next.add(id);
      return next;
    });
  };

  const handleFocusTimestamp = (ts: number | null) => {
    if (ts === null || !rawData) return;
    const span = viewportSummary ? viewportSummary.visibleMax - viewportSummary.visibleMin : 7 * 86_400_000;
    const target = Math.min(span, 48 * 3_600_000);
    zoomToRangeRef.current?.(ts - target / 2, ts + target / 2);
  };

  const handleApplyCustomRange = (ev: FormEvent) => {
    ev.preventDefault();
    const f = parseInputDateTime(rangeFromInput) ?? parseInputDateTimeSec(rangeFromInput);
    const t = parseInputDateTime(rangeToInput) ?? parseInputDateTimeSec(rangeToInput);
    if (!f || !t || t.getTime() <= f.getTime()) {
      setRangeInputError("Bitte gültigen Zeitraum angeben.");
      return;
    }
    setRangeInputError(null);
    zoomToRangeRef.current?.(f.getTime(), t.getTime());
  };

  const handleExportPng = () => {
    const chartCanvas = chartCanvasRef.current;
    if (!chartCanvas || !model || !viewportSummary) return;
    const scale = chartCanvas.width / Math.max(1, chartCanvas.clientWidth || width);
    const headerPx = Math.round(74 * scale);

    const exportCanvas = document.createElement("canvas");
    exportCanvas.width = chartCanvas.width;
    exportCanvas.height = chartCanvas.height + headerPx;
    const ctx = exportCanvas.getContext("2d");
    if (!ctx) return;

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, exportCanvas.width, exportCanvas.height);
    ctx.save();
    ctx.scale(scale, scale);
    ctx.fillStyle = "#0f172a";
    ctx.font = "600 15px " + FONT;
    ctx.fillText(
      "Anteil erneuerbarer Energien " +
      (effectiveBasis === "consumption" ? "am Gesamtstromverbrauch" : "an der Stromerzeugung"),
      16,
      24
    );
    const aggLabel = AGGREGATION_OPTIONS.find((o) => o.value === aggregation)?.label ?? aggregation;
    ctx.fillStyle = "#475569";
    ctx.font = "12px " + FONT;
    ctx.fillText(
      "Zeitraum: " +
      formatDate(new Date(viewportSummary.visibleMin)) +
      " – " +
      formatDate(new Date(viewportSummary.visibleMax)) +
      " | Auflösung: " +
      aggLabel +
      " | Ø Anteil: " +
      formatPercent.format(viewportSummary.weightedShare) +
      " %",
      16,
      44
    );

    let legendX = 16;
    ctx.font = "11px " + FONT;
    for (const cIdx of model.activeCarrierIndices) {
      const meta = RENEWABLE_CARRIERS[cIdx];
      ctx.fillStyle = meta.color;
      ctx.fillRect(legendX, 54, 9, 9);
      legendX += 13;
      ctx.fillStyle = "#334155";
      ctx.fillText(meta.label, legendX, 62);
      legendX += ctx.measureText(meta.label).width + 14;
    }
    ctx.restore();
    ctx.drawImage(chartCanvas, 0, headerPx);

    const tag =
      formatFileDate(new Date(viewportSummary.visibleMin)) +
      "_bis_" +
      formatFileDate(new Date(viewportSummary.visibleMax));
    exportCanvas.toBlob((blob) => {
      if (blob) triggerBlobDownload(blob, "ist-analyse_" + tag + ".png");
    }, "image/png");
  };

  const handleExportCsv = () => {
    if (!model || !viewportSummary) return;
    const { series, shares, selectedRenewable, smoothedShares } = model;
    const from = clamp(viewportSummary.visibleStart, 0, series.count);
    const to = clamp(viewportSummary.visibleEnd, from, series.count);
    const aggLabel = AGGREGATION_OPTIONS.find((o) => o.value === aggregation)?.label ?? aggregation;

    const headers = [
      "Datum von",
      "Datum bis",
      "Auflösung",
      "Anteil Auswahl [%]",
      ...(smoothedShares ? ["Gleitender Durchschnitt [%]"] : []),
      "Erneuerbar Auswahl [MWh]",
      "Erneuerbar Gesamt [MWh]",
      effectiveBasis === "consumption" ? "Gesamtverbrauch [MWh]" : "Gesamterzeugung [MWh]",
      ...RENEWABLE_CARRIERS.map((c) => c.label + " [MWh]"),
      "Kernenergie als 0 ergänzt",
    ];
    const lines = [headers.join(";")];
    for (let i = from; i < to; i += 1) {
      lines.push(
        [
          formatDate(new Date(series.times[i])),
          formatDate(new Date(series.ends[i])),
          aggLabel,
          formatCsvDecimal(shares[i]),
          ...(smoothedShares ? [formatCsvDecimal(smoothedShares[i])] : []),
          formatCsvDecimal(selectedRenewable[i]),
          formatCsvDecimal(series.allRenewable[i]),
          formatCsvDecimal(series.totals[i]),
          ...RENEWABLE_CARRIERS.map((c) => formatCsvDecimal(series.renewableCarriers[c.index][i])),
          series.nuclearFilled[i] === 1 ? "Ja" : "Nein",
        ].join(";")
      );
    }
    const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const tag =
      formatFileDate(new Date(viewportSummary.visibleMin)) +
      "_bis_" +
      formatFileDate(new Date(viewportSummary.visibleMax));
    triggerBlobDownload(blob, "ist-analyse_" + aggregation + "_" + tag + ".csv");
  };

  const basisTitle =
    effectiveBasis === "consumption" ? "am Gesamtstromverbrauch" : "an der Stromerzeugung";

  return (
    <div
      style={{
        fontFamily: FONT,
        color: "#0f172a",
        padding: "14px 20px",
        height: "100vh",
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: 12, marginBottom: 12 }}>
        <H2 style={{ margin: 0 }}>Anteil erneuerbarer Energien {basisTitle}</H2>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {rawData?.hasConsumption && (
            <select
              value={effectiveBasis}
              onChange={(e) => setBasis(e.target.value as ReferenceBasis)}
              style={{ ...SELECT_STYLE, fontWeight: 600, borderColor: "#93c5fd", background: "#eff6ff" }}
            >
              <option value="consumption">Bezug: Gesamtstromverbrauch</option>
              <option value="generation">Bezug: Gesamterzeugung</option>
            </select>
          )}
          {model && !loading && (
            <>
              <button type="button" onClick={handleExportPng} style={BTN_STYLE}>PNG speichern</button>
              <button type="button" onClick={handleExportCsv} style={BTN_STYLE}>Ausschnitt als CSV</button>
            </>
          )}
        </div>
      </div>

      {loading && <p>Daten werden aus DuckDB geladen …</p>}
      {error && <p style={{ color: "#dc2626", background: "#fef2f2", padding: "10px 12px", borderRadius: 6 }}>{error}</p>}

      {notLoadedYet && !loading && (
        <div style={{ background: "#ffffff", border: "1px solid #cbd5e1", borderRadius: 10, padding: 20, marginBottom: 16 }}>
          <strong>Noch keine Parquet-Daten in DuckDB vorhanden.</strong>
          <p style={{ margin: "8px 0 12px", color: "#475569", fontSize: 13 }}>
            Lege deine CSV-Dateien in <Code>workspace-data/01-raw/</Code> oder einem Unterordner ab und starte den Import:
          </p>
          <button type="button" onClick={handleIngest} disabled={ingesting} style={{ ...BTN_STYLE, background: "#2563eb", color: "#fff", fontWeight: 600, opacity: ingesting ? 0.7 : 1, cursor: ingesting ? "wait" : "pointer" }}>
            {ingesting ? "Import läuft …" : "Jetzt aus 01-raw/ importieren"}
          </button>
        </div>
      )}

      {rawData && model && !loading && !error && (
        <>


          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "10px 16px", marginBottom: 12 }}>
            <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
              <span style={{ fontSize: 12, color: "#475569", marginRight: 2 }}>Zeitraum:</span>
              <button type="button" onClick={() => zoomToRangeRef.current?.(rawData.ends[rawData.count - 1] - 7 * 86_400_000, rawData.ends[rawData.count - 1])} style={BTN_STYLE}>7 Tage</button>
              <button type="button" onClick={() => zoomToRangeRef.current?.(rawData.ends[rawData.count - 1] - 30 * 86_400_000, rawData.ends[rawData.count - 1])} style={BTN_STYLE}>30 Tage</button>
              <button type="button" onClick={() => zoomToRangeRef.current?.(rawData.ends[rawData.count - 1] - 90 * 86_400_000, rawData.ends[rawData.count - 1])} style={BTN_STYLE}>90 Tage</button>
              <button type="button" onClick={() => zoomToRangeRef.current?.(rawData.ends[rawData.count - 1] - 365 * 86_400_000, rawData.ends[rawData.count - 1])} style={BTN_STYLE}>1 Jahr</button>
              {rawData.availableYears.map((yr) => (
                <button key={yr} type="button" onClick={() => zoomToRangeRef.current?.(Date.UTC(yr, 0, 1), Date.UTC(yr + 1, 0, 1))} style={BTN_STYLE}>{yr}</button>
              ))}
              <button type="button" onClick={() => resetZoomRef.current?.()} style={BTN_STYLE}>Gesamt</button>
            </div>

            <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, color: "#475569" }}>
                Auflösung:
                <select value={aggregation} onChange={(e) => setAggregation(e.target.value as AggregationLevel)} style={SELECT_STYLE}>
                  {AGGREGATION_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </label>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, color: "#475569" }}>
                Glättung:
                <select value={smoothing} onChange={(e) => setSmoothing(e.target.value as SmoothingWindow)} style={SELECT_STYLE}>
                  {SMOOTHING_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </label>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, color: "#475569" }}>
                Ansicht:
                <select value={viewMode} onChange={(e) => setViewMode(e.target.value as ChartViewMode)} style={SELECT_STYLE}>
                  <option value="line">Linie (Auswahl gesamt)</option>
                  <option value="stacked">Gestapelte Fläche (Energieträger)</option>
                  <option value="histogram">Histogramm</option>
                </select>
              </label>
            </div>
          </div>

          <form onSubmit={handleApplyCustomRange} style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 12, fontSize: 12 }}>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "#475569" }}>
              Von: <input type="datetime-local" value={rangeFromInput} onChange={(e) => setRangeFromInput(e.target.value)} style={INPUT_STYLE} />
            </label>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "#475569" }}>
              Bis: <input type="datetime-local" value={rangeToInput} onChange={(e) => setRangeToInput(e.target.value)} style={INPUT_STYLE} />
            </label>
            <button type="submit" style={BTN_STYLE}>Zeitraum anwenden</button>
            {rangeInputError && <span style={{ color: "#dc2626" }}>{rangeInputError}</span>}
          </form>

          {viewportSummary && (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(175px, 1fr))", gap: 10, marginBottom: 12 }}>
              <div style={{ padding: "10px 12px", borderRadius: 8, border: "1px solid #bfdbfe", background: "#eff6ff" }}>
                <div style={{ fontSize: 11, color: "#1e40af", marginBottom: 2 }}>Ø Anteil im Ausschnitt (gewichtet)</div>
                <div style={{ fontSize: 20, fontWeight: 700, color: "#1d4ed8" }}>{formatPercent.format(viewportSummary.weightedShare)} %</div>
                <div style={{ fontSize: 11, color: "#475569" }}>{viewportSummary.pointCount.toLocaleString("de-DE")} Intervalle sichtbar</div>
              </div>

              <div
                onClick={() => handleFocusTimestamp(viewportSummary.minTime)}
                title="Klicken, um das Minimum im Diagramm zu fokussieren"
                style={{ padding: "10px 12px", borderRadius: 8, border: "1px solid #e2e8f0", background: "#fff", cursor: "pointer" }}
              >
                <div style={{ fontSize: 11, color: "#64748b", marginBottom: 2 }}>Minimum im Ausschnitt</div>
                <div style={{ fontSize: 18, fontWeight: 700 }}>{viewportSummary.minShare !== null ? formatPercent.format(viewportSummary.minShare) + " %" : "–"}</div>
                <div style={{ fontSize: 11, color: "#64748b" }}>{viewportSummary.minTime !== null ? formatDate(new Date(viewportSummary.minTime)) : "Keine Daten"}</div>
              </div>

              <div
                onClick={() => handleFocusTimestamp(viewportSummary.maxTime)}
                title="Klicken, um das Maximum im Diagramm zu fokussieren"
                style={{ padding: "10px 12px", borderRadius: 8, border: "1px solid #e2e8f0", background: "#fff", cursor: "pointer" }}
              >
                <div style={{ fontSize: 11, color: "#64748b", marginBottom: 2 }}>Maximum im Ausschnitt</div>
                <div style={{ fontSize: 18, fontWeight: 700 }}>{viewportSummary.maxShare !== null ? formatPercent.format(viewportSummary.maxShare) + " %" : "–"}</div>
                <div style={{ fontSize: 11, color: "#64748b" }}>{viewportSummary.maxTime !== null ? formatDate(new Date(viewportSummary.maxTime)) : "Keine Daten"}</div>
              </div>

              <div style={{ padding: "10px 12px", borderRadius: 8, border: "1px solid #e2e8f0", background: "#fff" }}>
                <div style={{ fontSize: 11, color: "#64748b", marginBottom: 2 }}>
                  {effectiveBasis === "consumption" ? "Verbrauchsdeckung im Ausschnitt" : "Erzeugung im Ausschnitt"}
                </div>
                <div style={{ fontSize: 16, fontWeight: 700, color: "#0f766e" }}>
                  {formatEnergyAuto(viewportSummary.selectedRenewableMwh)}{" "}
                  <span style={{ fontSize: 11, fontWeight: 400, color: "#64748b" }}>Erneuerbar (Auswahl)</span>
                </div>
                <div style={{ fontSize: 11, color: "#64748b" }}>
                  von {formatEnergyAuto(viewportSummary.totalMwh)} {effectiveBasis === "consumption" ? "Gesamtverbrauch" : "Gesamterzeugung"}
                </div>
              </div>
            </div>
          )}

          <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
            <span style={{ fontSize: 12, color: "#475569" }}>Energieträger (Doppelklick = einzeln):</span>
            {RENEWABLE_CARRIERS.map((c) => {
              const active = selectedCarriers.has(c.id);
              const pct = viewportSummary?.carrierShareOfTotal[c.index] ?? 0;
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => handleToggleCarrier(c.id)}
                  onDoubleClick={() => setSelectedCarriers(new Set([c.id]))}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    padding: "4px 10px",
                    fontSize: 12,
                    fontFamily: FONT,
                    borderRadius: 999,
                    border: "1px solid " + (active ? c.color : "#cbd5e1"),
                    background: active ? "#ffffff" : "#f8fafc",
                    color: active ? "#0f172a" : "#94a3b8",
                    opacity: active ? 1 : 0.65,
                    cursor: "pointer",
                  }}
                >
                  <span style={{ width: 9, height: 9, borderRadius: "50%", background: active ? c.color : "#cbd5e1" }} />
                  <span>{c.label}</span>
                  <strong style={{ fontSize: 11, color: active ? "#334155" : "#94a3b8" }}>{formatPercent.format(pct)} %</strong>
                </button>
              );
            })}
            {selectedCarriers.size < RENEWABLE_CARRIERS.length && (
              <button
                type="button"
                onClick={() => setSelectedCarriers(new Set(RENEWABLE_CARRIERS.map((c) => c.id)))}
                style={{ ...BTN_STYLE, borderRadius: 999, color: "#2563eb", borderColor: "#93c5fd" }}
              >
                Alle auswählen
              </button>
            )}
          </div>
        </>
      )}

            <div
        ref={containerRef}
        style={{
          position: "relative",
          width: "100%",
          flex: 1,
          minHeight: 180,
          background: "#ffffff",
          borderRadius: 10,
          border: "1px solid #e2e8f0",
          overflow: "hidden",
        }}
      > 

        <canvas ref={chartCanvasRef} style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none" }} />
        <canvas ref={overlayCanvasRef} style={{ position: "absolute", inset: 0, width: "100%", height: "100%", cursor: model ? "crosshair" : "default", touchAction: "none" }} />
      </div>
    </div>
  );
}

import { useEffect, useMemo, useRef, useState } from "react";
import * as d3 from "d3";
import {
  FONT,
  clamp,
  formatDate,
  formatNumber,
  formatTickDate,
  formatTime,
  lowerBound,
  upperBound,
} from "../baseline-analysis/smardDataModel";

const CARRIERS = [
  { label: "Biomasse", color: "#16a34a" },
  { label: "Wasserkraft", color: "#0891b2" },
  { label: "Wind Offshore", color: "#1d4ed8" },
  { label: "Wind Onshore", color: "#3b82f6" },
  { label: "Photovoltaik", color: "#eab308" },
] as const;

type UnpackedYear = {
  count: number;
  times: Float64Array;
  ends: Float64Array;
  carriersGw: Float64Array[];
  totalGw: Float64Array;
  prefixCarriers: Float64Array[];
  minGw: number;
  peakGw: number;
  maxGw: number;
};

function isLeapYear(yr: number): boolean {
  return (yr % 4 === 0 && yr % 100 !== 0) || yr % 400 === 0;
}

function buildPrefix(arr: Float64Array): Float64Array {
  const out = new Float64Array(arr.length + 1);
  for (let i = 0; i < arr.length; i += 1) out[i + 1] = out[i] + arr[i];
  return out;
}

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

export default function Ms4InteractiveChart({
  engineUrl,
  scenarioName,
  targetYear = 2030,
  weatherYear,
  pvRatio,
  windOnRatio,
  windOffRatio,
  onExtremesComputed,
  onReady,
  onCanvasReady,
}: {
  engineUrl: string;
  scenarioName: string;
  targetYear?: number;
  weatherYear: number;
  pvRatio: number;
  windOnRatio: number;
  windOffRatio: number;
  onExtremesComputed?: (minGw: number, maxGw: number) => void;
  onReady?: () => void;
  onCanvasReady?: (canvas: HTMLCanvasElement | null) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartCanvasRef = useRef<HTMLCanvasElement>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement>(null);
  const resetZoomRef = useRef<(() => void) | null>(null);

  const [buffer, setBuffer] = useState<ArrayBuffer | null>(null);
  const [mode, setMode] = useState<"stacked" | "line">("stacked");
  const [isZoomed, setIsZoomed] = useState(false);

  useEffect(() => {
    onCanvasReady?.(chartCanvasRef.current);
    return () => onCanvasReady?.(null);
  }, [onCanvasReady]);

  useEffect(() => {
    let cancelled = false;
    const url = engineUrl + "/ms4/binary?scenario_id=mittel_2030&weather_year=" + String(weatherYear);

    fetch(url)
      .then((r) => (r.ok ? r.arrayBuffer() : null))
      .then((buf) => {
        if (!cancelled && buf) setBuffer(buf);
      })
      .catch(console.error)
      .finally(() => {
        if (!cancelled) onReady?.();
      });

    return () => {
      cancelled = true;
    };
  }, [engineUrl, weatherYear, onReady]);

  // Projiziert alle Zeitstempel exakt auf das gewaehlte Zieljahr (z.B. 01.01.30 - 31.12.30)!
  const series = useMemo<UnpackedYear | null>(() => {
    if (!buffer || buffer.byteLength < 56) return null;
    const rawCount = Math.floor(buffer.byteLength / 56);
    const f64 = rawCount * 8;

    const rawTimes = new Float64Array(buffer, 0 * f64, rawCount);
    const rawBio = new Float64Array(buffer, 2 * f64, rawCount);
    const rawHydro = new Float64Array(buffer, 3 * f64, rawCount);
    const rawWoff = new Float64Array(buffer, 4 * f64, rawCount);
    const rawWon = new Float64Array(buffer, 5 * f64, rawCount);
    const rawPv = new Float64Array(buffer, 6 * f64, rawCount);

    const targetIsLeap = isLeapYear(targetYear);
    const validIdx: number[] = [];
    for (let i = 0; i < rawCount; i += 1) {
      const d = new Date(rawTimes[i]);
      // Falls Wetterjahr ein Schaltjahr (29.02.) war, das Zieljahr (z.B. 2030) aber nicht -> 29.02. ueberspringen
      if (!targetIsLeap && d.getUTCMonth() === 1 && d.getUTCDate() === 29) continue;
      validIdx.push(i);
    }

    const count = validIdx.length;
    const times = new Float64Array(count);
    const ends = new Float64Array(count);
    const bioGw = new Float64Array(count);
    const hydroGw = new Float64Array(count);
    const woffGw = new Float64Array(count);
    const wonGw = new Float64Array(count);
    const pvGw = new Float64Array(count);
    const totalGw = new Float64Array(count);

    let minVal = Infinity;
    let peakVal = 0;
    let prevMs = -Infinity;

    for (let k = 0; k < count; k += 1) {
      const idx = validIdx[k];
      const d = new Date(rawTimes[idx]);
      let projMs = Date.UTC(
        targetYear,
        d.getUTCMonth(),
        d.getUTCDate(),
        d.getUTCHours(),
        d.getUTCMinutes(),
        0
      );
      if (projMs <= prevMs) projMs = prevMs + 900_000;
      prevMs = projMs;

      times[k] = projMs;
      ends[k] = projMs + 900_000;
      bioGw[k] = rawBio[idx];
      hydroGw[k] = rawHydro[idx];
      woffGw[k] = rawWoff[idx] * windOffRatio;
      wonGw[k] = rawWon[idx] * windOnRatio;
      pvGw[k] = rawPv[idx] * pvRatio;

      const sum = bioGw[k] + hydroGw[k] + woffGw[k] + wonGw[k] + pvGw[k];
      totalGw[k] = sum;
      if (sum < minVal) minVal = sum;
      if (sum > peakVal) peakVal = sum;
    }

    const carriersGw = [bioGw, hydroGw, woffGw, wonGw, pvGw];
    const maxGw = Math.max(25, Math.ceil(peakVal / 25) * 25);
    return {
      count,
      times,
      ends,
      carriersGw,
      totalGw,
      prefixCarriers: carriersGw.map(buildPrefix),
      minGw: Number.isFinite(minVal) ? minVal : 0,
      peakGw: peakVal,
      maxGw,
    };
  }, [buffer, targetYear, pvRatio, windOnRatio, windOffRatio]);

  useEffect(() => {
    if (series && onExtremesComputed) {
      onExtremesComputed(series.minGw, series.peakGw);
    }
  }, [series, onExtremesComputed]);

  useEffect(() => {
    const container = containerRef.current;
    const chartCanvas = chartCanvasRef.current;
    const overlayCanvas = overlayCanvasRef.current;
    if (!series || !container || !chartCanvas || !overlayCanvas) return;

    const chartCtx = chartCanvas.getContext("2d");
    const overlayCtx = overlayCanvas.getContext("2d");
    if (!chartCtx || !overlayCtx) return;

    const { count, times, ends, carriersGw, totalGw, prefixCarriers, maxGw } = series;

    let cssWidth = 1;
    let cssHeight = 1;
    const left = 58;
    let right = 100;
    const top = 14;
    let bottom = 100;
    let plotWidth = 1;
    let plotHeight = 1;
    let scaleX = 1;
    let scaleY = 1;

    let transform = d3.zoomIdentity;
    let disposed = false;
    let interacting = false;
    let raf = 0;
    let chartDirty = true;
    let overlayDirty = true;
    let mouse: { x: number; y: number } | null = null;

    const domainMin = times[0];
    const domainMax = ends[count - 1];
    const domainSpan = Math.max(1, domainMax - domainMin);
    const maxZoom = Math.max(60, Math.ceil(domainSpan / (2 * 3_600_000)));

    const baseX = d3.scaleUtc().domain([new Date(domainMin), new Date(domainMax)]);
    let x = baseX.copy();
    let visMin = domainMin;
    let visMax = domainMax;
    let pxPerMs = 1;

    const xPos = (ts: number) => left + (ts - visMin) * pxPerMs;
    const yPos = (gw: number) => bottom - (clamp(gw, 0, maxGw) / maxGw) * plotHeight;
    const timeAtPx = (px: number) => visMin + (px - left) / pxPerMs;

    function prep(ctx: CanvasRenderingContext2D, c: HTMLCanvasElement) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, c.width, c.height);
      ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
    }

    function drawChart() {
      prep(chartCtx!, chartCanvas!);

      chartCtx!.save();
      chartCtx!.strokeStyle = "#e5e7eb";
      chartCtx!.lineWidth = 1;
      chartCtx!.font = "11px " + FONT;
      chartCtx!.fillStyle = "#64748b";
      chartCtx!.textAlign = "right";
      chartCtx!.textBaseline = "middle";

      const ySteps = 4;
      for (let s = 0; s <= ySteps; s += 1) {
        const val = (maxGw / ySteps) * s;
        const py = yPos(val);
        chartCtx!.beginPath();
        chartCtx!.moveTo(left, py);
        chartCtx!.lineTo(right, py);
        chartCtx!.stroke();
        chartCtx!.fillText(String(Math.round(val)) + " GW", left - 7, py);
      }

      chartCtx!.strokeStyle = "#94a3b8";
      chartCtx!.beginPath();
      chartCtx!.moveTo(left, top);
      chartCtx!.lineTo(left, bottom);
      chartCtx!.lineTo(right, bottom);
      chartCtx!.stroke();

      const ticks = x.ticks(Math.max(3, Math.min(12, Math.floor(plotWidth / 110))));
      chartCtx!.textAlign = "center";
      chartCtx!.textBaseline = "alphabetic";
      for (const t of ticks) {
        const px = xPos(t.getTime());
        if (px < left || px > right) continue;
        chartCtx!.fillText(
          visMax - visMin < 14 * 86_400_000 ? formatTime(t) + " (" + formatTickDate(t) + ")" : formatTickDate(t),
          px,
          bottom + 18
        );
      }
      chartCtx!.restore();

      const visStart = Math.max(0, lowerBound(times, visMin) - 1);
      const visEnd = Math.min(count, upperBound(times, visMax) + 1);
      if (visStart >= visEnd) return;

      const buckets = Math.max(1, Math.ceil(plotWidth));
      type Sample = { px: number; vals: number[]; tot: number };
      const samples: Sample[] = [];

      if (visEnd - visStart <= buckets * 2) {
        for (let i = visStart; i < visEnd; i += 1) {
          samples.push({
            px: xPos(times[i]),
            vals: [carriersGw[0][i], carriersGw[1][i], carriersGw[2][i], carriersGw[3][i], carriersGw[4][i]],
            tot: totalGw[i],
          });
        }
      } else {
        let cursor = visStart;
        for (let b = 0; b < buckets && cursor < visEnd; b += 1) {
          const bRight = left + ((b + 1) / buckets) * plotWidth;
          const next = b === buckets - 1 ? visEnd : lowerBound(times, timeAtPx(bRight), cursor, visEnd);
          if (next <= cursor) continue;
          const nSpan = next - cursor;
          const vals = [0, 1, 2, 3, 4].map((c) => (prefixCarriers[c][next] - prefixCarriers[c][cursor]) / nSpan);
          const midTs = (times[cursor] + times[next - 1]) / 2;
          samples.push({ px: xPos(midTs), vals, tot: vals[0] + vals[1] + vals[2] + vals[3] + vals[4] });
          cursor = next;
        }
      }

      if (samples.length < 2) return;

      chartCtx!.save();
      chartCtx!.beginPath();
      chartCtx!.rect(left, top, plotWidth, plotHeight);
      chartCtx!.clip();

      if (mode === "line") {
        chartCtx!.beginPath();
        chartCtx!.moveTo(samples[0].px, yPos(samples[0].tot));
        for (let k = 1; k < samples.length; k += 1) {
          chartCtx!.lineTo(samples[k].px, yPos(samples[k].tot));
        }
        chartCtx!.strokeStyle = "#2563eb";
        chartCtx!.lineWidth = 2;
        chartCtx!.stroke();
      } else {
        const len = samples.length;
        const cum = new Float64Array(len);
        const prevY = new Float64Array(len).fill(bottom);

        for (let c = 0; c < 5; c += 1) {
          const currY = new Float64Array(len);
          for (let k = 0; k < len; k += 1) {
            cum[k] += samples[k].vals[c];
            currY[k] = yPos(cum[k]);
          }
          chartCtx!.beginPath();
          chartCtx!.moveTo(samples[0].px, currY[0]);
          for (let k = 1; k < len; k += 1) chartCtx!.lineTo(samples[k].px, currY[k]);
          for (let k = len - 1; k >= 0; k -= 1) chartCtx!.lineTo(samples[k].px, prevY[k]);
          chartCtx!.closePath();
          chartCtx!.fillStyle = CARRIERS[c].color;
          chartCtx!.globalAlpha = 0.84;
          chartCtx!.fill();
          chartCtx!.globalAlpha = 1;
          prevY.set(currY);
        }

        chartCtx!.beginPath();
        chartCtx!.moveTo(samples[0].px, prevY[0]);
        for (let k = 1; k < len; k += 1) chartCtx!.lineTo(samples[k].px, prevY[k]);
        chartCtx!.strokeStyle = "#0f172a";
        chartCtx!.lineWidth = 1.2;
        chartCtx!.stroke();
      }

      chartCtx!.restore();
    }

    function drawOverlay() {
      prep(overlayCtx!, overlayCanvas!);
      if (!mouse || interacting) return;
      if (mouse.x < left || mouse.x > right || mouse.y < top || mouse.y > bottom) return;

      const ts = timeAtPx(mouse.x);
      if (ts < domainMin || ts > domainMax) return;
      const after = upperBound(times, ts);
      const before = Math.max(0, after - 1);
      const idx = after < count && ts - times[before] > times[after] - ts ? after : before;

      const px = xPos(times[idx]);
      const py = yPos(totalGw[idx]);

      overlayCtx!.save();
      overlayCtx!.strokeStyle = "#64748b";
      overlayCtx!.setLineDash([4, 4]);
      overlayCtx!.beginPath();
      overlayCtx!.moveTo(px, top);
      overlayCtx!.lineTo(px, bottom);
      overlayCtx!.stroke();
      overlayCtx!.setLineDash([]);
      overlayCtx!.beginPath();
      overlayCtx!.arc(px, py, 4.5, 0, Math.PI * 2);
      overlayCtx!.fillStyle = "#2563eb";
      overlayCtx!.fill();
      overlayCtx!.strokeStyle = "#fff";
      overlayCtx!.lineWidth = 2;
      overlayCtx!.stroke();
      overlayCtx!.restore();

      const tw = 290;
      const th = 160;
      const tx = clamp(px + 14 + tw > right ? px - tw - 14 : px + 14, 8, Math.max(8, cssWidth - tw - 8));
      const ty = clamp(py - th / 2, 6, Math.max(6, cssHeight - th - 6));

      overlayCtx!.save();
      overlayCtx!.translate(tx, ty);
      drawRoundedRect(overlayCtx!, tw, th, 6);
      overlayCtx!.fillStyle = "rgba(15, 23, 42, 0.95)";
      overlayCtx!.fill();

      overlayCtx!.font = "11.5px " + FONT;
      overlayCtx!.fillStyle = "#cbd5e1";
      overlayCtx!.fillText(
        formatDate(new Date(times[idx])) + " – " + formatTime(new Date(ends[idx])),
        12,
        20
      );

      overlayCtx!.font = "600 12.5px " + FONT;
      overlayCtx!.fillStyle = "#ffffff";
      overlayCtx!.fillText(
        "Gesamt: " + formatNumber.format(totalGw[idx]) + " GW (" + formatNumber.format(totalGw[idx] * 250) + " MWh)",
        12,
        40
      );

      let cy = 60;
      for (let c = 4; c >= 0; c -= 1) {
        const gw = carriersGw[c][idx];
        overlayCtx!.fillStyle = CARRIERS[c].color;
        overlayCtx!.fillRect(12, cy - 8, 8, 8);
        overlayCtx!.font = "11px " + FONT;
        overlayCtx!.fillStyle = "#e2e8f0";
        overlayCtx!.fillText(
          CARRIERS[c].label + ": " + formatNumber.format(gw) + " GW (" + formatNumber.format(gw * 250) + " MWh)",
          25,
          cy
        );
        cy += 18;
      }
      overlayCtx!.restore();
    }

    function schedule(redrawMain: boolean) {
      if (disposed) return;
      chartDirty = chartDirty || redrawMain;
      overlayDirty = true;
      if (raf !== 0) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (disposed) return;
        if (chartDirty) {
          chartDirty = false;
          x = transform.rescaleX(baseX);
          visMin = x.domain()[0].getTime();
          visMax = x.domain()[1].getTime();
          pxPerMs = plotWidth / Math.max(1, visMax - visMin);
          drawChart();
        }
        if (overlayDirty) {
          overlayDirty = false;
          drawOverlay();
        }
      });
    }

    const sel = d3.select(overlayCanvas);
    const zoom = d3
      .zoom<HTMLCanvasElement, unknown>()
      .scaleExtent([1, maxZoom])
      .on("start", () => {
        interacting = true;
        mouse = null;
        schedule(false);
      })
      .on("zoom", (ev: d3.D3ZoomEvent<HTMLCanvasElement, unknown>) => {
        transform = ev.transform;
        setIsZoomed(transform.k > 1.01);
        schedule(true);
      })
      .on("end", () => {
        interacting = false;
        schedule(false);
      });

    resetZoomRef.current = () => {
      sel.call(zoom.transform, d3.zoomIdentity);
      setIsZoomed(false);
      schedule(true);
    };

    sel.call(zoom).on("dblclick.zoom", null).on("dblclick.reset", () => resetZoomRef.current?.());

    const onMove = (ev: PointerEvent) => {
      if (ev.buttons !== 0 || interacting) return;
      const [px, py] = d3.pointer(ev, overlayCanvas);
      mouse = { x: px, y: py };
      schedule(false);
    };
    const onLeave = () => {
      mouse = null;
      schedule(false);
    };
    overlayCanvas.addEventListener("pointermove", onMove, { passive: true });
    overlayCanvas.addEventListener("pointerleave", onLeave, { passive: true });

    function resize() {
      if (disposed) return;
      const b = container!.getBoundingClientRect();
      cssWidth = Math.max(1, b.width);
      cssHeight = Math.max(1, b.height);
      const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
      const pw = Math.max(1, Math.round(cssWidth * dpr));
      const ph = Math.max(1, Math.round(cssHeight * dpr));

      right = cssWidth - 28;
      bottom = cssHeight - 26;
      plotWidth = Math.max(1, right - left);
      plotHeight = Math.max(1, bottom - top);
      scaleX = pw / cssWidth;
      scaleY = ph / cssHeight;

      chartCanvas!.width = pw;
      chartCanvas!.height = ph;
      overlayCanvas!.width = pw;
      overlayCanvas!.height = ph;

      baseX.range([left, right]);
      zoom.extent([[left, top], [right, bottom]]).translateExtent([[left, top], [right, bottom]]);
      schedule(true);
    }

    const ro = new ResizeObserver(resize);
    ro.observe(container);
    resize();

    return () => {
      disposed = true;
      if (raf !== 0) cancelAnimationFrame(raf);
      ro.disconnect();
      overlayCanvas.removeEventListener("pointermove", onMove);
      overlayCanvas.removeEventListener("pointerleave", onLeave);
    };
  }, [series, mode]);

  return (
    <div
      style={{
        flex: 1,
        minHeight: 165,
        background: "#ffffff",
        border: "1px solid #e2e8f0",
        borderRadius: 10,
        padding: "10px 14px 8px 14px",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, marginBottom: 6, flexShrink: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <strong style={{ fontSize: 13 }}>
            15-Min-Erzeugungsverlauf {targetYear} ({scenarioName} • Wetterbasis {weatherYear})
          </strong>
          <div style={{ display: "flex", gap: 10, fontSize: 11.5, color: "#475569" }}>
            {CARRIERS.map((c) => (
              <span key={c.label} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                <span style={{ width: 8, height: 8, borderRadius: "50%", background: c.color }} />
                {c.label}
              </span>
            ))}
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {isZoomed && (
            <button
              type="button"
              onClick={() => resetZoomRef.current?.()}
              style={{ padding: "3px 9px", fontSize: 11.5, fontWeight: 600, borderRadius: 6, border: "1px solid #93c5fd", background: "#eff6ff", color: "#1d4ed8", cursor: "pointer" }}
            >
              Zoom zurücksetzen
            </button>
          )}
          <select
            value={mode}
            onChange={(e) => setMode(e.target.value as "stacked" | "line")}
            style={{ padding: "3px 8px", fontSize: 11.5, borderRadius: 6, border: "1px solid #cbd5e1" }}
          >
            <option value="stacked">Gestapelte Fläche (GW)</option>
            <option value="line">Gesamtlinie (GW)</option>
          </select>
        </div>
      </div>

      <div ref={containerRef} style={{ position: "relative", flex: 1, minHeight: 0, width: "100%" }}>
        <canvas ref={chartCanvasRef} style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none" }} />
        <canvas ref={overlayCanvasRef} style={{ position: "absolute", inset: 0, width: "100%", height: "100%", cursor: "crosshair", touchAction: "none" }} />
      </div>
    </div>
  );
}

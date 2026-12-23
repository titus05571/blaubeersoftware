import { H2 } from "@blueprintjs/core";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from "react";
import * as d3 from "d3";
import ScenarioBadge from "../../components/layout/ScenarioBadge";
import { fileNameFromPath, saveCanvasPngWithDialog, saveCsvWithDialog } from "../../shared/fileExport";
import { FONT, formatDate } from "../baseline-analysis/smardDataModel";
import type { ScenarioRecord } from "../scenario-studio/ScenarioStudioView";
import { evaluateScenario, fetchNetzlastFromDuckDb, strokeTimeSeries, type EvaluatedScenario, type ParsedNetzlastData, type UnitMode } from "./netzlastModel";

type ViewTab = "timeseries" | "comparison";
type Hover = { x: number; y: number; w: number; h: number };

const M = { left: 72, right: 32, top: 26, bottom: 38 };
const shortDate = d3.utcFormat("%d.%m. %H:%M");
const f1 = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const f2 = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const f4 = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 4, maximumFractionDigits: 4 });

const CARD: CSSProperties = { background: "#ffffff", borderRadius: 10, border: "1px solid #e2e8f0", padding: "10px 14px" };
const BTN: CSSProperties = { padding: "4px 9px", fontSize: 11.5, fontFamily: FONT, borderRadius: 6, border: "1px solid #cbd5e1", background: "#fff", color: "#1e293b", cursor: "pointer" };
const TAB: CSSProperties = { ...BTN, background: "#eff6ff", borderColor: "#93c5fd", color: "#1d4ed8", fontWeight: 700 };

function evalFor(data: ParsedNetzlastData, rec: ScenarioRecord): EvaluatedScenario {
  const ev = evaluateScenario(data, { preset: "custom", targetTwh: rec.result.total_demand_twh }, "");
  return { ...ev, label: rec.params.name };
}

export default function NetzlastView({
  engineUrl,
  scenario,
  scenarios,
  onEditInStudio,
  onReady,
}: {
  engineUrl: string;
  scenario?: ScenarioRecord;
  scenarios: ScenarioRecord[];
  onEditInStudio: () => void;
  onReady?: () => void;
}) {
  const [data, setData] = useState<ParsedNetzlastData | null>(null);
  const [loading, setLoading] = useState(true);
  const [compareId, setCompareId] = useState<string>("basis");
  const [unitMode, setUnitMode] = useState<UnitMode>("powerGw");
  const [tab, setTab] = useState<ViewTab>("timeseries");
  const [winQ, setWinQ] = useState(672);
  const [start, setStart] = useState(0);
  const [hover, setHover] = useState<Hover | null>(null);
  const [exportMessage, setExportMessage] = useState("");
  const [exporting, setExporting] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    fetchNetzlastFromDuckDb(engineUrl)
      .then((res) => {
        if (!cancelled && res) {
          setData(res);
          const w = Math.min(res.count, 672);
          setStart(Math.max(0, Math.min(res.count - w, res.peakIdx - Math.floor(w / 2))));
        }
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [engineUrl]);

  useEffect(() => {
    if (!loading) onReady?.();
  }, [loading, onReady]);

  const evBase = useMemo(
    () => (data ? { ...evaluateScenario(data, { preset: "2025", targetTwh: data.meta.baseYearTwh }, ""), label: "Basis 2025 (gemessen)" } : null),
    [data]
  );
  const evMain = useMemo(() => (data && scenario ? evalFor(data, scenario) : null), [data, scenario]);
  const evCmp = useMemo(() => {
    if (!data || !evBase) return null;
    const rec = scenarios.find((s) => s.params.scenario_id === compareId);
    return rec ? evalFor(data, rec) : evBase;
  }, [data, evBase, scenarios, compareId]);

  const bars = useMemo(() => {
    if (!data || !evBase) return [];
    return [
      { label: "Basis 2025", color: "#64748b", ev: evBase },
      ...scenarios.slice(0, 9).map((s) => ({
        label: s.params.name.length > 18 ? s.params.name.slice(0, 17) + "…" : s.params.name,
        color: s.params.scenario_id === scenario?.params.scenario_id ? "#2563eb" : s.params.scenario_id.startsWith("ki-") ? "#7c3aed" : "#94a3b8",
        ev: evalFor(data, s),
      })),
    ];
  }, [data, evBase, scenarios, scenario]);

  const win = data ? Math.min(data.count, winQ) : 0;
  const s0 = data ? Math.max(0, Math.min(start, data.count - win)) : 0;
  const unit = unitMode === "powerGw" ? 4 / 1000 : 1;

  const exportCsv = async () => {
    if (!data || !evBase || !evMain || !evCmp) return;
    setExporting(true);
    setExportMessage("");
    try {
      const rows: unknown[][] = [["Zeitstempel", "Basis 2025 gemessen [MWh/15 min]", evMain.label + " [MWh/15 min]", evCmp.label + " [MWh/15 min]"]];
      for (let i = 0; i < data.count; i += 1) {
        rows.push([new Date(data.starts[i]).toISOString(), evBase.seriesMwh[i], evMain.seriesMwh[i], evCmp.seriesMwh[i]]);
      }
      const path = await saveCsvWithDialog("Netzlastmodell als CSV speichern", "Netzlastmodell_" + (scenario?.params.scenario_id ?? "szenario") + ".csv", rows, "netzlast");
      if (path) setExportMessage("CSV gespeichert: " + fileNameFromPath(path));
    } catch (error) {
      setExportMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setExporting(false);
    }
  };

  const exportPng = async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    setExporting(true);
    setExportMessage("");
    try {
      const path = await saveCanvasPngWithDialog("Netzlastdiagramm als PNG speichern", "Netzlastmodell_" + (scenario?.params.scenario_id ?? "szenario") + ".png", canvas, "netzlast");
      if (path) setExportMessage("PNG gespeichert: " + fileNameFromPath(path));
    } catch (error) {
      setExportMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setExporting(false);
    }
  };

  const tooltip = useMemo(() => {
    if (!hover || !data || !evBase || !evMain || !evCmp) return null;
    const pw = hover.w - M.left - M.right;
    const ph = hover.h - M.top - M.bottom;
    if (hover.x < M.left || hover.x > M.left + pw || hover.y < M.top || hover.y > M.top + ph) return null;
    const rel = (hover.x - M.left) / pw;
    if (tab === "timeseries") {
      const i = Math.max(s0, Math.min(s0 + win - 1, s0 + Math.round(rel * Math.max(1, win - 1))));
      const gw = (v: number) => f2.format((v * 4) / 1000) + " GW";
      return {
        title: formatDate(new Date(data.starts[i])),
        rows: [
          ["Basis 2025", gw(evBase.seriesMwh[i]), "#cbd5e1"],
          [evMain.label, gw(evMain.seriesMwh[i]), "#60a5fa"],
          ["Vergleich: " + evCmp.label, gw(evCmp.seriesMwh[i]), "#fb923c"],
        ],
      };
    }
    const b = bars[Math.max(0, Math.min(bars.length - 1, Math.floor(rel * bars.length)))];
    return {
      title: b.ev.label,
      rows: [
        ["Jahresverbrauch", f2.format(b.ev.targetTwh) + " TWh", "#60a5fa"],
        ["Skalierungsfaktor", f4.format(b.ev.sf), "#f8fafc"],
        ["Spitzenlast", f2.format(b.ev.peakGw) + " GW", "#4ade80"],
      ],
    };
  }, [hover, data, evBase, evMain, evCmp, tab, s0, win, bars]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap || !data || !evBase || !evMain || !evCmp) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const draw = () => {
      const r = wrap.getBoundingClientRect();
      const w = Math.max(250, r.width);
      const h = Math.max(150, r.height);
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const pw = w - M.left - M.right;
      const ph = h - M.top - M.bottom;
      ctx.font = "11px " + FONT;

      if (tab === "timeseries") {
        let max = 1;
        for (let i = s0; i < s0 + win; i += 1) max = Math.max(max, evBase.seriesMwh[i] * unit, evMain.seriesMwh[i] * unit, evCmp.seriesMwh[i] * unit);
        max *= 1.1;
        const xPos = (i: number) => M.left + ((i - s0) / Math.max(1, win - 1)) * pw;
        const yPos = (v: number) => M.top + ((max - v) / max) * ph;

        for (const tk of d3.scaleLinear().domain([0, max]).nice().ticks(5)) {
          const py = yPos(tk);
          if (py < M.top) continue;
          ctx.strokeStyle = "#e5e7eb";
          ctx.beginPath();
          ctx.moveTo(M.left, py);
          ctx.lineTo(M.left + pw, py);
          ctx.stroke();
          ctx.fillStyle = "#64748b";
          ctx.textAlign = "right";
          ctx.fillText(tk.toLocaleString("de-DE") + (unitMode === "powerGw" ? " GW" : " MWh"), M.left - 8, py + 3);
        }

        ctx.save();
        ctx.setLineDash([5, 4]);
        ctx.strokeStyle = "#94a3b8";
        ctx.lineWidth = 1.5;
        strokeTimeSeries(ctx, evBase.seriesMwh, unit, s0, win, pw, xPos, yPos);
        ctx.restore();
        if (compareId !== "basis") {
          ctx.strokeStyle = "#ea580c";
          ctx.lineWidth = 1.9;
          strokeTimeSeries(ctx, evCmp.seriesMwh, unit, s0, win, pw, xPos, yPos);
        }
        ctx.strokeStyle = "#2563eb";
        ctx.lineWidth = 2.2;
        strokeTimeSeries(ctx, evMain.seriesMwh, unit, s0, win, pw, xPos, yPos);

        ctx.fillStyle = "#64748b";
        ctx.textAlign = "center";
        const step = Math.max(1, Math.floor(win / 7));
        for (let i = s0; i < s0 + win; i += step) ctx.fillText(shortDate(new Date(data.starts[i])), xPos(i), M.top + ph + 22);
      } else {
        const max = Math.max(...bars.map((b) => b.ev.targetTwh), 100) * 1.15;
        const slot = pw / bars.length;
        const bw = Math.min(64, slot * 0.56);
        const yPos = (v: number) => M.top + ((max - v) / max) * ph;
        for (const tk of d3.scaleLinear().domain([0, max]).nice().ticks(5)) {
          const py = yPos(tk);
          if (py < M.top) continue;
          ctx.strokeStyle = "#e5e7eb";
          ctx.beginPath();
          ctx.moveTo(M.left, py);
          ctx.lineTo(M.left + pw, py);
          ctx.stroke();
          ctx.fillStyle = "#64748b";
          ctx.textAlign = "right";
          ctx.fillText(String(tk) + " TWh", M.left - 8, py + 3);
        }
        bars.forEach((b, i) => {
          const cx = M.left + (i + 0.5) * slot;
          const top = yPos(b.ev.targetTwh);
          ctx.fillStyle = b.color;
          ctx.fillRect(cx - bw / 2, top, bw, yPos(0) - top);
          ctx.fillStyle = "#0f172a";
          ctx.textAlign = "center";
          ctx.font = "700 11px " + FONT;
          ctx.fillText(f1.format(b.ev.targetTwh), cx, top - 6);
          ctx.font = "10.5px " + FONT;
          ctx.fillStyle = "#334155";
          ctx.fillText(b.label, cx, M.top + ph + 16);
          ctx.fillStyle = "#64748b";
          ctx.fillText("Peak " + f1.format(b.ev.peakGw) + " GW", cx, M.top + ph + 30);
        });
      }
    };

    const ro = new ResizeObserver(draw);
    ro.observe(wrap);
    draw();
    return () => ro.disconnect();
  }, [tab, data, evBase, evMain, evCmp, s0, win, unit, unitMode, bars, compareId]);

  if (!scenario) {
    return (
      <div style={{ padding: 24 }}>
        <ScenarioBadge scenario={scenario} onEditInStudio={onEditInStudio} />
      </div>
    );
  }
  if (loading) return <div style={{ padding: 24 }}>Lade Netzlast …</div>;
  if (!data || !evBase || !evMain || !evCmp) return <div style={{ padding: 24 }}>Keine Netzlast-Daten gefunden.</div>;

  return (
    <div style={{ padding: "12px 20px", height: "100%", boxSizing: "border-box", display: "flex", flexDirection: "column", gap: 10, fontFamily: FONT, color: "#0f172a", overflow: "hidden" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, flexShrink: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <H2 style={{ margin: 0, fontSize: 17 }}>Netzlastmodell</H2>
          <ScenarioBadge scenario={scenario} onEditInStudio={onEditInStudio} />
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <label style={{ fontSize: 12, color: "#475569", display: "flex", alignItems: "center", gap: 6 }}>
            Vergleichen mit:
            <select
              value={compareId}
              onChange={(e) => setCompareId(e.target.value)}
              style={{ padding: "5px 10px", borderRadius: 6, border: "1px solid #cbd5e1", fontWeight: 600, fontSize: 12, maxWidth: 280 }}
            >
              <option value="basis">Basis 2025 (gemessen)</option>
              {scenarios
                .filter((s) => s.params.scenario_id !== scenario.params.scenario_id)
                .map((s) => (
                  <option key={s.params.scenario_id} value={s.params.scenario_id}>
                    {s.params.name}
                  </option>
                ))}
            </select>
          </label>
          <button type="button" onClick={() => void exportCsv()} disabled={exporting} style={{ ...BTN, background: "#2563eb", color: "#fff", borderColor: "#2563eb", opacity: exporting ? 0.65 : 1 }}>CSV exportieren</button>
          <button type="button" onClick={() => void exportPng()} disabled={exporting} style={{ ...BTN, background: "#0f172a", color: "#fff", borderColor: "#0f172a", opacity: exporting ? 0.65 : 1 }}>PNG exportieren</button>
        </div>
      </div>

      {exportMessage && <div role="status" style={{ fontSize: 11, color: "#475569", flexShrink: 0 }}>{exportMessage}</div>}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 10, flexShrink: 0 }}>
        <div style={CARD}>
          <div style={{ fontSize: 11, color: "#64748b" }}>Basisjahr 2025 (gemessen)</div>
          <div style={{ fontSize: 20, fontWeight: 800 }}>{f2.format(data.meta.baseYearTwh)} TWh</div>
          <div style={{ fontSize: 11, color: "#64748b" }}>Spitzenlast {f2.format(evBase.peakGw)} GW</div>
        </div>
        <div style={{ ...CARD, background: "#eff6ff", borderColor: "#bfdbfe" }}>
          <div style={{ fontSize: 11, color: "#1e40af" }}>Szenario-Verbrauch</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: "#1d4ed8" }}>{f2.format(evMain.targetTwh)} TWh</div>
          <div style={{ fontSize: 11, color: "#475569" }}>SF = {f4.format(evMain.sf)} · Peak {f2.format(evMain.peakGw)} GW</div>
        </div>
        <div style={{ ...CARD, background: "#fff7ed", borderColor: "#fed7aa" }}>
          <div style={{ fontSize: 11, color: "#9a3412" }}>Vergleich: {evCmp.label}</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: "#ea580c" }}>{f2.format(evCmp.targetTwh)} TWh</div>
          <div style={{ fontSize: 11, color: "#475569" }}>Peak {f2.format(evCmp.peakGw)} GW</div>
        </div>
        <div style={CARD}>
          <div style={{ fontSize: 11, color: "#64748b" }}>Differenz (Szenario − Vergleich)</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: evMain.targetTwh >= evCmp.targetTwh ? "#16a34a" : "#ca8a04" }}>
            {(evMain.targetTwh >= evCmp.targetTwh ? "+" : "") + f2.format(evMain.targetTwh - evCmp.targetTwh)} TWh
          </div>
          <div style={{ fontSize: 11, color: "#64748b" }}>ΔPeak {(evMain.peakGw >= evCmp.peakGw ? "+" : "") + f2.format(evMain.peakGw - evCmp.peakGw)} GW</div>
        </div>
      </div>

      <div style={{ ...CARD, flex: 1, minHeight: 165, display: "flex", flexDirection: "column", gap: 8, overflow: "hidden" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", flexShrink: 0 }}>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            <button type="button" onClick={() => setTab("timeseries")} style={tab === "timeseries" ? TAB : BTN}>15-Minuten-Verlauf</button>
            <button type="button" onClick={() => setTab("comparison")} style={tab === "comparison" ? TAB : BTN}>Alle Szenarien (TWh & Peak)</button>
            {tab === "timeseries" && (
              <>
                <span style={{ color: "#cbd5e1" }}>|</span>
                {[["1 Tag", 96], ["7 Tage", 672], ["30 Tage", 2880], ["Gesamtjahr", data.count]].map(([label, q]) => (
                  <button key={String(label)} type="button" onClick={() => setWinQ(Number(q))} style={winQ === q ? TAB : BTN}>{label}</button>
                ))}
                <button type="button" onClick={() => setStart(Math.max(0, Math.min(data.count - win, data.peakIdx - Math.floor(win / 2))))} style={BTN}>
                  Spitzenlast-Fokus
                </button>
              </>
            )}
          </div>
          {tab === "timeseries" && (
            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              {data.count > win && (
                <input type="range" min={0} max={data.count - win} value={s0} onChange={(e) => setStart(Number(e.target.value))} style={{ width: 130, accentColor: "#2563eb" }} />
              )}
              <button type="button" onClick={() => setUnitMode("powerGw")} style={unitMode === "powerGw" ? TAB : BTN}>P(t) [GW]</button>
              <button type="button" onClick={() => setUnitMode("energyMwh")} style={unitMode === "energyMwh" ? TAB : BTN}>E_i [MWh]</button>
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
          {tooltip && hover && (
            <div
              style={{ position: "absolute", top: Math.max(8, Math.min(hover.y - 12, 150)), left: hover.x > hover.w * 0.56 ? Math.max(8, hover.x - 285) : hover.x + 14, width: 270, background: "rgba(15,23,42,0.96)", color: "#f8fafc", borderRadius: 8, padding: "9px 12px", pointerEvents: "none" }}
            >
              <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 4 }}>{tooltip.title}</div>
              {tooltip.rows.map(([label, value, color]) => (
                <div key={label} style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 11, marginBottom: 2 }}>
                  <span style={{ color: "#cbd5e1" }}>{label}</span>
                  <strong style={{ color }}>{value}</strong>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

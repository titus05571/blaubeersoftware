import { Code, H2, H3 } from "@blueprintjs/core";
import { useCallback, useEffect, useMemo, useState, type MouseEvent as ReactMouseEvent, type WheelEvent } from "react";
import { FONT } from "../baseline-analysis/smardDataModel";
import { fileNameFromPath, saveCanvasPngWithDialog, saveCsvWithDialog } from "../../shared/fileExport";
import { clearEngineResourceCache } from "../../shared/engineResourceCache";
import type { SavedExportRecord } from "../../shared/fileExport";
import type { ModuleId } from "../../components/layout/Sidebar";

type NodeCategory = "RAW" | "DATASET" | "MODULE" | "OUTPUT";

type LineageNode = {
  id: string;
  title: string;
  subtitle: string;
  category: NodeCategory;
  column: number;
  row: number;
  files: string[];
  rows: number;
  targetModule: ModuleId | null;
  status: "READY" | "MISSING" | "STALE" | "INVALID";
  size: string;
  updatedAt: string;
  details?: string[];
};

type LineageEdge = {
  from: string;
  to: string;
  label: string;
};

const CATEGORY_META: Record<NodeCategory, { label: string; color: string }> = {
  RAW: { label: "ROHDATEN (01-raw)", color: "#2563eb" },
  DATASET: { label: "DATENSPEICHER (Parquet / DuckDB)", color: "#059669" },
  MODULE: { label: "BERECHNUNGS-MODUL", color: "#7c3aed" },
  OUTPUT: { label: "EXPORT (05-exports)", color: "#d97706" },
};

const NODE_W = 242;
const NODE_H = 64;
const COL_GAP = 325;
const ROW_GAP = 82;
const OFFSET_X = 36;
const OFFSET_Y = 52;
const MODULE_NODE_ID: Record<ModuleId, string> = {
  dashboard: "mod_dashboard",
  analyse: "mod_analyse",
  "scenario-studio": "mod_scenario_studio",
  erzeugung: "mod_erzeugung",
  netzlast: "mod_netzlast",
  dunkelflaute: "mod_dunkelflaute",
};

function mergeSavedExports(nodes: LineageNode[], edges: LineageEdge[], records: SavedExportRecord[]) {
  if (records.length === 0) return { nodes, edges };
  const output = nodes.find((node) => node.id === "out_exports");
  if (!output) return { nodes, edges };

  const latest = records.reduce((a, b) => (a.savedAt > b.savedAt ? a : b));
  const missing = records.filter((record) => record.exists === false);
  const moduleNodes: Record<ModuleId, string> = MODULE_NODE_ID;
  const nextEdges = [...edges];
  for (const record of records) {
    const from = moduleNodes[record.moduleId];
    if (from && !nextEdges.some((edge) => edge.from === from && edge.to === output.id)) {
      nextEdges.push({ from, to: output.id, label: "CSV/PNG Export" });
    }
  }

  const appFiles = records.map((record) => record.moduleId + " · " + record.filePath);
  output.files = Array.from(new Set([...output.files, ...appFiles]));
  output.status = missing.length > 0 ? "STALE" : "READY";
  output.updatedAt = latest.modifiedAt ?? latest.savedAt;
  output.subtitle = records.length + " App-Exporte · zuletzt " + new Date(latest.savedAt).toLocaleString("de-DE");
  output.details = [
    ...(output.details ?? []),
    records.length + " an frei gewaehlten Speicherorten gespeicherte CSV/PNG-Dateien",
    ...(missing.length > 0 ? [missing.length + " gespeicherte Datei(en) fehlen am protokollierten Speicherort"] : []),
  ];
  return { nodes, edges: nextEdges };
}

const STATUS_META: Record<LineageNode["status"], { label: string; color: string }> = {
  READY: { label: "Aktuell", color: "#15803d" },
  MISSING: { label: "Fehlt", color: "#b91c1c" },
  STALE: { label: "Veraltet", color: "#c2410c" },
  INVALID: { label: "Pruefung fehlgeschlagen", color: "#b91c1c" },
};

export default function DataLineageView({
  engineUrl,
  focusedModule,
  onOpenModule,
}: {
  engineUrl: string;
  focusedModule: ModuleId;
  onOpenModule: (mod: ModuleId) => void;
}) {
  const [nodes, setNodes] = useState<LineageNode[]>([]);
  const [edges, setEdges] = useState<LineageEdge[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(() => MODULE_NODE_ID[focusedModule]);
  const [rebuilding, setRebuilding] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [exportMessage, setExportMessage] = useState("");
  const [exporting, setExporting] = useState(false);

  const [pan, setPan] = useState({ x: 10, y: 6 });
  const [scale, setScale] = useState(0.92);
  const [dragging, setDragging] = useState<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  const loadGraph = useCallback(async () => {
    if (!engineUrl) return;
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch(engineUrl + "/platform/lineage");
      if (!res.ok) throw new Error("Die Datenherkunft konnte nicht geladen werden.");
      const json = await res.json();
      const saved = await window.blaubeerBridge?.getSavedExports().catch(() => []) ?? [];
      const graph = mergeSavedExports(json.nodes || [], json.edges || [], saved);
      setNodes(graph.nodes);
      setEdges(graph.edges);
    } catch (cause) {
      setLoadError(cause instanceof Error ? cause.message : String(cause));
      throw cause;
    } finally {
      setLoading(false);
    }
  }, [engineUrl]);

  useEffect(() => {
    setSelectedId(MODULE_NODE_ID[focusedModule]);
    void loadGraph().catch(() => {});
  }, [loadGraph, focusedModule]);

  const handleMaterializeAll = async () => {
    setRebuilding(true);
    try {
      const response = await fetch(engineUrl + "/ingest-smard", { method: "POST" });
      if (!response.ok) throw new Error("Die Datenpipelines konnten nicht gestartet werden.");
      clearEngineResourceCache(engineUrl);
      await loadGraph();
    } catch (cause) {
      setLoadError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setRebuilding(false);
    }
  };

  const { activeNodes, activeEdges, upstreamIds, downstreamIds } = useMemo(() => {
    if (!selectedId) {
      return {
        activeNodes: new Set<string>(),
        activeEdges: new Set<string>(),
        upstreamIds: [] as string[],
        downstreamIds: [] as string[],
      };
    }

    const up = new Set<string>();
    const down = new Set<string>();
    const edgeSet = new Set<string>();

    const walkUp = (curr: string) => {
      for (const e of edges) {
        if (e.to === curr) {
          edgeSet.add(e.from + "->" + e.to);
          if (!up.has(e.from)) {
            up.add(e.from);
            walkUp(e.from);
          }
        }
      }
    };

    const walkDown = (curr: string) => {
      for (const e of edges) {
        if (e.from === curr) {
          edgeSet.add(e.from + "->" + e.to);
          if (!down.has(e.to)) {
            down.add(e.to);
            walkDown(e.to);
          }
        }
      }
    };

    walkUp(selectedId);
    walkDown(selectedId);

    return {
      activeNodes: new Set<string>([selectedId, ...up, ...down]),
      activeEdges: edgeSet,
      upstreamIds: Array.from(up),
      downstreamIds: Array.from(down),
    };
  }, [selectedId, edges]);

  const nodeMap = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const selectedNode = selectedId ? nodeMap.get(selectedId) ?? null : null;

  const posOf = (n: LineageNode) => ({
    x: OFFSET_X + n.column * COL_GAP,
    y: OFFSET_Y + n.row * ROW_GAP,
  });

  const handleWheel = (e: WheelEvent<HTMLDivElement>) => {
    setScale((prev) => Math.max(0.6, Math.min(1.4, prev - e.deltaY * 0.0008)));
  };

  const handleMouseDown = (e: ReactMouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("[data-node-card]")) return;
    setDragging({ startX: e.clientX, startY: e.clientY, origX: pan.x, origY: pan.y });
  };

  const handleMouseMove = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (!dragging) return;
    setPan({
      x: dragging.origX + (e.clientX - dragging.startX),
      y: dragging.origY + (e.clientY - dragging.startY),
    });
  };

  const exportCsv = async () => {
    setExporting(true);
    setExportMessage("");
    try {
      const rows: unknown[][] = [["Datensatztyp", "ID", "Von", "Nach", "Titel", "Untertitel", "Kategorie", "Zeilen", "Dateien", "Verbindung"]];
      for (const n of nodes) rows.push(["Knoten", n.id, "", "", n.title, n.subtitle, n.category, n.rows, n.files.join(" | "), ""]);
      for (const e of edges) rows.push(["Verbindung", "", e.from, e.to, "", "", "", "", "", e.label]);
      const path = await saveCsvWithDialog("Datenherkunft als CSV speichern", "Datenherkunft.csv", rows, focusedModule);
      if (path) {
        await loadGraph();
        setExportMessage("CSV gespeichert: " + fileNameFromPath(path));
      }
    } catch (error) {
      setExportMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setExporting(false);
    }
  };

  const exportPng = async () => {
    const height = Math.max(760, OFFSET_Y + (nodes.length ? Math.max(...nodes.map((n) => n.row)) : 0) * ROW_GAP + NODE_H + 48);
    const canvas = document.createElement("canvas");
    canvas.width = 2800;
    canvas.height = height * 2;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.scale(2, 2);
    ctx.fillStyle = "#f8fafc";
    ctx.fillRect(0, 0, 1400, height);
    ctx.fillStyle = "#64748b";
    ctx.font = "800 11px " + FONT;
    ctx.textAlign = "left";
    [
      "1. ROHDATEN-QUELLEN (01-raw)",
      "2. AUFBEREITETE DATENSPEICHER",
      "3. ANALYSE- & SIMULATIONSMODULE",
      "4. EXPORTE",
    ].forEach((label, col) => ctx.fillText(label, OFFSET_X + col * COL_GAP, 28));

    for (const edge of edges) {
      const src = nodeMap.get(edge.from);
      const dst = nodeMap.get(edge.to);
      if (!src || !dst) continue;
      const p1 = posOf(src);
      const p2 = posOf(dst);
      const x1 = p1.x + NODE_W;
      const y1 = p1.y + NODE_H / 2;
      const x2 = p2.x;
      const y2 = p2.y + NODE_H / 2;
      const highlighted = selectedId ? activeEdges.has(edge.from + "->" + edge.to) : false;
      ctx.globalAlpha = selectedId && !highlighted ? 0.2 : 1;
      ctx.strokeStyle = highlighted ? "#2563eb" : "#94a3b8";
      ctx.lineWidth = highlighted ? 2.4 : 1.5;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.bezierCurveTo((x1 + x2) / 2, y1, (x1 + x2) / 2, y2, x2 - 7, y2);
      ctx.stroke();
      ctx.fillStyle = ctx.strokeStyle;
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - 8, y2 - 4);
      ctx.lineTo(x2 - 8, y2 + 4);
      ctx.closePath();
      ctx.fill();
    }

    for (const node of nodes) {
      const p = posOf(node);
      const meta = CATEGORY_META[node.category];
      const selected = selectedId === node.id;
      ctx.globalAlpha = selectedId && !activeNodes.has(node.id) ? 0.3 : 1;
      ctx.fillStyle = "#ffffff";
      ctx.strokeStyle = selected ? meta.color : "#cbd5e1";
      ctx.lineWidth = selected ? 2 : 1;
      ctx.fillRect(p.x, p.y, NODE_W, NODE_H);
      ctx.strokeRect(p.x, p.y, NODE_W, NODE_H);
      ctx.fillStyle = meta.color;
      ctx.fillRect(p.x, p.y, 5, NODE_H);
      ctx.font = "800 9px " + FONT;
      ctx.fillText(node.category, p.x + 12, p.y + 15);
      ctx.textAlign = "right";
      ctx.fillStyle = STATUS_META[node.status].color;
      ctx.fillText(STATUS_META[node.status].label, p.x + NODE_W - 10, p.y + 15);
      ctx.textAlign = "left";
      ctx.font = "700 12px " + FONT;
      ctx.fillStyle = "#0f172a";
      ctx.fillText(node.title, p.x + 12, p.y + 37, NODE_W - 24);
      ctx.font = "11px " + FONT;
      ctx.fillStyle = "#64748b";
      ctx.fillText(node.subtitle, p.x + 12, p.y + 55, NODE_W - 24);
    }
    ctx.globalAlpha = 1;

    setExporting(true);
    setExportMessage("");
    try {
      const path = await saveCanvasPngWithDialog("Datenherkunft als PNG speichern", "Datenherkunft.png", canvas, focusedModule);
      if (path) {
        await loadGraph();
        setExportMessage("PNG gespeichert: " + fileNameFromPath(path));
      }
    } catch (error) {
      setExportMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setExporting(false);
    }
  };

  return (
    <div style={{ height: "100%", display: "flex", flexDirection: "column", fontFamily: FONT, color: "#0f172a", overflow: "hidden" }}>
      <div style={{ padding: "10px 20px", background: "#ffffff", borderBottom: "1px solid #e2e8f0", display: "flex", justifyContent: "space-between", alignItems: "center", flexShrink: 0 }}>
        <div>
          <H2 style={{ margin: 0, fontSize: 17 }}>Data Lineage</H2>
        </div>

        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", justifyContent: "flex-end" }}>
          <button type="button" onClick={() => void exportCsv()} disabled={exporting || nodes.length === 0} style={{ padding: "5px 10px", fontSize: 12, borderRadius: 6, border: "1px solid #2563eb", background: "#2563eb", color: "#fff", cursor: "pointer" }}>CSV exportieren</button>
          <button type="button" onClick={() => void exportPng()} disabled={exporting || nodes.length === 0} style={{ padding: "5px 10px", fontSize: 12, borderRadius: 6, border: "1px solid #0f172a", background: "#0f172a", color: "#fff", cursor: "pointer" }}>PNG exportieren</button>
          <button type="button" onClick={() => void loadGraph().catch(() => {})} disabled={loading} style={{ padding: "5px 10px", fontSize: 12, borderRadius: 6, border: "1px solid #cbd5e1", background: "#fff", cursor: "pointer", opacity: loading ? 0.6 : 1 }}>Datenherkunft aktualisieren</button>
          {selectedId && (
            <button
              type="button"
              onClick={() => setSelectedId(null)}
              style={{ padding: "5px 10px", fontSize: 12, borderRadius: 6, border: "1px solid #cbd5e1", background: "#fff", cursor: "pointer" }}
            >
              Auswahl aufheben
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setPan({ x: 10, y: 6 });
              setScale(0.92);
            }}
            style={{ padding: "5px 10px", fontSize: 12, borderRadius: 6, border: "1px solid #cbd5e1", background: "#fff", cursor: "pointer" }}
          >
            Ansicht zentrieren
          </button>
          <button
            type="button"
            onClick={handleMaterializeAll}
            disabled={rebuilding}
            style={{ padding: "6px 12px", fontSize: 12, fontWeight: 700, borderRadius: 6, border: "none", background: "#2563eb", color: "#fff", cursor: "pointer" }}
          >
            {rebuilding ? "Aktualisiere Parquet & DuckDB …" : "↻ Pipelines neu ausführen"}
          </button>
        </div>
      </div>

      {exportMessage && <div role="status" style={{ padding: "5px 20px", background: "#ffffff", color: "#475569", fontSize: 11, flexShrink: 0 }}>{exportMessage}</div>}

      <div style={{ flex: 1, minHeight: 0, display: "flex", overflow: "hidden" }}>
        <div
          onWheel={handleWheel}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={() => setDragging(null)}
          onMouseLeave={() => setDragging(null)}
          style={{
            flex: 1,
            position: "relative",
            overflow: "hidden",
            cursor: dragging ? "grabbing" : "grab",
            backgroundColor: "#f8fafc",
            backgroundImage: "radial-gradient(#cbd5e1 1.1px, transparent 1.1px)",
            backgroundSize: "18px 18px",
          }}
        >
          {loading && (
            <div role="status" style={{ position: "absolute", zIndex: 2, top: 12, left: 12, padding: "8px 11px", borderRadius: 7, border: "1px solid #bfdbfe", background: "#eff6ff", color: "#1e40af", fontSize: 12 }}>
              Lade Datenherkunft …
            </div>
          )}
          {loadError && (
            <div role="alert" style={{ position: "absolute", zIndex: 2, top: 12, left: 12, right: 12, padding: "8px 11px", borderRadius: 7, border: "1px solid #fecaca", background: "#fef2f2", color: "#991b1b", fontSize: 12, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
              <span>{loadError}</span>
              <button type="button" onClick={() => void loadGraph().catch(() => {})} style={{ border: "1px solid #fca5a5", borderRadius: 5, background: "#fff", padding: "4px 8px", cursor: "pointer" }}>Erneut laden</button>
            </div>
          )}
          <div
            style={{
              transform: "translate(" + String(pan.x) + "px, " + String(pan.y) + "px) scale(" + String(scale) + ")",
              transformOrigin: "0 0",
              width: 1400,
              height: 760,
              position: "relative",
            }}
          >
            {[
              { col: 0, title: "1. ROHDATEN-QUELLEN (01-raw)" },
              { col: 1, title: "2. AUFBEREITETE DATENSPEICHER" },
              { col: 2, title: "3. ANALYSE- & SIMULATIONSMODULE" },
              { col: 3, title: "4. EXPORTE" },
            ].map((h) => (
              <div
                key={h.col}
                style={{
                  position: "absolute",
                  left: OFFSET_X + h.col * COL_GAP,
                  top: 16,
                  fontSize: 11,
                  fontWeight: 800,
                  letterSpacing: "0.05em",
                  color: "#64748b",
                }}
              >
                {h.title}
              </div>
            ))}

            <svg width={1400} height={760} style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
              <defs>
                <marker id="arrow-idle" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="#94a3b8" />
                </marker>
                <marker id="arrow-active" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="#2563eb" />
                </marker>
              </defs>

              {edges.map((e) => {
                const src = nodeMap.get(e.from);
                const dst = nodeMap.get(e.to);
                if (!src || !dst) return null;

                const p1 = posOf(src);
                const p2 = posOf(dst);
                const x1 = p1.x + NODE_W;
                const y1 = p1.y + NODE_H / 2;
                const x2 = p2.x;
                const y2 = p2.y + NODE_H / 2;
                const cX = (x1 + x2) / 2;
                const pathD = "M " + x1 + " " + y1 + " C " + cX + " " + y1 + ", " + cX + " " + y2 + ", " + x2 + " " + y2;

                const edgeKey = e.from + "->" + e.to;
                const isHighlighted = selectedId ? activeEdges.has(edgeKey) : false;
                const isDimmed = selectedId !== null && !isHighlighted;

                return (
                  <g key={edgeKey} style={{ opacity: isDimmed ? 0.2 : 1 }}>
                    <path
                      d={pathD}
                      fill="none"
                      stroke={isHighlighted ? "#2563eb" : "#94a3b8"}
                      strokeWidth={isHighlighted ? 2.4 : 1.5}
                      markerEnd={isHighlighted ? "url(#arrow-active)" : "url(#arrow-idle)"}
                    />
                  </g>
                );
              })}
            </svg>

            {nodes.map((n) => {
              const p = posOf(n);
              const meta = CATEGORY_META[n.category];
              const isSelected = selectedId === n.id;
              const inLineage = !selectedId || activeNodes.has(n.id);

              return (
                <div
                  key={n.id}
                  data-node-card="true"
                  onClick={() => setSelectedId(n.id)}
                  style={{
                    position: "absolute",
                    left: p.x,
                    top: p.y,
                    width: NODE_W,
                    height: NODE_H,
                    background: "#ffffff",
                    borderRadius: 10,
                    border: isSelected ? "2px solid " + meta.color : "1px solid #cbd5e1",
                    borderLeft: "5px solid " + meta.color,
                    boxShadow: isSelected ? "0 6px 18px rgba(37,99,235,0.18)" : "0 1px 3px rgba(15,23,42,0.06)",
                    padding: "8px 11px",
                    cursor: "pointer",
                    opacity: inLineage ? 1 : 0.3,
                    transition: "opacity 0.15s ease, box-shadow 0.15s ease",
                    display: "flex",
                    flexDirection: "column",
                    justifyContent: "space-between",
                    userSelect: "none",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 5, alignItems: "center" }}>
                    <span style={{ fontSize: 9.5, fontWeight: 800, color: meta.color, letterSpacing: "0.04em" }}>{n.category}</span>
                    <span style={{ fontSize: 9, fontWeight: 700, color: STATUS_META[n.status].color }}>{STATUS_META[n.status].label}</span>
                  </div>

                  <div style={{ fontSize: 12.5, fontWeight: 700, color: "#0f172a", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                    {n.title}
                  </div>

                  <div style={{ fontSize: 11, color: "#64748b", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                    {n.subtitle}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Inspektor mit Validierungsstatus, tatsaechlichem Aenderungszeitpunkt und allen bekannten Dateien. */}
        <aside style={{ width: 300, background: "#ffffff", borderLeft: "1px solid #e2e8f0", padding: 16, overflowY: "auto", flexShrink: 0 }}>
          {!selectedNode ? (
            <div style={{ color: "#64748b", fontSize: 12.5 }}>
              Wähle links im Graphen einen Knoten aus, um Herkunft und Abhängigkeiten zu prüfen.
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <div>
                <span style={{ fontSize: 10.5, fontWeight: 800, color: CATEGORY_META[selectedNode.category].color }}>
                  {CATEGORY_META[selectedNode.category].label}
                </span>
                <H3 style={{ margin: "4px 0 0 0", fontSize: 16 }}>{selectedNode.title}</H3>
              </div>

              <div style={{ background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 8, padding: "8px 10px", fontSize: 12, display: "grid", gap: 5 }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                  <span style={{ color: "#64748b" }}>Pruefstatus:</span>
                  <strong style={{ color: STATUS_META[selectedNode.status].color }}>{STATUS_META[selectedNode.status].label}</strong>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                  <span style={{ color: "#64748b" }}>Letzte Aenderung:</span>
                  <strong>{selectedNode.updatedAt || "Unbekannt"}</strong>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                  <span style={{ color: "#64748b" }}>Dateigroesse:</span>
                  <strong>{selectedNode.size || "–"}</strong>
                </div>
              </div>

              {selectedNode.details && selectedNode.details.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  {selectedNode.details.map((detail) => <div key={detail} style={{ fontSize: 11.5, color: "#475569" }}>• {detail}</div>)}
                </div>
              )}

              {selectedNode.targetModule && (
                <button
                  type="button"
                  onClick={() => onOpenModule(selectedNode.targetModule!)}
                  style={{ padding: "8px 12px", borderRadius: 7, border: "none", background: "#0f172a", color: "#fff", fontSize: 12, fontWeight: 700, cursor: "pointer" }}
                >
                  → Direkt zu diesem Modul springen
                </button>
              )}

              {selectedNode.rows > 0 && (
                <div style={{ background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 8, padding: "8px 10px", fontSize: 12, display: "flex", justifyContent: "space-between" }}>
                  <span style={{ color: "#64748b" }}>Intervalle:</span>
                  <strong>{selectedNode.rows.toLocaleString("de-DE")}</strong>
                </div>
              )}

              {selectedNode.files.length > 0 && (
                <div>
                  <strong style={{ fontSize: 12, display: "block", marginBottom: 5 }}>Beteiligte Dateien:</strong>
                  <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    {selectedNode.files.map((f) => (
                      <Code key={f} style={{ fontSize: 11, background: "#f1f5f9", padding: "4px 7px", borderRadius: 5, wordBreak: "break-all" }}>
                        {f}
                      </Code>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <strong style={{ fontSize: 12, display: "block", marginBottom: 5 }}>
                  Upstream-Quellen ({upstreamIds.length}):
                </strong>
                {upstreamIds.length === 0 ? (
                  <span style={{ fontSize: 11.5, color: "#94a3b8" }}>Primärquelle</span>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    {upstreamIds.map((uid) => {
                      const un = nodeMap.get(uid);
                      return un ? (
                        <button
                          key={uid}
                          type="button"
                          onClick={() => setSelectedId(uid)}
                          style={{ textAlign: "left", padding: "5px 8px", fontSize: 11.5, borderRadius: 6, border: "1px solid #e2e8f0", background: "#fff", cursor: "pointer" }}
                        >
                          ← {un.title}
                        </button>
                      ) : null;
                    })}
                  </div>
                )}
              </div>

              <div>
                <strong style={{ fontSize: 12, display: "block", marginBottom: 5 }}>
                  Downstream-Abnehmer ({downstreamIds.length}):
                </strong>
                {downstreamIds.length === 0 ? (
                  <span style={{ fontSize: 11.5, color: "#94a3b8" }}>Endpunkt</span>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    {downstreamIds.map((did) => {
                      const dn = nodeMap.get(did);
                      return dn ? (
                        <button
                          key={did}
                          type="button"
                          onClick={() => setSelectedId(did)}
                          style={{ textAlign: "left", padding: "5px 8px", fontSize: 11.5, borderRadius: 6, border: "1px solid #e2e8f0", background: "#fff", cursor: "pointer" }}
                        >
                          → {dn.title}
                        </button>
                      ) : null;
                    })}
                  </div>
                )}
              </div>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

import { H2, Icon } from "@blueprintjs/core";
import { Component, useCallback, useEffect, useState, type ErrorInfo, type ReactNode } from "react";
import SmardAnalysisView from "../../features/baseline-analysis/SmardAnalysisView";
import DunkelflauteView from "../../features/dunkelflaute/DunkelflauteView";
import ErzeugungView from "../../features/erzeugung/ErzeugungView";
import DataLineageView from "../../features/lineage/DataLineageView";
import UnitTestView from "../../features/unit-tests/UnitTestView";
import CsvNetzlastView from "../../features/netzlast/CsvNetzlastView";
import NetzlastView from "../../features/netzlast/NetzlastView";
import ScenarioStudioView, { type ScenarioRecord } from "../../features/scenario-studio/ScenarioStudioView";
import Sidebar, { ANALYSIS_MODULES, type ModuleId } from "./Sidebar";
import { calculatePreloadProgress, includeMountedModule, INITIAL_MOUNTED_MODULES, PRELOAD_DEFERRED_SEQUENCE, PRELOAD_EAGER_SEQUENCE, PRELOAD_SEQUENCE, type PreloadStep } from "./panel-lifecycle.mjs";

const SCENARIO_STORAGE_KEY = "blaubeer_active_scenario";

class ModuleErrorBoundary extends Component<{ label: string; children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`Ansicht ${this.props.label} ist fehlgeschlagen:`, error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div role="alert" style={{ height: "100%", boxSizing: "border-box", overflow: "auto", padding: 24, background: "#fff7f7", color: "#7f1d1d" }}>
          <h2 style={{ marginTop: 0 }}>Ansicht „{this.props.label}“ ist fehlgeschlagen</h2>
          <p>Der Rest der Software bleibt verfügbar. Fehlerdetails:</p>
          <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{this.state.error.message}</pre>
          <button type="button" onClick={() => this.setState({ error: null })}>Ansicht erneut laden</button>
        </div>
      );
    }
    return this.props.children;
  }
}

const PRELOAD_STEP_MODULE: Record<PreloadStep, ModuleId> = {
  "scenario-studio": "scenario-studio",
  analyse: "analyse",
  erzeugung: "erzeugung",
  "netzlast-csv": "netzlast",
  "netzlast-measured": "netzlast",
  dunkelflaute: "dunkelflaute",
};

const PRELOAD_STEP_LABEL: Record<PreloadStep, string> = {
  "scenario-studio": "Szenario-Studio",
  analyse: "Ist-Analyse",
  erzeugung: "Erzeugung",
  "netzlast-csv": "Netzlastprofile",
  "netzlast-measured": "Gemessene Netzlast",
  dunkelflaute: "Speicher, Flexibilisierung & Dunkelflaute",
};

function readStorage(key: string, fallback: string): string {
  try {
    return window.localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Storage nicht verfuegbar
  }
}

export default function AppShell({ engineUrl }: { engineUrl: string }) {
  const [activeModule, setActiveModule] = useState<ModuleId>("dashboard");
  const [mountedModules, setMountedModules] = useState<ModuleId[]>([...INITIAL_MOUNTED_MODULES]);
  const [scenarios, setScenarios] = useState<ScenarioRecord[]>([]);
  const [scenariosLoaded, setScenariosLoaded] = useState(false);
  const [readyPreloadSteps, setReadyPreloadSteps] = useState<PreloadStep[]>([]);
  const [activeScenarioId, setActiveScenarioId] = useState<string>(() => readStorage(SCENARIO_STORAGE_KEY, "bmwk-2030"));
  const [netzlastViewMode, setNetzlastViewMode] = useState<"csv" | "measured">("csv");
  const [mountedNetzlastViews, setMountedNetzlastViews] = useState<Array<"csv" | "measured">>(["csv"]);
  const [lineagePopupModule, setLineagePopupModule] = useState<ModuleId | null>(null);
  const [unitTestPopupModule, setUnitTestPopupModule] = useState<ModuleId | null>(null);

  const reloadScenarios = useCallback(async () => {
    if (!engineUrl) return;
    try {
      const res = await fetch(engineUrl + "/scenarios");
      if (res.ok) setScenarios((await res.json()).scenarios || []);
    } catch {
      // Engine noch nicht bereit
    } finally {
      setScenariosLoaded(true);
    }
  }, [engineUrl]);

  useEffect(() => {
    void reloadScenarios();
  }, [reloadScenarios]);

  useEffect(() => writeStorage(SCENARIO_STORAGE_KEY, activeScenarioId), [activeScenarioId]);

  useEffect(() => {
    if (!lineagePopupModule && !unitTestPopupModule) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setLineagePopupModule(null);
        setUnitTestPopupModule(null);
      }
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [lineagePopupModule, unitTestPopupModule]);

  useEffect(() => {
    if (!engineUrl || !scenariosLoaded) return;

    setMountedModules((mounted) => PRELOAD_EAGER_SEQUENCE.reduce(
      (next, step) => includeMountedModule(next, PRELOAD_STEP_MODULE[step]),
      mounted,
    ));
  }, [engineUrl, scenariosLoaded]);

  const eagerPreloadReady = PRELOAD_EAGER_SEQUENCE.every((step) => readyPreloadSteps.includes(step));
  useEffect(() => {
    if (!engineUrl || !scenariosLoaded || !eagerPreloadReady) return;

    setMountedModules((mounted) => PRELOAD_DEFERRED_SEQUENCE.reduce(
      (next, step) => includeMountedModule(next, PRELOAD_STEP_MODULE[step]),
      mounted,
    ));
    setMountedNetzlastViews((mounted) => includeMountedModule(mounted, "measured"));
  }, [engineUrl, scenariosLoaded, eagerPreloadReady]);

  const markPreloadStepReady = useCallback((step: PreloadStep) => {
    setReadyPreloadSteps((ready) => includeMountedModule(ready, step));
  }, []);

  const onStudioReady = useCallback(() => markPreloadStepReady("scenario-studio"), [markPreloadStepReady]);
  const onAnalyseReady = useCallback(() => markPreloadStepReady("analyse"), [markPreloadStepReady]);
  const onErzeugungReady = useCallback(() => markPreloadStepReady("erzeugung"), [markPreloadStepReady]);
  const onNetzlastCsvReady = useCallback(() => markPreloadStepReady("netzlast-csv"), [markPreloadStepReady]);
  const onNetzlastMeasuredReady = useCallback(() => markPreloadStepReady("netzlast-measured"), [markPreloadStepReady]);
  const onDunkelflauteReady = useCallback(() => markPreloadStepReady("dunkelflaute"), [markPreloadStepReady]);

  const activeScenario = scenarios.find((s) => s.params.scenario_id === activeScenarioId) ?? scenarios[0];

  const handleSaved = useCallback((saved: ScenarioRecord) => {
    setScenarios((prev) => {
      const idx = prev.findIndex((x) => x.params.scenario_id === saved.params.scenario_id);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = saved;
        return copy;
      }
      return [...prev, saved];
    });
    setActiveScenarioId(saved.params.scenario_id);
  }, []);

  const handleDeleted = (deletedId: string) => {
    setScenarios((prev) => {
      const remaining = prev.filter((x) => x.params.scenario_id !== deletedId);
      if (remaining.length > 0) setActiveScenarioId(remaining[0].params.scenario_id);
      return remaining;
    });
  };

  const activateModule = useCallback((moduleId: ModuleId) => {
    setMountedModules((mounted) => includeMountedModule(mounted, moduleId));
    setActiveModule(moduleId);
  }, []);

  const activateNetzlastView = (mode: "csv" | "measured") => {
    setMountedNetzlastViews((mounted) => includeMountedModule(mounted, mode));
    setNetzlastViewMode(mode);
  };

  const goToStudio = () => activateModule("scenario-studio");

  const allModules = [...ANALYSIS_MODULES];
  const panelModules: ModuleId[] = ["dashboard", ...allModules.map((module) => module.id)];
  const currentLabel =
    activeModule === "dashboard" ? "Dashboard (Übersicht)" : allModules.find((m) => m.id === activeModule)?.label ?? "Modul";

  const renderModule = (moduleId: ModuleId) => {
    if (moduleId === "dashboard") {
      const progress = calculatePreloadProgress(readyPreloadSteps.length, PRELOAD_SEQUENCE.length);
      const remainingSteps = PRELOAD_SEQUENCE.filter((step) => !readyPreloadSteps.includes(step));
      const deferredNotStarted = !eagerPreloadReady;
      const status = !engineUrl
        ? "Verbinde mit der lokalen Engine …"
        : !scenariosLoaded
          ? "Lade Szenarien …"
          : remainingSteps.length > 0
            ? deferredNotStarted
              ? "Bereite die Startansichten parallel vor …"
              : `Bereite ${remainingSteps.length} Ansichten im Hintergrund vor …`
            : "Alle Ansichten sind vorbereitet. Der Wechsel zwischen Modulen geht jetzt ohne erneutes Laden.";
      return (
        <div style={{ height: "100%", overflow: "auto", padding: 28, color: "#0f172a", background: "#f8fafc" }}>
          <div style={{ maxWidth: 720, margin: "48px auto", padding: 28, borderRadius: 16, border: "1px solid #dbeafe", background: "#fff", boxShadow: "0 12px 30px rgba(15, 23, 42, .06)" }}>
            <H2 style={{ margin: "0 0 8px" }}>Dashboard (Übersicht)</H2>
            <p style={{ margin: "0 0 22px", color: "#475569", lineHeight: 1.55 }}>
            Die Module und ihre Startdaten werden vorbereitet.
            </p>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 16, marginBottom: 8, fontSize: 13, color: "#334155" }}>
              <span aria-live="polite">{status}</span>
              <strong>{readyPreloadSteps.length}/{PRELOAD_SEQUENCE.length}</strong>
            </div>
            <div
              role="progressbar"
              aria-label="Module werden im Hintergrund geladen"
              aria-valuemin={0}
              aria-valuemax={PRELOAD_SEQUENCE.length}
              aria-valuenow={readyPreloadSteps.length}
              style={{ height: 12, overflow: "hidden", borderRadius: 999, background: "#e2e8f0" }}
            >
              <div style={{ height: "100%", width: `${progress}%`, borderRadius: 999, background: "linear-gradient(90deg, #2563eb, #06b6d4)", transition: "width 260ms ease" }} />
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 9, marginTop: 20 }}>
              {PRELOAD_SEQUENCE.map((step) => {
                const ready = readyPreloadSteps.includes(step);
                const deferred = (PRELOAD_DEFERRED_SEQUENCE as readonly PreloadStep[]).includes(step);
                const active = !ready && scenariosLoaded && Boolean(engineUrl) && (!deferred || eagerPreloadReady);
                return (
                  <div key={step} style={{ display: "flex", alignItems: "center", gap: 8, padding: "9px 10px", borderRadius: 8, border: `1px solid ${ready ? "#bbf7d0" : active ? "#bfdbfe" : "#e2e8f0"}`, background: ready ? "#f0fdf4" : active ? "#eff6ff" : "#f8fafc", color: ready ? "#166534" : "#475569", fontSize: 12 }}>
                    <span aria-hidden="true">{ready ? "✓" : active ? "◌" : "○"}</span>
                    <span>{PRELOAD_STEP_LABEL[step]}</span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      );
    }
    if (moduleId === "analyse") return <SmardAnalysisView engineUrl={engineUrl} onReady={onAnalyseReady} />;
    if (moduleId === "erzeugung") {
      return <ErzeugungView engineUrl={engineUrl} scenario={activeScenario} onEditInStudio={goToStudio} onReady={onErzeugungReady} />;
    }
    if (moduleId === "netzlast") {
      return activeScenario ? (
        <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
          <div role="tablist" aria-label="Netzlastansicht" style={{ display: "flex", gap: 6, padding: "8px 20px 0", flexShrink: 0 }}>
            <button type="button" role="tab" aria-selected={netzlastViewMode === "csv"} onClick={() => activateNetzlastView("csv")}
              style={{ padding: "5px 10px", borderRadius: 6, border: "1px solid #93c5fd", background: netzlastViewMode === "csv" ? "#eff6ff" : "#fff", color: "#1d4ed8", cursor: "pointer", fontWeight: 700 }}>
              Verbrauchsprofile aus CSV
            </button>
            <button type="button" role="tab" aria-selected={netzlastViewMode === "measured"} onClick={() => activateNetzlastView("measured")}
              style={{ padding: "5px 10px", borderRadius: 6, border: "1px solid #cbd5e1", background: netzlastViewMode === "measured" ? "#eff6ff" : "#fff", color: "#334155", cursor: "pointer", fontWeight: 700 }}>
              Gemessene Netzlast
            </button>
          </div>
          <div role="tabpanel" aria-hidden={netzlastViewMode !== "csv"} style={{ display: netzlastViewMode === "csv" ? "block" : "none", flex: 1, minHeight: 0 }}>
            {mountedNetzlastViews.includes("csv") ? (
              <CsvNetzlastView engineUrl={engineUrl} scenario={activeScenario} onEditInStudio={goToStudio} onReady={onNetzlastCsvReady} />
            ) : null}
          </div>
          <div role="tabpanel" aria-hidden={netzlastViewMode !== "measured"} style={{ display: netzlastViewMode === "measured" ? "block" : "none", flex: 1, minHeight: 0 }}>
            {mountedNetzlastViews.includes("measured") ? (
              <NetzlastView engineUrl={engineUrl} scenario={activeScenario} scenarios={scenarios} onEditInStudio={goToStudio} onReady={onNetzlastMeasuredReady} />
            ) : null}
          </div>
        </div>
      ) : (
        <div style={{ padding: 24 }}>Lade Szenarien für das Netzlastmodell …</div>
      );
    }
    if (moduleId === "dunkelflaute") {
      return <DunkelflauteView engineUrl={engineUrl} isActive={activeModule === moduleId} scenario={activeScenario} scenarios={scenarios} onEditInStudio={goToStudio} onReady={onDunkelflauteReady} />;
    }
    if (moduleId === "scenario-studio") {
      return (
        <ScenarioStudioView
          engineUrl={engineUrl}
          isActive={activeModule === moduleId}
          scenarios={scenarios}
          activeScenarioId={activeScenario ? activeScenario.params.scenario_id : activeScenarioId}
          onSelectScenario={setActiveScenarioId}
          onScenarioSaved={handleSaved}
          onScenarioDeleted={handleDeleted}
          onReady={onStudioReady}
        />
      );
    }
    const label = moduleId === "dashboard" ? currentLabel : allModules.find((module) => module.id === moduleId)?.label ?? "Modul";
    return (
      <div style={{ padding: 28 }}>
        <H2 style={{ marginTop: 0 }}>{label}</H2>
        <p style={{ color: "#475569" }}>Modul bereit.</p>
      </div>
    );
  };

  return (
    <div className="dashboard-layout">
      <Sidebar activeModule={activeModule} onSelectModule={activateModule} engineReady={Boolean(engineUrl)} />

      <main className="main-content">
        <div className="workspace-viewport">
          {!engineUrl && activeModule !== "dashboard" ? (
            <div style={{ padding: 28 }}>Verbinde mit lokaler Python + DuckDB Engine …</div>
          ) : (
            panelModules.map((moduleId) => (
              <div
                key={moduleId}
                role="tabpanel"
                aria-hidden={activeModule !== moduleId}
                style={{
                  display: activeModule === moduleId ? "block" : "none",
                  width: "100%",
                  height: "100%",
                }}
              >
                {mountedModules.includes(moduleId) ? (
                  <div style={{ height: "100%", display: "flex", flexDirection: "column", minHeight: 0 }}>
                    <div style={{ height: 38, flexShrink: 0, display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 7, padding: "0 16px", background: "#f8fafc", borderBottom: "1px solid #e2e8f0" }}>
                      <button
                        type="button"
                        onClick={() => setUnitTestPopupModule(moduleId)}
                        aria-label={`Unit Tests für ${moduleId === "dashboard" ? "Dashboard" : allModules.find((module) => module.id === moduleId)?.label ?? "Modul"} öffnen`}
                        title="Unit Tests für dieses Modul anzeigen"
                        style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "5px 9px", borderRadius: 6, border: "1px solid #cbd5e1", background: "#fff", color: "#334155", fontSize: 11.5, fontWeight: 650, cursor: "pointer" }}
                      >
                        <Icon icon="play" size={13} />
                        Unit Test
                      </button>
                      <button
                        type="button"
                        onClick={() => setLineagePopupModule(moduleId)}
                        aria-label={`Datenherkunft für ${moduleId === "dashboard" ? "Dashboard" : allModules.find((module) => module.id === moduleId)?.label ?? "Modul"} anzeigen`}
                        title="Data Lineage für dieses Modul anzeigen"
                        style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "5px 9px", borderRadius: 6, border: "1px solid #cbd5e1", background: "#fff", color: "#334155", fontSize: 11.5, fontWeight: 650, cursor: "pointer" }}
                      >
                        <Icon icon="diagram-tree" size={13} />
                        Datenherkunft
                      </button>
                    </div>
                    <div style={{ flex: 1, minHeight: 0, overflow: "hidden" }}>
                      <ModuleErrorBoundary label={moduleId}>{renderModule(moduleId)}</ModuleErrorBoundary>
                    </div>
                  </div>
                ) : null}
              </div>
            ))
          )}
        </div>
      </main>
      {lineagePopupModule && (
        <div
          onClick={() => setLineagePopupModule(null)}
          style={{ position: "fixed", inset: 0, zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 20, background: "rgba(15, 23, 42, .58)" }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Data Lineage: ${lineagePopupModule === "dashboard" ? "Dashboard" : allModules.find((module) => module.id === lineagePopupModule)?.label ?? "Modul"}`}
            onClick={(event) => event.stopPropagation()}
            style={{ width: "min(1280px, 96vw)", height: "min(850px, 92vh)", minHeight: 360, display: "flex", flexDirection: "column", overflow: "hidden", borderRadius: 12, background: "#fff", boxShadow: "0 24px 80px rgba(15, 23, 42, .35)" }}
          >
            <div style={{ minHeight: 48, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, padding: "8px 14px 8px 18px", borderBottom: "1px solid #e2e8f0" }}>
              <strong style={{ color: "#0f172a", fontSize: 14 }}>
                Data Lineage · {lineagePopupModule === "dashboard" ? "Dashboard" : allModules.find((module) => module.id === lineagePopupModule)?.label ?? "Modul"}
              </strong>
              <button
                type="button"
                onClick={() => setLineagePopupModule(null)}
                aria-label="Data Lineage schließen"
                title="Schließen (Esc)"
                style={{ width: 30, height: 30, border: "1px solid #cbd5e1", borderRadius: 6, background: "#fff", color: "#334155", fontSize: 19, lineHeight: 1, cursor: "pointer" }}
              >
                ×
              </button>
            </div>
            <div style={{ flex: 1, minHeight: 0, overflow: "hidden" }}>
              {engineUrl ? (
                <DataLineageView
                  engineUrl={engineUrl}
                  focusedModule={lineagePopupModule}
                  onOpenModule={(moduleId) => {
                    setLineagePopupModule(null);
                    activateModule(moduleId);
                  }}
                />
              ) : (
                <div role="status" style={{ padding: 24, color: "#475569" }}>Verbinde mit der lokalen Engine, um die Datenherkunft zu laden …</div>
              )}
            </div>
          </div>
        </div>
      )}
      {unitTestPopupModule && (
        <div
          onClick={() => setUnitTestPopupModule(null)}
          style={{ position: "fixed", inset: 0, zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 20, background: "rgba(15, 23, 42, .58)" }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Unit Tests: ${unitTestPopupModule === "dashboard" ? "Dashboard" : allModules.find((module) => module.id === unitTestPopupModule)?.label ?? "Modul"}`}
            onClick={(event) => event.stopPropagation()}
            style={{ width: "min(760px, 96vw)", height: "min(690px, 88vh)", minHeight: 360, display: "flex", flexDirection: "column", overflow: "hidden", borderRadius: 12, background: "#fff", boxShadow: "0 24px 80px rgba(15, 23, 42, .35)" }}
          >
            <div style={{ minHeight: 48, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, padding: "8px 14px 8px 18px", borderBottom: "1px solid #e2e8f0" }}>
              <strong style={{ color: "#0f172a", fontSize: 14 }}>
                Unit Test · {unitTestPopupModule === "dashboard" ? "Dashboard" : allModules.find((module) => module.id === unitTestPopupModule)?.label ?? "Modul"}
              </strong>
              <button
                type="button"
                onClick={() => setUnitTestPopupModule(null)}
                aria-label="Unit Tests schließen"
                title="Schließen (Esc)"
                style={{ width: 30, height: 30, border: "1px solid #cbd5e1", borderRadius: 6, background: "#fff", color: "#334155", fontSize: 19, lineHeight: 1, cursor: "pointer" }}
              >
                ×
              </button>
            </div>
            <div style={{ flex: 1, minHeight: 0, overflow: "hidden" }}>
              <UnitTestView
                moduleId={unitTestPopupModule}
                engineUrl={engineUrl}
                onOpenLineage={(moduleId) => {
                  setUnitTestPopupModule(null);
                  setLineagePopupModule(moduleId);
                }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

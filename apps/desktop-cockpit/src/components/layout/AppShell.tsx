import { H2 } from "@blueprintjs/core";
import { useCallback, useEffect, useState } from "react";
import SmardAnalysisView from "../../features/baseline-analysis/SmardAnalysisView";
import DunkelflauteView from "../../features/dunkelflaute/DunkelflauteView";
import ErzeugungView from "../../features/erzeugung/ErzeugungView";
import DataLineageView from "../../features/lineage/DataLineageView";
import CsvNetzlastView from "../../features/netzlast/CsvNetzlastView";
import NetzlastView from "../../features/netzlast/NetzlastView";
import ScenarioStudioView, { type ScenarioRecord } from "../../features/scenario-studio/ScenarioStudioView";
import Sidebar, { ANALYSIS_MODULES, PLATFORM_MODULES, type ModuleId } from "./Sidebar";
import { includeMountedModule, INITIAL_MOUNTED_MODULES } from "./panel-lifecycle.mjs";

const SCENARIO_STORAGE_KEY = "blaubeer_active_scenario";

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
  const [activeScenarioId, setActiveScenarioId] = useState<string>(() => readStorage(SCENARIO_STORAGE_KEY, "bmwk-2030"));
  const [netzlastViewMode, setNetzlastViewMode] = useState<"csv" | "measured">("csv");
  const [mountedNetzlastViews, setMountedNetzlastViews] = useState<Array<"csv" | "measured">>(["csv"]);

  const reloadScenarios = useCallback(async () => {
    if (!engineUrl) return;
    try {
      const res = await fetch(engineUrl + "/scenarios");
      if (res.ok) setScenarios((await res.json()).scenarios || []);
    } catch {
      // Engine noch nicht bereit
    }
  }, [engineUrl]);

  useEffect(() => {
    void reloadScenarios();
  }, [reloadScenarios]);

  useEffect(() => writeStorage(SCENARIO_STORAGE_KEY, activeScenarioId), [activeScenarioId]);

  const activeScenario = scenarios.find((s) => s.params.scenario_id === activeScenarioId) ?? scenarios[0];

  const handleSaved = (saved: ScenarioRecord) => {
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
  };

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

  const allModules = [...ANALYSIS_MODULES, ...PLATFORM_MODULES];
  const panelModules: ModuleId[] = ["dashboard", ...allModules.map((module) => module.id)];
  const currentLabel =
    activeModule === "dashboard" ? "Dashboard (Übersicht)" : allModules.find((m) => m.id === activeModule)?.label ?? "Modul";

  const renderModule = (moduleId: ModuleId) => {
    if (moduleId === "analyse") return <SmardAnalysisView engineUrl={engineUrl} />;
    if (moduleId === "erzeugung") {
      return <ErzeugungView engineUrl={engineUrl} scenario={activeScenario} onEditInStudio={goToStudio} />;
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
              <CsvNetzlastView engineUrl={engineUrl} scenario={activeScenario} onEditInStudio={goToStudio} />
            ) : null}
          </div>
          <div role="tabpanel" aria-hidden={netzlastViewMode !== "measured"} style={{ display: netzlastViewMode === "measured" ? "block" : "none", flex: 1, minHeight: 0 }}>
            {mountedNetzlastViews.includes("measured") ? (
              <NetzlastView engineUrl={engineUrl} scenario={activeScenario} scenarios={scenarios} onEditInStudio={goToStudio} />
            ) : null}
          </div>
        </div>
      ) : (
        <div style={{ padding: 24 }}>Lade Szenarien für das Netzlastmodell …</div>
      );
    }
    if (moduleId === "dunkelflaute") {
      return <DunkelflauteView engineUrl={engineUrl} scenario={activeScenario} scenarios={scenarios} onEditInStudio={goToStudio} />;
    }
    if (moduleId === "scenario-studio") {
      return (
        <ScenarioStudioView
          engineUrl={engineUrl}
          scenarios={scenarios}
          activeScenarioId={activeScenario ? activeScenario.params.scenario_id : activeScenarioId}
          onSelectScenario={setActiveScenarioId}
          onScenarioSaved={handleSaved}
          onScenarioDeleted={handleDeleted}
        />
      );
    }
    if (moduleId === "lineage") return <DataLineageView engineUrl={engineUrl} onOpenModule={activateModule} />;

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
          {!engineUrl ? (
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
                {mountedModules.includes(moduleId) ? renderModule(moduleId) : null}
              </div>
            ))
          )}
        </div>
      </main>
    </div>
  );
}

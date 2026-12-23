import { useEffect, useState } from "react";
import { Icon } from "@blueprintjs/core";
import type { IconName } from "@blueprintjs/core";
import "./Sidebar.css";

export type ModuleId =
  | "dashboard"
  | "analyse"
  | "erzeugung"
  | "netzlast"
  | "dunkelflaute"
  | "scenario-studio"
;

type MenuItem = {
  id: ModuleId;
  label: string;
  icon: IconName;
  color: string;
};

export const ANALYSIS_MODULES: readonly MenuItem[] = [
  { id: "analyse", label: "Anteil EE (Ist-Analyse)", icon: "globe", color: "#45c01f" },
  { id: "scenario-studio", label: "Szenario-Studio", icon: "control", color: "#3b82f6" },
  { id: "erzeugung", label: "Erzeugung", icon: "lightbulb", color: "#eab308" },
  { id: "netzlast", label: "Netzlastmodell", icon: "flash", color: "#f59e0b" },
  { id: "dunkelflaute", label: "Speicher & Dunkelflaute", icon: "shield", color: "#06b6d4" },
];

const STORAGE_KEY = "blaubeer_sidebar_collapsed";

type SidebarProps = {
  activeModule: ModuleId;
  onSelectModule: (id: ModuleId) => void;
  engineReady: boolean;
};

export default function Sidebar({ activeModule, onSelectModule, engineReady }: SidebarProps) {
  const [search, setSearch] = useState("");
  const [isCollapsed, setIsCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  });

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, isCollapsed ? "1" : "0");
    } catch {
      // Storage nicht verfuegbar
    }
  }, [isCollapsed]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "b") {
        event.preventDefault();
        setIsCollapsed((prev) => !prev);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const query = search.trim().toLowerCase();
  const filteredAnalysis = ANALYSIS_MODULES.filter((m) => m.label.toLowerCase().includes(query));

  return (
    <aside className={"sidebar" + (isCollapsed ? " collapsed" : "")}>
      <header className="sidebar-header">
        {!isCollapsed && (
          <div className="sidebar-brand">
            <span className="brand-title">Blaubeerkuchen</span>
          </div>
        )}

        <button
          type="button"
          className="sidebar-collapse-btn"
          onClick={() => setIsCollapsed((prev) => !prev)}
          title={isCollapsed ? "Sidebar ausklappen (Strg+B)" : "Sidebar einklappen (Strg+B)"}
        >
          <Icon icon={isCollapsed ? "double-chevron-right" : "double-chevron-left"} size={15} />
        </button>
      </header>

      {!isCollapsed && (
        <div className="sidebar-search-wrapper">
          <div className="sidebar-search">
            <Icon icon="search" size={13} />
            <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Modul suchen …" />
            {search && (
              <button type="button" className="sidebar-search-clear" onClick={() => setSearch("")} aria-label="Suche löschen">
                <Icon icon="cross" size={12} />
              </button>
            )}
          </div>
        </div>
      )}

      <nav className="sidebar-navigation">
        <div className="nav-section">
          <button
            type="button"
            title={isCollapsed ? "Dashboard" : undefined}
            className={"sidebar-item" + (activeModule === "dashboard" ? " active" : "")}
            onClick={() => onSelectModule("dashboard")}
          >
            <span className="app-icon" style={{ color: "#cbd5e1", backgroundColor: "#30363d" }}>
              <Icon icon="dashboard" size={16} />
            </span>
            {!isCollapsed && <span className="item-label">Dashboard</span>}
          </button>
        </div>

        <section className="apps-section">
          {!isCollapsed && (
            <div className="apps-heading">
              <span>ANALYSE &amp; SIMULATION</span>
            </div>
          )}
          <div className="apps-list">
            {filteredAnalysis.map((item) => (
              <button
                key={item.id}
                type="button"
                title={isCollapsed ? item.label : undefined}
                className={"sidebar-item" + (activeModule === item.id ? " active" : "")}
                onClick={() => onSelectModule(item.id)}
              >
                <span className="app-icon" style={{ color: item.color, backgroundColor: "#30363d" }}>
                  <Icon icon={item.icon} size={16} />
                </span>
                {!isCollapsed && <span className="item-label">{item.label}</span>}
              </button>
            ))}
          </div>
        </section>

        <footer className="sidebar-footer" title="Python + DuckDB Engine">
          <span className="status-dot" style={{ backgroundColor: engineReady ? "#22c55e" : "#f59e0b" }} />
          {!isCollapsed && <span>{engineReady ? "DuckDB Engine aktiv" : "Starte Engine…"}</span>}
        </footer>
      </nav>
    </aside>
  );
}

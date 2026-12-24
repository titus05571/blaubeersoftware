import { useEffect, useState } from "react";
import AppShell from "./components/layout/AppShell";
import type { NativeSaveFileRequest, NativeSaveFileResult, SavedExportRecord } from "./shared/fileExport";

declare global {
  interface Window {
    blaubeerBridge?: {
      getEngineUrl: () => Promise<string>;
      saveFile: (request: NativeSaveFileRequest) => Promise<NativeSaveFileResult>;
      getSavedExports: () => Promise<SavedExportRecord[]>;
    };
  }
}

export default function App() {
  const [engineUrl, setEngineUrl] = useState<string>("");
  const [startupError, setStartupError] = useState<string>("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      setEngineUrl("");
      setStartupError("");
      try {
        const url = window.blaubeerBridge
          ? await window.blaubeerBridge.getEngineUrl()
          : "http://127.0.0.1:8000";
        const deadline = Date.now() + 180_000;
        while (!cancelled && Date.now() < deadline) {
          try {
            const response = await fetch(url + "/health");
            if (response.ok) {
              const health = await response.json() as { status?: unknown; ready?: unknown; error?: unknown };
              if (health.status === "error") {
                throw new Error(typeof health.error === "string" ? health.error : "Engine-Initialisierung fehlgeschlagen.");
              }
              if (health.status === "ok" && health.ready !== false) {
                setEngineUrl(url);
                return;
              }
            }
          } catch (error) {
            if (error instanceof Error && error.message !== "Failed to fetch") throw error;
          }
          await new Promise((resolve) => window.setTimeout(resolve, 250));
        }
        if (!cancelled) throw new Error("Die Engine wurde innerhalb von 3 Minuten nicht bereit.");
      } catch (error) {
        if (!cancelled) setStartupError(error instanceof Error ? error.message : String(error));
      }
    }
    void init();
    return () => { cancelled = true; };
  }, [retry]);

  if (startupError) {
    return (
      <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", background: "#f8fafc", color: "#0f172a", fontFamily: "system-ui, sans-serif" }}>
        <div style={{ maxWidth: 560, padding: 28, border: "1px solid #fecaca", borderRadius: 12, background: "#fff" }}>
          <h2 style={{ marginTop: 0 }}>Engine konnte nicht starten</h2>
          <p role="alert" style={{ color: "#b91c1c", lineHeight: 1.5 }}>{startupError}</p>
          <button type="button" onClick={() => setRetry((value) => value + 1)} style={{ padding: "8px 14px", border: 0, borderRadius: 6, background: "#2563eb", color: "#fff", cursor: "pointer" }}>Erneut versuchen</button>
        </div>
      </div>
    );
  }

  return <AppShell engineUrl={engineUrl} />;
}

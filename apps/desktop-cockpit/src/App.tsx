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

  useEffect(() => {
    async function init() {
      const url = window.blaubeerBridge
        ? await window.blaubeerBridge.getEngineUrl()
        : "http://127.0.0.1:8000";
      setEngineUrl(url);
    }
    void init();
  }, []);

  return <AppShell engineUrl={engineUrl} />;
}

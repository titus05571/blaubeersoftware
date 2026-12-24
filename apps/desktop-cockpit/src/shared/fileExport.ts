export type ExportModuleId = "dashboard" | "analyse" | "scenario-studio" | "erzeugung" | "netzlast" | "dunkelflaute";

export type NativeSaveFileRequest = {
  title: string;
  defaultPath: string;
  moduleId: ExportModuleId;
  filters: Array<{ name: string; extensions: string[] }>;
  contents: string | Uint8Array;
};

export type NativeSaveFileResult = {
  canceled: boolean;
  filePath?: string;
};

export type SavedExportRecord = {
  moduleId: ExportModuleId;
  fileName: string;
  filePath: string;
  extension: string;
  savedAt: string;
  sizeBytes: number;
  exists?: boolean;
  modifiedAt?: string;
};

export async function saveCsvWithDialog(
  title: string,
  defaultPath: string,
  rows: readonly (readonly unknown[])[],
  moduleId: ExportModuleId,
): Promise<string | null> {
  const contents = "\uFEFF" + rows.map((row) => row.map(csvCell).join(";")).join("\r\n");
  return saveWithDialog({
    title,
    defaultPath,
    moduleId,
    filters: [{ name: "CSV-Dateien", extensions: ["csv"] }],
    contents,
  });
}

export async function saveCsvTextWithDialog(
  title: string,
  defaultPath: string,
  contents: string,
  moduleId: ExportModuleId,
): Promise<string | null> {
  return saveWithDialog({
    title,
    defaultPath,
    moduleId,
    filters: [{ name: "CSV-Dateien", extensions: ["csv"] }],
    contents: contents.startsWith("\uFEFF") ? contents : "\uFEFF" + contents,
  });
}

export async function saveJsonWithDialog(title: string, defaultPath: string, value: unknown, moduleId: ExportModuleId): Promise<string | null> {
  return saveWithDialog({
    title,
    defaultPath,
    moduleId,
    filters: [{ name: "JSON-Berichte", extensions: ["json"] }],
    contents: JSON.stringify(value, null, 2),
  });
}

export async function saveCanvasPngWithDialog(
  title: string,
  defaultPath: string,
  canvas: HTMLCanvasElement,
  moduleId: ExportModuleId,
): Promise<string | null> {
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((result) => {
      if (result) resolve(result);
      else reject(new Error("Das Diagramm konnte nicht als PNG erstellt werden."));
    }, "image/png");
  });
  const contents = new Uint8Array(await blob.arrayBuffer());
  return saveWithDialog({
    title,
    defaultPath,
    moduleId,
    filters: [{ name: "PNG-Bilder", extensions: ["png"] }],
    contents,
  });
}

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  return /[;"\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

async function saveWithDialog(request: NativeSaveFileRequest): Promise<string | null> {
  const result = await window.blaubeerBridge?.saveFile(request);
  if (!result) throw new Error("Der native Speichern-Dialog ist in dieser Laufzeit nicht verfügbar.");
  return result.canceled ? null : result.filePath ?? null;
}

export function fileNameFromPath(filePath: string): string {
  return filePath.split(/[\\/]/).pop() ?? filePath;
}

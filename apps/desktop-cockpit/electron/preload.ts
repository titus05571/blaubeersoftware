import { contextBridge, ipcRenderer } from 'electron'
import type { NativeSaveFileRequest, NativeSaveFileResult, SavedExportRecord } from '../src/shared/fileExport'

contextBridge.exposeInMainWorld('blaubeerBridge', {
  getEngineUrl: (): Promise<string> => ipcRenderer.invoke('get-engine-url'),
  saveFile: (request: NativeSaveFileRequest): Promise<NativeSaveFileResult> => ipcRenderer.invoke('save-file', request),
  getSavedExports: (): Promise<SavedExportRecord[]> => ipcRenderer.invoke('get-saved-exports')
})

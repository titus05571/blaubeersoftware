import { app, BrowserWindow, dialog, ipcMain, Menu } from 'electron'
import { existsSync } from 'fs'
import { mkdir, readFile, stat, writeFile } from 'fs/promises'
import { basename, dirname, extname, join } from 'path'
import type { NativeSaveFileRequest, NativeSaveFileResult, SavedExportRecord } from '../src/shared/fileExport'
import { getEngineBaseUrl, startPythonSidecar, stopPythonSidecar } from './python-sidecar'

const hasSingleInstanceLock = app.requestSingleInstanceLock()
let windowStartup: Promise<void> | null = null
let exportManifestQueue: Promise<void> = Promise.resolve()

const exportModules = new Set(['dashboard', 'analyse', 'scenario-studio', 'erzeugung', 'netzlast', 'dunkelflaute'])
const exportManifestPath = (): string => join(app.getPath('userData'), 'saved-exports.json')

function isSavedExportRecord(value: unknown): value is SavedExportRecord {
  if (!value || typeof value !== 'object') return false
  const record = value as Partial<SavedExportRecord>
  return typeof record.moduleId === 'string'
    && exportModules.has(record.moduleId)
    && typeof record.fileName === 'string'
    && typeof record.filePath === 'string'
    && typeof record.extension === 'string'
    && typeof record.savedAt === 'string'
    && typeof record.sizeBytes === 'number'
}
async function readSavedExportManifest(): Promise<SavedExportRecord[]> {
  try {
    const raw: unknown = JSON.parse(await readFile(exportManifestPath(), 'utf8'))
    return Array.isArray(raw) ? raw.filter(isSavedExportRecord) : []
  } catch {
    return []
  }
}

function recordSavedExport(record: SavedExportRecord): Promise<void> {
  const pending = exportManifestQueue.then(async () => {
    const manifestPath = exportManifestPath()
    const records = await readSavedExportManifest()
    const pathKey = record.filePath.toLowerCase()
    const next = [...records.filter((item) => item.filePath.toLowerCase() !== pathKey), record].slice(-500)
    await mkdir(dirname(manifestPath), { recursive: true })
    await writeFile(manifestPath, JSON.stringify(next, null, 2), 'utf8')
  })
  exportManifestQueue = pending.catch((error: unknown) => {
    console.error('[Electron] Export-Metadaten konnten nicht gespeichert werden:', error)
  })
  return pending
}

async function getSavedExports(): Promise<SavedExportRecord[]> {
  await exportManifestQueue
  const records = await readSavedExportManifest()
  return Promise.all(records.map(async (record) => {
    try {
      const current = await stat(record.filePath)
      return { ...record, exists: current.isFile(), sizeBytes: current.size, modifiedAt: current.mtime.toISOString() }
    } catch {
      return { ...record, exists: false }
    }
  }))
}

function showOrStartWindow(): void {
  const existingWindow = BrowserWindow.getAllWindows()[0]
  if (existingWindow) {
    if (existingWindow.isMinimized()) existingWindow.restore()
    existingWindow.show()
    existingWindow.focus()
    return
  }

  if (app.isReady()) {
    void startWindowOnce().catch(handleStartupFailure)
  }
}

if (!hasSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    console.info('[Electron] Zweiter Start erkannt; vorhandenes Fenster wird aktiviert.')
    showOrStartWindow()
  })
}

ipcMain.handle('get-engine-url', () => getEngineBaseUrl())
ipcMain.handle('get-saved-exports', () => getSavedExports())
ipcMain.handle('save-file', async (_event, request: NativeSaveFileRequest): Promise<NativeSaveFileResult> => {
  const owner = BrowserWindow.getFocusedWindow()
  const options = {
    title: request.title,
    defaultPath: request.defaultPath,
    filters: request.filters,
  }
  const result = owner
    ? await dialog.showSaveDialog(owner, options)
    : await dialog.showSaveDialog(options)
  if (result.canceled || !result.filePath) return { canceled: true }
  await writeFile(result.filePath, request.contents)
  const current = await stat(result.filePath)
  await recordSavedExport({
    moduleId: request.moduleId,
    fileName: basename(result.filePath),
    filePath: result.filePath,
    extension: extname(result.filePath).replace(/^\./, '').toLowerCase(),
    savedAt: new Date().toISOString(),
    sizeBytes: current.size,
    exists: true,
    modifiedAt: current.mtime.toISOString(),
  })
  return { canceled: false, filePath: result.filePath }
})

async function createWindow(): Promise<void> {
  Menu.setApplicationMenu(null)
  await startPythonSidecar()

  const iconPath = app.isPackaged
    ? join(__dirname, '../renderer/icon.ico')
    : join(__dirname, '../../public/icon.ico')

  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    title: 'Blaubeerkuchen',
    ...(existsSync(iconPath) ? { icon: iconPath } : {}),
    autoHideMenuBar: true,
    fullscreenable: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true
    }
  })

  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'F11') {
      event.preventDefault()
      win.setFullScreen(!win.isFullScreen())
    } else if (input.type === 'keyDown' && input.key === 'Escape' && win.isFullScreen()) {
      win.setFullScreen(false)
    }
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    await win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    await win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function startWindowOnce(): Promise<void> {
  if (!windowStartup) {
    windowStartup = createWindow().finally(() => {
      windowStartup = null
    })
  }
  return windowStartup
}

function handleStartupFailure(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error)
  console.error('[Electron] Start fehlgeschlagen:', error)
  dialog.showErrorBox('Blaubeer konnte nicht starten', message)
  stopPythonSidecar()
  app.quit()
}

if (hasSingleInstanceLock) {
  app.whenReady().then(startWindowOnce).catch(handleStartupFailure)
}

app.on('window-all-closed', () => {
  stopPythonSidecar()
  app.quit()
})

app.on('will-quit', () => {
  stopPythonSidecar()
})

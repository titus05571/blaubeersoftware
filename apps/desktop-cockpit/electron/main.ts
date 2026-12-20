import { app, BrowserWindow, dialog, ipcMain, Menu } from 'electron'
import { existsSync } from 'fs'
import { join } from 'path'
import { getEngineBaseUrl, startPythonSidecar, stopPythonSidecar } from './python-sidecar'

const hasSingleInstanceLock = app.requestSingleInstanceLock()
let windowStartup: Promise<void> | null = null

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

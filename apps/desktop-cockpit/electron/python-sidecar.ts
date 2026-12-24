import { ChildProcess, spawn } from 'child_process'
import { app } from 'electron'
import { existsSync } from 'fs'
import { createServer } from 'net'
import { join, resolve } from 'path'

let pyProcess: ChildProcess | null = null
let engineBaseUrl = ''

async function getEngineState(url: string): Promise<{ responding: boolean; ready: boolean }> {
  try {
    const res = await fetch(url + '/health')
    if (!res.ok) return { responding: false, ready: false }
    const health = await res.json() as { status?: unknown; ready?: unknown; smard_loaded?: unknown }
    const responding = (health.status === 'ok' || health.status === 'starting' || health.status === 'error')
      && typeof health.smard_loaded === 'boolean'
    return { responding, ready: responding && health.status === 'ok' && health.ready !== false }
  } catch {
    return { responding: false, ready: false }
  }
}

function isPortAvailable(port: number): Promise<boolean> {
  return new Promise((resolvePort) => {
    const server = createServer()
    server.once('error', () => resolvePort(false))
    server.listen(port, '127.0.0.1', () => {
      server.close(() => resolvePort(true))
    })
  })
}

async function waitForExistingEngineOrFreePort(url: string, port: number, timeoutMs = 60000): Promise<boolean> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if ((await getEngineState(url)).responding) return true
    if (await isPortAvailable(port)) return false
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error('Port ' + String(port) + ' bleibt belegt, aber die Simulation-Engine antwortet nicht.')
}

export async function startPythonSidecar(extraEnv: Record<string, string> = {}): Promise<string> {
  const port = app.isPackaged ? 8001 : 8000
  engineBaseUrl = 'http://127.0.0.1:' + String(port)

  const initialState = await getEngineState(engineBaseUrl)
  if (initialState.responding) {
    console.info('[Python] Verwende laufende Engine auf ' + engineBaseUrl)
    return engineBaseUrl
  }

  if (!(await isPortAvailable(port))) {
    const engineResponding = await waitForExistingEngineOrFreePort(engineBaseUrl, port)
    if (engineResponding) {
      console.info('[Python] Verwende laufende Engine auf ' + engineBaseUrl)
      return engineBaseUrl
    }
  }

  let engineProcess: ChildProcess
  if (app.isPackaged) {
    const exeName = process.platform === 'win32' ? 'blaubeer-engine.exe' : 'blaubeer-engine'
    const engineExe = join(process.resourcesPath, 'engine', exeName)
    const packagedDataDir = join(process.resourcesPath, 'workspace-data')

    engineProcess = spawn(engineExe, ['--port', String(port)], {
      env: { ...process.env, ...extraEnv, BLAUBEER_DATA_DIR: packagedDataDir },
      windowsHide: true,
      shell: false
    })
  } else {
    const repoRoot = resolve(__dirname, '../../../..')
    const engineRoot = join(repoRoot, 'services', 'simulation-engine')
    const srcDir = join(engineRoot, 'src')
    const devDataDir = join(repoRoot, 'workspace-data')

    const winPython = join(engineRoot, '.venv', 'Scripts', 'python.exe')
    const unixPython = join(engineRoot, '.venv', 'bin', 'python')
    const pythonBin =
      process.platform === 'win32'
        ? existsSync(winPython)
          ? winPython
          : 'python'
        : existsSync(unixPython)
          ? unixPython
          : 'python3'

    engineProcess = spawn(pythonBin, ['-m', 'simulation_engine.main', '--port', String(port)], {
      cwd: srcDir,
      env: { ...process.env, ...extraEnv, PYTHONPATH: srcDir, BLAUBEER_DATA_DIR: devDataDir },
      windowsHide: true,
      shell: false
    })
  }
  pyProcess = engineProcess

  engineProcess.stderr?.on('data', (chunk) => {
    console.error('[Python]', chunk.toString())
  })

  engineProcess.once('error', (error) => {
    console.error('[Python] Engine-Prozess konnte nicht gestartet werden:', error)
  })
  return engineBaseUrl
}

export function getEngineBaseUrl(): string {
  return engineBaseUrl
}

export function stopPythonSidecar(): void {
  if (pyProcess && !pyProcess.killed) {
    pyProcess.kill()
    pyProcess = null
  }
}

import { useEffect, useRef, useState } from "react";
import type {
  SimulationResult,
  StorageScenarioParams,
  WeatherYearSeries,
  WeatherYearExtremes,
  YearCostRecord,
} from "./dunkelflauteModel";
import type { CompareTask, ExtremesTask, SimulationTask, WorkerPayload, WorkerTask } from "./simulation.worker";

let nextTaskId = 0;

function runTask<T>(payload: WorkerPayload, signal: AbortSignal): Promise<T> {
  const taskId = ++nextTaskId;
  const worker = new Worker(new URL("./simulation.worker.ts", import.meta.url), { type: "module" });
  return new Promise<T>((resolve, reject) => {
    const cleanup = () => {
      signal.removeEventListener("abort", abort);
      worker.terminate();
    };
    const abort = () => {
      cleanup();
      reject(new DOMException("Simulation abgebrochen", "AbortError"));
    };
    if (signal.aborted) {
      abort();
      return;
    }
    signal.addEventListener("abort", abort, { once: true });
    worker.onmessage = (event: MessageEvent<{ id: number; result: T }>) => {
      if (event.data.id !== taskId) return;
      cleanup();
      resolve(event.data.result);
    };
    worker.onerror = (event) => {
      cleanup();
      reject(new Error(event.message || "Die Simulation im Hintergrund ist fehlgeschlagen."));
    };
    worker.postMessage({ ...payload, id: taskId } as WorkerTask);
  });
}

export function useQuarterHourSimulation(
  gen: WeatherYearSeries | null,
  rawNetzlastMwh: Float64Array | null,
  params: StorageScenarioParams | null,
  costRec: YearCostRecord | null,
): { result: SimulationResult; gen: WeatherYearSeries; params: StorageScenarioParams; pending: boolean } | null {
  const [completed, setCompleted] = useState<{
    result: SimulationResult;
    gen: WeatherYearSeries;
    params: StorageScenarioParams;
  } | null>(null);
  const [pending, setPending] = useState(false);
  const requestId = useRef(0);

  useEffect(() => {
    const id = ++requestId.current;
    if (!gen || !rawNetzlastMwh || !params || !costRec) {
      setCompleted(null);
      setPending(false);
      return;
    }
    setPending(true);
    const controller = new AbortController();
    const task: Omit<SimulationTask, "id"> = { kind: "simulate", gen, rawNetzlastMwh, params, costRec };
    const timer = window.setTimeout(() => {
      void runTask<SimulationResult>(task, controller.signal)
      .then((value) => { if (requestId.current === id) setCompleted({ result: value, gen, params }); })
      .catch((error: unknown) => {
        if (requestId.current === id) console.error("Viertelstunden-Simulation fehlgeschlagen:", error);
      })
      .finally(() => { if (requestId.current === id) setPending(false); });
    }, 180);
    return () => {
      window.clearTimeout(timer);
      requestId.current += 1;
      controller.abort();
    };
  }, [gen, rawNetzlastMwh, params, costRec]);

  return completed ? { ...completed, pending } : null;
}

export function useWeatherYearExtremes(
  enabled: boolean,
  seriesList: WeatherYearSeries[],
  rawNetzlastMwh: Float64Array | null,
  params: StorageScenarioParams | null,
  costRec: YearCostRecord | null,
): WeatherYearExtremes | null {
  const [result, setResult] = useState<WeatherYearExtremes | null>(null);
  const requestId = useRef(0);

  useEffect(() => {
    const id = ++requestId.current;
    if (!enabled || !rawNetzlastMwh || !params || !costRec || seriesList.length === 0) {
      setResult(null);
      return;
    }
    setResult(null);
    const controller = new AbortController();
    const task: Omit<ExtremesTask, "id"> = { kind: "weather-extremes", seriesList, rawNetzlastMwh, params, costRec };
    void runTask<WeatherYearExtremes | null>(task, controller.signal)
      .then((value) => { if (requestId.current === id) setResult(value); })
      .catch((error: unknown) => {
        if (requestId.current === id) console.error("Wetterjahresauswertung fehlgeschlagen:", error);
      });
    return () => { requestId.current += 1; controller.abort(); };
  }, [enabled, seriesList, rawNetzlastMwh, params, costRec]);

  return result;
}

export type ScenarioComparison = {
  id: string;
  name: string;
  res: Pick<SimulationResult, "usableEeSharePct" | "costs" | "peakBackupGw" | "residualCo2MioTons" | "h2NetImportTwh" | "crossBorderImportTwh">;
};

export function useScenarioComparisons(
  scenarios: Array<{ id: string; name: string; params: StorageScenarioParams; costRec: YearCostRecord }>,
  gen: WeatherYearSeries | null,
  rawNetzlastMwh: Float64Array | null,
): ScenarioComparison[] {
  const [result, setResult] = useState<ScenarioComparison[]>([]);
  const requestId = useRef(0);

  useEffect(() => {
    const id = ++requestId.current;
    if (!gen || !rawNetzlastMwh || scenarios.length === 0) {
      setResult([]);
      return;
    }
    setResult([]);
    const controller = new AbortController();
    const task: Omit<CompareTask, "id"> = { kind: "compare", scenarios, gen, rawNetzlastMwh };
    void runTask<ScenarioComparison[]>(task, controller.signal)
      .then((value) => { if (requestId.current === id) setResult(value); })
      .catch((error: unknown) => {
        if (requestId.current === id) console.error("Szenariovergleich fehlgeschlagen:", error);
      });
    return () => { requestId.current += 1; controller.abort(); };
  }, [scenarios, gen, rawNetzlastMwh]);

  return result;
}

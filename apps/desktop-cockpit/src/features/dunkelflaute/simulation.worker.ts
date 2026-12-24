import {
  analyzeWeatherYearExtremes,
  runQuarterHourSimulation,
  type SimulationResult,
  type StorageScenarioParams,
  type WeatherYearSeries,
  type YearCostRecord,
} from "./dunkelflauteModel";

export type SimulationTask = {
  id: number;
  kind: "simulate";
  gen: WeatherYearSeries;
  rawNetzlastMwh: Float64Array;
  params: StorageScenarioParams;
  costRec: YearCostRecord;
};

export type ExtremesTask = {
  id: number;
  kind: "weather-extremes";
  seriesList: WeatherYearSeries[];
  rawNetzlastMwh: Float64Array;
  params: StorageScenarioParams;
  costRec: YearCostRecord;
};

export type CompareTask = {
  id: number;
  kind: "compare";
  scenarios: Array<{ id: string; name: string; params: StorageScenarioParams; costRec: YearCostRecord }>;
  gen: WeatherYearSeries;
  rawNetzlastMwh: Float64Array;
};

export type WorkerTask = SimulationTask | ExtremesTask | CompareTask;
type WithoutId<T> = T extends { id: number } ? Omit<T, "id"> : never;
export type WorkerPayload = WithoutId<WorkerTask>;
type WorkerOutput =
  | { id: number; result: SimulationResult }
  | { id: number; result: ReturnType<typeof analyzeWeatherYearExtremes> }
  | { id: number; result: Array<{ id: string; name: string; res: Pick<SimulationResult, "usableEeSharePct" | "costs" | "peakBackupGw" | "residualCo2MioTons" | "h2NetImportTwh" | "crossBorderImportTwh"> }> };

const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerTask>) => void) | null;
  postMessage: (message: WorkerOutput) => void;
};

workerScope.onmessage = (event: MessageEvent<WorkerTask>) => {
  const task = event.data;
  if (task.kind === "simulate") {
    workerScope.postMessage({ id: task.id, result: runQuarterHourSimulation(task.gen, task.rawNetzlastMwh, task.params, task.costRec) } satisfies WorkerOutput);
    return;
  }
  if (task.kind === "weather-extremes") {
    workerScope.postMessage({
      id: task.id,
      result: analyzeWeatherYearExtremes(task.seriesList, task.rawNetzlastMwh, task.params, task.costRec),
    } satisfies WorkerOutput);
    return;
  }

  const result = task.scenarios.map((scenario) => {
    const sim = runQuarterHourSimulation(task.gen, task.rawNetzlastMwh, scenario.params, scenario.costRec);
    return {
      id: scenario.id,
      name: scenario.name,
      res: {
        usableEeSharePct: sim.usableEeSharePct,
        costs: sim.costs,
        peakBackupGw: sim.peakBackupGw,
        residualCo2MioTons: sim.residualCo2MioTons,
        h2NetImportTwh: sim.h2NetImportTwh,
        crossBorderImportTwh: sim.crossBorderImportTwh,
      },
    };
  });
  workerScope.postMessage({ id: task.id, result } satisfies WorkerOutput);
};

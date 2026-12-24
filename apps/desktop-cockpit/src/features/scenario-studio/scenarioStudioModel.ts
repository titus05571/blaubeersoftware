export function getActiveScenario<T extends { params: { scenario_id: string } }>(
  scenarios: T[],
  activeScenarioId: string
): T | undefined {
  return scenarios.find((scenario) => scenario.params.scenario_id === activeScenarioId) ?? scenarios[0];
}

export function finiteOrDefault(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

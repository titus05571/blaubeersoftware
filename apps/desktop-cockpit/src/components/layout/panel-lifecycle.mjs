export const INITIAL_MOUNTED_MODULES = Object.freeze(["dashboard", "scenario-studio"]);
export const PRELOAD_SEQUENCE = Object.freeze([
  "scenario-studio",
  "analyse",
  "erzeugung",
  "netzlast-csv",
  "netzlast-measured",
  "dunkelflaute",
]);
export const PRELOAD_EAGER_SEQUENCE = Object.freeze([
  "scenario-studio",
  "analyse",
  "erzeugung",
  "netzlast-csv",
]);
export const PRELOAD_DEFERRED_SEQUENCE = Object.freeze(["netzlast-measured", "dunkelflaute"]);

export function includeMountedModule(mounted, moduleId) {
  return mounted.includes(moduleId) ? mounted : [...mounted, moduleId];
}

export function calculatePreloadProgress(readyCount, totalCount) {
  if (totalCount <= 0) return 100;
  return Math.max(0, Math.min(100, (readyCount / totalCount) * 100));
}

export const INITIAL_MOUNTED_MODULES = Object.freeze(["dashboard", "scenario-studio"]);
export const PRELOAD_SEQUENCE = Object.freeze([
  "scenario-studio",
  "analyse",
  "erzeugung",
  "netzlast-csv",
  "netzlast-measured",
  "dunkelflaute",
]);

export function includeMountedModule(mounted, moduleId) {
  return mounted.includes(moduleId) ? mounted : [...mounted, moduleId];
}

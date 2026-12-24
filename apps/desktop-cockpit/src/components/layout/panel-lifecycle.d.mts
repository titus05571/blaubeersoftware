import type { ModuleId } from "./Sidebar";

export const INITIAL_MOUNTED_MODULES: readonly ["dashboard", "scenario-studio"];
export const PRELOAD_SEQUENCE: readonly [
  "scenario-studio",
  "analyse",
  "erzeugung",
  "netzlast-csv",
  "netzlast-measured",
  "dunkelflaute",
];
export const PRELOAD_EAGER_SEQUENCE: readonly ["scenario-studio", "analyse", "erzeugung", "netzlast-csv"];
export const PRELOAD_DEFERRED_SEQUENCE: readonly ["netzlast-measured", "dunkelflaute"];
export type PreloadStep = (typeof PRELOAD_SEQUENCE)[number];
export function includeMountedModule<T extends string>(mounted: readonly T[], moduleId: T): T[];
export function calculatePreloadProgress(readyCount: number, totalCount: number): number;

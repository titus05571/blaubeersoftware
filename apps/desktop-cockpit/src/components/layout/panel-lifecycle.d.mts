import type { ModuleId } from "./Sidebar";

export const INITIAL_MOUNTED_MODULES: readonly ["scenario-studio"];
export function includeMountedModule<T extends string>(mounted: readonly T[], moduleId: T): T[];

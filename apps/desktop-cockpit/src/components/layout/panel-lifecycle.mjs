export const INITIAL_MOUNTED_MODULES = Object.freeze(["scenario-studio"]);

export function includeMountedModule(mounted, moduleId) {
  return mounted.includes(moduleId) ? mounted : [...mounted, moduleId];
}

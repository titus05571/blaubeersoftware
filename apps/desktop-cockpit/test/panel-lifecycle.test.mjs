import assert from "node:assert/strict";
import test from "node:test";
import {
  includeMountedModule,
  INITIAL_MOUNTED_MODULES,
  PRELOAD_DEFERRED_SEQUENCE,
  PRELOAD_EAGER_SEQUENCE,
  PRELOAD_SEQUENCE,
} from "../src/components/layout/panel-lifecycle.mjs";

test("startup mounts the dashboard immediately and prepares the first module", () => {
  assert.deepEqual(INITIAL_MOUNTED_MODULES, ["dashboard", "scenario-studio"]);
});

test("background preload covers every module view", () => {
  assert.deepEqual(PRELOAD_SEQUENCE, [
    "scenario-studio",
    "analyse",
    "erzeugung",
    "netzlast-csv",
    "netzlast-measured",
    "dunkelflaute",
  ]);
});

test("startup preloads the core views together and postpones expensive views", () => {
  assert.deepEqual([...PRELOAD_EAGER_SEQUENCE, ...PRELOAD_DEFERRED_SEQUENCE], PRELOAD_SEQUENCE);
  assert.deepEqual(PRELOAD_EAGER_SEQUENCE, ["scenario-studio", "analyse", "erzeugung", "netzlast-csv"]);
  assert.deepEqual(PRELOAD_DEFERRED_SEQUENCE, ["netzlast-measured", "dunkelflaute"]);
});

test("opening another module mounts it once and keeps it warm", () => {
  const firstVisit = includeMountedModule([...INITIAL_MOUNTED_MODULES], "netzlast");
  const revisit = includeMountedModule(firstVisit, "netzlast");

  assert.deepEqual(firstVisit, ["dashboard", "scenario-studio", "netzlast"]);
  assert.equal(revisit, firstVisit);
});

test("visiting a module preserves panels already loaded", () => {
  const visited = includeMountedModule(["dashboard", "scenario-studio", "netzlast"], "dunkelflaute");

  assert.deepEqual(visited, ["dashboard", "scenario-studio", "netzlast", "dunkelflaute"]);
});

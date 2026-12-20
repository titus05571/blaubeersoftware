import assert from "node:assert/strict";
import test from "node:test";
import { includeMountedModule, INITIAL_MOUNTED_MODULES } from "../src/components/layout/panel-lifecycle.mjs";

test("startup mounts only the initial module", () => {
  assert.deepEqual(INITIAL_MOUNTED_MODULES, ["scenario-studio"]);
});

test("opening another module mounts it once and keeps it warm", () => {
  const firstVisit = includeMountedModule([...INITIAL_MOUNTED_MODULES], "netzlast");
  const revisit = includeMountedModule(firstVisit, "netzlast");

  assert.deepEqual(firstVisit, ["scenario-studio", "netzlast"]);
  assert.equal(revisit, firstVisit);
});

test("visiting a module preserves panels already loaded", () => {
  const visited = includeMountedModule(["scenario-studio", "netzlast"], "dunkelflaute");

  assert.deepEqual(visited, ["scenario-studio", "netzlast", "dunkelflaute"]);
});

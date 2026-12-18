import assert from "node:assert/strict";
import { test } from "vitest";
import { jestInvocationConfigs } from "../../../dist/engine/internal/plan.js";

test("node-path-jest: inshellisense node path invocations expose configs", () => {
  assert.deepEqual(
    jestInvocationConfigs(
      "node --experimental-vm-modules node_modules/jest/bin/jest.js",
    ),
    [null],
  );
  assert.deepEqual(
    jestInvocationConfigs(
      "node --experimental-vm-modules node_modules/jest/bin/jest.js --config jest.e2e.config.cjs",
    ),
    ["jest.e2e.config.cjs"],
  );
});

test("node-path-jest: dot-bin and inline config forms are read", () => {
  assert.deepEqual(
    jestInvocationConfigs("./node_modules/.bin/jest --config=e2e.js"),
    ["e2e.js"],
  );
});

test("node-path-jest: bare jest behavior is unchanged", () => {
  assert.deepEqual(jestInvocationConfigs("jest -c a.js"), ["a.js"]);
});

test("node-path-jest: similarly named non-Jest paths do not match", () => {
  assert.deepEqual(
    jestInvocationConfigs("node scripts/jest.js --config x"),
    [],
  );
  assert.deepEqual(jestInvocationConfigs("my-jest --config x"), []);
});

test("node-path-jest: node flags before the path are ignored", () => {
  assert.deepEqual(
    jestInvocationConfigs(
      "node --disable-warning=ExperimentalWarning --experimental-vm-modules ./node_modules/jest/bin/jest.js -c e2e.cjs",
    ),
    ["e2e.cjs"],
  );
});

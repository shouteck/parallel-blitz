import assert from "node:assert/strict";
import { test } from "vitest";
import { parseTestScript } from "../../../dist/engine/internal/plan.js";

function refusalFor(script) {
  try {
    parseTestScript(script);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

test("test-script-config: a bare trailing -c is a no-op", () => {
  const parsed = parseTestScript("jest -c");
  assert.equal(parsed.jestConfigFile, undefined);
  assert.deepEqual(parsed, parseTestScript("jest"));
});

test("test-script-config: a bare trailing --config is a no-op", () => {
  const parsed = parseTestScript("jest --config");
  assert.equal(parsed.jestConfigFile, undefined);
  assert.deepEqual(parsed, parseTestScript("jest"));
});

test("test-script-config: a non-trailing -c still refuses with its flag", () => {
  assert.equal(
    refusalFor("jest -c --coverage"),
    "unsupported test script piece: -c",
  );
});

test("test-script-config: an empty inline --config value still refuses", () => {
  assert.equal(
    refusalFor("jest --config="),
    "unsupported test script piece: --config=",
  );
});

// Proves baseline Jest config discovery sees direct invocations, including bare terminal jest.
// Usage: node verification/verifier/jest-config-invocations/check.mjs (after `pnpm build`).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, beforeAll, afterAll } from "vitest";
import { jestConfigInvocations } from "../../../dist/verifier/index.js";

let work;
let shopee;
let bare;
let configured;
let configBeforeChain;
let jestDom;

async function invoke(scripts) {
  fs.writeFileSync(
    path.join(work, "package.json"),
    JSON.stringify({ scripts }, null, 2),
  );
  return [...(await jestConfigInvocations(work))];
}

beforeAll(async () => {
  work = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-jest-config-invocations-")),
  );
  shopee = await invoke({
    test: "NODE_OPTIONS=--experimental-vm-modules jest",
    "test:live:video":
      "NODE_OPTIONS=--experimental-vm-modules dotenv run -- jest --config jest.integration.config.js src/__tests__/live/user-video.live.test.ts",
  });
  bare = await invoke({ test: "jest" });
  configured = await invoke({
    test: "jest --config a.js",
    e2e: "jest --config b.js",
  });
  configBeforeChain = await invoke({
    test: "jest --config a.js && echo done",
  });
  jestDom = await invoke({ lint: "eslint --plugin jest-dom ." });
});

afterAll(() => {
  if (work) fs.rmSync(work, { recursive: true, force: true });
});

test("jest-config-invocations: shopee scripts find the unconfigured invocation", () => {
  assert.deepEqual(
    shopee,
    [null],
    `shopee scripts: expected ${JSON.stringify([null])}, got ${JSON.stringify(shopee)}`,
  );
});

test("jest-config-invocations: bare jest is an unconfigured invocation", () => {
  assert.deepEqual(
    bare,
    [null],
    `bare jest: expected ${JSON.stringify([null])}, got ${JSON.stringify(bare)}`,
  );
});

test("jest-config-invocations: two configured invocations collect both configs", () => {
  assert.deepEqual(
    configured,
    ["a.js", "b.js"],
    `two configured invocations: expected ${JSON.stringify(["a.js", "b.js"])}, got ${JSON.stringify(configured)}`,
  );
});

test("jest-config-invocations: config before a shell chain is collected", () => {
  assert.deepEqual(
    configBeforeChain,
    ["a.js"],
    `config before &&: expected ${JSON.stringify(["a.js"])}, got ${JSON.stringify(configBeforeChain)}`,
  );
});

test("jest-config-invocations: jest-dom is not a Jest invocation", () => {
  assert.deepEqual(
    jestDom,
    [null],
    `jest-dom is not a call: expected ${JSON.stringify([null])}, got ${JSON.stringify(jestDom)}`,
  );
});

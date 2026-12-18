import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, beforeAll, afterAll } from "vitest";
import * as engine from "../../../dist/engine/index.js";

const has = (text, ...parts) => parts.every((part) => text.includes(part));
const transform = (source) =>
  engine.transformTestSourceForCheck(source, "src/example.test.ts");
const blocked = (result) =>
  result.blocked.includes("unsupported Jest module API requires repair") &&
  result.out.includes("jest.requireMock");
const write = (root, file, text) => {
  const target = path.join(root, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
};
const read = (root, file) => fs.readFileSync(path.join(root, file), "utf8");
let unmock;
let scoped;
let guarded;
let unmockRerun;
let scopedRerun;
let root;
let first;
let negative;
let firstAfterSecond;
let negativeAfterSecond;

beforeAll(async () => {
  unmock = transform(
    "describe('path', () => { afterAll(() => { jest.resetModules(); jest.unmock('path'); }); });\njest.unmock('top');\n",
  );
  unmockRerun = transform(unmock.out).out;
  scoped = transform(
    "jest.mock('fs-extra', () => ({ existsSync: jest.fn() }));\n" +
      "jest.mock('esbuild', () => ({ transform: jest.fn() }));\n" +
      "describe('codegen', () => { it('writes', () => {\n" +
      "  const fs = jest.requireMock('fs-extra');\n" +
      "  const esbuild = jest.requireMock('esbuild');\n" +
      "}); });\n",
  );
  scopedRerun = transform(scoped.out).out;
  guarded = transform(
    "jest.mock('fs-extra', () => ({}));\nbeforeEach(() => jest.resetModules());\nit('x', () => { const fs = jest.requireMock('fs-extra'); });\n",
  );

  root = fs.mkdtempSync(path.join(os.tmpdir(), "pb-cli-mock-rules-"));
  for (const [file, text] of Object.entries({
    "package.json":
      '{"scripts":{"test":"jest"},"devDependencies":{"jest":"29","typescript":"5"}}\n',
    "tsconfig.json": "{}\n",
    "impl.ts": 'import fs from "fs-extra";export const x=fs.existsSync\n',
    "named.ts": 'import{transform}from"esbuild";export const run=transform\n',
    "a.test.ts": 'jest.mock("fs-extra",()=>({existsSync:jest.fn()}));\n',
    "b.test.ts": 'jest.mock("esbuild",()=>({transform:jest.fn()}));\n',
  }))
    write(root, file, text);
  const plan = await engine.planMigration(root);
  await engine.applyDeterministic(root, plan);
  first = read(root, "a.test.ts");
  negative = read(root, "b.test.ts");
  await engine.applyDeterministic(root, plan);
  firstAfterSecond = read(root, "a.test.ts");
  negativeAfterSecond = read(root, "b.test.ts");
});

afterAll(() => {
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

test("cli-mock-rules: nested and top-level unmock calls use the right vi forms", () => {
  assert.ok(
    has(unmock.out, "vi.doUnmock('path')", "vi.unmock('top')"),
    `nested unmock rule failed:\n${unmock.out}`,
  );
});

test("cli-mock-rules: nested unmock rewrite is idempotent", () => {
  assert.equal(
    unmockRerun,
    unmock.out,
    "nested unmock rewrite was not idempotent",
  );
});

test("cli-mock-rules: scoped requireMock calls receive mock variables and any casts", () => {
  assert.ok(
    scoped.out.split("__mock_fsextra").length === 3 &&
      scoped.out.split("__mock_esbuild").length === 3 &&
      scoped.out.split(" as any").length === 3,
    `scoped requireMock rule failed:\n${scoped.out}`,
  );
});

test("cli-mock-rules: scoped requireMock rewrite is idempotent", () => {
  assert.equal(
    scopedRerun,
    scoped.out,
    "scoped requireMock rewrite was not idempotent",
  );
});

test("cli-mock-rules: resetModules scoped requireMock is blocked", () => {
  assert.ok(
    blocked(guarded),
    `resetModules scoped requireMock was not blocked:\n${guarded.out}`,
  );
});

test("cli-mock-rules: default-imported npm mocks use default interop only where needed", () => {
  assert.ok(
    first.includes("default: mod") && !negative.includes("default: mod"),
    `default-imported npm mock rule failed:\n${first}\n${negative}`,
  );
});

test("cli-mock-rules: npm mock interop is idempotent", () => {
  assert.ok(
    firstAfterSecond === first && negativeAfterSecond === negative,
    "npm mock interop was not idempotent",
  );
});

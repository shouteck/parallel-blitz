import assert from "node:assert/strict";
import { test, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  applyDeterministic,
  planMigration,
  transformTestSourceForCheck,
} from "../../../dist/engine/index.js";

const source = `jest.mock("./useSetting", () => (key: string) => mockSettings[key]);
const mockSettings = {};
test("x", () => {
  expect(1).toBe(1);
});
`;
const wrappedNeedle = `vi.mock("./useSetting", () => ({
  default: (key: string) => mockSettings[key],
}));`;

function transform(text, options = {}) {
  return transformTestSourceForCheck(text, "example.test.ts", options);
}

let wrapped;
let unwrapped;
let fixtureInput;
let tempRoot;

beforeAll(async () => {
  wrapped = transform(source, {
    defaultExportMockTargets: new Set(["./useSetting"]),
  });
});

test("mock-default-arrow: case 1 tabwrangler shape is wrapped", () => {
  assert.ok(
    wrapped.out.includes(wrappedNeedle),
    `tabwrangler shape was not wrapped:\n${wrapped.out}`,
  );
});

test("mock-default-arrow: case 2 0", () => {
  assert.equal(
    wrapped.blocked.length,
    0,
    `tabwrangler shape blocked: ${JSON.stringify(wrapped.blocked)}`,
  );
});

test("mock-default-arrow: case 3 empty target set stays unchanged the factory", () => {
  unwrapped = transform(source, {
    defaultExportMockTargets: new Set(),
  });

  assert.ok(
    unwrapped.out.includes(
      'vi.mock("./useSetting", () => (key: string) => mockSettings[key]);',
    ),
    `empty target set changed the factory:\n${unwrapped.out}`,
  );
});

test("mock-default-arrow: case 4 case arrow factory was wrapped", () => {
  for (const [label, factory] of [
    ["params", "(input) => (key: string) => mockSettings[key]"],
    ["async", "async () => (key: string) => mockSettings[key]"],
  ]) {
    const text = source.replace(
      "() => (key: string) => mockSettings[key]",
      factory,
    );
    const result = transform(text, {
      defaultExportMockTargets: new Set(["./useSetting"]),
    });
    assert.ok(
      !result.out.includes("default: (key: string)"),
      `${label} arrow factory was wrapped:\n${result.out}`,
    );
  }
});

test("mock-default-arrow: case 5 case existing wrap is applied", () => {
  for (const [label, factory] of [
    ["function expression", "() => function () {}"],
    ["vi.fn", "() => vi.fn()"],
  ]) {
    const result = transform(
      `jest.mock("./target", ${factory});\ntest("x", () => expect(1).toBe(1));\n`,
    );
    assert.ok(
      result.out.includes("default:"),
      `${label} existing wrap was not applied:\n${result.out}`,
    );
  }
});

test("mock-default-arrow: case 6 expectWrapped", async () => {
  fixtureInput = path.resolve(
    "verification/fixtures/f01-globals-and-jest-fn/input",
  );

  tempRoot = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-mock-default-arrow-")),
  );

  for (const [label, targetSource, expectWrapped] of [
    [
      "default export target",
      "export default function useSetting() {}\n",
      true,
    ],
    ["named exports target", "export function useSetting() {}\n", false],
  ]) {
    const repo = path.join(tempRoot, label.replaceAll(" ", "-"));
    fs.cpSync(fixtureInput, repo, { recursive: true });
    fs.writeFileSync(path.join(repo, "src", "useSetting.ts"), targetSource);
    fs.writeFileSync(path.join(repo, "src", "example.test.ts"), source);
    const plan = await planMigration(repo);
    await applyDeterministic(repo, plan);
    const out = fs.readFileSync(
      path.join(repo, "src", "example.test.ts"),
      "utf8",
    );
    assert.equal(
      out.includes("default: (key: string) => mockSettings[key]"),
      expectWrapped,
      `${label}: wrap expectation failed:\n${out}`,
    );
  }
});

afterAll(() => {
  if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
});

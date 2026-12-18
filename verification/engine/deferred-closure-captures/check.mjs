import assert from "node:assert/strict";
import { test, beforeAll } from "vitest";
import { transformTestSourceForCheck } from "../../../dist/engine/index.js";

const transform = (source) =>
  transformTestSourceForCheck(source, "src/__tests__/example.test.ts");
const captureError = "mock factory capture could not be hoisted safely";
const blockedCases = [
  ["eager", 'let value = 1;\njest.mock("./mod", () => ({ value: value }));\n'],
  [
    "IIFE",
    'let value = 1;\njest.mock("./mod", () => ({ value: (() => value)() }));\n',
  ],
];
let deferred;
let blocked;
let helper;
let actualName;
let deferredRerun;
let helperRerun;

beforeAll(() => {
  deferred = transform(`let mockInvoke = jest.fn();
let mockLoggedIn = true;
jest.mock("@tauri-apps/api/core", () => ({
  invoke: (...args) => mockInvoke(...args),
}));
jest.mock("../src/store/userStore", () => ({
  useUserStore: () => ({ get isLoggedIn() { return mockLoggedIn; } }),
  get directLoggedIn() { return mockLoggedIn; },
}));
`);
  blocked = blockedCases.map(([label, source]) => [label, transform(source)]);
  helper =
    transform(`function loadStore() { return jest.requireActual("../src/store/userStore"); }
const loadAccount = () => {
  const account = (jest.requireActual("../src/store/userStore") as typeof import("../src/store/userStore")).useUserStore();
  return account;
};
describe("session", () => {
  it("loads", () => { expect(loadStore()).toBeDefined(); expect(loadAccount()).toBeDefined(); });
});
`);
  actualName =
    /let (__pb_actual_\w+): typeof import\("\.\.\/src\/store\/userStore"\);/.exec(
      helper.out,
    )?.[1];
  deferredRerun = transform(deferred.out).out;
  helperRerun = transform(helper.out).out;
});

test("deferred-closure-captures: deferred arrow and getter captures pass through unhoisted", () => {
  assert.ok(
    deferred.blocked.length === 0 &&
      !deferred.out.includes("vi.hoisted") &&
      deferred.out.includes("invoke: (...args) => mockInvoke(...args)") &&
      deferred.out.includes("get directLoggedIn()"),
    `deferred arrow/getter captures did not pass through unhoisted:\n${deferred.out}\nblocked: ${deferred.blocked.join("; ")}`,
  );
});

test("deferred-closure-captures: eager captures are blocked", () => {
  for (const [label, result] of blocked) {
    assert.ok(
      result.blocked.includes(captureError),
      `${label} capture was not blocked: ${result.blocked.join("; ")}\n${result.out}`,
    );
  }
});

test("deferred-closure-captures: top-level helper requireActual is preloaded", () => {
  assert.ok(
    helper.blocked.length === 0 &&
      actualName !== undefined &&
      helper.out.includes(
        `${actualName} = await vi.importActual<typeof import("../src/store/userStore")>("../src/store/userStore");`,
      ) &&
      helper.out.includes(`return ${actualName};`) &&
      helper.out.includes(
        `(${actualName} as typeof import("../src/store/userStore")).useUserStore()`,
      ) &&
      !helper.out.includes("jest.requireActual"),
    `top-level helper requireActual was not preloaded:\n${helper.out}\nblocked: ${helper.blocked.join("; ")}`,
  );
});

test("deferred-closure-captures: both rewrites are idempotent", () => {
  for (const [label, result, rerun] of [
    ["deferred captures", deferred, deferredRerun],
    ["top-level helper requireActual", helper, helperRerun],
  ]) {
    assert.equal(
      rerun,
      result.out,
      `${label} was not idempotent:\n${result.out}`,
    );
  }
});

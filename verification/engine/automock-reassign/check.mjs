import assert from "node:assert/strict";
import { test, beforeAll } from "vitest";
import { transformTestSourceForCheck } from "../../../dist/engine/index.js";

const sushiSource = `import child_process from 'child_process';
vi.mock('child_process');
let mockedChildProcess: jest.Mocked<typeof child_process>;
beforeEach(() => {
  mockedChildProcess = child_process as jest.Mocked<typeof child_process>;
  mockedChildProcess.execSync = vi.fn();
});
`;
const directSource = `import child_process from 'child_process';
jest.mock('child_process');
child_process.execSync = jest.fn();
`;
const negativeCases = [
  [
    "factory mock",
    `import x from 'x';
jest.mock('x', () => ({ fn: jest.fn() }));
x.fn = jest.fn();
`,
  ],
  [
    "jest.fn argument",
    `import x from 'x';
jest.mock('x');
x.fn = jest.fn(() => 1);
`,
  ],
  [
    "alias assigned something else",
    `import x from 'x';
jest.mock('x');
let m: any;
beforeEach(() => {
  m = x as any;
  m.fn = jest.fn();
});
afterEach(() => {
  m = {};
});
`,
  ],
  [
    "no automock",
    `import x from 'x';
x.fn = jest.fn();
`,
  ],
];
let results;

beforeAll(() => {
  results = {
    sushi: transformTestSourceForCheck(sushiSource, "example.test.ts"),
    direct: transformTestSourceForCheck(directSource, "example.test.ts"),
    negatives: negativeCases.map(([label, source]) => [
      label,
      transformTestSourceForCheck(source, "example.test.ts"),
    ]),
  };
});

test("automock-reassign: every transform is unblocked", () => {
  for (const result of [
    results.sushi,
    results.direct,
    ...results.negatives.map(([, result]) => result),
  ]) {
    assert.equal(
      result.blocked.length,
      0,
      `unexpected blocks: ${result.blocked.join("; ")}`,
    );
  }
});

test("automock-reassign: sushi shape uses mockReset", () => {
  assert.ok(
    results.sushi.out.includes("mockedChildProcess.execSync.mockReset();"),
    `sushi shape was not rewritten:\n${results.sushi.out}`,
  );
});

test("automock-reassign: sushi shape removes the reassignment", () => {
  assert.ok(
    !results.sushi.out.includes("mockedChildProcess.execSync ="),
    `sushi shape kept the reassignment:\n${results.sushi.out}`,
  );
});

test("automock-reassign: direct form uses mockReset", () => {
  assert.ok(
    results.direct.out.includes("child_process.execSync.mockReset();"),
    `direct form was not rewritten:\n${results.direct.out}`,
  );
});

test("automock-reassign: negative cases are not rewritten", () => {
  for (const [label, result] of results.negatives) {
    assert.ok(
      !result.out.includes(".mockReset();"),
      `${label} was rewritten:\n${result.out}`,
    );
  }
});

test("automock-reassign: negative cases keep their reassignments", () => {
  for (const [label, result] of results.negatives) {
    assert.match(
      result.out,
      /\.fn = (?:jest|vi)\.fn\(/,
      `${label} did not keep its reassignment:\n${result.out}`,
    );
  }
});

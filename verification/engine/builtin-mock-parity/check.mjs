import fs from "node:fs";
import assert from "node:assert/strict";
import { test } from "vitest";
import os from "node:os";
import path from "node:path";
import {
  applyDeterministic,
  planMigration,
} from "../../../dist/engine/index.js";

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const hasMock = (output, specifier) =>
  new RegExp(`^vi\\.mock\\(['"]${escapeRegExp(specifier)}['"]`, "m").test(
    output,
  );
const countOccurrences = (output, needle) => output.split(needle).length - 1;

function writeJson(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function createRepo(repo, files) {
  fs.mkdirSync(repo, { recursive: true });
  writeJson(path.join(repo, "package.json"), {
    name: "builtin-mock-parity-case",
    private: true,
    version: "0.0.0",
    type: "module",
    scripts: {
      test: "jest",
    },
    devDependencies: {
      "@types/jest": "29.5.14",
      jest: "29.7.0",
      "ts-jest": "29.1.2",
      typescript: "5.5.4",
    },
  });
  fs.writeFileSync(
    path.join(repo, "jest.config.js"),
    'export default { testEnvironment: "node" };\n',
  );
  writeJson(path.join(repo, "tsconfig.json"), {
    compilerOptions: { types: ["node", "jest"] },
  });
  for (const [relative, contents] of Object.entries(files)) {
    const target = path.join(repo, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, contents);
  }
}

async function migrate(repo) {
  const plan = await planMigration(repo);
  await applyDeterministic(repo, plan);
  return plan;
}

function readRepoFile(repo, relative) {
  return fs.readFileSync(path.join(repo, relative), "utf8");
}

async function assertIdempotent(repo, plan, relative, first, label) {
  await applyDeterministic(repo, plan);
  const second = readRepoFile(repo, relative);
  test("builtin-mock-parity: case 1 produces the expected migration behavior", () => {
    assert.ok(
      second === first,
      `${label}: second applyDeterministic run changed the test:\nfirst:\n${first}\nsecond:\n${second}`,
    );
  });
}

try {
  const tempRoot = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-builtin-mock-parity-")),
  );
  const case1 = path.join(tempRoot, "default-interop");
  const executeSource = `import buffer from 'buffer';

export function maximum() {
  return buffer.constants.MAX_STRING_LENGTH;
}
`;
  createRepo(case1, {
    "src/execute.ts": executeSource,
    "__tests__/execute.test.ts": `jest.mock('buffer', () => ({ constants: { MAX_STRING_LENGTH: 10 } }));

test('maximum', () => {
  expect(1).toBe(1);
});
`,
  });
  const case1Plan = await migrate(case1);
  const case1First = readRepoFile(case1, "__tests__/execute.test.ts");
  test("builtin-mock-parity: case 2 produces the expected migration behavior", () => {
    assert.ok(
      hasMock(case1First, "buffer"),
      `default interop: vi.mock('buffer') is missing:\n${case1First}`,
    );
  });
  test("builtin-mock-parity: case 3 produces the expected migration behavior", () => {
    assert.ok(
      case1First.includes("...mod,") && case1First.includes("default: mod"),
      `default interop: factory object is not exposed as default:\n${case1First}`,
    );
  });
  test("builtin-mock-parity: case 4 produces the expected migration behavior", () => {
    assert.ok(
      !hasMock(case1First, "node:buffer"),
      `default interop: unexpected node:buffer companion mock:\n${case1First}`,
    );
  });
  test("builtin-mock-parity: case 5 produces the expected migration behavior", () => {
    assert.ok(
      readRepoFile(case1, "src/execute.ts") === executeSource,
      `default interop: src/execute.ts changed:\n${readRepoFile(case1, "src/execute.ts")}`,
    );
  });
  await assertIdempotent(
    case1,
    case1Plan,
    "__tests__/execute.test.ts",
    case1First,
    "default interop",
  );

  const case2 = path.join(tempRoot, "node-protocol-source");
  createRepo(case2, {
    "src/reader.ts": `import fs from 'node:fs';

export function read() {
  return fs.readFileSync('input.txt', 'utf8');
}
`,
    "__tests__/reader.test.ts": `jest.mock('fs', () => ({ readFileSync: jest.fn(() => 'ok') }));

test('reads', () => {
  expect(1).toBe(1);
});
`,
  });
  const case2Plan = await migrate(case2);
  const case2First = readRepoFile(case2, "__tests__/reader.test.ts");
  test("builtin-mock-parity: case 6 produces the expected migration behavior", () => {
    assert.ok(
      hasMock(case2First, "node:fs"),
      `node protocol source: vi.mock('node:fs') is missing:\n${case2First}`,
    );
  });
  test("builtin-mock-parity: case 7 produces the expected migration behavior", () => {
    assert.ok(
      !hasMock(case2First, "fs"),
      `node protocol source: bare fs mock was not rewritten:\n${case2First}`,
    );
  });
  test("builtin-mock-parity: case 8 produces the expected migration behavior", () => {
    assert.ok(
      case2First.includes("...mod,") && case2First.includes("default: mod"),
      `node protocol source: factory object is not exposed as default:\n${case2First}`,
    );
  });
  await assertIdempotent(
    case2,
    case2Plan,
    "__tests__/reader.test.ts",
    case2First,
    "node protocol source",
  );

  const case3 = path.join(tempRoot, "both-specifiers");
  createRepo(case3, {
    "src/execute.ts": `import buffer from 'buffer';

export function maximum() {
  return buffer.constants.MAX_STRING_LENGTH;
}
`,
    "src/node-execute.ts": `import nodeBuffer from 'node:buffer';

export function nodeMaximum() {
  return nodeBuffer.constants.MAX_STRING_LENGTH;
}
`,
    "__tests__/execute.test.ts": `jest.mock('buffer', () => ({ constants: { MAX_STRING_LENGTH: 10 } }));

test('maximum', () => {
  expect(1).toBe(1);
});
`,
  });
  const case3Plan = await migrate(case3);
  const case3First = readRepoFile(case3, "__tests__/execute.test.ts");
  const bufferIndex = case3First.indexOf("vi.mock('buffer'");
  const nodeBufferIndex = case3First.indexOf("vi.mock('node:buffer'");
  test("builtin-mock-parity: case 9 produces the expected migration behavior", () => {
    assert.ok(
      bufferIndex !== -1,
      `both specifiers: vi.mock('buffer') is missing:\n${case3First}`,
    );
  });
  test("builtin-mock-parity: case 10 produces the expected migration behavior", () => {
    assert.ok(
      nodeBufferIndex !== -1,
      `both specifiers: companion vi.mock('node:buffer') is missing:\n${case3First}`,
    );
  });
  test("builtin-mock-parity: case 11 produces the expected migration behavior", () => {
    assert.ok(
      bufferIndex !== -1 && nodeBufferIndex > bufferIndex,
      `both specifiers: companion mock does not follow the original mock:\n${case3First}`,
    );
  });
  test("builtin-mock-parity: case 12 produces the expected migration behavior", () => {
    assert.ok(
      countOccurrences(case3First, "default: mod") === 2,
      `both specifiers: both factories should expose default:\n${case3First}`,
    );
  });
  await assertIdempotent(
    case3,
    case3Plan,
    "__tests__/execute.test.ts",
    case3First,
    "both specifiers",
  );

  const case4 = path.join(tempRoot, "named-only");
  createRepo(case4, {
    "src/util.ts": `import { constants } from 'buffer';

export function maximum() {
  return constants.MAX_STRING_LENGTH;
}
`,
    "__tests__/util.test.ts": `jest.mock('buffer', () => ({ constants: { MAX_STRING_LENGTH: 10 } }));

test('maximum', () => {
  expect(1).toBe(1);
});
`,
  });
  const case4Plan = await migrate(case4);
  const case4First = readRepoFile(case4, "__tests__/util.test.ts");
  test("builtin-mock-parity: case 13 produces the expected migration behavior", () => {
    assert.ok(
      hasMock(case4First, "buffer"),
      `named only: vi.mock('buffer') is missing:\n${case4First}`,
    );
  });
  test("builtin-mock-parity: case 14 produces the expected migration behavior", () => {
    assert.ok(
      !case4First.includes("default:"),
      `named only: factory unexpectedly exposes default:\n${case4First}`,
    );
  });
  test("builtin-mock-parity: case 15 produces the expected migration behavior", () => {
    assert.ok(
      !hasMock(case4First, "node:buffer"),
      `named only: unexpected node:buffer mock:\n${case4First}`,
    );
  });
  await assertIdempotent(
    case4,
    case4Plan,
    "__tests__/util.test.ts",
    case4First,
    "named only",
  );
} catch (error) {
  console.error(
    error instanceof Error ? (error.stack ?? error.message) : String(error),
  );
  process.exitCode = 1;
}

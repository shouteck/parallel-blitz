import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, beforeAll, afterAll } from "vitest";
import {
  applyDeterministic,
  planMigration,
} from "../../../dist/engine/index.js";
import { rewriteBuiltinRequireSpies } from "../../../dist/engine/internal/writable-imports.js";

const countMatches = (output, pattern) => output.match(pattern)?.length ?? 0;

function writeJson(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function createRepo(repo, files) {
  fs.mkdirSync(repo, { recursive: true });
  writeJson(path.join(repo, "package.json"), {
    name: "builtin-require-spy-case",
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
    path.join(repo, ".eslintrc"),
    '{"rules":{"sort-imports":"error"}}\n',
  );
  fs.writeFileSync(
    path.join(repo, "jest.config.js"),
    'export default { testEnvironment: "node" };\n',
  );
  writeJson(path.join(repo, "tsconfig.json"), {
    compilerOptions: {
      types: ["node", "jest"],
      baseUrl: ".",
      paths: { "@/*": ["src/*"] },
    },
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

let tempRoot;
let positiveFirst;
let positiveSecond;
let canonicalOutput;
let noNamespaceInput;
let noNamespaceOutput;
let localRequireInput;
let localRequireOutput;
let existingMockOutput;

beforeAll(async () => {
  tempRoot = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-builtin-require-spy-")),
  );
  const positive = path.join(tempRoot, "config-file");
  createRepo(positive, {
    "src/cli/config_file.ts": `export function readConfigFile() {
  return {};
}
`,
    "test/helpers/filesystem.ts": `export function withTempDirectory() {
  return "";
}
`,
    "test/cli/config_file.test.ts": `import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { describe, expect, test } from "@jest/globals";
import { readConfigFile } from "@/cli/config_file";
import { withTempDirectory } from "../helpers/filesystem";

function configureHome(directory: string): string {
    jest.spyOn(require("os") as typeof os, "homedir").mockReturnValue(directory);
    jest.spyOn(require("fs") as typeof fs, "readFileSync").mockImplementationOnce(() => "x");
    return directory;
}

describe("config", () => {
  test("example", () => {
    expect(configureHome("/tmp")).toBe("/tmp");
  });
});
`,
  });
  const positivePlan = await migrate(positive);
  positiveFirst = readRepoFile(positive, "test/cli/config_file.test.ts");
  await applyDeterministic(positive, positivePlan);
  positiveSecond = readRepoFile(positive, "test/cli/config_file.test.ts");

  const canonicalInput = `import * as fs from "node:fs";
import { vi } from "vitest";

vi.spyOn(require("fs") as typeof fs, "readFileSync");
`;
  canonicalOutput = rewriteBuiltinRequireSpies(
    canonicalInput,
    "test/read.test.ts",
  );
  noNamespaceInput = `import { vi } from "vitest";

vi.spyOn(require("fs") as any, "readFileSync");
`;
  noNamespaceOutput = rewriteBuiltinRequireSpies(
    noNamespaceInput,
    "test/no-namespace.test.ts",
  );
  localRequireInput = `import * as fs from "fs";
import { vi } from "vitest";

vi.spyOn(require("./local") as any, "readFileSync");
`;
  localRequireOutput = rewriteBuiltinRequireSpies(
    localRequireInput,
    "test/local.test.ts",
  );
  const existingMock = `import * as fs from "fs";
import { vi } from "vitest";

vi.mock("fs");

vi.spyOn(require("fs") as typeof fs, "readFileSync");
`;
  existingMockOutput = rewriteBuiltinRequireSpies(
    existingMock,
    "test/existing.test.ts",
  );
});

afterAll(() => {
  if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
});

const positiveExpected = `import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { describe, expect, test, vi } from "vitest";
import { readConfigFile } from "@/cli/config_file";
import { withTempDirectory } from "../helpers/filesystem";

vi.mock("fs", async (importOriginal) => ({ ...(await importOriginal<object>()) }));
vi.mock("os", async (importOriginal) => ({ ...(await importOriginal<object>()) }));

function configureHome(directory: string): string {
    vi.spyOn(os, "homedir").mockReturnValue(directory);
    vi.spyOn(fs, "readFileSync").mockImplementationOnce(() => "x");
    return directory;
}

describe("config", () => {
  test("example", () => {
    expect(configureHome("/tmp")).toBe("/tmp");
  });
});
`;

test("builtin-require-spy: config file migration rewrites builtin require spies", () => {
  assert.equal(
    positiveFirst,
    positiveExpected,
    `config_file migration mismatch:
actual:
${positiveFirst}
expected:
${positiveExpected}`,
  );
});

test("builtin-require-spy: config file migration is idempotent", () => {
  assert.equal(
    positiveSecond,
    positiveFirst,
    "config_file migration is not idempotent",
  );
});

test("builtin-require-spy: node builtin specifiers canonicalize in inserted mocks", () => {
  const canonicalExpected = `import * as fs from "node:fs";
import { vi } from "vitest";

vi.mock("node:fs", async (importOriginal) => ({ ...(await importOriginal<object>()) }));

vi.spyOn(fs, "readFileSync");
`;
  assert.equal(
    canonicalOutput,
    canonicalExpected,
    `node:fs canonical rewrite mismatch:
actual:
${canonicalOutput}
expected:
${canonicalExpected}`,
  );
});

test("builtin-require-spy: require spy without a namespace import is unchanged", () => {
  assert.equal(
    noNamespaceOutput,
    noNamespaceInput,
    "no namespace import: output changed",
  );
});

test("builtin-require-spy: local require spy is unchanged", () => {
  assert.equal(
    localRequireOutput,
    localRequireInput,
    "local require: output changed",
  );
});

test("builtin-require-spy: an existing mock still rewrites the spy", () => {
  assert.ok(
    existingMockOutput.includes('vi.spyOn(fs, "readFileSync")'),
    `existing mock: spy was not rewritten:
${existingMockOutput}`,
  );
});

test("builtin-require-spy: an existing mock is not duplicated", () => {
  assert.equal(
    countMatches(existingMockOutput, /^vi\.mock\("fs"/gm),
    1,
    `existing mock: expected one fs mock line:
${existingMockOutput}`,
  );
});

import assert from "node:assert/strict";
import { test, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  classifyResolutionPaths,
  extractModuleSpecifiers,
} from "../../../dist/verifier/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const parallelBlitzRoot = path.resolve(here, "..", "..", "..");
const cli = path.join(parallelBlitzRoot, "scripts", "migration-gate0.mjs");
const base = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "pb-gate0-resolution-")),
);
function write(file, contents) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
}

function checkExtraction() {
  const source = `import type { TypeOnly } from "./type-only";
import { value } from "./value";
export { exported } from "./exported";
export type { TypeExport } from "./type-export";
const required = require("./required");
const dynamicValue = import("./dynamic");
jest.mock("./jest-mock");
vi.mock("./vi-mock");
jest.doMock("./jest-do-mock");
vi.doMock("./vi-do-mock");
jest.requireActual("./jest-actual");
vi.importActual("./vi-actual");
jest.requireMock("./jest-require-mock");
vi.importMock("./vi-import-mock");
`;
  const rows = extractModuleSpecifiers("/repo/test/example.test.ts", source);
  const triples = rows.map((row) => `${row.kind}:${row.specifier}`);
  const expected = [
    "import:./value",
    "import:./exported",
    "require:./required",
    "import:./dynamic",
    "mock:./jest-mock",
    "mock:./vi-mock",
    "mock:./jest-do-mock",
    "mock:./vi-do-mock",
    "mock:./jest-actual",
    "mock:./vi-actual",
    "mock:./jest-require-mock",
    "mock:./vi-import-mock",
  ];
  test("gate0-resolution: extracts the expected module specifiers", () => {
    assert.ok(
      JSON.stringify(triples) === JSON.stringify(expected),
      `specifier extraction mismatch:\nactual=${JSON.stringify(triples)}\nexpected=${JSON.stringify(expected)}`,
    );
  });
  test("gate0-resolution: skips type-only import and export specifiers", () => {
    assert.ok(
      !triples.includes("import:./type-only") &&
        !triples.includes("import:./type-export"),
      "type-only import/export specifiers were not skipped",
    );
  });
}

function checkClassifier() {
  const root = path.join(base, "classifier");
  write(path.join(root, "src/index.ts"), "export const value = 1;\n");
  write(path.join(root, "dist/index.js"), "exports.value = 1;\n");
  write(path.join(root, "a.ts"), "export const a = 1;\n");
  write(path.join(root, "b.ts"), "export const b = 1;\n");
  write(
    path.join(root, "node_modules/dual/package.json"),
    `${JSON.stringify({ name: "dual", version: "1.0.0" })}\n`,
  );
  write(path.join(root, "node_modules/dual/dist/cjs/index.cjs"), "");
  write(path.join(root, "node_modules/dual/dist/esm/index.mjs"), "");
  write(
    path.join(root, "node_modules/pkg/package.json"),
    `${JSON.stringify({ name: "pkg", version: "1.0.0" })}\n`,
  );
  write(path.join(root, "node_modules/pkg/index.js"), "");
  write(
    path.join(root, "packages/a/node_modules/pkg/package.json"),
    `${JSON.stringify({ name: "pkg", version: "2.0.0" })}\n`,
  );
  write(path.join(root, "packages/a/node_modules/pkg/index.js"), "");

  const source = path.join(root, "src/index.ts");
  const dist = path.join(root, "dist/index.js");
  const cases = [
    [
      "exact match",
      { kind: "import", jestPath: source, vitestPath: source },
      null,
    ],
    [
      "unresolved in vitest",
      { kind: "import", jestPath: source, vitestPath: null },
      "unresolved-in-vitest",
    ],
    [
      "unresolved in jest",
      { kind: "import", jestPath: null, vitestPath: source },
      "unresolved-in-jest",
    ],
    [
      "source vs dist",
      { kind: "import", jestPath: source, vitestPath: dist },
      "source-vs-dist",
    ],
    [
      "cjs vs esm",
      {
        kind: "import",
        jestPath: path.join(root, "node_modules/dual/dist/cjs/index.cjs"),
        vitestPath: path.join(root, "node_modules/dual/dist/esm/index.mjs"),
      },
      "cjs-vs-esm-format",
    ],
    [
      "version mismatch",
      {
        kind: "import",
        jestPath: path.join(root, "node_modules/pkg/index.js"),
        vitestPath: path.join(root, "packages/a/node_modules/pkg/index.js"),
      },
      "version-mismatch",
    ],
    [
      "mock target mismatch precedence",
      { kind: "mock", jestPath: source, vitestPath: dist },
      "mock-target-mismatch",
    ],
    [
      "path mismatch",
      {
        kind: "import",
        jestPath: path.join(root, "a.ts"),
        vitestPath: path.join(root, "b.ts"),
      },
      "path-mismatch",
    ],
    [
      "both unresolved",
      { kind: "import", jestPath: null, vitestPath: null },
      null,
    ],
  ];
  for (const [label, input, expected] of cases) {
    const actual = classifyResolutionPaths(input);
    test("gate0-resolution: classifier returns the expected resolution category", () => {
      assert.ok(
        actual === expected,
        `${label}: expected ${expected}, got ${actual}`,
      );
    });
  }
}

function resolverRuntimeSources(mode) {
  const jestResolve = `'use strict';
const fs = require('node:fs');
const path = require('node:path');
function fileCandidate(base) {
  const candidates = [base, base + '.ts', base + '.js', path.join(base, 'index.ts'), path.join(base, 'index.js')];
  return candidates.find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
}
class Resolver {
  constructor() {}
  resolveModule(from, specifier) {
    let resolved;
    if (specifier.startsWith('./') || specifier.startsWith('../')) {
      resolved = fileCandidate(path.resolve(path.dirname(from), specifier));
    }
    if (resolved) return resolved;
    const error = new Error('Cannot find module ' + specifier + ' from ' + from);
    error.code = 'MODULE_NOT_FOUND';
    throw error;
  }
}
exports.default = Resolver;
`;
  const vite = `import fs from 'node:fs';
import path from 'node:path';
function fileCandidate(base) {
  const candidates = [base, base + '.ts', base + '.js', path.join(base, 'index.ts'), path.join(base, 'index.js')];
  return candidates.find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile()) ?? null;
}
export async function createServer() {
  return {
    pluginContainer: {
      resolveId: async (specifier, importer) => {
        if (!specifier.startsWith('./') && !specifier.startsWith('../')) return null;
        const resolved = fileCandidate(path.resolve(path.dirname(importer), specifier));
        if (${JSON.stringify(mode)} === 'divergent' && resolved !== null && resolved.includes('/src/') && resolved.endsWith('.ts')) {
          const dist = resolved.replace('/src/', '/dist/').replace(/\\.ts$/, '.js');
          if (fs.existsSync(dist)) return dist;
        }
        return resolved;
      },
    },
    close: async () => {},
  };
}
`;
  const jestConfig = `'use strict';
exports.readConfig = async (_argv, packageRootOrConfig) => ({
  configPath: null,
  globalConfig: {},
  hasDeprecationWarnings: false,
  projectConfig: {
    rootDir: packageRootOrConfig,
    moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json'],
    moduleDirectories: ['node_modules'],
    moduleNameMapper: [],
    haste: {},
  },
});
`;
  return { jestResolve, vite, jestConfig };
}

function writeFixture(name, mode) {
  const repo = path.join(base, name);
  write(
    path.join(repo, "package.json"),
    `${JSON.stringify({ name, private: true, version: "0.0.0", type: "module" }, null, 2)}\n`,
  );
  write(path.join(repo, "jest.config.cjs"), "module.exports = {};\n");
  write(path.join(repo, "vitest.config.mjs"), "export default {};\n");
  write(path.join(repo, "src/index.ts"), "export const value = 1;\n");
  write(path.join(repo, "dist/index.js"), "export const value = 1;\n");
  write(
    path.join(repo, "src/__fixtures__/fixture-input.ts"),
    `import "./missing-fixture-input";
jest.mock("../fixture-mock");
`,
  );
  write(
    path.join(repo, "test/index.test.ts"),
    `import { value } from "../src/index";
const required = require("../src/index");
vi.mock("../src/index");
void value;
void required;
`,
  );
  const sources = resolverRuntimeSources(mode);
  write(
    path.join(repo, "node_modules/jest-resolve/package.json"),
    `${JSON.stringify({ name: "jest-resolve", version: "0.0.0", main: "index.js" })}\n`,
  );
  write(
    path.join(repo, "node_modules/jest-resolve/index.js"),
    sources.jestResolve,
  );
  write(
    path.join(repo, "node_modules/jest-config/package.json"),
    `${JSON.stringify({ name: "jest-config", version: "0.0.0", main: "index.js" })}\n`,
  );
  write(
    path.join(repo, "node_modules/jest-config/index.js"),
    sources.jestConfig,
  );
  write(
    path.join(repo, "node_modules/vite/package.json"),
    `${JSON.stringify({ name: "vite", version: "0.0.0", type: "module", main: "index.js" })}\n`,
  );
  write(path.join(repo, "node_modules/vite/index.js"), sources.vite);
  return repo;
}

function runCli(repo, extraArgs = []) {
  return spawnSync(process.execPath, [cli, "--repo", repo, ...extraArgs], {
    cwd: parallelBlitzRoot,
    encoding: "utf8",
  });
}

function dualExportResolverSources(repo, inconsistent, cjsFile, esmFile) {
  const repoJson = JSON.stringify(repo);
  const cjsTarget = JSON.stringify(`node_modules/dual/${cjsFile}`);
  const esmTarget = JSON.stringify(`node_modules/dual/${esmFile}`);
  const jestResolve = `'use strict';
const path = require('node:path');
const repo = ${repoJson};
class Resolver {
  constructor() {}
  resolveModule(from, specifier) {
    if (specifier === 'dual') return path.join(repo, ${cjsTarget});
    const error = new Error('Cannot find module ' + specifier + ' from ' + from);
    error.code = 'MODULE_NOT_FOUND';
    throw error;
  }
}
exports.default = Resolver;
`;
  const vite = `import path from 'node:path';
const repo = ${repoJson};
export async function createServer() {
  return {
    pluginContainer: {
      resolveId: async (specifier, importer) => {
        if (specifier !== 'dual') return null;
        if (${JSON.stringify(inconsistent)} && importer.endsWith('index.test.ts')) {
          return path.join(repo, 'node_modules/dual/dist/mock.js');
        }
        return path.join(repo, ${esmTarget});
      },
    },
    close: async () => {},
  };
}
`;
  const jestConfig = `'use strict';
exports.readConfig = async (_argv, packageRootOrConfig) => ({
  configPath: null,
  globalConfig: {},
  hasDeprecationWarnings: false,
  projectConfig: {
    rootDir: packageRootOrConfig,
    moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json'],
    moduleDirectories: ['node_modules'],
    moduleNameMapper: [],
    haste: {},
  },
});
`;
  return { jestResolve, vite, jestConfig };
}

function writeResolverPackage(repo, name, source, type) {
  write(
    path.join(repo, `node_modules/${name}/package.json`),
    `${JSON.stringify({ name, version: "0.0.0", ...(type === "module" ? { type: "module" } : {}), main: "index.js" })}\n`,
  );
  write(path.join(repo, `node_modules/${name}/index.js`), source);
}

function writeDualExportFixture(name, inconsistent, entry) {
  const cjsFile = entry?.cjs ?? "dist/index.cjs";
  const esmFile = entry?.esm ?? "dist/index.js";
  const dualPackage =
    entry === undefined
      ? {
          name: "dual",
          version: "1.0.0",
          type: "module",
          main: "./dist/index.cjs",
          module: "./dist/index.js",
          exports: {
            ".": {
              import: "./dist/index.js",
              require: "./dist/index.cjs",
            },
          },
        }
      : {
          name: "dual",
          version: "1.0.0",
          main: cjsFile,
          module: esmFile,
        };
  const repo = path.join(base, name);
  write(
    path.join(repo, "package.json"),
    `${JSON.stringify({ name, private: true, version: "0.0.0", type: "module" }, null, 2)}\n`,
  );
  write(path.join(repo, "jest.config.cjs"), "module.exports = {};\n");
  write(path.join(repo, "vitest.config.mjs"), "export default {};\n");
  write(
    path.join(repo, "src/use-dual.ts"),
    `import { dualValue } from "dual";
export const value = dualValue;
`,
  );
  write(
    path.join(repo, "test/index.test.ts"),
    `jest.mock("dual");
`,
  );
  write(
    path.join(repo, "node_modules/dual/package.json"),
    `${JSON.stringify(dualPackage, null, 2)}\n`,
  );
  write(
    path.join(repo, `node_modules/dual/${cjsFile}`),
    "module.exports = { dualValue: 1 };\n",
  );
  write(
    path.join(repo, `node_modules/dual/${esmFile}`),
    "export const dualValue = 1;\n",
  );
  write(
    path.join(repo, "node_modules/dual/dist/mock.js"),
    "export const dualValue = 2;\n",
  );
  const sources = dualExportResolverSources(
    repo,
    inconsistent,
    cjsFile,
    esmFile,
  );
  writeResolverPackage(repo, "jest-resolve", sources.jestResolve, "commonjs");
  writeResolverPackage(repo, "jest-config", sources.jestConfig, "commonjs");
  writeResolverPackage(repo, "vite", sources.vite, "module");
  return repo;
}

function checkThirdPartyDualExportMocks() {
  const consistent = writeDualExportFixture("gate0-dual-consistent", false);
  const passing = runCli(consistent);
  test("gate0-resolution: consistent dual-export mock shift exits 0", () => {
    assert.ok(
      passing.status === 0,
      `consistent dual-export mock shift expected exit 0, got ${String(passing.status)}\nstdout:\n${passing.stdout}\nstderr:\n${passing.stderr}`,
    );
  });
  test("gate0-resolution: consistent dual-export mock shift reports both matched specifiers", () => {
    assert.ok(
      passing.stdout.includes("Total specifiers scanned: 2") &&
        passing.stdout.includes("Matched: 2") &&
        passing.stdout.includes(
          "Info (third-party CJS->ESM shift) [dual from test/index.test.ts]: node_modules/dual/dist/index.cjs -> node_modules/dual/dist/index.js",
        ) &&
        passing.stdout.includes("gate0-resolution-parity: PASS"),
      `consistent dual-export mock shift output mismatch:\n${passing.stdout}`,
    );
  });
  const strict = runCli(consistent, ["--strict-format"]);
  const strictOutput = `${strict.stdout}${strict.stderr}`;
  test("gate0-resolution: strict-format dual-export mock shift hard-fails on the mock target mismatch", () => {
    assert.ok(
      strict.status === 1 &&
        strictOutput.includes(
          "Mock Target Mismatch: node_modules/dual/dist/index.cjs vs node_modules/dual/dist/index.js",
        ),
      `strict-format dual-export mock shift expected a hard failure:\n${strictOutput}`,
    );
  });
  const inconsistent = writeDualExportFixture("gate0-dual-inconsistent", true);
  const failing = runCli(inconsistent);
  const output = `${failing.stdout}${failing.stderr}`;
  test("gate0-resolution: inconsistent dual-export mock exits 1", () => {
    assert.ok(
      failing.status === 1,
      `inconsistent dual-export mock expected exit 1, got ${String(failing.status)}\nstdout:\n${failing.stdout}\nstderr:\n${failing.stderr}`,
    );
  });
  test("gate0-resolution: inconsistent dual-export mock hard-fails as a mock target mismatch", () => {
    assert.ok(
      output.includes(
        "Mock Target Mismatch: node_modules/dual/dist/index.cjs vs node_modules/dual/dist/mock.js",
      ) && !output.includes("gate0-resolution-parity: PASS"),
      `inconsistent dual-export mock did not hard-fail as mock-target-mismatch:\n${output}`,
    );
  });
}

function checkBareMainModuleFormatShift() {
  const repo = writeDualExportFixture("gate0-bare-main-module", false, {
    cjs: "lib/x.cjs.js",
    esm: "lib/x.es.js",
  });
  const passing = runCli(repo);
  test("gate0-resolution: bare main/module format shift exits 0", () => {
    assert.ok(
      passing.status === 0,
      `bare main/module format shift expected exit 0, got ${String(passing.status)}\nstdout:\n${passing.stdout}\nstderr:\n${passing.stderr}`,
    );
  });
  test("gate0-resolution: bare main/module format shift reports the shifted specifier", () => {
    assert.ok(
      passing.stdout.includes("Matched: 2") &&
        passing.stdout.includes("Info (third-party CJS->ESM shift)") &&
        passing.stdout.includes(
          "node_modules/dual/lib/x.cjs.js -> node_modules/dual/lib/x.es.js",
        ) &&
        passing.stdout.includes("gate0-resolution-parity: PASS"),
      `bare main/module format shift output mismatch:\n${passing.stdout}`,
    );
  });
}

function checkEndToEnd() {
  const matching = writeFixture("gate0-matching", "matching");
  const passing = runCli(matching);
  test("gate0-resolution: matching fixture exits 0", () => {
    assert.ok(
      passing.status === 0,
      `matching fixture expected exit 0, got ${String(passing.status)}\nstdout:\n${passing.stdout}\nstderr:\n${passing.stderr}`,
    );
  });
  test("gate0-resolution: matching fixture reports all specifiers matched", () => {
    assert.ok(
      passing.stdout.includes("Total specifiers scanned: 3") &&
        passing.stdout.includes("Matched: 3") &&
        passing.stdout.includes("gate0-resolution-parity: PASS"),
      `matching fixture output mismatch:\n${passing.stdout}`,
    );
  });
  const divergent = writeFixture("gate0-divergent", "divergent");
  const failing = runCli(divergent);
  const output = `${failing.stdout}${failing.stderr}`;
  test("gate0-resolution: divergent fixture exits 1", () => {
    assert.ok(
      failing.status === 1,
      `divergent fixture expected exit 1, got ${String(failing.status)}\nstdout:\n${failing.stdout}\nstderr:\n${failing.stderr}`,
    );
  });
  test("gate0-resolution: divergent fixture reports the exact mock mismatch line", () => {
    assert.ok(
      output.includes("Mock Target Mismatch: src/index.ts vs dist/index.js"),
      `divergent fixture is missing the exact mock mismatch line:\n${output}`,
    );
  });
  test("gate0-resolution: divergent fixture reports the exact source-vs-dist line", () => {
    assert.ok(
      output.includes(
        "Source-vs-Dist Drift [../src/index from test/index.test.ts]: src/index.ts vs dist/index.js",
      ),
      `divergent fixture is missing the exact source-vs-dist line:\n${output}`,
    );
  });
}

function checkWorkerPoolConstraint() {
  const runInBandOnly = writeFixture(
    "gate0-worker-pool-run-in-band",
    "matching",
  );
  write(
    path.join(runInBandOnly, ".github/workflows/ci.yml"),
    "jobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npx jest --ci --runInBand\n",
  );
  const serialHint = runCli(runInBandOnly);
  test("gate0-resolution: runInBand alone leaves the worker pool unconstrained", () => {
    assert.ok(
      serialHint.status === 0,
      `runInBand alone should not constrain the worker pool (exit ${String(serialHint.status)}):\n${serialHint.stdout}${serialHint.stderr}`,
    );
  });
  const repo = writeFixture("gate0-worker-pool", "matching");
  write(
    path.join(repo, ".github/workflows/ci.yml"),
    "jobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npx jest --ci --runInBand --maxWorkers=2\n",
  );
  const unconstrained = runCli(repo);
  const output = `${unconstrained.stdout}${unconstrained.stderr}`;
  test("gate0-resolution: a dropped CI worker limit fails Gate 0", () => {
    assert.ok(
      unconstrained.status === 1 &&
        output.includes(
          "WorkerPoolConstraint Violation [vitest.config.mjs]: Jest runs with at most 2 worker(s) (.github/workflows/ci.yml:5) but the Vitest config sets no maxWorkers",
        ),
      `dropped CI worker limit should fail Gate 0 (exit ${String(unconstrained.status)}):\n${output}`,
    );
  });
  write(
    path.join(repo, "vitest.config.mjs"),
    "export default { test: { maxWorkers: 2 } };\n",
  );
  const constrained = runCli(repo);
  test("gate0-resolution: a matching worker limit passes Gate 0", () => {
    assert.ok(
      constrained.status === 0,
      `matching worker limit should pass Gate 0 (exit ${String(constrained.status)}):\n${constrained.stdout}${constrained.stderr}`,
    );
  });
  // On Vitest 1 and 2, maxWorkers without a matching minWorkers refuses to
  // start on machines with more CPUs.
  write(
    path.join(repo, "package.json"),
    `${JSON.stringify({ name: "gate0-worker-pool", private: true, version: "0.0.0", type: "module", devDependencies: { vitest: "^1.6.1" } }, null, 2)}\n`,
  );
  const noMin = runCli(repo);
  const noMinOutput = `${noMin.stdout}${noMin.stderr}`;
  test("gate0-resolution: Vitest 1 maxWorkers without minWorkers fails Gate 0", () => {
    assert.ok(
      noMin.status === 1 &&
        noMinOutput.includes(
          "WorkerPoolConstraint Violation [vitest.config.mjs]: Vitest 1 needs minWorkers <= maxWorkers (2)",
        ),
      `Vitest 1 maxWorkers without minWorkers should fail Gate 0 (exit ${String(noMin.status)}):\n${noMinOutput}`,
    );
  });
  write(
    path.join(repo, "vitest.config.mjs"),
    "export default { test: { minWorkers: 2, maxWorkers: 2 } };\n",
  );
  const withMin = runCli(repo);
  test("gate0-resolution: Vitest 1 with matching minWorkers passes Gate 0", () => {
    assert.ok(
      withMin.status === 0,
      `Vitest 1 with minWorkers should pass Gate 0 (exit ${String(withMin.status)}):\n${withMin.stdout}${withMin.stderr}`,
    );
  });
}

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

try {
  checkExtraction();
  checkClassifier();
  checkEndToEnd();
  checkWorkerPoolConstraint();
  checkThirdPartyDualExportMocks();
  checkBareMainModuleFormatShift();
} catch (error) {
  fail(error instanceof Error ? (error.stack ?? error.message) : String(error));
}

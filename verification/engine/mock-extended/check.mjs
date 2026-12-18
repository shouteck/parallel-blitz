import assert from "node:assert/strict";
import { test, beforeAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  applyDeterministic,
  planMigration,
  transformTestSourceForCheck,
} from "../../../dist/engine/index.js";

let renamed;
let unsupported;
let undeclared;
let fixtureInput;
let migrate;
let vitest4;
let vitest3;

beforeAll(async () => {
  renamed = transformTestSourceForCheck(
    "import { JestMockExtended } from 'jest-mock-extended';\nJestMockExtended.resetConfig();\n",
    "src/example.test.ts",
    { jestMockExtendedDeclared: true },
  );
});

test("mock-extended: case 1 unaliased JestMockExtended is renamed", () => {
  assert.ok(
    renamed.out.includes(
      "import { VitestMockExtended } from 'vitest-mock-extended';",
    ) && renamed.out.includes("VitestMockExtended.resetConfig();"),
    `unaliased JestMockExtended was not renamed: ${renamed.out}`,
  );
});

test("mock-extended: unaliased JestMockExtended avoids blocking", () => {
  assert.equal(
    renamed.blocked.length,
    0,
    `unaliased JestMockExtended unexpectedly blocked: ${renamed.blocked.join(",")}`,
  );
});

test("mock-extended: unsupported exports block without a partial rewrite", () => {
  unsupported = transformTestSourceForCheck(
    "import { mock, unknownExport } from 'jest-mock-extended';\n",
    "src/example.test.ts",
    { jestMockExtendedDeclared: true },
  );

  assert.ok(
    unsupported.blocked.includes("unsupported jest-mock-extended import") &&
      unsupported.out.includes("jest-mock-extended"),
    `unsupported export did not block without a partial rewrite: ${unsupported.out}`,
  );
});

test("mock-extended: undeclared jest-mock-extended imports block migration", () => {
  undeclared = transformTestSourceForCheck(
    "import { mock } from 'jest-mock-extended';\n",
    "src/example.test.ts",
    { jestMockExtendedDeclared: false },
  );

  assert.ok(
    undeclared.blocked.includes(
      "jest-mock-extended is imported but not declared in package.json",
    ) && undeclared.out.includes("jest-mock-extended"),
    "undeclared jest-mock-extended import did not block",
  );
});

test("mock-extended: require and mock-string forms block migration", () => {
  for (const [label, source] of [
    ["require", "const { mock } = require('jest-mock-extended');\n"],
    ["mock string", "jest.mock('jest-mock-extended');\n"],
  ]) {
    const result = transformTestSourceForCheck(source, "src/example.test.ts", {
      jestMockExtendedDeclared: true,
    });
    assert.ok(
      result.blocked.includes("unsupported jest-mock-extended import"),
      `${label} form did not block`,
    );
  }
});

test("mock-extended: case 6 Vitest 4 swap matches", async () => {
  fixtureInput = path.resolve(
    "verification/fixtures/f146-mock-extended-named/input",
  );

  migrate = async (options) => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "pb-mock-extended-"));
    fs.cpSync(fixtureInput, repo, { recursive: true });
    const packagePath = path.join(repo, "package.json");
    const packageJson = JSON.parse(fs.readFileSync(packagePath, "utf8"));
    packageJson.devDependencies = Object.fromEntries(
      Object.entries(packageJson.devDependencies).map(([name, version]) => [
        name,
        version.startsWith("^") ? version : `^${version}`,
      ]),
    );
    fs.writeFileSync(packagePath, `${JSON.stringify(packageJson, null, 2)}\n`);
    const plan = await planMigration(repo, options);
    await applyDeterministic(repo, plan);
    return JSON.parse(fs.readFileSync(packagePath, "utf8"));
  };

  vitest4 = await migrate();

  assert.ok(
    vitest4.devDependencies["vitest-mock-extended"] === "^6.0.1" &&
      vitest4.devDependencies["jest-mock-extended"] === undefined,
    `Vitest 4 swap mismatch: ${JSON.stringify(vitest4.devDependencies)}`,
  );
});

test("mock-extended: case 7 Vitest 3 swap matches", async () => {
  vitest3 = await migrate({ minCiNodeMajor: 18 });

  assert.ok(
    vitest3.devDependencies["vitest-mock-extended"] === "^3.1.1" &&
      vitest3.devDependencies.vitest === "~3.1.4" &&
      vitest3.devDependencies.vite === undefined,
    `Vitest 3 swap mismatch: ${JSON.stringify(vitest3.devDependencies)}`,
  );
});

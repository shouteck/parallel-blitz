import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, beforeAll, afterAll } from "vitest";
import {
  applyDeterministic,
  planMigration,
} from "../../../dist/engine/index.js";

let base;
let repoIndex = 0;
let acceptedCases;
let refusalCases;

function writeRepo(clearCacheScript) {
  repoIndex += 1;
  const work = path.join(base, `case-${String(repoIndex)}`);
  fs.mkdirSync(path.join(work, "config"), { recursive: true });
  fs.mkdirSync(path.join(work, "src", "__tests__"), { recursive: true });
  fs.writeFileSync(path.join(work, "src", "__tests__", "example.test.ts"), "");
  fs.writeFileSync(
    path.join(work, "config", "jest.config.js"),
    `export default {
  rootDir: "../",
  testEnvironment: "node",
  testMatch: ["<rootDir>/src/__tests__/**/*.test.ts"],
  transform: { "^.+\\\\.ts$": "ts-jest" },
};
`,
  );
  fs.writeFileSync(
    path.join(work, "tsconfig.json"),
    '{"compilerOptions":{"types":["jest"],"noEmit":true}}\n',
  );
  const packageJson = {
    name: `clearcache-script-${String(repoIndex)}`,
    private: true,
    version: "0.0.0",
    type: "module",
    scripts: {
      test: "jest --config=./config/jest.config.js",
      "test:clearcache": clearCacheScript,
    },
    devDependencies: {
      "@types/jest": "29.5.14",
      jest: "29.7.0",
      "ts-jest": "29.1.2",
      typescript: "5.5.4",
    },
  };
  fs.writeFileSync(
    path.join(work, "package.json"),
    `${JSON.stringify(packageJson, null, 2)}\n`,
  );
  return work;
}

async function tryPlan(repo) {
  try {
    return { plan: await planMigration(repo), refusal: null };
  } catch (error) {
    return {
      plan: null,
      refusal: error instanceof Error ? error.message : String(error),
    };
  }
}

beforeAll(async () => {
  base = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-clearcache-script-")),
  );
  acceptedCases = [];
  for (const script of [
    "jest --clearCache",
    "jest --clearCache --config=./config/jest.config.js",
    "jest --config ./config/jest.config.js --clearCache",
  ]) {
    const repo = writeRepo(script);
    const { plan, refusal } = await tryPlan(repo);
    const result = await applyDeterministic(repo, plan);
    const packageJson = JSON.parse(
      fs.readFileSync(path.join(repo, "package.json"), "utf8"),
    );
    acceptedCases.push({
      script,
      refusal,
      notices: result.notices,
      hasClearCache: Object.prototype.hasOwnProperty.call(
        packageJson.scripts ?? {},
        "test:clearcache",
      ),
      testScript: packageJson.scripts?.test,
    });
  }
  refusalCases = [];
  for (const script of [
    "jest --clearCache && jest",
    "jest --clearCache --watch",
  ]) {
    const { refusal } = await tryPlan(writeRepo(script));
    refusalCases.push({ script, refusal });
  }
});

afterAll(() => {
  if (base) fs.rmSync(base, { recursive: true, force: true });
});

test("clearcache-script: accepted scripts do not refuse planning", () => {
  for (const item of acceptedCases) {
    assert.equal(
      item.refusal,
      null,
      `${item.script}: unexpected refusal ${item.refusal}`,
    );
  }
});

test("clearcache-script: accepted scripts emit the removal notice", () => {
  for (const item of acceptedCases) {
    assert.deepEqual(
      item.notices,
      [
        'Script "test:clearcache" (jest --clearCache) was removed: Vitest keeps no Jest cache to clear.',
      ],
      `${item.script}: removal notice`,
    );
  }
});

test("clearcache-script: accepted scripts remove test:clearcache", () => {
  for (const item of acceptedCases) {
    assert.ok(!item.hasClearCache, `${item.script}: script was not removed`);
  }
});

test("clearcache-script: accepted scripts migrate the test script", () => {
  for (const item of acceptedCases) {
    assert.equal(
      item.testScript,
      "vitest run",
      `${item.script}: migrated test script`,
    );
  }
});

test("clearcache-script: chained or extra-flag clearCache scripts keep the config refusal", () => {
  for (const item of refusalCases) {
    assert.equal(
      item.refusal,
      "package.json scripts run Jest with different --config files",
      `${item.script}: config refusal`,
    );
  }
});

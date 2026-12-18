import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, beforeAll, afterAll } from "vitest";
import { fileURLToPath } from "node:url";
import {
  applyDeterministic,
  planMigration,
} from "../../../dist/engine/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtureInput = path.join(here, "../../fixtures/f191-jest-coexist/input");
let base;
let overlapDetail;
let existingFallbackDetail;
let plan;
let result;
let packageJson;
let positive;

async function copyFixture(name, edit) {
  const root = path.join(base, name);
  fs.mkdirSync(root, { recursive: true });
  fs.cpSync(fixtureInput, root, { recursive: true });
  edit?.(root);
  return root;
}

async function planRefusal(root) {
  let detail = null;
  try {
    await planMigration(root);
  } catch (error) {
    detail = error instanceof Error ? error.message : String(error);
  }
  return detail;
}

beforeAll(async () => {
  base = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-jest-coexist-")),
  );
  const overlap = await copyFixture("overlap", (root) => {
    const config = fs
      .readFileSync(path.join(root, "jest.config.js"), "utf8")
      .replace(
        'testPathIgnorePatterns: ["/node_modules/", "/e2e/"],',
        'testPathIgnorePatterns: ["/node_modules/"],',
      );
    fs.writeFileSync(path.join(root, "jest.config.js"), config);
  });
  overlapDetail = await planRefusal(overlap);

  const existingFallback = await copyFixture("existing-fallback", (root) => {
    const packagePath = path.join(root, "package.json");
    const json = JSON.parse(fs.readFileSync(packagePath, "utf8"));
    json.scripts["test:jest"] = "jest --watch";
    fs.writeFileSync(packagePath, `${JSON.stringify(json, null, 2)}\n`);
  });
  existingFallbackDetail = await planRefusal(existingFallback);

  positive = await copyFixture("positive");
  plan = await planMigration(positive);
  result = await applyDeterministic(positive, plan);
  packageJson = JSON.parse(
    fs.readFileSync(path.join(positive, "package.json"), "utf8"),
  );
});

afterAll(() => {
  if (base) fs.rmSync(base, { recursive: true, force: true });
});

test("jest-coexist: overlapping configs refuse migration", () => {
  assert.equal(
    overlapDetail,
    "package.json scripts run Jest with different --config files",
    `overlapping configs: expected ${JSON.stringify("package.json scripts run Jest with different --config files")}, got ${JSON.stringify(overlapDetail)}`,
  );
});

test("jest-coexist: an existing test:jest script refuses migration", () => {
  assert.equal(
    existingFallbackDetail,
    'package.json script "test:jest" already exists',
    `existing test:jest: expected ${JSON.stringify('package.json script "test:jest" already exists')}, got ${JSON.stringify(existingFallbackDetail)}`,
  );
});

test("jest-coexist: positive plan keeps the e2e config as the secondary Jest command", () => {
  assert.ok(
    plan.jestCoexist?.secondaryScript === "test:e2e" &&
      plan.jestCoexist.secondaryCommand === "jest --config e2e/jest.config.ts",
    `positive: unexpected coexist plan ${JSON.stringify(plan.jestCoexist)}`,
  );
});

test("jest-coexist: positive result carries the coexist notice", () => {
  assert.ok(
    result.notices.includes(
      "Coexist mode: test:e2e (jest --config e2e/jest.config.ts) stays on Jest; Jest packages and jest.config.js are kept; the old test command is kept as test:jest.",
    ),
    `positive: missing coexist notice (${result.notices.join(" | ")})`,
  );
});

test("jest-coexist: positive scripts match the coexist protocol", () => {
  assert.ok(
    packageJson.scripts.test === "vitest run" &&
      packageJson.scripts["test:jest"] === "jest" &&
      packageJson.scripts["test:e2e"] === "jest --config e2e/jest.config.ts",
    "positive: scripts do not match coexist protocol",
  );
});

test("jest-coexist: positive keeps the Jest packages", () => {
  for (const name of ["jest", "ts-jest", "@types/jest"]) {
    assert.ok(
      packageJson.devDependencies[name] !== undefined,
      `positive: ${name} was removed`,
    );
  }
});

test("jest-coexist: positive keeps both Jest configs", () => {
  assert.ok(
    fs.existsSync(path.join(positive, "jest.config.js")) &&
      fs.existsSync(path.join(positive, "e2e", "jest.config.ts")),
    "positive: a Jest config was removed",
  );
});

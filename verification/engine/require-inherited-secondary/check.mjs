import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "vitest";
import { planMigration } from "../../../dist/engine/index.js";

const fixtureInput = path.resolve(
  "verification/fixtures/f207-require-inherited-secondary/input",
);

async function refusalAfterReplacing(search, replacement) {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-f207-require-")),
  );
  fs.cpSync(fixtureInput, root, { recursive: true });
  const configPath = path.join(root, "jest.e2e.config.cjs");
  fs.writeFileSync(
    configPath,
    fs.readFileSync(configPath, "utf8").replace(search, replacement),
  );
  try {
    await planMigration(root);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

test("require-inherited-secondary: requiring another file does not inherit", async () => {
  assert.equal(
    await refusalAfterReplacing(
      'require("./jest.config.cjs")',
      'require("./other.cjs")',
    ),
    "package.json scripts run Jest with different --config files",
  );
});

test("require-inherited-secondary: destructuring does not inherit", async () => {
  assert.equal(
    await refusalAfterReplacing("const baseConfig =", "const { baseConfig } ="),
    "package.json scripts run Jest with different --config files",
  );
});

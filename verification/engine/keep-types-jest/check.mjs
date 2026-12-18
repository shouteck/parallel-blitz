import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, beforeAll, afterAll } from "vitest";
import {
  applyDeterministic,
  planMigration,
} from "../../../dist/engine/index.js";

const fixtureInput = path.resolve(
  "verification/fixtures/f01-globals-and-jest-fn/input",
);
const notice =
  "kept @types/jest: src/global.d.ts imports jest-extended types outside the test files";
let base;
let kept;
let removed;
let reference;
let testOnly;

function writeRepo(root, files = {}) {
  fs.cpSync(fixtureInput, root, { recursive: true });
  for (const [relative, contents] of Object.entries(files)) {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents);
  }
}

async function migrate(root) {
  const plan = await planMigration(root);
  const result = await applyDeterministic(root, plan);
  return {
    pkg: JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")),
    result,
  };
}

beforeAll(async () => {
  base = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-keep-types-jest-")),
  );
  const keptRoot = path.join(base, "kept");
  writeRepo(keptRoot, {
    "src/global.d.ts":
      "// Needed to support running tests w/ jest-extended in VS Code\nimport 'jest-extended';\n",
  });
  kept = await migrate(keptRoot);

  const removedRoot = path.join(base, "removed");
  writeRepo(removedRoot);
  removed = await migrate(removedRoot);

  const referenceRoot = path.join(base, "reference");
  writeRepo(referenceRoot, {
    "src/global.d.ts": '/// <reference types="jest-extended" />\n',
  });
  reference = await migrate(referenceRoot);

  const testOnlyRoot = path.join(base, "test-only");
  writeRepo(testOnlyRoot);
  fs.appendFileSync(
    path.join(testOnlyRoot, "src/example.test.ts"),
    "\nimport 'jest-extended';\n",
  );
  testOnly = await migrate(testOnlyRoot);
});

afterAll(() => {
  if (base) fs.rmSync(base, { recursive: true, force: true });
});

test("keep-types-jest: a non-test jest-extended type import keeps @types/jest", () => {
  assert.equal(
    kept.pkg.devDependencies["@types/jest"],
    "29.5.14",
    `@types/jest was not kept: ${JSON.stringify(kept.pkg.devDependencies)}`,
  );
});

test("keep-types-jest: a kept dependency emits the keep notice", () => {
  assert.ok(
    kept.result.notices.includes(notice),
    `missing keep notice: ${kept.result.notices.join(";")}`,
  );
});

test("keep-types-jest: @types/jest is removed without non-test type use", () => {
  assert.equal(
    removed.pkg.devDependencies["@types/jest"],
    undefined,
    `@types/jest was not removed: ${JSON.stringify(removed.pkg.devDependencies)}`,
  );
});

test("keep-types-jest: a removed dependency emits no keep notice", () => {
  assert.ok(
    !removed.result.notices.some((message) =>
      message.startsWith("kept @types/jest:"),
    ),
    `unexpected keep notice: ${removed.result.notices.join(";")}`,
  );
});

test("keep-types-jest: a reference type keeps @types/jest with the notice", () => {
  assert.ok(
    reference.pkg.devDependencies["@types/jest"] === "29.5.14" &&
      reference.result.notices.includes(notice),
    `reference type case mismatch: ${JSON.stringify({ devDependencies: reference.pkg.devDependencies, notices: reference.result.notices })}`,
  );
});

test("keep-types-jest: a test-only import does not keep @types/jest", () => {
  assert.ok(
    testOnly.pkg.devDependencies["@types/jest"] === undefined &&
      !testOnly.result.notices.some((message) =>
        message.startsWith("kept @types/jest:"),
      ),
    `test-only import should not keep @types/jest: ${JSON.stringify({ devDependencies: testOnly.pkg.devDependencies, notices: testOnly.result.notices })}`,
  );
});

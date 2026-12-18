import assert from "node:assert/strict";
import { test, beforeAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { planMigration } from "../../../dist/engine/index.js";

const tempRoot = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "pb-test-import-guard-")),
);
const fixtureInput = path.resolve(
  "verification/fixtures/f01-globals-and-jest-fn/input",
);
let repoIndex = 0;

function writeRepo(extraFiles = {}) {
  repoIndex += 1;
  const repo = path.join(tempRoot, `case-${repoIndex}`);
  fs.mkdirSync(repo, { recursive: true });
  fs.cpSync(fixtureInput, repo, { recursive: true });
  fs.writeFileSync(
    path.join(repo, "src", "a.test.ts"),
    `test("a", () => {
  expect(1).toBe(1);
});
`,
  );
  for (const [relative, contents] of Object.entries(extraFiles)) {
    const absolute = path.join(repo, relative);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, contents);
  }
  return repo;
}

function refusalDetail(error) {
  return error instanceof Error ? error.message : String(error);
}

async function expectRefusal(label, extraFiles, importer, test) {
  const repo = writeRepo(extraFiles);
  let error = null;
  try {
    await planMigration(repo);
  } catch (caught) {
    error = caught;
  }
  assert.ok(
    error !== null,
    `${label}: expected a refusal but planning succeeded`,
  );
  if (error === null) return;
  assert.equal(
    error.reason,
    "out-of-scope",
    `${label}: expected reason out-of-scope, got ${JSON.stringify(error.reason)} with ${refusalDetail(error)}`,
  );
  const expected = `${importer} imports the test file ${test}; something other than Jest consumes the test files (for example a browser test bundle), and migrating them would break it`;
  assert.equal(
    refusalDetail(error),
    expected,
    `${label}: expected refusal ${JSON.stringify(expected)}, got ${JSON.stringify(refusalDetail(error))}`,
  );
}

async function expectPlans(label, extraFiles) {
  const repo = writeRepo(extraFiles);
  let error = null;
  let plan = null;
  try {
    plan = await planMigration(repo);
  } catch (caught) {
    error = caught;
  }
  assert.equal(
    error,
    null,
    `${label}: expected planning, got ${error === null ? "no error" : refusalDetail(error)}`,
  );
  assert.equal(
    plan?.editable.tests.includes("src/a.test.ts"),
    true,
    `${label}: src/a.test.ts missing from planned tests ${JSON.stringify(plan?.editable.tests)}`,
  );
}

beforeAll(async () => {});

test("test-import-guard: case 1 matches the expected migration behavior", async () => {
  await expectRefusal(
    "webgpu-torch export star shape",
    {
      "src/index_tests.ts": 'export * from "./a.test";\n',
    },
    "src/index_tests.ts",
    "src/a.test.ts",
  );
});

test("test-import-guard: case 2 matches the expected migration behavior", async () => {
  await expectRefusal(
    "CommonJS test require",
    {
      "scripts/run.js": 'require("../src/a.test.ts");\n',
    },
    "scripts/run.js",
    "src/a.test.ts",
  );
});

test("test-import-guard: case 3 matches the expected migration behavior", async () => {
  await expectRefusal(
    "root webpack config entry",
    {
      "webpack.config.tests.js":
        'export default { entry: "./src/a.test.ts" };\n',
    },
    "webpack.config.tests.js",
    "src/a.test.ts",
  );
});

test("test-import-guard: case 4 matches the expected migration behavior", async () => {
  await expectRefusal(
    "root webpack config bare path entry",
    {
      "webpack.config.tests.js": 'export default { entry: "src/a.test.ts" };\n',
    },
    "webpack.config.tests.js",
    "src/a.test.ts",
  );
});

test("test-import-guard: case 5 matches the expected migration behavior", async () => {
  await expectRefusal(
    "first hit in sorted importer order",
    {
      "src/z-consumer.ts": 'import "./a.test";\n',
      "src/a-consumer.ts": 'import "./a.test";\n',
    },
    "src/a-consumer.ts",
    "src/a.test.ts",
  );
});

test("test-import-guard: case 6 matches the expected migration behavior", async () => {
  await expectPlans("test importing another test", {
    "src/b.test.ts": 'import "./a.test";\n',
  });
});

test("test-import-guard: case 7 matches the expected migration behavior", async () => {
  await expectPlans("test helper imported only by tests", {
    "src/test-utils.ts": "export const helper = 1;\n",
    "src/helper-consumer.test.ts":
      'import { helper } from "./test-utils";\nexport const used = helper;\n',
  });
});

test("test-import-guard: case 8 matches the expected migration behavior", async () => {
  await expectPlans("eslint config test glob", {
    "eslint.config.mjs": 'export default [{ files: ["**/*.test.ts"] }];\n',
  });
});

test("test-import-guard: case 9 matches the expected migration behavior", async () => {
  await expectPlans("jest config testMatch literal", {
    "jest.config.js":
      'export default { testEnvironment: "node", testMatch: ["**/*.test.ts"] };\n',
  });
});

test("test-import-guard: case 10 matches the expected migration behavior", async () => {
  await expectPlans("declaration file test import", {
    "src/reference.d.ts": 'import "./a.test";\n',
  });
});

test("test-import-guard: case 11 matches the expected migration behavior", async () => {
  await expectPlans("root webpack config glob entry", {
    "webpack.config.tests.js": 'export default { entry: "./src/*.test.ts" };\n',
  });
});

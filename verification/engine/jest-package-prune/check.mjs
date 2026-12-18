import fs from "node:fs";
import assert from "node:assert/strict";
import { test } from "vitest";
import os from "node:os";
import path from "node:path";
import {
  applyDeterministic,
  planMigration,
} from "../../../dist/engine/index.js";

const fixtureInput = path.resolve(
  "verification/fixtures/f01-globals-and-jest-fn/input",
);
const tabwranglerConfig = `export default {
  preset: "ts-jest",
  testEnvironment: "jsdom",
};
`;
const dornyJunitWorkflow = `name: Test
on: [push]

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Report test results
        uses: dorny/test-reporter@a43b3a5f
        with:
          path: "junit.xml"
          reporter: jest-junit
`;
const dornyJunitWorkflowWithRealUse = `${dornyJunitWorkflow}      - name: Merge reports
        run: npx jest-junit-merge
`;
const nonDornyJunitWorkflow = dornyJunitWorkflow.replace(
  "dorny/test-reporter",
  "example/test-reporter",
);

function makeRepo(root, label, customize = {}) {
  const repo = path.join(root, label);
  fs.cpSync(fixtureInput, repo, { recursive: true });
  fs.writeFileSync(path.join(repo, "jest.config.js"), tabwranglerConfig);
  const packagePath = path.join(repo, "package.json");
  const packageJson = JSON.parse(fs.readFileSync(packagePath, "utf8"));
  packageJson.dependencies = {
    ...(packageJson.dependencies ?? {}),
    ...(customize.dependencies ?? {}),
  };
  packageJson.devDependencies = {
    ...(packageJson.devDependencies ?? {}),
    ...(customize.devDependencies ?? {}),
  };
  fs.writeFileSync(packagePath, `${JSON.stringify(packageJson, null, 2)}\n`);
  if (
    customize.testPrefix !== undefined ||
    customize.testSuffix !== undefined
  ) {
    const testPath = path.join(repo, "src", "example.test.ts");
    fs.writeFileSync(
      testPath,
      `${customize.testPrefix ?? ""}${fs.readFileSync(testPath, "utf8")}${customize.testSuffix ?? ""}`,
    );
  }
  for (const [relative, content] of Object.entries(customize.files ?? {})) {
    const target = path.join(repo, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  return repo;
}

async function migrate(repo) {
  const plan = await planMigration(repo);
  await applyDeterministic(repo, plan);
  return JSON.parse(fs.readFileSync(path.join(repo, "package.json"), "utf8"));
}

function dependencySections(packageJson) {
  return [packageJson.dependencies ?? {}, packageJson.devDependencies ?? {}];
}

function hasPackage(packageJson, name) {
  return dependencySections(packageJson).some((section) =>
    Object.prototype.hasOwnProperty.call(section, name),
  );
}

try {
  const tempRoot = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-jest-package-prune-")),
  );
  const baseDependencies = {
    jest: "29.7.0",
    "jest-cli": "29.7.0",
    "jest-environment-jsdom": "29.7.0",
    "ts-jest": "29.1.2",
    "@types/jest": "29.5.14",
    "jest-webextension-mock": "3.7.0",
    "@testing-library/jest-dom": "6.0.0",
    "jest-junit": "16.0.0",
  };
  const tabwrangler = await migrate(
    makeRepo(tempRoot, "tabwrangler-shape", {
      devDependencies: baseDependencies,
    }),
  );
  for (const name of [
    "jest",
    "jest-cli",
    "jest-environment-jsdom",
    "ts-jest",
    "@types/jest",
    "jest-junit",
  ]) {
    test("jest-package-prune: case 1 produces the expected migration behavior", () => {
      assert.ok(!hasPackage(tabwrangler, name), `${name} was not removed`);
    });
  }
  for (const name of ["jest-webextension-mock", "@testing-library/jest-dom"]) {
    test("jest-package-prune: case 2 produces the expected migration behavior", () => {
      assert.ok(
        hasPackage(tabwrangler, name),
        `unrelated package ${name} was removed`,
      );
    });
  }
  test("jest-package-prune: case 3 produces the expected migration behavior", () => {
    assert.ok(
      hasPackage(tabwrangler, "vitest") && hasPackage(tabwrangler, "jsdom"),
      `vitest or jsdom missing: ${JSON.stringify(tabwrangler.devDependencies)}`,
    );
  });
  const referenced = await migrate(
    makeRepo(tempRoot, "jest-cli-referenced", {
      devDependencies: { "jest-cli": "29.7.0" },
      files: { "README.md": "Run `npx jest-cli --version`.\n" },
    }),
  );
  test("jest-package-prune: case 4 produces the expected migration behavior", () => {
    assert.ok(
      hasPackage(referenced, "jest-cli"),
      "referenced jest-cli was not kept",
    );
  });
  const newNames = [
    "@jest/types",
    "jest-circus",
    "jest-jasmine2",
    "jest-junit",
    "jest-watch-typeahead",
  ];
  const unreferenced = await migrate(
    makeRepo(tempRoot, "new-names-unreferenced", {
      devDependencies: Object.fromEntries(
        newNames.map((name) => [name, "29.7.0"]),
      ),
    }),
  );
  for (const name of newNames) {
    test("jest-package-prune: case 5 produces the expected migration behavior", () => {
      assert.ok(!hasPackage(unreferenced, name), `${name} was not removed`);
    });
  }

  const dornyLabel = await migrate(
    makeRepo(tempRoot, "dorny-junit-label", {
      devDependencies: { "jest-junit": "16.0.0" },
      files: { ".github/workflows/test.yml": dornyJunitWorkflow },
    }),
  );
  test("jest-package-prune: case 6 produces the expected migration behavior", () => {
    assert.ok(
      !hasPackage(dornyLabel, "jest-junit"),
      "dorny reporter label kept jest-junit",
    );
  });
  const dornyRealUse = await migrate(
    makeRepo(tempRoot, "dorny-junit-real-use", {
      devDependencies: { "jest-junit": "16.0.0" },
      files: { ".github/workflows/test.yml": dornyJunitWorkflowWithRealUse },
    }),
  );
  test("jest-package-prune: case 7 produces the expected migration behavior", () => {
    assert.ok(
      hasPackage(dornyRealUse, "jest-junit"),
      "real jest-junit use in the dorny workflow was not kept",
    );
  });
  const nonDornyLabel = await migrate(
    makeRepo(tempRoot, "non-dorny-junit-label", {
      devDependencies: { "jest-junit": "16.0.0" },
      files: { ".github/workflows/test.yml": nonDornyJunitWorkflow },
    }),
  );
  test("jest-package-prune: case 8 produces the expected migration behavior", () => {
    assert.ok(
      hasPackage(nonDornyLabel, "jest-junit"),
      "reporter label outside dorny/test-reporter was not kept",
    );
  });
  for (const name of newNames) {
    const reference =
      name === "@jest/types"
        ? {
            testPrefix:
              'import type { Config } from "@jest/types";\nconst config: Config | undefined = undefined;\nvoid config;\n',
          }
        : name === "jest-watch-typeahead" || name === "jest-junit"
          ? { files: { "notes.txt": `${name}\n` } }
          : { testSuffix: `\n// mentions ${name}\n` };
    const kept = await migrate(
      makeRepo(tempRoot, `referenced-${name.replaceAll("/", "-")}`, {
        devDependencies: { [name]: "29.7.0" },
        ...reference,
      }),
    );
    test("jest-package-prune: case 9 produces the expected migration behavior", () => {
      assert.ok(hasPackage(kept, name), `referenced ${name} was not kept`);
    });
  }

  const production = await migrate(
    makeRepo(tempRoot, "production-jest-cli", {
      dependencies: { "jest-cli": "29.7.0" },
    }),
  );
  test("jest-package-prune: case 10 produces the expected migration behavior", () => {
    assert.ok(
      !hasPackage(production, "jest-cli"),
      "production jest-cli dependency was not removed",
    );
  });
} catch (error) {
  console.error(
    error instanceof Error ? (error.stack ?? error.message) : String(error),
  );
  process.exitCode = 1;
}

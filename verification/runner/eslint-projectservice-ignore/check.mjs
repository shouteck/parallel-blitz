import assert from "node:assert/strict";
import { test, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  applyLintConfigMutation,
  eslintConfigMutationPlan,
  LINT_CONFIG_OPT_IN_NOTICE,
  LINT_CONFIG_VITEST_IGNORE_NOTICE,
  scanEslintConfigs,
} from "../../../dist/runner/eslint-config.js";
import { createExec } from "../../../dist/runner/index.js";

const exec = {
  run: async () => {
    throw new Error("prettier must not run in a repo without prettier");
  },
};
const env = { env: {} };
const writeJson = (root, file, value) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(
    path.join(root, file),
    `${JSON.stringify(value, null, 2)}\n`,
  );
};
const projectServiceConfig = `export default tseslint.config(
  { ignores: ['eslint.config.mjs'] },
  { languageOptions: { parserOptions: { projectService: true } } },
);
`;
const writeProjectServiceRepo = (name) => {
  const root = path.join(work, name);
  fs.mkdirSync(root, { recursive: true });
  writeJson(root, "package.json", {
    name,
    private: true,
    type: "module",
  });
  fs.writeFileSync(path.join(root, "eslint.config.mjs"), projectServiceConfig);
  return root;
};
const writeJestPlugin = (root) => {
  writeJson(root, "node_modules/eslint-plugin-jest/package.json", {
    name: "eslint-plugin-jest",
    version: "28.9.0",
    main: "index.js",
  });
  fs.writeFileSync(
    path.join(root, "node_modules/eslint-plugin-jest/index.js"),
    `module.exports = {
  configs: {
    "flat/recommended": {
      rules: {
        "jest/no-alias-methods": "error",
        "jest/no-deprecated-functions": "error",
        "jest/valid-title": "error",
      },
    },
  },
};
`,
  );
};
const writeCombinedRepo = (name) => {
  const root = path.join(work, name);
  fs.mkdirSync(root, { recursive: true });
  writeJson(root, "package.json", {
    name,
    private: true,
    type: "module",
    devDependencies: {
      "eslint-plugin-jest": "28.9.0",
    },
  });
  writeJestPlugin(root);
  fs.writeFileSync(
    path.join(root, "eslint.config.mjs"),
    `import jestPlugin from "eslint-plugin-jest";

export default [
  { ignores: ['eslint.config.mjs'] },
  jestPlugin.configs["flat/recommended"],
  { languageOptions: { parserOptions: { projectService: true } } },
];
`,
  );
  return root;
};
const planAndApply = async (root, allow, execOverride = exec) => {
  const scan = await scanEslintConfigs(root);
  const plan = eslintConfigMutationPlan(scan, allow);
  const mutation = await applyLintConfigMutation({
    repoRoot: root,
    file: plan.file,
    exec: execOverride,
    env,
  });
  return { scan, plan, mutation };
};
let optedOut;
let optedOutConfigBefore;
let optedOutPackageBefore;
let optedOutResult;
let optedIn;
let optedInPackageBefore;
let optedInResult;
let rewritten;
let afterFirst;
let secondScan;
let secondPlan;
let directSecondMutation;
let combinedOptedOutPlan;
let combined;
let combinedPackageBefore;
let combinedResult;
let packageJson;
let formatted;
let formattedResult;
let work;
beforeAll(async () => {
  work = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-eslint-projectservice-ignore-")),
  );
  optedOut = writeProjectServiceRepo("opted-out");
  optedOutConfigBefore = fs.readFileSync(
    path.join(optedOut, "eslint.config.mjs"),
    "utf8",
  );
  optedOutPackageBefore = fs.readFileSync(
    path.join(optedOut, "package.json"),
    "utf8",
  );
  optedOutResult = await planAndApply(optedOut, false);

  optedIn = writeProjectServiceRepo("opted-in");
  optedInPackageBefore = fs.readFileSync(
    path.join(optedIn, "package.json"),
    "utf8",
  );
  optedInResult = await planAndApply(optedIn, true);
  if (optedInResult.mutation !== null) {
    afterFirst = fs.readFileSync(
      path.join(optedIn, "eslint.config.mjs"),
      "utf8",
    );
    secondScan = await scanEslintConfigs(optedIn);
    secondPlan = eslintConfigMutationPlan(secondScan, true);
    directSecondMutation = await applyLintConfigMutation({
      repoRoot: optedIn,
      file: "eslint.config.mjs",
      exec,
      env,
    });
  }

  const combinedOptedOut = writeCombinedRepo("combined-opted-out");
  const combinedOptedOutScan = await scanEslintConfigs(combinedOptedOut);
  combinedOptedOutPlan = eslintConfigMutationPlan(combinedOptedOutScan, false);

  combined = writeCombinedRepo("combined");
  combinedPackageBefore = fs.readFileSync(
    path.join(combined, "package.json"),
    "utf8",
  );
  combinedResult = await planAndApply(combined, true);
  if (combinedResult.mutation !== null) {
    rewritten = fs.readFileSync(
      path.join(combined, "eslint.config.mjs"),
      "utf8",
    );
    packageJson = JSON.parse(
      fs.readFileSync(path.join(combined, "package.json"), "utf8"),
    );
  }

  formatted = writeProjectServiceRepo("formatted");
  const formattedPackagePath = path.join(formatted, "package.json");
  const formattedPackage = JSON.parse(
    fs.readFileSync(formattedPackagePath, "utf8"),
  );
  formattedPackage.devDependencies = { prettier: "3.0.0" };
  fs.writeFileSync(
    formattedPackagePath,
    `${JSON.stringify(formattedPackage, null, 2)}\n`,
  );
  writeJson(formatted, "node_modules/prettier/package.json", {
    name: "prettier",
    version: "3.0.0",
    bin: "bin.js",
  });
  fs.writeFileSync(
    path.join(formatted, "node_modules/prettier/bin.js"),
    `const fs = require("node:fs");
for (const arg of process.argv.slice(2)) {
  if (arg.startsWith("-") || arg === "auto") continue;
  fs.writeFileSync(arg, fs.readFileSync(arg, "utf8") + "// formatted by fake prettier\\n");
}
`,
  );
  fs.writeFileSync(path.join(formatted, ".prettierrc"), "{}\n");
  formattedResult = await planAndApply(formatted, true, createExec());
});

afterAll(() => {
  if (work) fs.rmSync(work, { recursive: true, force: true });
});

test("eslint-projectservice-ignore: the notice stays within 200 characters", () => {
  assert.ok(
    LINT_CONFIG_VITEST_IGNORE_NOTICE.length <= 200,
    `notice is ${LINT_CONFIG_VITEST_IGNORE_NOTICE.length} characters`,
  );
});

test("eslint-projectservice-ignore: opt-out scan finds no migration inputs", () => {
  assert.ok(
    optedOutResult.scan.flatFile === "eslint.config.mjs" &&
      optedOutResult.scan.flatReferencesJestPlugin === false &&
      optedOutResult.scan.flatNeedsVitestConfigIgnore === true,
    `opt-out: unexpected scan ${JSON.stringify(optedOutResult.scan)}`,
  );
});

test("eslint-projectservice-ignore: opt-out plan only carries the vitest-ignore notice", () => {
  assert.ok(
    optedOutResult.plan.file === null &&
      optedOutResult.plan.metaFiles.length === 0 &&
      JSON.stringify(optedOutResult.plan.notices) ===
        JSON.stringify([LINT_CONFIG_VITEST_IGNORE_NOTICE]),
    `opt-out: unexpected plan ${JSON.stringify(optedOutResult.plan)}`,
  );
});

test("eslint-projectservice-ignore: opt-out leaves files unchanged without a mutation", () => {
  assert.ok(
    optedOutResult.mutation === null &&
      fs.readFileSync(path.join(optedOut, "eslint.config.mjs"), "utf8") ===
        optedOutConfigBefore &&
      fs.readFileSync(path.join(optedOut, "package.json"), "utf8") ===
        optedOutPackageBefore,
    "opt-out: mutation ran or files changed",
  );
});

test("eslint-projectservice-ignore: opt-in plan targets eslint.config.mjs", () => {
  assert.ok(
    optedInResult.plan.file === "eslint.config.mjs" &&
      JSON.stringify(optedInResult.plan.metaFiles) ===
        JSON.stringify(["eslint.config.mjs"]) &&
      optedInResult.plan.notices.length === 0,
    `opt-in: unexpected plan ${JSON.stringify(optedInResult.plan)}`,
  );
});

test("eslint-projectservice-ignore: opt-in migration returns a mutation", () => {
  assert.ok(
    optedInResult.mutation !== null,
    "opt-in: mutation returned null without eslint-plugin-jest",
  );
});

test("eslint-projectservice-ignore: opt-in adds vitest.config.mjs to projectService ignores", () => {
  assert.ok(
    rewritten.includes("'eslint.config.mjs', 'vitest.config.mjs'"),
    `opt-in: vitest.config.mjs was not added:\n${rewritten}`,
  );
});

test("eslint-projectservice-ignore: opt-in leaves package.json unchanged and does not require eslint-plugin-jest", () => {
  assert.ok(
    fs.readFileSync(path.join(optedIn, "package.json"), "utf8") ===
      optedInPackageBefore &&
      !fs.existsSync(path.join(optedIn, "node_modules/eslint-plugin-jest")),
    "opt-in: package.json changed or eslint-plugin-jest was needed",
  );
});

test("eslint-projectservice-ignore: opt-in mutation result matches the ignore-only update", () => {
  assert.ok(
    optedInResult.mutation.carried.length === 0 &&
      optedInResult.mutation.dropped.length === 0 &&
      optedInResult.mutation.file === "eslint.config.mjs" &&
      optedInResult.mutation.notice ===
        "ESLint config updated: added vitest.config.mjs to ignores for projectService." &&
      optedInResult.mutation.notice.length <= 240,
    `opt-in: unexpected mutation result ${JSON.stringify(optedInResult.mutation)}`,
  );
});

test("eslint-projectservice-ignore: idempotence second scan and plan are clean", () => {
  assert.ok(
    secondScan.flatNeedsVitestConfigIgnore === false &&
      secondPlan.file === null &&
      secondPlan.notices.length === 0,
    `idempotence: unexpected second scan/plan ${JSON.stringify({ scan: secondScan, plan: secondPlan })}`,
  );
});

test("eslint-projectservice-ignore: idempotence second mutation leaves files unchanged", () => {
  assert.ok(
    directSecondMutation === null &&
      fs.readFileSync(path.join(optedIn, "eslint.config.mjs"), "utf8") ===
        afterFirst &&
      fs.readFileSync(path.join(optedIn, "package.json"), "utf8") ===
        optedInPackageBefore,
    "idempotence: a second mutation ran or files changed",
  );
});

test("eslint-projectservice-ignore: combined opt-out plan carries both notices", () => {
  assert.deepEqual(
    combinedOptedOutPlan.notices,
    [LINT_CONFIG_OPT_IN_NOTICE, LINT_CONFIG_VITEST_IGNORE_NOTICE],
    `combined opt-out: unexpected notices ${JSON.stringify(combinedOptedOutPlan.notices)}`,
  );
});

test("eslint-projectservice-ignore: combined test setup includes eslint-plugin-jest", () => {
  assert.ok(
    combinedPackageBefore.includes("eslint-plugin-jest"),
    "combined: test setup is missing eslint-plugin-jest",
  );
});

test("eslint-projectservice-ignore: combined migration returns a mutation", () => {
  assert.ok(
    combinedResult.mutation !== null,
    "combined: migration returned null",
  );
});

test("eslint-projectservice-ignore: combined config receives the plugin and ignore migrations", () => {
  assert.ok(
    rewritten.includes('from "@vitest/eslint-plugin"') &&
      rewritten.includes("'vitest.config.mjs'") &&
      !rewritten.includes("eslint-plugin-jest"),
    `combined: config did not receive both migrations:\n${rewritten}`,
  );
});

test("eslint-projectservice-ignore: combined package.json is migrated", () => {
  assert.ok(
    packageJson.devDependencies["@vitest/eslint-plugin"] === "1.6.27" &&
      !Object.hasOwn(packageJson.devDependencies, "eslint-plugin-jest"),
    `combined: package.json was not migrated ${JSON.stringify(packageJson.devDependencies)}`,
  );
});

test("eslint-projectservice-ignore: combined notice summarizes both migrations within 240 characters", () => {
  assert.ok(
    combinedResult.mutation.carried.length > 0 &&
      combinedResult.mutation.dropped.length > 0 &&
      combinedResult.mutation.notice.includes(
        "vitest.config.mjs ignored for projectService",
      ) &&
      combinedResult.mutation.notice.length <= 240,
    `combined: unexpected notice (${String(combinedResult.mutation.notice.length)} chars): ${combinedResult.mutation.notice}`,
  );
});

test("eslint-projectservice-ignore: prettier configured vitest ignore mutation is formatted", () => {
  assert.ok(
    formattedResult.mutation !== null &&
      fs
        .readFileSync(path.join(formatted, "eslint.config.mjs"), "utf8")
        .includes("// formatted by fake prettier"),
    "prettier configured: vitest ignore mutation was not formatted",
  );
});

import assert from "node:assert/strict";
import { test, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  addLintConfigFilesToPlan,
  applyLintConfigMutation,
  eslintConfigMutationPlan,
  LINT_CONFIG_OPT_IN_NOTICE,
  migrationNotice,
  scanEslintConfigs,
} from "../../../dist/runner/eslint-config.js";
import { lintErrorIncreases } from "../../../dist/runner/style.js";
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
const writeFlatRepo = (name) => {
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
  fs.writeFileSync(
    path.join(root, "eslint.config.mjs"),
    `import jestPlugin from "eslint-plugin-jest";

export default [
  jestPlugin.configs["flat/recommended"],
];
`,
  );
  return root;
};
const emptyPlan = {
  testCommand: { env: {}, jestArgs: [], coverage: false },
  editable: { tests: [], setup: [], snapshots: [], config: [], meta: [] },
};
let withoutFlag;
let configBefore;
let packageBefore;
let planWithout;
let mutationWithout;
let mutationPlan;
let scopedPlan;
let migration;
let migratedConfig;
let packageJson;
let devDependencyKeys;
let notice;
let runPlannedMutation;
let formattedRoot;
let unconfiguredRoot;
let keptByLegacyRoot;
let keptByLegacyPackage;
let keptByPackageRoot;
let keptByFieldPackage;
let legacyRoot;
let legacySource;
let legacyPlan;
let legacyMutation;
let baseline;
let increases;
let renamedBaseline;
let work;
beforeAll(async () => {
  work = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-lint-config-mutations-")),
  );
  withoutFlag = writeFlatRepo("without-flag");
  configBefore = fs.readFileSync(
    path.join(withoutFlag, "eslint.config.mjs"),
    "utf8",
  );
  packageBefore = fs.readFileSync(
    path.join(withoutFlag, "package.json"),
    "utf8",
  );
  const scanWithout = await scanEslintConfigs(withoutFlag);
  planWithout = eslintConfigMutationPlan(scanWithout, false);
  mutationWithout = await applyLintConfigMutation({
    repoRoot: withoutFlag,
    file: planWithout.file,
    exec,
    env,
  });

  const withFlag = writeFlatRepo("with-flag");
  const withFlagPackageJson = JSON.parse(
    fs.readFileSync(path.join(withFlag, "package.json"), "utf8"),
  );
  withFlagPackageJson.devDependencies = {
    "@types/node": "24.0.0",
    eslint: "9.0.0",
    "eslint-plugin-jest": "28.9.0",
    typescript: "5.0.0",
  };
  writeJson(withFlag, "package.json", withFlagPackageJson);
  const scanWith = await scanEslintConfigs(withFlag);
  mutationPlan = eslintConfigMutationPlan(scanWith, true);
  scopedPlan = addLintConfigFilesToPlan(emptyPlan, mutationPlan.metaFiles);
  migration = await applyLintConfigMutation({
    repoRoot: withFlag,
    file: mutationPlan.file,
    exec,
    env,
  });
  if (migration !== null) {
    migratedConfig = fs.readFileSync(
      path.join(withFlag, "eslint.config.mjs"),
      "utf8",
    );
    packageJson = JSON.parse(
      fs.readFileSync(path.join(withFlag, "package.json"), "utf8"),
    );
    devDependencyKeys = Object.keys(packageJson.devDependencies);
  }

  {
    // convert-units drops three rules; their reasons do not fit in 240 characters,
    // so the notice lists the rule names without truncating a reason mid-word.
    notice = migrationNotice("eslint.config.mjs", {
      source: "",
      carried: Array.from(
        { length: 16 },
        (_, index) => `vitest/r${String(index)}`,
      ),
      dropped: [
        {
          rule: "no-deprecated-functions",
          reason: "checks Jest API deprecations; Vitest has its own API",
        },
        { rule: "no-export", reason: "no @vitest/eslint-plugin equivalent" },
        {
          rule: "no-jasmine-globals",
          reason: "Jasmine globals do not exist in Vitest",
        },
      ],
    });
  }

  const writeFakePrettier = (root) => {
    const packagePath = path.join(root, "package.json");
    const packageJson = JSON.parse(fs.readFileSync(packagePath, "utf8"));
    packageJson.devDependencies.prettier = "3.0.0";
    fs.writeFileSync(packagePath, `${JSON.stringify(packageJson, null, 2)}\n`);
    writeJson(root, "node_modules/prettier/package.json", {
      name: "prettier",
      version: "3.0.0",
      bin: "bin.js",
    });
    fs.writeFileSync(
      path.join(root, "node_modules/prettier/bin.js"),
      `const fs = require("node:fs");
for (const arg of process.argv.slice(2)) {
  if (arg.startsWith("-") || arg === "auto") continue;
  fs.writeFileSync(arg, fs.readFileSync(arg, "utf8") + "// formatted by fake prettier\\n");
}
`,
    );
  };
  runPlannedMutation = async (root) => {
    const scan = await scanEslintConfigs(root);
    const plan = eslintConfigMutationPlan(scan, true);
    return applyLintConfigMutation({
      repoRoot: root,
      file: plan.file,
      exec: createExec(),
      env,
    });
  };

  formattedRoot = writeFlatRepo("formatted");
  writeFakePrettier(formattedRoot);
  fs.writeFileSync(path.join(formattedRoot, ".prettierrc"), "{}\n");

  unconfiguredRoot = writeFlatRepo("prettier-without-config");
  writeFakePrettier(unconfiguredRoot);

  keptByLegacyRoot = writeFlatRepo("kept-by-legacy");
  fs.writeFileSync(
    path.join(keptByLegacyRoot, ".eslintrc.js"),
    'module.exports = { extends: ["plugin:jest/recommended"] };\n',
  );
  keptByLegacyPackage = JSON.parse(
    fs.readFileSync(path.join(keptByLegacyRoot, "package.json"), "utf8"),
  );

  keptByPackageRoot = writeFlatRepo("kept-by-package-field");
  const keptPackagePath = path.join(keptByPackageRoot, "package.json");
  const keptPackage = JSON.parse(fs.readFileSync(keptPackagePath, "utf8"));
  keptPackage.eslintConfig = { extends: ["plugin:jest/recommended"] };
  fs.writeFileSync(
    keptPackagePath,
    `${JSON.stringify(keptPackage, null, 2)}\n`,
  );
  keptByFieldPackage = JSON.parse(fs.readFileSync(keptPackagePath, "utf8"));

  legacyRoot = path.join(work, "legacy");
  fs.mkdirSync(legacyRoot, { recursive: true });
  writeJson(legacyRoot, "package.json", {
    name: "legacy",
    private: true,
  });
  legacySource = `module.exports = {
  extends: ["plugin:jest/recommended"],
};
`;
  fs.writeFileSync(path.join(legacyRoot, ".eslintrc.js"), legacySource);
  const legacyScan = await scanEslintConfigs(legacyRoot);
  legacyPlan = eslintConfigMutationPlan(legacyScan, true);
  legacyMutation = await applyLintConfigMutation({
    repoRoot: legacyRoot,
    file: legacyPlan.file,
    exec,
    env,
  });

  baseline = new Map([["jest/valid-title", 2]]);
  increases = lintErrorIncreases(
    baseline,
    new Map([["vitest/valid-title", 3]]),
  );
  renamedBaseline = new Map([["jest/prefer-jest-mocked", 2]]);
});

afterAll(() => {
  if (work) fs.rmSync(work, { recursive: true, force: true });
});

test("lint-config-mutations: without flag the plan includes the opt-in notice", () => {
  assert.ok(
    planWithout.notices.includes(LINT_CONFIG_OPT_IN_NOTICE),
    `without flag: opt-in notice missing from ${JSON.stringify(planWithout.notices)}`,
  );
});

test("lint-config-mutations: without flag the opt-in notice stays within 240 characters", () => {
  assert.ok(
    LINT_CONFIG_OPT_IN_NOTICE.length <= 240,
    `without flag: notice is ${LINT_CONFIG_OPT_IN_NOTICE.length} characters`,
  );
});

test("lint-config-mutations: without flag no mutation runs", () => {
  assert.equal(mutationWithout, null, "without flag: mutation ran");
});

test("lint-config-mutations: without flag files stay unchanged", () => {
  assert.ok(
    fs.readFileSync(path.join(withoutFlag, "eslint.config.mjs"), "utf8") ===
      configBefore &&
      fs.readFileSync(path.join(withoutFlag, "package.json"), "utf8") ===
        packageBefore,
    "without flag: files changed",
  );
});

test("lint-config-mutations: with flag the mutation plan targets eslint.config.mjs", () => {
  assert.ok(
    mutationPlan.file === "eslint.config.mjs" &&
      mutationPlan.metaFiles.includes("eslint.config.mjs") &&
      mutationPlan.notices.length === 0,
    `with flag: unexpected mutation plan ${JSON.stringify(mutationPlan)}`,
  );
});

test("lint-config-mutations: with flag editable.meta includes eslint.config.mjs", () => {
  assert.ok(
    scopedPlan.editable.meta.includes("eslint.config.mjs"),
    `with flag: editable.meta is ${JSON.stringify(scopedPlan.editable.meta)}`,
  );
});

test("lint-config-mutations: with flag migration returns a mutation", () => {
  assert.ok(migration !== null, "with flag: migration returned null");
});

test("lint-config-mutations: with flag the rewritten config uses @vitest/eslint-plugin and the vitest ignore", () => {
  assert.ok(
    migratedConfig.includes('from "@vitest/eslint-plugin"') &&
      !migratedConfig.includes("eslint-plugin-jest") &&
      migratedConfig.includes("'vitest/valid-title'") &&
      !migratedConfig.includes("no-deprecated-functions"),
    `with flag: unexpected rewritten config:\n${migratedConfig}`,
  );
});

test("lint-config-mutations: with flag devDependencies use @vitest/eslint-plugin and preserve the version style", () => {
  assert.ok(
    packageJson.devDependencies["@vitest/eslint-plugin"] === "1.6.27" &&
      !Object.hasOwn(packageJson.devDependencies, "eslint-plugin-jest") &&
      JSON.stringify(devDependencyKeys) ===
        JSON.stringify([
          "@types/node",
          "@vitest/eslint-plugin",
          "eslint",
          "typescript",
        ]),
    `with flag: unexpected devDependencies ${JSON.stringify(packageJson.devDependencies)}`,
  );
});

test("lint-config-mutations: with flag the notice names dropped rules within 240 characters", () => {
  assert.ok(
    migration.notice.includes("jest/no-deprecated-functions") &&
      !migration.notice.includes("…") &&
      migration.notice.length <= 240,
    `with flag: unexpected notice (${String(migration.notice.length)} chars): ${migration.notice}`,
  );
});

test("lint-config-mutations: three dropped rules notice matches the full summary", () => {
  assert.equal(
    notice,
    "ESLint config updated: eslint.config.mjs now uses @vitest/eslint-plugin; 16 rules carried over; dropped (no Vitest equivalent): jest/no-deprecated-functions, jest/no-export, jest/no-jasmine-globals",
    `three dropped rules: unexpected notice (${String(notice.length)} chars): ${notice}`,
  );
});

test("lint-config-mutations: prettier configured migration returns a mutation", async () => {
  assert.ok(
    (await runPlannedMutation(formattedRoot)) !== null,
    "prettier configured: migration returned null",
  );
});

test("lint-config-mutations: prettier configured config is formatted", () => {
  assert.ok(
    fs
      .readFileSync(path.join(formattedRoot, "eslint.config.mjs"), "utf8")
      .includes("// formatted by fake prettier"),
    "prettier configured: config was not formatted",
  );
});

test("lint-config-mutations: prettier without config migration returns a mutation", async () => {
  assert.ok(
    (await runPlannedMutation(unconfiguredRoot)) !== null,
    "prettier without config: migration returned null",
  );
});

test("lint-config-mutations: prettier without config leaves the config unformatted", () => {
  assert.ok(
    !fs
      .readFileSync(path.join(unconfiguredRoot, "eslint.config.mjs"), "utf8")
      .includes("// formatted by fake prettier"),
    "prettier without config: config was formatted",
  );
});

test("lint-config-mutations: kept by legacy migration returns a mutation", async () => {
  assert.ok(
    (await applyLintConfigMutation({
      repoRoot: keptByLegacyRoot,
      file: eslintConfigMutationPlan(
        await scanEslintConfigs(keptByLegacyRoot),
        true,
      ).file,
      exec,
      env,
    })) !== null,
    "kept by legacy: migration returned null",
  );
});

test("lint-config-mutations: kept by legacy keeps eslint-plugin-jest", () => {
  assert.ok(
    Object.hasOwn(keptByLegacyPackage.devDependencies, "eslint-plugin-jest"),
    "kept by legacy: eslint-plugin-jest was removed",
  );
});

test("lint-config-mutations: kept by package field migration returns a mutation", async () => {
  assert.ok(
    (await applyLintConfigMutation({
      repoRoot: keptByPackageRoot,
      file: eslintConfigMutationPlan(
        await scanEslintConfigs(keptByPackageRoot),
        true,
      ).file,
      exec,
      env,
    })) !== null,
    "kept by package field: migration returned null",
  );
});

test("lint-config-mutations: kept by package field keeps eslint-plugin-jest", () => {
  assert.ok(
    Object.hasOwn(keptByFieldPackage.devDependencies, "eslint-plugin-jest"),
    "kept by package field: eslint-plugin-jest was removed",
  );
});

test("lint-config-mutations: legacy plan carries the legacy-config notice", () => {
  assert.ok(
    legacyPlan.file === null &&
      legacyPlan.notices.includes(
        ".eslintrc.js uses eslint-plugin-jest in a legacy ESLint config, which Parallel Blitz does not migrate.",
      ),
    `legacy: unexpected plan ${JSON.stringify(legacyPlan)}`,
  );
});

test("lint-config-mutations: legacy no mutation runs", () => {
  assert.equal(legacyMutation, null, "legacy: mutation ran");
});

test("lint-config-mutations: legacy config stays unchanged", () => {
  assert.equal(
    fs.readFileSync(path.join(legacyRoot, ".eslintrc.js"), "utf8"),
    legacySource,
    "legacy: config changed",
  );
});

test("lint-config-mutations: lint comparison equal mapped counts are not increases", () => {
  assert.equal(
    lintErrorIncreases(baseline, new Map([["vitest/valid-title", 2]])).length,
    0,
    "lint comparison: equal mapped counts were a stop",
  );
});

test("lint-config-mutations: lint comparison increased counts are reported with their baseline", () => {
  assert.ok(
    increases.length === 1 &&
      increases[0].rule === "vitest/valid-title" &&
      increases[0].baseline === 2,
    `lint comparison: unexpected increases ${JSON.stringify(increases)}`,
  );
});

test("lint-config-mutations: lint comparison a dropped rule is treated as absent after migration", () => {
  assert.equal(
    lintErrorIncreases(
      new Map([["jest/no-deprecated-functions", 2]]),
      new Map(),
    ).length,
    0,
    "lint comparison: a dropped rule was not treated as absent after migration",
  );
});

test("lint-config-mutations: lint comparison renamed rules are mapped", () => {
  assert.ok(
    lintErrorIncreases(
      renamedBaseline,
      new Map([["vitest/prefer-vi-mocked", 2]]),
    ).length === 0 &&
      lintErrorIncreases(
        renamedBaseline,
        new Map([["vitest/prefer-vi-mocked", 3]]),
      ).length === 1,
    "lint comparison: renamed rules were not mapped",
  );
});

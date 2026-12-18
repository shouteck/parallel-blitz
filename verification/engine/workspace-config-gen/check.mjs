import assert from "node:assert/strict";
import { test, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  discoverWorkspacePackages,
  generatePackageVitestConfig,
  generateRootVitestWorkspace,
} from "../../../dist/engine/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const parallelBlitzRoot = path.resolve(here, "..", "..", "..");
const cli = path.join(
  parallelBlitzRoot,
  "scripts",
  "generate-workspace-configs.mjs",
);
const base = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "pb-workspace-config-gen-")),
);

function write(file, contents) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
}

function read(file) {
  return fs.readFileSync(file, "utf8");
}

function runCli(args) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: parallelBlitzRoot,
    encoding: "utf8",
  });
}

function parseJsonOutput(result, label) {
  try {
    return JSON.parse(result.stdout);
  } catch (error) {
    throw new Error(
      `${label}: stdout was not JSON: ${error instanceof Error ? error.message : String(error)}\n${result.stdout}\n${result.stderr}`,
    );
  }
}

const repo = path.join(base, "repo");

function writeMonorepo() {
  write(
    path.join(repo, "pnpm-workspace.yaml"),
    `packages:
  - packages/*
`,
  );
  write(
    path.join(repo, "package.json"),
    `${JSON.stringify(
      {
        name: "demo-root",
        private: true,
        workspaces: { packages: ["packages/*"] },
      },
      null,
      2,
    )}\n`,
  );

  write(
    path.join(repo, "packages/leaf/package.json"),
    `${JSON.stringify(
      {
        name: "@demo/leaf",
        private: true,
        version: "0.0.0",
        scripts: { test: "jest" },
        devDependencies: { jest: "29.7.0" },
      },
      null,
      2,
    )}\n`,
  );
  write(
    path.join(repo, "packages/leaf/jest.config.js"),
    `import sharedConfig from './shared-jest.js';

export default {
  ...sharedConfig,
  testEnvironment: 'jsdom',
  testMatch: ['**/__tests__/**/*.test.ts?(x)'],
  setupFiles: ['./setup.js'],
  setupFilesAfterEnv: ['<rootDir>/setup-after.js'],
  clearMocks: true,
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
    '^@demo/cli$': '<rootDir>/src/cli-shim.ts',
    '^@style-mock$': '<rootDir>/test/styleMock.js',
  },
};
`,
  );
  write(path.join(repo, "packages/leaf/setup.js"), "");
  write(path.join(repo, "packages/leaf/setup-after.js"), "");
  write(path.join(repo, "packages/leaf/test/styleMock.js"), "");

  write(
    path.join(repo, "packages/cli/package.json"),
    `${JSON.stringify(
      {
        name: "@demo/cli",
        private: true,
        version: "0.0.0",
        scripts: { test: "jest --passWithNoTests" },
        dependencies: { "@demo/leaf": "workspace:*" },
        devDependencies: { jest: "29.7.0" },
        jest: {
          testEnvironment: "node",
          testMatch: ["**/*.test.ts"],
          moduleNameMapper: {
            "^@demo/leaf$": "<rootDir>/src/leaf-shim.ts",
            "^@app/(.*)$": "<rootDir>/src/$1",
          },
        },
      },
      null,
      2,
    )}\n`,
  );

  write(
    path.join(repo, "packages/done/package.json"),
    `${JSON.stringify(
      {
        name: "@demo/done",
        private: true,
        version: "0.0.0",
        scripts: { test: "vitest run" },
      },
      null,
      2,
    )}\n`,
  );
  write(
    path.join(repo, "packages/done/vitest.config.ts"),
    "// already migrated sentinel\nexport default {};\n",
  );
}

async function checkDiscovery() {
  const packages = await discoverWorkspacePackages(repo);
  const names = packages.map((pkg) => pkg.name);
  assert.deepEqual(
    names,
    ["@demo/cli", "@demo/done", "@demo/leaf"],
    `workspace package names mismatch: ${JSON.stringify(names)}`,
  );
  const byName = new Map(packages.map((pkg) => [pkg.name, pkg]));
  const leaf = byName.get("@demo/leaf");
  const cliPkg = byName.get("@demo/cli");
  const done = byName.get("@demo/done");
  assert.ok(
    leaf !== undefined && cliPkg !== undefined && done !== undefined,
    "discovery did not return all three demo packages",
  );
  if (leaf === undefined || cliPkg === undefined || done === undefined) return;
  assert.ok(
    leaf.dir === "packages/leaf" &&
      cliPkg.dir === "packages/cli" &&
      done.dir === "packages/done",
    `repo-relative package dirs mismatch: ${packages.map((pkg) => pkg.dir).join(",")}`,
  );
  assert.ok(
    leaf.isLeaf && !cliPkg.isLeaf && done.isLeaf,
    `leaf classification mismatch: leaf=${String(leaf.isLeaf)} cli=${String(cliPkg.isLeaf)} done=${String(done.isLeaf)}`,
  );
  assert.deepEqual(
    cliPkg.workspaceDeps,
    ["@demo/leaf"],
    `cli workspace deps mismatch: ${JSON.stringify(cliPkg.workspaceDeps)}`,
  );
  assert.ok(
    leaf.hasJestConfig && cliPkg.hasJestConfig && !done.hasJestConfig,
    "Jest config detection mismatch",
  );
  assert.ok(
    !leaf.hasVitestConfig && !cliPkg.hasVitestConfig && done.hasVitestConfig,
    "Vitest config detection mismatch",
  );
  const filtered = await discoverWorkspacePackages(repo, {
    filter: "@demo/cli",
  });
  assert.ok(
    filtered.length === 1 && filtered[0]?.name === "@demo/cli",
    `package name filter mismatch: ${JSON.stringify(filtered.map((pkg) => pkg.name))}`,
  );
}

async function checkPackageConfigGeneration() {
  const packages = await discoverWorkspacePackages(repo);
  const leaf = packages.find((pkg) => pkg.name === "@demo/leaf");
  assert.ok(leaf !== undefined, "leaf package missing for direct generation");
  if (leaf === undefined) return;
  const content = await generatePackageVitestConfig(leaf);
  const required = [
    "root: import.meta.dirname,",
    'cacheDir: path.join(import.meta.dirname, "node_modules/.vite"),',
    "preserveSymlinks: false,",
    'environment: "jsdom",',
    '"**/__tests__/**/*.test.ts?(x)",',
    '"**/node_modules/**",',
    '"**/dist/**",',
    '"**/__fixtures__/**",',
    '"@": path.resolve(import.meta.dirname, "src"),',
    '"@style-mock": path.resolve(import.meta.dirname, "test/styleMock.js"),',
    "clearMocks: true,",
  ];
  for (const fragment of required) {
    assert.ok(
      content.includes(fragment),
      `generated leaf config is missing ${fragment}:\n${content}`,
    );
  }
  assert.ok(
    content.indexOf('"setup.js",') < content.indexOf('"setup-after.js",') &&
      content.includes("setupFiles: ["),
    `setup file order was not preserved:\n${content}`,
  );
  assert.ok(
    !content.includes("@demo/cli") && !content.includes("cli-shim"),
    `generated leaf config aliases a sibling workspace package:\n${content}`,
  );
  assert.ok(
    !content.includes("@tinacms") && !content.includes("../"),
    `generated leaf config contains a non-hermetic source alias:\n${content}`,
  );

  const leafJestConfigPath = path.join(repo, "packages/leaf/jest.config.js");
  const originalLeafJestConfig = read(leafJestConfigPath);
  write(
    leafJestConfigPath,
    originalLeafJestConfig.replace(
      "  clearMocks: true,",
      "  clearMocks: true,\n  coverageThreshold: { global: { lines: 80, functions: 80 } },",
    ),
  );
  try {
    const covered = await generatePackageVitestConfig(leaf);
    assert.ok(
      covered.includes(
        '      reporter: ["lcov"],\n      thresholds: {\n        lines: 80,\n        functions: 80,\n      },',
      ),
      `coverageThreshold was not carried into the generated config:\n${covered}`,
    );
  } finally {
    write(leafJestConfigPath, originalLeafJestConfig);
  }

  const mapperRefusalCases = [
    {
      key: "^@outside/(.*)$",
      value: "<rootDir>/../../../outside/$1",
      message: "resolves outside the repository root",
    },
    {
      key: "^visual/(.*)$",
      value: "<rootDir>/visual/$10",
      message: "the mapper shape is unsupported",
    },
  ];
  for (const testCase of mapperRefusalCases) {
    write(
      leafJestConfigPath,
      originalLeafJestConfig.replace(
        "    '^@style-mock$': '<rootDir>/test/styleMock.js',",
        () =>
          `    '^@style-mock$': '<rootDir>/test/styleMock.js',
    '${testCase.key}': '${testCase.value}',`,
      ),
    );
    let refusal = null;
    try {
      await generatePackageVitestConfig(leaf);
    } catch (error) {
      refusal = error;
    }
    assert.ok(
      refusal instanceof Error &&
        refusal.message.includes(testCase.key) &&
        refusal.message.includes(testCase.message),
      `mapper refusal for ${testCase.key} was missing or unclear: ${refusal instanceof Error ? refusal.message : String(refusal)}`,
    );
  }
  write(leafJestConfigPath, originalLeafJestConfig);

  const root = generateRootVitestWorkspace(repo, [
    path.join(repo, "packages/leaf/vitest.config.ts"),
    path.join(repo, "packages/cli/vitest.config.ts"),
  ]);
  assert.equal(
    root,
    'export default [\n  "packages/cli/vitest.config.ts",\n  "packages/leaf/vitest.config.ts",\n];\n',
    `root workspace rendering mismatch:\n${root}`,
  );
}

function checkCliWriteAndIdempotence() {
  const dry = runCli([
    "--repo",
    repo,
    "--filter",
    "@demo/*",
    "--dry-run",
    "--json",
  ]);
  assert.equal(
    dry.status,
    0,
    `dry-run CLI expected exit 0, got ${String(dry.status)}\nstdout:\n${dry.stdout}\nstderr:\n${dry.stderr}`,
  );
  const dryJson = parseJsonOutput(dry, "dry-run");
  assert.ok(
    dryJson?.mode === "dry-run" &&
      !fs.existsSync(path.join(repo, "packages/leaf/vitest.config.ts")),
    "dry-run wrote a package config or did not report dry-run mode",
  );

  const leafOnly = runCli([
    "--repo",
    repo,
    "--filter",
    "@demo/*",
    "--leaf-only",
    "--dry-run",
    "--json",
  ]);
  const leafOnlyJson = parseJsonOutput(leafOnly, "leaf-only dry-run");
  const leafOnlyNames = (leafOnlyJson?.packages ?? []).map((row) => row.name);
  assert.ok(
    leafOnly.status === 0 &&
      leafOnlyNames.includes("@demo/leaf") &&
      leafOnlyNames.includes("@demo/done") &&
      !leafOnlyNames.includes("@demo/cli"),
    `--leaf-only selected the wrong packages: ${JSON.stringify(leafOnlyNames)}`,
  );

  const writeRun = runCli([
    "--repo",
    repo,
    "--filter",
    "@demo/*",
    "--write",
    "--json",
  ]);
  assert.equal(
    writeRun.status,
    0,
    `write CLI expected exit 0, got ${String(writeRun.status)}\nstdout:\n${writeRun.stdout}\nstderr:\n${writeRun.stderr}`,
  );
  const writeJson = parseJsonOutput(writeRun, "write");
  const names = (writeJson?.packages ?? []).map((row) => row.name);
  assert.deepEqual(
    names,
    ["@demo/cli", "@demo/done", "@demo/leaf"],
    `write package list mismatch: ${JSON.stringify(names)}`,
  );

  const cliConfigPath = path.join(repo, "packages/cli/vitest.config.ts");
  const leafConfigPath = path.join(repo, "packages/leaf/vitest.config.ts");
  const workspacePath = path.join(repo, "vitest.workspace.ts");
  for (const file of [cliConfigPath, leafConfigPath, workspacePath]) {
    assert.ok(
      fs.existsSync(file),
      `expected generated file is missing: ${file}`,
    );
  }
  const cliConfig = read(cliConfigPath);
  assert.ok(
    cliConfig.includes("root: import.meta.dirname,") &&
      cliConfig.includes("preserveSymlinks: false,") &&
      cliConfig.includes('"@app": path.resolve(import.meta.dirname, "src"),'),
    `generated cli config is not hermetic or lost its local alias:\n${cliConfig}`,
  );
  assert.ok(
    !cliConfig.includes("@demo/leaf") && !cliConfig.includes("leaf-shim"),
    `generated cli config aliases its sibling workspace package:\n${cliConfig}`,
  );
  assert.equal(
    read(workspacePath),
    'export default [\n  "packages/cli/vitest.config.ts",\n  "packages/done/vitest.config.ts",\n  "packages/leaf/vitest.config.ts",\n];\n',
    `generated root workspace mismatch:\n${read(workspacePath)}`,
  );
  assert.equal(
    read(path.join(repo, "packages/done/vitest.config.ts")),
    "// already migrated sentinel\nexport default {};\n",
    "pre-existing vitest config was overwritten",
  );

  const before = new Map(
    [cliConfigPath, leafConfigPath, workspacePath].map((file) => [
      file,
      read(file),
    ]),
  );
  const second = runCli([
    "--repo",
    repo,
    "--filter",
    "@demo/*",
    "--write",
    "--json",
  ]);
  assert.equal(
    second.status,
    0,
    `second write expected exit 0, got ${String(second.status)}\n${second.stderr}`,
  );
  for (const [file, content] of before) {
    assert.equal(read(file), content, `second write changed ${file}`);
  }
  const secondJson = parseJsonOutput(second, "second write");
  assert.equal(
    secondJson?.writeResult?.changed?.length,
    0,
    `second write was not a no-op: ${JSON.stringify(secondJson?.writeResult)}`,
  );

  const forced = runCli([
    "--repo",
    repo,
    "--filter",
    "@demo/*",
    "--write",
    "--force",
    "--json",
  ]);
  assert.equal(
    forced.status,
    0,
    `forced write expected exit 0, got ${String(forced.status)}\n${forced.stderr}`,
  );
  for (const [file, content] of before) {
    assert.equal(
      read(file),
      content,
      `forced write changed deterministic content in ${file}`,
    );
  }
}

async function checkWorkerPoolConstraint() {
  const packages = await discoverWorkspacePackages(repo);
  const leaf = packages.find((pkg) => pkg.name === "@demo/leaf");
  if (leaf === undefined)
    throw new Error("leaf package missing for worker pool");
  const unconstrained = await generatePackageVitestConfig(leaf);
  assert.ok(
    unconstrained.includes(
      "// Defaulting to Vitest worker pool; if you hit CI OOMs, set maxWorkers here.",
    ) && !unconstrained.includes("maxWorkers:"),
    `no CI worker limit should keep Vitest's default pool with the OOM note:\n${unconstrained}`,
  );

  const leafManifest = path.join(repo, "packages/leaf/package.json");
  const original = read(leafManifest);
  const manifest = JSON.parse(original);
  manifest.scripts.test = "jest --runInBand";
  write(leafManifest, `${JSON.stringify(manifest, null, 2)}\n`);
  const runInBandOnly = await generatePackageVitestConfig(leaf);
  assert.ok(
    runInBandOnly.includes(
      "// Defaulting to Vitest worker pool; if you hit CI OOMs, set maxWorkers here.",
    ) && !runInBandOnly.includes("maxWorkers:"),
    `--runInBand alone should keep Vitest's default pool:\n${runInBandOnly}`,
  );

  manifest.scripts.test = "jest -i";
  write(leafManifest, `${JSON.stringify(manifest, null, 2)}\n`);
  const shortRunInBand = await generatePackageVitestConfig(leaf);
  assert.equal(
    shortRunInBand,
    runInBandOnly,
    `-i should produce the same output as --runInBand:\n${shortRunInBand}`,
  );

  manifest.scripts.test = "jest --runInBand --maxWorkers=2";
  write(leafManifest, `${JSON.stringify(manifest, null, 2)}\n`);
  const runInBandCapped = await generatePackageVitestConfig(leaf);
  assert.ok(
    runInBandCapped.includes("maxWorkers: 2,") &&
      !runInBandCapped.includes("Defaulting to Vitest worker pool"),
    `--runInBand must not hide an explicit maxWorkers limit:\n${runInBandCapped}`,
  );

  // A local debug script never sizes CI; the tightest explicit CI limit
  // (circleci -w 2 over the workflow's --maxWorkers 4 and 50%) wins.
  manifest.scripts.test = "jest";
  manifest.scripts["test:debug"] =
    "node --inspect-brk node_modules/.bin/jest --runInBand";
  write(leafManifest, `${JSON.stringify(manifest, null, 2)}\n`);
  write(
    path.join(repo, ".github/workflows/ci.yml"),
    "jobs:\n  test:\n    steps:\n      - run: yarn test --maxWorkers 4\n      - run: npx jest --maxWorkers=50%\n",
  );
  write(
    path.join(repo, ".circleci/config.yml"),
    "jobs:\n  test:\n    steps:\n      - run: npx jest -w 2 --ci\n",
  );
  try {
    const constrained = await generatePackageVitestConfig(leaf);
    assert.ok(
      constrained.includes(
        "// Keeps the Jest worker limit your CI already sets (.circleci/config.yml:4).\n    maxWorkers: 2,",
      ) && !constrained.includes("Defaulting to Vitest worker pool"),
      `CI worker limit was not carried into maxWorkers:\n${constrained}`,
    );
    // Vitest 1 and 2 crash on maxWorkers below their CPU-derived minWorkers,
    // so a repo on them also gets a matching minWorkers; Vitest 4 must not.
    for (const [range, expectMin] of [
      ["^1.2.2", true],
      ["~2.1.9", true],
      ["^3.2.4", false],
      ["^4.1.12", false],
    ]) {
      write(
        leafManifest,
        `${JSON.stringify({ ...manifest, devDependencies: { ...manifest.devDependencies, vitest: range } }, null, 2)}\n`,
      );
      const versioned = await generatePackageVitestConfig(leaf);
      assert.ok(
        versioned.includes("minWorkers: 2,\n    maxWorkers: 2,") ===
          expectMin && versioned.includes("maxWorkers: 2,"),
        `vitest ${range} ${expectMin ? "needs" : "must not get"} minWorkers:\n${versioned}`,
      );
    }
  } finally {
    write(leafManifest, original);
    fs.rmSync(path.join(repo, ".github"), { recursive: true, force: true });
    fs.rmSync(path.join(repo, ".circleci"), { recursive: true, force: true });
  }
}

function writeRepoWithRootVitestConfig() {
  const rootRepo = path.join(base, "root-config-repo");
  write(
    path.join(rootRepo, "pnpm-workspace.yaml"),
    "packages:\n  - packages/*\n",
  );
  write(
    path.join(rootRepo, "package.json"),
    `${JSON.stringify({ name: "root-config-demo", private: true }, null, 2)}\n`,
  );
  write(
    path.join(rootRepo, "vitest.config.ts"),
    'import { defineConfig } from "vitest/config";\n\nexport default defineConfig({\n  test: {\n    include: ["tests/**/*.test.ts"],\n  },\n});\n',
  );
  write(
    path.join(rootRepo, "packages/app/package.json"),
    `${JSON.stringify(
      {
        name: "@root-config/app",
        private: true,
        version: "0.0.0",
        scripts: { test: "jest" },
        devDependencies: { jest: "29.7.0" },
        jest: { testMatch: ["**/*.test.ts"] },
      },
      null,
      2,
    )}\n`,
  );
  return rootRepo;
}

function checkRepoRootVitestConfigMode() {
  const rootRepo = writeRepoWithRootVitestConfig();
  const dry = runCli([
    "--repo",
    rootRepo,
    "--filter",
    "@root-config/app",
    "--dry-run",
  ]);
  assert.ok(
    dry.status === 0 &&
      dry.stdout.includes("Root workspace: kept repo's own root config"),
    `root-config dry-run did not report the kept root config mode:\n${dry.stdout}\n${dry.stderr}`,
  );
  const dryJsonRun = runCli([
    "--repo",
    rootRepo,
    "--filter",
    "@root-config/app",
    "--dry-run",
    "--json",
  ]);
  const dryJson = parseJsonOutput(dryJsonRun, "root-config dry-run");
  assert.ok(
    dryJson?.rootWorkspaceMode === "kept-root-config" &&
      dryJson.workspacePath === null &&
      !(dryJson.files ?? []).some((file) =>
        file.path.endsWith("vitest.workspace.ts"),
      ),
    `root-config dry-run JSON did not report kept mode or planned a workspace file:\n${dryJsonRun.stdout}`,
  );

  const writeRun = runCli([
    "--repo",
    rootRepo,
    "--filter",
    "@root-config/app",
    "--write",
    "--json",
  ]);
  assert.equal(
    writeRun.status,
    0,
    `root-config write expected exit 0, got ${String(writeRun.status)}\n${writeRun.stderr}`,
  );
  const configPath = path.join(rootRepo, "packages/app/vitest.config.ts");
  const config = read(configPath);
  for (const fragment of [
    "root: import.meta.dirname",
    "cacheDir:",
    "preserveSymlinks",
    'from "node:path"',
  ]) {
    assert.ok(
      !config.includes(fragment),
      `root-config package config should omit ${fragment}:\n${config}`,
    );
  }
  assert.ok(
    !fs.existsSync(path.join(rootRepo, "vitest.workspace.ts")),
    "root-config mode wrote vitest.workspace.ts",
  );
}

beforeAll(async () => {
  writeMonorepo();
});

test("workspace-config-gen: workspace discovery returns the demo packages", async () => {
  await checkDiscovery();
});

test("workspace-config-gen: package config generation writes the expected package configs", async () => {
  await checkPackageConfigGeneration();
});

test("workspace-config-gen: worker pool constraints are preserved", async () => {
  await checkWorkerPoolConstraint();
});

test("workspace-config-gen: CLI writes configs and is idempotent", () => {
  checkCliWriteAndIdempotence();
});

test("workspace-config-gen: repo root vitest config mode is kept", () => {
  checkRepoRootVitestConfigMode();
});

afterAll(() => {
  if (base) fs.rmSync(base, { recursive: true, force: true });
});

import assert from "node:assert/strict";
import { test, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  detectPretestBuildSteps,
  migrate,
  workspaceDependencyBuildCommand,
  workspaceDependencyBuildDisplay,
  PARALLEL_BLITZ_VERSION,
} from "../../../dist/runner/index.js";
import { renderPullRequestBody } from "../../../dist/runner/pr-body.js";

const ownTarball = `parallel-blitz-${PARALLEL_BLITZ_VERSION}.tgz`;
const assertSteps = (actual, expected, label) => {
  assert.deepEqual(
    actual,
    expected,
    `${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
  );
};
const packageText = (scripts) => `${JSON.stringify({ scripts }, null, 2)}\n`;
function npmCli() {
  const executableDir = path.dirname(process.execPath);
  const installRoot = path.dirname(executableDir);
  const candidates = [
    path.join(executableDir, "node_modules", "npm", "bin", "npm-cli.js"),
    path.join(installRoot, "lib", "node_modules", "npm", "bin", "npm-cli.js"),
    path.join(installRoot, "node_modules", "npm", "bin", "npm-cli.js"),
  ];
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (found === undefined) throw new Error("bundled npm-cli.js was not found");
  return found;
}
function runProcess(argv, cwd, timeoutMs = 15 * 60 * 1000) {
  const result = spawnSync(argv[0], argv.slice(1), {
    cwd,
    encoding: "utf8",
    shell: false,
    timeout: timeoutMs,
  });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `${argv.join(" ")} failed with exit ${String(result.status)}:\n${result.stderr || result.stdout}`,
    );
  }
  return result.stdout;
}
function git(repoRoot, args) {
  return runProcess(["git", ...args], repoRoot, 30_000);
}
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}
function fixturePackage(scripts) {
  return {
    name: "pretest-build-fixture",
    private: true,
    version: "0.0.0",
    type: "module",
    scripts,
    devDependencies: {
      "@types/jest": "29.5.14",
      jest: "29.7.0",
      "ts-jest": "29.1.2",
      typescript: "5.5.4",
    },
  };
}
let sharedLockfile = null;
function lockfileText() {
  if (sharedLockfile !== null) return sharedLockfile;
  const lockRoot = path.join(base, "lock-template");
  fs.mkdirSync(lockRoot, { recursive: true });
  writeJson(
    path.join(lockRoot, "package.json"),
    fixturePackage({ test: "jest" }),
  );
  runProcess(
    [
      process.execPath,
      npmCli(),
      "install",
      "--package-lock-only",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
    ],
    lockRoot,
  );
  sharedLockfile = fs.readFileSync(
    path.join(lockRoot, "package-lock.json"),
    "utf8",
  );
  return sharedLockfile;
}
function writeRepo(name, shape, { ignoreGenerated }) {
  const root = path.join(base, name);
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.mkdirSync(path.join(root, "scripts"), { recursive: true });
  const scripts = {
    test: "jest",
    "build:templates": "node scripts/build-templates.mjs",
    ...(shape === "hook"
      ? { pretest: "npm run build:templates" }
      : { validate: "npm run build:templates && npm test" }),
  };
  writeJson(path.join(root, "package.json"), fixturePackage(scripts));
  fs.writeFileSync(path.join(root, "package-lock.json"), lockfileText());
  fs.writeFileSync(
    path.join(root, ".gitignore"),
    `node_modules/\n${ignoreGenerated ? "src/generated.ts\n" : ""}`,
  );
  fs.writeFileSync(
    path.join(root, "jest.config.cjs"),
    `module.exports = {
  testEnvironment: "node",
  moduleFileExtensions: ["js", "ts"],
  testMatch: ["**/*.test.ts"],
  transform: {
    "^.+\\\\.ts$": "ts-jest",
  },
};
`,
  );
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    `${JSON.stringify(
      {
        compilerOptions: {
          types: ["jest"],
          noEmit: true,
          target: "ES2020",
          module: "ESNext",
          moduleResolution: "Bundler",
        },
      },
      null,
      2,
    )}\n`,
  );
  fs.writeFileSync(
    path.join(root, "scripts", "build-templates.mjs"),
    `import { writeFileSync } from "node:fs";

writeFileSync(
  new URL("../src/generated.ts", import.meta.url),
  'export const generatedValue = "ready";\\n',
);
`,
  );
  fs.writeFileSync(
    path.join(root, "src", "generated.test.ts"),
    `import { generatedValue } from "./generated";

test("generated module", () => {
  expect(generatedValue).toBe("ready");
});
`,
  );
  git(root, ["init", "-q"]);
  git(root, ["add", "."]);
  git(root, [
    "-c",
    "user.name=Parallel Blitz Verification",
    "-c",
    "user.email=parallel-blitz@example.com",
    "commit",
    "-q",
    "-m",
    "initial",
  ]);
  return root;
}
function migrationInput(repoRoot, extra = {}) {
  return {
    repoRoot,
    publish: { kind: "none" },
    ...extra,
  };
}
async function settleMigration(repoRoot, extra = {}) {
  try {
    return {
      report: await migrate(migrationInput(repoRoot, extra)),
      error: null,
    };
  } catch (error) {
    return { report: null, error };
  }
}
function refusalFacts(error) {
  if (typeof error !== "object" || error === null) {
    return { reason: "", detail: String(error) };
  }
  const row = error;
  return {
    reason: typeof row.reason === "string" ? row.reason : "",
    detail: error instanceof Error ? error.message : String(error),
  };
}
function expectGreen(report, label) {
  assert.ok(
    report !== null && report.outcome === "green",
    `${label}: expected a green outcome, got ${JSON.stringify(report)}`,
  );
  if (report === null) return;
  assert.ok(
    report.gates.length === 6 && report.gates.every((gate) => gate.pass),
    `${label}: expected all 6 gates to pass, got ${JSON.stringify(report.gates)}`,
  );
}
function changedFiles(repoRoot) {
  const tracked = git(repoRoot, ["diff", "--name-only"]);
  const untracked = git(repoRoot, [
    "ls-files",
    "--others",
    "--exclude-standard",
  ]);
  return new Set(
    `${tracked}\n${untracked}`
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== ""),
  );
}
let workspaceCommand;
let npmRefusal;
let caseA;
let outcomeA;
let outcomeBOff;
let factsBOff;
let caseBOn;
let outcomeBOn;
let outcomeC;
let factsC;
let withoutSteps;
let withEmptySteps;
let withSteps;
let base;
beforeAll(async () => {
  base = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-pretest-build-")),
  );
  const pnpmManager = {
    kind: "pnpm",
    runScript: (script) => ({
      argv: ["node", "pnpm.cjs", "run", script],
      env: {},
    }),
  };
  workspaceCommand = workspaceDependencyBuildCommand(pnpmManager, "@scope/pkg");
  npmRefusal = null;
  try {
    workspaceDependencyBuildCommand(
      {
        kind: "npm",
        runScript: () => ({ argv: ["npm", "run", "build"], env: {} }),
      },
      "@scope/pkg",
    );
  } catch (error) {
    npmRefusal = error;
  }

  assertSteps(
    detectPretestBuildSteps(
      packageText({
        test: "jest",
        pretest: "npm run hookbuild",
        hookbuild: "node hookbuild.mjs",
      }),
      "test",
      { includeChained: false },
    ),
    [{ script: "pretest", source: "hook" }],
    "(a) pretest hook without chained detection",
  );

  assertSteps(
    detectPretestBuildSteps(
      packageText({
        "test:coverage": "jest --coverage",
        "pretest:coverage": "npm run compile",
        compile: "node compile.mjs",
      }),
      "test:coverage",
      { includeChained: false },
    ),
    [{ script: "pretest:coverage", source: "hook" }],
    "(b) pretest:coverage hook",
  );

  const diff2htmlShape = packageText({
    test: "jest",
    "build:templates": "node scripts/build-templates.mjs",
    validate: "npm run build:templates && npm test",
  });
  assertSteps(
    detectPretestBuildSteps(diff2htmlShape, "test", {
      includeChained: false,
    }),
    [],
    "(c) chained build is opt-in",
  );
  assertSteps(
    detectPretestBuildSteps(diff2htmlShape, "test", { includeChained: true }),
    [{ script: "build:templates", source: "chained" }],
    "(d) chained diff2html-shaped build",
  );

  assertSteps(
    detectPretestBuildSteps(
      packageText({
        test: "jest",
        pretest: "node hook.mjs",
        first: "node first.mjs",
        second: "node second.mjs",
        validate:
          "npm run second && npm run first && npm run second && npm test",
      }),
      "test",
      { includeChained: true },
    ),
    [
      { script: "pretest", source: "hook" },
      { script: "second", source: "chained" },
      { script: "first", source: "chained" },
    ],
    "(e) hook first, then deduplicated chained steps left-to-right",
  );

  caseA = writeRepo("case-a-hook", "hook", { ignoreGenerated: true });
  fs.writeFileSync(path.join(caseA, ownTarball), "user tarball\n");
  outcomeA = await settleMigration(caseA);
  expectGreen(outcomeA.report, "(g) case A");

  const caseBOff = writeRepo("case-b-chained-off", "chained", {
    ignoreGenerated: true,
  });
  outcomeBOff = await settleMigration(caseBOff, {
    runPretestBuild: false,
  });
  factsBOff = refusalFacts(outcomeBOff.error);

  caseBOn = writeRepo("case-b-chained-on", "chained", {
    ignoreGenerated: true,
  });
  outcomeBOn = await settleMigration(caseBOn, { runPretestBuild: true });
  expectGreen(outcomeBOn.report, "(m) case B with the flag");

  const caseC = writeRepo("case-c-dirty", "hook", { ignoreGenerated: false });
  fs.writeFileSync(path.join(caseC, ownTarball), "user tarball\n");
  outcomeC = await settleMigration(caseC);
  factsC = refusalFacts(outcomeC.error);

  if (outcomeBOn.report !== null) {
    const evidence = {
      baselineTestCount: 1,
      vitestTestCount: 1,
      files: { codemod: [], pattern: [] },
      keptPackages: [],
      testCommand: "npm test",
      testFiles: 1,
      jestConfigFile: "jest.config.cjs",
      removedPackages: [],
      deletedFiles: [],
      docMentions: [],
    };
    withoutSteps = renderPullRequestBody(outcomeBOn.report, evidence);
    withEmptySteps = renderPullRequestBody(outcomeBOn.report, {
      ...evidence,
      pretestSteps: [],
    });
    withSteps = renderPullRequestBody(outcomeBOn.report, {
      ...evidence,
      pretestSteps: [
        "npm run build:templates",
        "npm run build:templates",
        "npm test",
      ],
    });
  }
});

afterAll(() => {
  if (base) fs.rmSync(base, { recursive: true, force: true });
});

test("pretest-build: (a0) workspace dependency build argv matches the pnpm filter command", () => {
  assert.deepEqual(
    workspaceCommand.argv.slice(-5),
    ["--filter", "@scope/pkg^...", "run", "--if-present", "build"],
    `(a0) workspace dependency build argv: ${JSON.stringify(workspaceCommand.argv)}`,
  );
});

test("pretest-build: (a1) workspace dependency build display matches the pnpm filter command", () => {
  assert.equal(
    workspaceDependencyBuildDisplay("@scope/pkg"),
    "pnpm --filter @scope/pkg^... run --if-present build",
    `(a1) workspace dependency build display: ${workspaceDependencyBuildDisplay("@scope/pkg")}`,
  );
});

test("pretest-build: (a2) npm workspace dependency build is out of scope", () => {
  assert.ok(
    npmRefusal?.reason === "out-of-scope" &&
      npmRefusal?.detail ===
        "workspace dependency builds are only run for pnpm workspaces",
    `(a2) npm workspace dependency build refusal: ${JSON.stringify(npmRefusal)}`,
  );
});

test("pretest-build: (f) case A succeeds", () => {
  assert.equal(
    outcomeA.error,
    null,
    `(f) case A failed: ${outcomeA.error instanceof Error ? (outcomeA.error.stack ?? outcomeA.error.message) : String(outcomeA.error)}`,
  );
});

test("pretest-build: (h) case A notices mention the pretest step", () => {
  assert.equal(
    outcomeA.report?.notices.some(
      (notice) =>
        notice.includes("Pre-test build step ran before the Jest baseline:") &&
        notice.includes("`npm run pretest`"),
    ),
    true,
    `(h) case A notices do not mention the pretest step: ${JSON.stringify(outcomeA.report?.notices)}`,
  );
});

test("pretest-build: (i) case A generates src/generated.ts", () => {
  assert.ok(
    fs.existsSync(path.join(caseA, "src", "generated.ts")),
    "(i) case A did not generate src/generated.ts",
  );
});

test("pretest-build: (j) case A generated file stays out of the git diff", () => {
  assert.ok(
    !changedFiles(caseA).has("src/generated.ts"),
    "(j) case A generated file appears in the git diff or changed files",
  );
});

test("pretest-build: (k) case B without the build still migrates and notes the failing Jest baseline", () => {
  assert.ok(
    outcomeBOff.report !== null &&
      outcomeBOff.report.outcome === "draft" &&
      outcomeBOff.report.notices.some((notice) =>
        notice.startsWith("Jest baseline:"),
      ),
    `(k) case B without the build: error ${factsBOff.reason}: ${factsBOff.detail}; notices ${JSON.stringify(outcomeBOff.report?.notices)}`,
  );
});

test("pretest-build: (l) case B with the flag succeeds", () => {
  assert.equal(
    outcomeBOn.error,
    null,
    `(l) case B with the flag failed: ${outcomeBOn.error instanceof Error ? (outcomeBOn.error.stack ?? outcomeBOn.error.message) : String(outcomeBOn.error)}`,
  );
});

test("pretest-build: (n) case B notices mention build:templates", () => {
  assert.equal(
    outcomeBOn.report?.notices.some(
      (notice) =>
        notice.includes("Pre-test build step ran before the Jest baseline:") &&
        notice.includes("`npm run build:templates`"),
    ),
    true,
    `(n) case B notices do not mention build:templates: ${JSON.stringify(outcomeBOn.report?.notices)}`,
  );
});

test("pretest-build: (o) case B generated file stays out of the git diff", () => {
  assert.ok(
    !changedFiles(caseBOn).has("src/generated.ts"),
    "(o) case B generated file appears in the git diff or changed files",
  );
});

test("pretest-build: (p) case C refuses pretest-build-dirty", () => {
  assert.ok(
    outcomeC.report === null && factsC.reason === "pretest-build-dirty",
    `(p) case C expected pretest-build-dirty, got reason ${factsC.reason}: ${factsC.detail}`,
  );
});

test("pretest-build: (q) case C dirty refusal names src/generated.ts", () => {
  assert.ok(
    factsC.detail.includes("src/generated.ts"),
    `(q) case C dirty refusal does not name src/generated.ts: ${factsC.detail}`,
  );
});

test("pretest-build: (q2) case C dirty refusal omits the ignored own tarball", () => {
  assert.ok(
    !factsC.detail.includes(ownTarball),
    `(q2) case C dirty refusal names the ignored own tarball: ${factsC.detail}`,
  );
});

test("pretest-build: (r) an empty pretestSteps array leaves the pull request body unchanged", () => {
  assert.equal(
    withEmptySteps,
    withoutSteps,
    "(r) an empty pretestSteps array changed the pull request body",
  );
});

test("pretest-build: (s) pretestSteps are rendered once between install and test", () => {
  assert.ok(
    withSteps.includes("```sh\nnpm ci\nnpm run build:templates\nnpm test\n```"),
    `(s) pretestSteps are not rendered once between install and test:\n${withSteps}`,
  );
});

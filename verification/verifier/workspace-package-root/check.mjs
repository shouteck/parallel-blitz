import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  compareTestParityRows,
  repairEachTitleParity,
  testKey,
} from "../../../dist/verifier/index.js";
import { runnerBin } from "../../../dist/verifier/shared.js";

import assert from "node:assert/strict";
import { test, beforeAll, afterAll } from "vitest";

let repo;
let packageRoot;
const file = "src/index.test.ts";

function write(filePath, contents) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, contents);
}

function execFile(argv, cwd, env, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(argv[0], argv.slice(1), {
      cwd,
      env,
      shell: false,
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr: String(error), timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
  });
}

const exec = {
  run: (req) => execFile([...req.argv], req.cwd, req.env, req.timeoutMs),
};

let jestBin;
let repaired;

function git(args) {
  const result = spawnSync("git", args, {
    cwd: repo,
    encoding: "utf8",
  });
  assert.equal(
    result.status,
    0,
    `git ${args.join(" ")} failed:
${result.stdout}${result.stderr}`,
  );
}

beforeAll(async () => {
  repo = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-workspace-package-root-")),
  );
  packageRoot = path.join(repo, "packages", "types");
  const source = `test.each([
  [],
])("preserves existing command arguments %j", (...args) => {});
`;
  write(path.join(packageRoot, file), source);
  write(
    path.join(repo, "node_modules/jest/package.json"),
    `${JSON.stringify({ name: "jest", version: "0.0.0", bin: { jest: "bin/jest.js" } })}
`,
  );
  write(path.join(repo, "node_modules/jest/bin/jest.js"), "");

  git(["init"]);
  git(["config", "user.email", "test@example.com"]);
  git(["config", "user.name", "Test"]);
  git(["add", "packages/types/src/index.test.ts"]);
  git(["commit", "-m", "initial"]);

  jestBin = await runnerBin(packageRoot, "jest");
  const jestTitle = "preserves existing command arguments %j";
  const vitestTitle = "preserves existing command arguments undefined";
  const jestKey = testKey({
    file,
    ancestors: [],
    title: jestTitle,
    ordinal: 0,
  });
  const vitestKey = testKey({
    file,
    ancestors: [],
    title: vitestTitle,
    ordinal: 0,
  });
  const jestTests = new Map([[jestKey, "passed"]]);
  const vitestTests = new Map([[vitestKey, "passed"]]);
  const initial = compareTestParityRows(jestTests, vitestTests);
  repaired = await repairEachTitleParity({
    repoRoot: packageRoot,
    baseline: jestTests,
    vitest: vitestTests,
    agentWrites: [],
    exec,
    env: { env: {} },
    problems: initial,
  });
});

afterAll(() => {
  if (repo) fs.rmSync(repo, { recursive: true, force: true });
});

test("workspace-package-root: runnerBin walks to the workspace root", () => {
  assert.equal(
    jestBin,
    path.join(repo, "node_modules", "jest", "bin", "jest.js"),
    `runnerBin did not walk to the workspace root: ${jestBin}`,
  );
});

test("workspace-package-root: baseline source is read below the git root", () => {
  assert.equal(
    repaired.problems.length,
    0,
    `baseline source was not read below the git root; problems remain: ${JSON.stringify(repaired.problems)}`,
  );
});

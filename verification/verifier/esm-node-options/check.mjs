import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { test } from "vitest";
import { captureBaseline, runVitest } from "../../../dist/verifier/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const work = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "pb-esm-node-options-")),
);
const nodeOptions = "--experimental-vm-modules";
const inheritedNodeOptions = "--no-warnings";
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

function isJestRequest(req) {
  const bin = typeof req.argv[1] === "string" ? req.argv[1] : "";
  return bin.replaceAll("\\", "/").endsWith("/jest/bin/jest.js");
}

function writeTypecheckSuccess(req) {
  fs.writeFileSync(
    req.argv[2],
    JSON.stringify({
      ok: true,
      typescriptVersion: "check-stub",
      configFile: "tsconfig.json",
      diagnostics: [],
      jestTypesConfigs: [],
    }),
  );
}

function baselineExec(seenNodeOptions) {
  return {
    run: async (req) => {
      if (req.argv[0] === "git" && req.argv.includes("ls-files")) {
        return { code: 0, stdout: "", stderr: "", timedOut: false };
      }
      if (path.basename(String(req.argv[1])) === "typecheck-probe.cjs") {
        writeTypecheckSuccess(req);
        return { code: 0, stdout: "", stderr: "", timedOut: false };
      }
      if (isJestRequest(req)) seenNodeOptions.push(req.env.NODE_OPTIONS);
      return execFile([...req.argv], req.cwd, req.env, req.timeoutMs);
    },
  };
}

function vitestExec(seenNodeOptions, seenArgs) {
  return {
    run: async (req) => {
      seenNodeOptions.push(req.env.NODE_OPTIONS);
      seenArgs.push(req.argv.slice(2));
      const outputArg = req.argv.find((arg) => arg.startsWith("--outputFile="));
      if (outputArg === undefined) {
        return {
          code: 1,
          stdout: "",
          stderr: "missing output",
          timedOut: false,
        };
      }
      fs.writeFileSync(
        outputArg.slice("--outputFile=".length),
        JSON.stringify({
          numTotalTests: 0,
          testResults: [],
          numAddedSnapshots: 0,
          numUpdatedSnapshots: 0,
          numUnmatchedSnapshots: 0,
        }),
      );
      return { code: 0, stdout: "", stderr: "", timedOut: false };
    },
  };
}

function planWith(jestNodeOptions, jestArgs = []) {
  return {
    testCommand: {
      env: {},
      jestArgs,
      coverage: false,
      ...(jestNodeOptions === undefined ? {} : { jestNodeOptions }),
    },
    editable: {
      tests: ["test/sum.test.js"],
      setup: [],
      snapshots: [],
      config: [],
      meta: [],
    },
  };
}

async function baselineResult(repoRoot, plan, exec, env) {
  try {
    return { baseline: await captureBaseline(repoRoot, plan, exec, env) };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

try {
  fs.cpSync(path.join(here, "fixture"), work, { recursive: true });
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const install = spawnSync(
    npm,
    ["install", "--no-audit", "--no-fund", "--ignore-scripts"],
    { cwd: work, encoding: "utf8" },
  );
  if (install.status !== 0)
    throw new Error(`npm install failed: ${install.stderr}`);

  const env = {
    env: { ...process.env, NODE_OPTIONS: inheritedNodeOptions },
  };
  const withOptionsSeen = [];
  const withOptions = await baselineResult(
    work,
    planWith(nodeOptions),
    baselineExec(withOptionsSeen),
    env,
  );
  test("esm-node-options: Jest baseline with jestNodeOptions passes", () => {
    assert.ok(
      withOptions.error === undefined,
      `Jest baseline with jestNodeOptions did not pass: ${withOptions.error ?? ""}`,
    );
  });
  if (withOptions.baseline !== undefined) {
    test("esm-node-options: baseline collects one test", () => {
      assert.ok(
        withOptions.baseline.tests.size === 1,
        `baseline saw ${String(withOptions.baseline.tests.size)} tests, expected 1`,
      );
    });
    test("esm-node-options: baseline test status is passed", () => {
      assert.ok(
        [...withOptions.baseline.tests.values()].every(
          (status) => status === "passed",
        ),
        "baseline test status was not passed",
      );
    });
  }
  test("esm-node-options: flagged Jest baseline makes three runs", () => {
    assert.ok(
      withOptionsSeen.length === 3,
      `Jest baseline made ${String(withOptionsSeen.length)} runs, expected 3`,
    );
  });
  test("esm-node-options: flagged Jest runs use the configured NODE_OPTIONS", () => {
    assert.ok(
      withOptionsSeen.every((value) => value === nodeOptions),
      `Jest NODE_OPTIONS values were ${JSON.stringify(withOptionsSeen)}, expected exactly ${JSON.stringify(nodeOptions)}`,
    );
  });
  const withoutOptionsSeen = [];
  const withoutOptions = await baselineResult(
    work,
    planWith(undefined),
    baselineExec(withoutOptionsSeen),
    env,
  );
  test("esm-node-options: Jest baseline without jestNodeOptions reports the failure", () => {
    const baseline = withoutOptions.baseline;
    assert.ok(
      baseline !== undefined &&
        (baseline.unavailable !== undefined ||
          (baseline.notes ?? []).some((note) => note.includes("under Jest"))),
      `unflagged Jest baseline did not report a failure: ${JSON.stringify(withoutOptions.error ?? baseline?.notes)}`,
    );
  });
  test("esm-node-options: unflagged Jest baseline makes three runs", () => {
    assert.ok(
      withoutOptionsSeen.length === 3,
      `unflagged Jest baseline made ${String(withoutOptionsSeen.length)} runs, expected 3`,
    );
  });
  test("esm-node-options: unflagged Jest runs inherit NODE_OPTIONS", () => {
    assert.ok(
      withoutOptionsSeen.every((value) => value === inheritedNodeOptions),
      `unflagged Jest NODE_OPTIONS values were ${JSON.stringify(withoutOptionsSeen)}, expected the inherited value`,
    );
  });
  const vitestNodeOptions = [];
  const vitestArgs = [];
  const vitest = await runVitest(
    work,
    planWith(nodeOptions, ["--runInBand", "--silent"]),
    vitestExec(vitestNodeOptions, vitestArgs),
    env,
  );
  test("esm-node-options: instrumented Vitest run exits zero", () => {
    assert.ok(
      vitest.exitCode === 0,
      `instrumented Vitest run exited ${String(vitest.exitCode)}`,
    );
  });
  test("esm-node-options: instrumented Vitest makes one run", () => {
    assert.ok(
      vitestNodeOptions.length === 1,
      `Vitest made ${String(vitestNodeOptions.length)} runs, expected 1`,
    );
  });
  test("esm-node-options: Vitest inherits only the inherited NODE_OPTIONS", () => {
    assert.ok(
      vitestNodeOptions.every((value) => value === inheritedNodeOptions),
      `Vitest NODE_OPTIONS values were ${JSON.stringify(vitestNodeOptions)}, expected only the inherited value`,
    );
  });
  const vitestArgv = vitestArgs[0] ?? [];
  test("esm-node-options: Vitest maps runInBand to serial args without maxWorkers", () => {
    assert.ok(
      vitestArgv.slice(0, 3).join(" ") === "run --silent --reporter=json" &&
        !vitestArgv.some(
          (arg) => arg === "--maxWorkers" || arg.startsWith("--maxWorkers="),
        ),
      `Vitest args with --runInBand were ${JSON.stringify(vitestArgv)}, expected run --silent without maxWorkers`,
    );
  });
} catch (error) {
  console.log(error instanceof Error ? error.message : String(error));
  ok = false;
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}

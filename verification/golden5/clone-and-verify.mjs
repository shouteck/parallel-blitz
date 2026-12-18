#!/usr/bin/env node
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const manifest = JSON.parse(
  await fs.readFile(new URL("./manifest.json", import.meta.url), "utf8"),
);
const args = process.argv.slice(2);
const runBaseline = args.includes("--baseline");
const keep = args.includes("--keep");
const onlyIndex = args.indexOf("--only");
const only = onlyIndex >= 0 ? args[onlyIndex + 1] : null;

function cmdQuote(value) {
  if (!/[\s"&|<>^]/.test(value)) return value;
  return `"${value.replaceAll('"', '""')}"`;
}

function spawnInput(argv) {
  if (process.platform === "win32" && argv[0].endsWith(".cmd")) {
    const command = argv.map(cmdQuote).join(" ");
    return [process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", command]];
  }
  return [argv[0], argv.slice(1)];
}

function execFile(argv, cwd, env = process.env, timeoutMs = 15 * 60 * 1000) {
  return new Promise((resolve) => {
    const [file, childArgs] = spawnInput(argv);
    const child = spawn(file, childArgs, {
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
    child.stdout.on("data", (x) => {
      stdout += x;
    });
    child.stderr.on("data", (x) => {
      stderr += x;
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

async function must(argv, cwd, label) {
  const result = await execFile(argv, cwd);
  if (result.code !== 0 || result.timedOut) {
    throw new Error(`${label} failed: ${result.stderr || result.stdout}`);
  }
  return result;
}

async function clonePinned(entry, parent) {
  const dir = path.join(parent, entry.repo.replace("/", "__"));
  await fs.mkdir(dir, { recursive: true });
  await must(["git", "init"], dir, "git init");
  await must(
    ["git", "remote", "add", "origin", `https://github.com/${entry.repo}.git`],
    dir,
    "git remote",
  );
  await must(
    ["git", "fetch", "--depth", "1", "origin", entry.sha],
    dir,
    "git fetch",
  );
  await must(
    ["git", "checkout", "--detach", "FETCH_HEAD"],
    dir,
    "git checkout",
  );
  const blob = await must(
    ["git", "show", `HEAD:${entry.lockfile}`],
    dir,
    "git show lockfile",
  );
  const hash = createHash("sha256").update(blob.stdout, "utf8").digest("hex");
  if (hash !== entry.lockfileSha256)
    throw new Error(`${entry.repo}: lockfile hash mismatch`);
  return dir;
}

function executable(name) {
  return process.platform === "win32" && ["npm", "npx"].includes(name)
    ? `${name}.cmd`
    : name;
}

async function yarnRelease(dir) {
  const yarnDir = path.join(dir, ".yarn", "releases");
  try {
    const release = (await fs.readdir(yarnDir)).find((x) => x.endsWith(".cjs"));
    return release ? path.join(yarnDir, release) : null;
  } catch {
    return null;
  }
}

async function install(entry, dir) {
  if (entry.lockfile === "package-lock.json") {
    return must(
      [executable("npm"), "ci", "--ignore-scripts", "--no-audit", "--no-fund"],
      dir,
      "npm ci",
    );
  }
  if (entry.lockfile === "pnpm-lock.yaml") {
    const pkg = JSON.parse(
      await fs.readFile(path.join(dir, "package.json"), "utf8"),
    );
    const packageManager =
      typeof pkg.packageManager === "string" ? pkg.packageManager : "";
    const version = packageManager.startsWith("pnpm@")
      ? packageManager.slice("pnpm@".length).split("+")[0]
      : "8.15.9";
    return must(
      [
        executable("npx"),
        "--yes",
        `pnpm@${version}`,
        "install",
        "--frozen-lockfile",
        "--ignore-scripts",
      ],
      dir,
      "pnpm install",
    );
  }
  const release = await yarnRelease(dir);
  if (release) {
    return must(
      [
        process.execPath,
        release,
        "install",
        "--immutable",
        "--mode=skip-build",
      ],
      dir,
      "yarn install",
    );
  }
  return must(
    [
      executable("npx"),
      "--yes",
      "yarn@1.22.22",
      "install",
      "--frozen-lockfile",
      "--ignore-scripts",
    ],
    dir,
    "yarn install",
  );
}

async function writeYarnShim(parent, dir) {
  const release = await yarnRelease(dir);
  if (!release) return null;
  const shimDir = path.join(parent, "yarn-shim");
  await fs.mkdir(shimDir, { recursive: true });
  const cmd = `@echo off\r\n"${process.execPath}" "${release}" %*\r\n`;
  const sh = `#!/bin/sh\nexec "${process.execPath}" "${release}" "$@"\n`;
  await fs.writeFile(path.join(shimDir, "yarn.cmd"), cmd);
  await fs.writeFile(path.join(shimDir, "yarn"), sh, { mode: 0o755 });
  return shimDir;
}

function execPort() {
  return {
    run: (req) => execFile([...req.argv], req.cwd, req.env, req.timeoutMs),
  };
}

const temp = await fs.mkdtemp(
  path.join(os.tmpdir(), "parallel-blitz-golden5-"),
);
const rows = [];
try {
  const entries = only
    ? manifest.repos.filter(
        (entry) => entry.repo === only || entry.role === only,
      )
    : manifest.repos;
  if (entries.length === 0)
    throw new Error(`no Golden 5 manifest entry matches ${only}`);
  for (const entry of entries) {
    const dir = await clonePinned(entry, temp);
    const row = {
      repo: entry.repo,
      sha: entry.sha,
      dir,
      cloned: true,
      lockfileHash: true,
    };
    if (runBaseline) {
      const shim = await writeYarnShim(
        path.join(temp, `${entry.role}-shim`),
        dir,
      );
      const env = {
        ...process.env,
        CI: "true",
        NODE_ENV: "test",
      };
      if (shim) env.PATH = `${shim}${path.delimiter}${env.PATH ?? ""}`;
      const [
        { captureBaseline },
        { planMigration },
        { assertCiNodeVersionsInScope },
      ] = await Promise.all([
        import(
          pathToFileURL(path.join(root, "dist", "verifier", "index.js")).href
        ),
        import(
          pathToFileURL(path.join(root, "dist", "engine", "index.js")).href
        ),
        import(
          pathToFileURL(path.join(root, "dist", "runner", "preflight.js")).href
        ),
      ]);
      try {
        await assertCiNodeVersionsInScope(dir);
        row.ciNodeInScope = true;
        const plan = await planMigration(dir);
        row.planMigration = true;
        row.plannedTests = plan.editable.tests.length;
        row.plannedTestsPositive = plan.editable.tests.length > 0;
        row.testCommand = plan.testCommand;
        await install(entry, dir);
        const baseline = await captureBaseline(dir, plan, execPort(), { env });
        row.tests = baseline.tests.size;
        row.expectedTests = entry.expectedTests;
        row.countMatches = baseline.tests.size === entry.expectedTests;
        row.runtimesMs = baseline.runtimesMs;
        row.tsDiagnostics = baseline.tsDiagnostics.length;
        row.green =
          row.countMatches === true && row.plannedTestsPositive === true;
      } catch (error) {
        row.green = false;
        row.error = (
          error instanceof Error ? error.message : String(error)
        ).slice(0, 1000);
      }
    } else {
      const cli = path.join(root, "dist", "cli", "index.js");
      row.cliPresent = await fs.access(cli).then(
        () => true,
        () => false,
      );
      row.note = row.cliPresent
        ? "CLI artifact exists, but Runner migration is not part of clone-only validation"
        : "CLI not built yet; clone and manifest validation complete";
    }
    rows.push(row);
    console.log(JSON.stringify(row));
    if (runBaseline && !row.green) {
      process.exitCode = 1;
      break;
    }
  }
  console.log(
    JSON.stringify(
      { schema: "parallel-blitz/golden5-result@1", rows },
      null,
      2,
    ),
  );
} finally {
  if (!keep) await fs.rm(temp, { recursive: true, force: true });
  else console.error(`kept ${temp}`);
}

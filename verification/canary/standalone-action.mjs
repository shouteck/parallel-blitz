import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const actionDir = path.join(root, "action");
const failures = [];

function check(condition, message, detail = "") {
  if (condition) {
    console.log(`PASS ${message}`);
  } else {
    failures.push(message);
    console.error(`FAIL ${message}${detail === "" ? "" : `\n${detail}`}`);
  }
}

function assertNoNodeModulesAbove(dir) {
  let current = path.resolve(dir);
  for (;;) {
    if (existsSync(path.join(current, "node_modules"))) {
      throw new Error(
        `node_modules exists above the standalone copy: ${current}`,
      );
    }
    const parent = path.dirname(current);
    if (parent === current) return;
    current = parent;
  }
}

function run(argv, options = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(argv[0], argv.slice(1), {
      cwd: options.cwd,
      env: options.env ?? process.env,
      shell: false,
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(
      () => {
        child.kill("SIGTERM");
      },
      options.timeoutMs ?? 10 * 60 * 1000,
    );
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolvePromise({ code, signal, stdout, stderr });
    });
  });
}

function npmCli() {
  const executableDir = path.dirname(process.execPath);
  const installRoot = path.dirname(executableDir);
  const candidates = [
    path.join(executableDir, "node_modules", "npm", "bin", "npm-cli.js"),
    path.join(installRoot, "lib", "node_modules", "npm", "bin", "npm-cli.js"),
    path.join(installRoot, "node_modules", "npm", "bin", "npm-cli.js"),
  ];
  const found = candidates.find((candidate) => existsSync(candidate));
  if (found === undefined) throw new Error("bundled npm-cli.js was not found");
  return found;
}

function npxCli() {
  const candidate = path.join(path.dirname(npmCli()), "npx-cli.js");
  if (!existsSync(candidate))
    throw new Error("bundled npx-cli.js was not found");
  return candidate;
}

async function pnpmPack(destination) {
  let result;
  try {
    result = await run(["pnpm", "pack", "--pack-destination", destination], {
      cwd: root,
      timeoutMs: 120_000,
    });
  } catch {
    result = await run(
      [
        process.execPath,
        npxCli(),
        "--yes",
        "pnpm@12.23.0",
        "pack",
        "--pack-destination",
        destination,
      ],
      { cwd: root, timeoutMs: 120_000 },
    );
  }
  if (result.code !== 0) {
    throw new Error(`pnpm pack failed: ${result.stderr}`);
  }
}

async function installTarball(tarball, installDir) {
  await mkdir(installDir, { recursive: true });
  const result = await run(
    [
      process.execPath,
      npmCli(),
      "install",
      "--no-save",
      tarball,
      "--prefix",
      installDir,
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
    ],
    { cwd: root, timeoutMs: 120_000 },
  );
  if (result.code !== 0) {
    throw new Error(`packed tarball install failed: ${result.stderr}`);
  }
}

async function extractTarball(tarball, destination) {
  await mkdir(destination, { recursive: true });
  const result = await run(
    ["tar", "--force-local", "-xzf", tarball, "-C", destination],
    {
      timeoutMs: 30_000,
    },
  );
  if (result.code !== 0) {
    throw new Error(`tarball extraction failed: ${result.stderr}`);
  }
}

async function collectFiles(dir) {
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const absolute = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(absolute)));
    } else if (entry.isFile()) {
      files.push(absolute);
    }
  }
  return files;
}

async function windowsPathsInTree(dir) {
  const needles = [Buffer.from("C:/Users"), Buffer.from("C:\\Users")];
  const matches = [];
  for (const file of await collectFiles(dir)) {
    const content = await readFile(file);
    if (needles.some((needle) => content.includes(needle))) {
      matches.push(path.relative(dir, file));
    }
  }
  return matches;
}

async function writeFixtureFile(dir, file, text) {
  const absolute = path.join(dir, file);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, text, "utf8");
}

async function git(dir, args) {
  const result = await run(["git", ...args], { cwd: dir, timeoutMs: 30_000 });
  if (result.code !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }
}

async function createFixtureTemplate(dir) {
  await mkdir(dir, { recursive: true });
  await writeFixtureFile(
    dir,
    "package.json",
    `${JSON.stringify(
      {
        name: "standalone-fixture",
        private: true,
        version: "0.0.0",
        scripts: { test: "jest" },
        devDependencies: { jest: "29.7.0", typescript: "5.5.4" },
      },
      null,
      2,
    )}\n`,
  );
  await writeFixtureFile(
    dir,
    "jest.config.js",
    'module.exports = {\n  testEnvironment: "node",\n};\n',
  );
  await writeFixtureFile(
    dir,
    "tsconfig.json",
    '{"compilerOptions":{"target":"es2022","module":"commonjs"}}\n',
  );
  await writeFixtureFile(
    dir,
    "test/basic.test.js",
    'describe("basic", () => {\n  it("works", () => {\n    const fn = jest.fn(() => 4);\n    expect(fn()).toBe(4);\n  });\n});\n',
  );
  await writeFixtureFile(
    dir,
    ".github/workflows/ci.yml",
    "name: ci\non: [push]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/setup-node@v4\n        with:\n          node-version: 22\n",
  );
  await writeFixtureFile(dir, ".gitignore", "node_modules/\n");
  const lock = await run(
    [
      process.execPath,
      npmCli(),
      "install",
      "--package-lock-only",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
    ],
    { cwd: dir, timeoutMs: 120_000 },
  );
  if (lock.code !== 0) {
    throw new Error(`fixture lockfile generation failed: ${lock.stderr}`);
  }
  await git(dir, ["init", "-q"]);
  await git(dir, ["config", "user.email", "standalone@example.com"]);
  await git(dir, ["config", "user.name", "standalone"]);
  await git(dir, ["add", "."]);
  await git(dir, ["commit", "-qm", "fixture"]);
}

async function commitStopFixture(dir) {
  await writeFixtureFile(
    dir,
    "test/basic.test.js",
    'jest.mock("virtual-answer", () => ({ answer: 42 }), { virtual: true });\n\ndescribe("virtual mock", () => {\n  it("uses the virtual module", () => {\n    let answer;\n    jest.isolateModules(() => {\n      answer = require("virtual-answer").answer;\n    });\n    expect(answer).toBe(42);\n  });\n});\n',
  );
  await git(dir, ["add", "test/basic.test.js"]);
  await git(dir, ["commit", "-qm", "stop fixture"]);
}

function migrationEnv() {
  const env = { ...process.env };
  delete env.GITHUB_TOKEN;
  return env;
}

function parseJsonReport(result) {
  try {
    return JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1) ?? "");
  } catch {
    return null;
  }
}

async function runMigrationBundle(bundle, cwd) {
  const result = await run([process.execPath, bundle], {
    cwd,
    env: migrationEnv(),
    timeoutMs: 10 * 60 * 1000,
  });
  return { result, report: parseJsonReport(result) };
}

async function runPackedMigration(installDir, cwd) {
  const bin = path.join(installDir, "node_modules", ".bin", "parallel-blitz");
  const argv =
    process.platform === "win32" ? ["bash", bin, "--json"] : [bin, "--json"];
  const result = await run(argv, {
    cwd,
    env: migrationEnv(),
    timeoutMs: 10 * 60 * 1000,
  });
  return { result, report: parseJsonReport(result) };
}

const temp = await mkdtemp(path.join(tmpdir(), "parallel-blitz-action-"));
const temporaryEntry = path.join(actionDir, ".standalone-entry.mjs");
try {
  const copiedAction = path.join(temp, "action-copy");
  await mkdir(copiedAction, { recursive: true });
  await cp(
    path.join(actionDir, "index.js"),
    path.join(copiedAction, "index.js"),
  );
  await cp(
    path.join(actionDir, "playbook"),
    path.join(copiedAction, "playbook"),
    {
      recursive: true,
    },
  );

  assertNoNodeModulesAbove(copiedAction);
  const entries = await readFile(path.join(copiedAction, "index.js"), "utf8");
  check(entries.length > 0, "copied action index is readable");

  const envWithoutToken = { ...process.env };
  delete envWithoutToken.GITHUB_TOKEN;
  const boot = await run([process.execPath, "index.js"], {
    cwd: copiedAction,
    env: envWithoutToken,
    timeoutMs: 30_000,
  });
  check(
    boot.code !== 0 && boot.stderr.includes("--pr needs GITHUB_TOKEN"),
    "standalone action starts outside the repository and reaches the CLI",
    `exit=${String(boot.code)}\nstdout=${boot.stdout}\nstderr=${boot.stderr}`,
  );

  const { bundleAction } = await import(
    new URL("../../action/build.mjs", import.meta.url)
  );
  await writeFile(
    temporaryEntry,
    'const { runCli } = await import("../dist/cli/run.js");\nprocess.exitCode = await runCli([\n  process.argv[0] ?? "node",\n  "parallel-blitz",\n  "--json",\n]);\n',
    "utf8",
  );
  const migrationBundleDir = path.join(temp, "migrate-bundle");
  await mkdir(migrationBundleDir, { recursive: true });
  await cp(
    path.join(actionDir, "playbook"),
    path.join(migrationBundleDir, "playbook"),
    { recursive: true },
  );
  const migrationBundle = path.join(migrationBundleDir, "migrate-entry.js");
  await bundleAction(temporaryEntry, migrationBundle);
  await rm(temporaryEntry, { force: true });

  const template = path.join(temp, "fixture-template");
  await createFixtureTemplate(template);
  const green = path.join(temp, "fixture-green");
  const stop = path.join(temp, "fixture-stop");
  const packed = path.join(temp, "fixture-packed");
  await cp(template, green, { recursive: true });
  await cp(template, stop, { recursive: true });
  await cp(template, packed, { recursive: true });
  await commitStopFixture(stop);

  const packDir = path.join(temp, "pack");
  await mkdir(packDir, { recursive: true });
  await pnpmPack(packDir);
  const tarballs = (await readdir(packDir)).filter((file) =>
    file.endsWith(".tgz"),
  );
  check(
    tarballs.length === 1,
    "pnpm pack produces one tarball",
    tarballs.join(", "),
  );
  const tarball =
    tarballs.length === 1 ? path.join(packDir, tarballs[0]) : null;

  let packedInstallDir = null;
  if (tarball !== null) {
    const extracted = path.join(temp, "pack-contents");
    await extractTarball(tarball, extracted);
    const windowsPaths = await windowsPathsInTree(extracted);
    check(
      windowsPaths.length === 0,
      "packed tarball contains no local Windows paths",
      windowsPaths.join("\n"),
    );
    packedInstallDir = path.join(temp, "packed-install");
    await installTarball(tarball, packedInstallDir);
  }

  const greenRun = await runMigrationBundle(migrationBundle, green);
  check(
    greenRun.result.code === 0 && greenRun.report?.outcome === "green",
    "standalone migrate bundle is green end to end on the simple fixture without an API key",
    `exit=${String(greenRun.result.code)}\nstdout=${greenRun.result.stdout}\nstderr=${greenRun.result.stderr}`,
  );

  const stopRun = await runMigrationBundle(migrationBundle, stop);
  const stopReason = stopRun.report?.stopped?.[0]?.reason ?? "";
  check(
    stopRun.result.code === 2 &&
      stopRun.report?.outcome === "draft" &&
      stopRun.report?.stopped?.length === 1 &&
      stopReason.includes("virtual module mock"),
    "standalone migrate bundle reaches a playbook stop rule without a model call",
    `exit=${String(stopRun.result.code)}\nstdout=${stopRun.result.stdout}\nstderr=${stopRun.result.stderr}`,
  );
  const stoppedFile = stopRun.report?.stopped?.[0]?.file;
  const stoppedSource =
    stoppedFile === undefined
      ? ""
      : await readFile(path.join(stop, stoppedFile), "utf8").catch(() => "");
  check(
    stoppedSource.startsWith("// TODO(parallel-blitz): ") &&
      stoppedSource.includes("vi."),
    "a file that still fails stays migrated, marked with a TODO(parallel-blitz) comment",
    stoppedSource.slice(0, 400),
  );
  if (packedInstallDir !== null) {
    const packedRun = await runPackedMigration(packedInstallDir, packed);
    check(
      packedRun.result.code === 0 && packedRun.report?.outcome === "green",
      "installed packed tarball runs migrate green end to end",
      `exit=${String(packedRun.result.code)}\nstdout=${packedRun.result.stdout}\nstderr=${packedRun.result.stderr}`,
    );
  }
} finally {
  await rm(temporaryEntry, { force: true });
  await rm(temp, { recursive: true, force: true });
}

if (failures.length > 0) {
  console.error(`standalone-action: FAIL (${failures.length} failures)`);
  process.exit(1);
}
console.log("standalone-action: PASS");

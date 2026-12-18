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

// Only a guard against a hung command, never a speed bar.
const HANG_GUARD_MS = 15 * 60 * 1000;

const root = fileURLToPath(new URL("../..", import.meta.url));
const failures = [];

function check(condition, message, detail = "") {
  if (condition) {
    console.log(`PASS ${message}`);
  } else {
    failures.push(message);
    console.error(`FAIL ${message}${detail === "" ? "" : `\n${detail}`}`);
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
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
    }, options.timeoutMs ?? HANG_GUARD_MS);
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
      timeoutMs: HANG_GUARD_MS,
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
      { cwd: root, timeoutMs: HANG_GUARD_MS },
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
    { cwd: root, timeoutMs: HANG_GUARD_MS },
  );
  if (result.code !== 0) {
    throw new Error(`packed tarball install failed: ${result.stderr}`);
  }
}

async function extractTarball(tarball, destination) {
  await mkdir(destination, { recursive: true });
  // Run from the tarball's folder and pass its bare name: GNU tar reads a
  // "C:" archive path as a remote host, and the usual fix (--force-local)
  // is rejected by bsdtar, the tar of macOS and Windows.
  const result = await run(
    ["tar", "-xzf", path.basename(tarball), "-C", destination],
    {
      cwd: path.dirname(tarball),
      timeoutMs: HANG_GUARD_MS,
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
  const result = await run(["git", ...args], {
    cwd: dir,
    timeoutMs: HANG_GUARD_MS,
  });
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
    { cwd: dir, timeoutMs: HANG_GUARD_MS },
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

async function runPackedMigration(installDir, cwd) {
  const bin = path.join(installDir, "node_modules", ".bin", "parallel-blitz");
  const argv =
    process.platform === "win32" ? ["bash", bin, "--json"] : [bin, "--json"];
  const result = await run(argv, {
    cwd,
    env: migrationEnv(),
    timeoutMs: HANG_GUARD_MS,
  });
  return { result, report: parseJsonReport(result) };
}

const temp = await mkdtemp(path.join(tmpdir(), "parallel-blitz-packed-"));
try {
  const template = path.join(temp, "fixture-template");
  await createFixtureTemplate(template);
  const green = path.join(temp, "fixture-green");
  const stop = path.join(temp, "fixture-stop");
  await cp(template, green, { recursive: true });
  await cp(template, stop, { recursive: true });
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
  if (tarballs.length !== 1) throw new Error("no single tarball to install");
  const tarball = path.join(packDir, tarballs[0]);
  const extracted = path.join(temp, "pack-contents");
  await extractTarball(tarball, extracted);
  const windowsPaths = await windowsPathsInTree(extracted);
  check(
    windowsPaths.length === 0,
    "packed tarball contains no local Windows paths",
    windowsPaths.join("\n"),
  );
  const installDir = path.join(temp, "packed-install");
  await installTarball(tarball, installDir);

  const greenRun = await runPackedMigration(installDir, green);
  check(
    greenRun.result.code === 0 && greenRun.report?.outcome === "green",
    "installed packed CLI migrates the simple fixture green end to end",
    `exit=${String(greenRun.result.code)}\nstdout=${greenRun.result.stdout}\nstderr=${greenRun.result.stderr}`,
  );

  const stopRun = await runPackedMigration(installDir, stop);
  const stopReason = stopRun.report?.stopped?.[0]?.reason ?? "";
  check(
    stopRun.result.code === 2 &&
      stopRun.report?.outcome === "draft" &&
      stopRun.report?.stopped?.length === 1 &&
      stopReason.includes("virtual module mock"),
    "installed packed CLI reaches a playbook stop rule",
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
} finally {
  await rm(temp, { recursive: true, force: true });
}

if (failures.length > 0) {
  console.error(`packed-cli: FAIL (${failures.length} failures)`);
  process.exit(1);
}
console.log("packed-cli: PASS");

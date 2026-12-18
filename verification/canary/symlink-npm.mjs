// node verification/canary/symlink-npm.mjs — Linux/macOS resolution proof:
// Node sits alone in an empty folder; npm, npx and corepack reach the process
// only as symlinks in another folder. An npm and a pnpm fixture both migrate.
import { execFileSync, execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

if (process.platform === "win32") {
  console.log("symlink-npm: posix-only proof, skipped");
  process.exit(0);
}
const root = process.cwd();
const work = fs.mkdtempSync(path.join(os.tmpdir(), "pb-symlink-"));
const failed = [];

// bare node in a bare installation layout: bin/node with lib/node_modules
// present (npm infers <prefix>/lib from where node lies), nothing else beside it
const prefixDir = path.join(work, "prefix");
const bareDir = path.join(prefixDir, "bin");
fs.mkdirSync(path.join(prefixDir, "lib", "node_modules"), { recursive: true });
fs.mkdirSync(bareDir, { recursive: true });
const bareNode = path.join(bareDir, "node");
fs.copyFileSync(process.execPath, bareNode);
fs.chmodSync(bareNode, 0o755);

// the link farm: symlinks whose targets are the real cli.js files
const linkDir = path.join(work, "links");
fs.mkdirSync(linkDir);
const nodeDir = path.dirname(process.execPath);
const npmCli = [
  path.join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js"),
  path.join(
    path.dirname(nodeDir),
    "lib",
    "node_modules",
    "npm",
    "bin",
    "npm-cli.js",
  ),
].find((c) => fs.existsSync(c));
const corepackJs = [
  path.join(nodeDir, "node_modules", "corepack", "dist", "corepack.js"),
  path.join(
    path.dirname(nodeDir),
    "lib",
    "node_modules",
    "corepack",
    "dist",
    "corepack.js",
  ),
].find((c) => fs.existsSync(c));
for (const [name, target] of [
  ["npm", npmCli],
  ["npx", npmCli?.replace("npm-cli.js", "npx-cli.js")],
  ["corepack", corepackJs],
]) {
  if (target !== undefined && fs.existsSync(target)) {
    fs.symlinkSync(target, path.join(linkDir, name));
  }
}

const env = {
  ...process.env,
  PATH: `${bareDir}:${linkDir}:/usr/bin:/bin`,
  CI: "true",
};
delete env.npm_execpath;

const write = (repo, file, text) => {
  const absolute = path.join(repo, file);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  fs.writeFileSync(absolute, text);
};
const fixture = (repo, pkg) => {
  fs.mkdirSync(repo, { recursive: true });
  write(repo, "package.json", `${JSON.stringify(pkg, null, 2)}\n`);
  write(
    repo,
    "jest.config.js",
    'module.exports = {\n  testEnvironment: "node",\n};\n',
  );
  write(
    repo,
    "tsconfig.json",
    '{"compilerOptions":{"target":"es2022","module":"commonjs"}}\n',
  );
  write(
    repo,
    "test/basic.test.js",
    'describe("basic", () => {\n  it("works", () => {\n    const fn = jest.fn(() => 4);\n    expect(fn()).toBe(4);\n  });\n});\n',
  );
  write(
    repo,
    ".github/workflows/ci.yml",
    "name: ci\non: [push]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/setup-node@v4\n        with:\n          node-version: 22\n",
  );
  write(repo, ".gitignore", "node_modules/\n");
};
const git = (repo, args) =>
  execFileSync("git", args, { cwd: repo, stdio: "pipe" });

// npm fixture
const npmRepo = path.join(work, "npm-repo");
fixture(npmRepo, {
  name: "symlink-npm-fixture",
  private: true,
  version: "0.0.0",
  scripts: { test: "jest" },
  devDependencies: { jest: "29.7.0", typescript: "5.5.4" },
});
execFileSync(
  process.execPath,
  [
    npmCli,
    "install",
    "--package-lock-only",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
  ],
  { cwd: npmRepo, stdio: "pipe" },
);

// pnpm fixture
const pnpmRepo = path.join(work, "pnpm-repo");
fixture(pnpmRepo, {
  name: "symlink-pnpm-fixture",
  private: true,
  version: "0.0.0",
  scripts: { test: "jest" },
  devDependencies: { jest: "29.7.0", typescript: "5.5.4" },
  packageManager: "pnpm@9.15.9",
});
execFileSync(
  process.execPath,
  [corepackJs, "pnpm", "install", "--lockfile-only", "--ignore-scripts"],
  { cwd: pnpmRepo, stdio: "pipe", env: { ...process.env } },
);

for (const repo of [npmRepo, pnpmRepo]) {
  git(repo, ["init", "-q"]);
  git(repo, ["config", "user.email", "p@example.com"]);
  git(repo, ["config", "user.name", "p"]);
  git(repo, ["add", "."]);
  git(repo, ["commit", "-qm", "fixture"]);
}

for (const [label, repo] of [
  ["npm", npmRepo],
  ["pnpm", pnpmRepo],
]) {
  let result;
  try {
    const out = execFileSync(
      bareNode,
      [path.join(root, "dist", "cli", "index.js"), "run"],
      {
        cwd: repo,
        env,
        encoding: "utf8",
        timeout: 270000,
      },
    );
    result = { code: 0, output: out };
  } catch (error) {
    result = {
      code: error.status ?? 1,
      output: `${error.stdout ?? ""}\n${error.stderr ?? ""}`,
    };
  }
  const green =
    result.code === 0 && /Parallel Blitz: green/.test(result.output);
  console.log(
    `${label} fixture: exit ${result.code}, ${green ? "green" : "not green"}`,
  );
  if (!green) {
    console.log(result.output.split("\n").slice(0, 10).join("\n"));
    failed.push(label);
  }
}
for (let attempt = 0; attempt < 5; attempt += 1) {
  try {
    fs.rmSync(work, { recursive: true, force: true });
    break;
  } catch {
    execSync("sleep 1", { shell: true, stdio: "ignore" });
  }
}
if (failed.length > 0) {
  console.error(`symlink-npm: FAIL (${failed.join(", ")})`);
  process.exit(1);
}
console.log("symlink-npm: PASS");

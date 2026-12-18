import { execFile } from "node:child_process";
import { realpathSync as fsRealpathSync, existsSync } from "node:fs";
import {
  access,
  lstat,
  readdir,
  readFile,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { promisify } from "node:util";

import { isMap, isNode, isScalar, parse, parseAllDocuments } from "yaml";

import type { Exec, RunEnv } from "../contracts/index.js";
import { Refusal } from "../contracts/index.js";
import { gitArgs, gitEnv, scrubEnv } from "../security/index.js";

import { commandsFromText } from "./ci-commands.js";

const INSTALL_TIMEOUT_MS = 10 * 60 * 1000;
const NPM_UPDATE_LOCKFILE_ARGS = [
  "install",
  "--package-lock-only",
  "--ignore-scripts",
] as const;
const NPM10_EDGES_OUT_CRASH =
  "Cannot read properties of null (reading 'edgesOut')";
const NPM11_PIN = "npm@11.6.1";

type PackageManagerKind = "npm" | "pnpm" | "yarn";

export interface PackageManagerCommand {
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

export interface PackageManager {
  readonly kind: PackageManagerKind;
  readonly install: PackageManagerCommand;
  readonly updateLockfile: PackageManagerCommand;
  readonly runScript: (scriptName: string) => PackageManagerCommand;
  readonly lockfileLess?: {
    readonly legacyPeerDeps: boolean;
    readonly lockfileIgnored: boolean;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function packageManagerField(repoRoot: string): Promise<string | null> {
  try {
    const parsed: unknown = JSON.parse(
      await readFile(join(repoRoot, "package.json"), "utf8"),
    );
    if (!isRecord(parsed)) return null;
    const value = parsed["packageManager"];
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}

function realpathOr(path: string): string | null {
  try {
    return fsRealpathSync(path);
  } catch {
    return null;
  }
}

function pathEntries(): readonly string[] {
  return (process.env.PATH ?? process.env.Path ?? "").split(
    process.platform === "win32" ? ";" : ":",
  );
}

function corepackBin(): string | undefined {
  const executableDir = dirname(process.execPath);
  const installRoot = dirname(executableDir);
  const candidates = [
    join(executableDir, "node_modules", "corepack", "dist", "corepack.js"),
    join(installRoot, "lib", "node_modules", "corepack", "dist", "corepack.js"),
    join(installRoot, "node_modules", "corepack", "dist", "corepack.js"),
  ];
  for (const entry of pathEntries()) {
    if (entry === "") continue;
    if (
      existsSync(join(entry, "corepack.cmd")) ||
      existsSync(join(entry, "corepack"))
    ) {
      candidates.push(
        join(entry, "node_modules", "corepack", "dist", "corepack.js"),
      );
    }
    const real = realpathOr(join(entry, "corepack"));
    if (real !== null && /corepack\.js$/.test(real)) candidates.push(real);
  }
  return candidates.find((candidate) => existsSync(candidate));
}

function corepackPrefix(kind: PackageManagerKind): readonly string[] {
  const corepack = corepackBin();
  if (corepack === undefined) {
    if (process.platform !== "win32") return [kind];
    throw new Error("corepack was not found next to Node or on PATH.");
  }
  return [process.execPath, corepack, kind];
}

function bundledNpmBin(file: "npm-cli.js" | "npx-cli.js"): string | undefined {
  const executableDir = dirname(process.execPath);
  const installRoot = dirname(executableDir);
  const candidates = [
    join(executableDir, "node_modules", "npm", "bin", file),
    join(installRoot, "lib", "node_modules", "npm", "bin", file),
    join(installRoot, "node_modules", "npm", "bin", file),
  ];
  const execpath = process.env.npm_execpath ?? "";
  if (/(?:npm-cli\.js|npx-cli\.js)$/.test(execpath) && existsSync(execpath)) {
    candidates.push(join(dirname(execpath), file));
  }
  for (const entry of pathEntries()) {
    if (entry === "") continue;
    if (existsSync(join(entry, "npm.cmd")) || existsSync(join(entry, "npm"))) {
      candidates.push(join(entry, "node_modules", "npm", "bin", file));
    }
    for (const name of ["npm", "npx"]) {
      const real = realpathOr(join(entry, name));
      if (real !== null && /(?:npm-cli\.js|npx-cli\.js)$/.test(real)) {
        candidates.push(join(dirname(real), file));
      }
    }
  }
  return candidates.find((candidate) => existsSync(candidate));
}

function npmPrefix(): readonly string[] {
  const npmCli = bundledNpmBin("npm-cli.js");
  if (npmCli !== undefined) return [process.execPath, npmCli];
  if (process.platform !== "win32") return ["npm"];
  throw new Error("npm was not found next to Node or on PATH.");
}

function npxPrefix(): readonly string[] | undefined {
  const npxCli = bundledNpmBin("npx-cli.js");
  return npxCli === undefined ? undefined : [process.execPath, npxCli];
}

function validPackageVersion(version: string): boolean {
  return /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/.test(version);
}

function declaredPackageVersion(
  declared: string | null,
  kind: PackageManagerKind,
): string | null {
  if (declared === null || !declared.startsWith(`${kind}@`)) return null;
  const version = declared.slice(kind.length + 1).split("+", 1)[0] ?? "";
  if (!validPackageVersion(version)) {
    throw new Refusal(
      "unsupported-config",
      `packageManager declares an invalid ${kind} version`,
    );
  }
  return version;
}

async function pnpmVersion(repoRoot: string): Promise<string> {
  const declared = declaredPackageVersion(
    await packageManagerField(repoRoot),
    "pnpm",
  );
  if (declared !== null) return declared;
  let lock = "";
  try {
    lock = await readFile(join(repoRoot, "pnpm-lock.yaml"), "utf8");
  } catch {
    return "9.15.9";
  }
  const match = /^lockfileVersion:\s*["']?([0-9]+(?:\.[0-9]+)?)/m.exec(lock);
  const version = match?.[1] ?? "";
  const major = Number(version.split(".", 1)[0]);
  if (version === "5.4") return "7.33.7";
  if (major === 6) return "8.15.9";
  if (major === 9) return "9.15.9";
  return "9.15.9";
}

async function pnpmPrefix(repoRoot: string): Promise<readonly string[]> {
  const version = await pnpmVersion(repoRoot);
  const npx = npxPrefix();
  if (npx !== undefined) return [...npx, "--yes", `pnpm@${version}`];
  return corepackPrefix("pnpm");
}

async function yarnRc(repoRoot: string): Promise<string> {
  for (const name of [".yarnrc.yml", ".yarnrc.yaml"]) {
    try {
      return await readFile(join(repoRoot, name), "utf8");
    } catch {
      // Try the next conventional file name.
    }
  }
  return "";
}

function insideRepo(repoRoot: string, path: string): boolean {
  const rel = relative(repoRoot, path);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

async function repoLocalYarn(
  repoRoot: string,
  rc: string,
): Promise<readonly string[] | null> {
  const match = /^\s*yarnPath\s*:\s*["']?([^"'\r\n]+?)["']?\s*$/m.exec(rc);
  const value = match?.[1]?.trim();
  if (value === undefined || value === "") return null;
  const resolved = resolve(repoRoot, value);
  if (!insideRepo(repoRoot, resolved)) {
    throw new Refusal(
      "out-of-scope",
      "yarnPath must resolve inside the target repository",
    );
  }
  if (!(await pathExists(resolved))) return null;
  return [process.execPath, resolved];
}

async function yarnPrefix(
  repoRoot: string,
  rc: string,
  yarnClassic: boolean,
): Promise<readonly string[]> {
  const local = await repoLocalYarn(repoRoot, rc);
  if (local !== null) return local;
  const declared = declaredPackageVersion(
    await packageManagerField(repoRoot),
    "yarn",
  );
  if (declared !== null) {
    const corepack = corepackPrefix("yarn");
    if (corepack.length > 1) return corepack;
    const npx = npxPrefix();
    if (npx !== undefined) return [...npx, "--yes", `yarn@${declared}`];
    return corepack;
  }
  if (yarnClassic) {
    const npx = npxPrefix();
    if (npx !== undefined) return [...npx, "--yes", "yarn@1.22.22"];
  }
  return corepackPrefix("yarn");
}

function directCommand(
  prefix: readonly string[],
  args: readonly string[],
  env: Readonly<Record<string, string>> = {},
): PackageManagerCommand {
  return { argv: [...prefix, ...args], env };
}
async function assertNotYarnPnp(
  repoRoot: string,
  yarnClassic: boolean,
): Promise<void> {
  if (
    (await pathExists(join(repoRoot, ".pnp.cjs"))) ||
    (await pathExists(join(repoRoot, ".pnp.js"))) ||
    (await pathExists(join(repoRoot, ".pnp.mjs")))
  ) {
    throw new Refusal(
      "out-of-scope",
      "Yarn Plug'n'Play is outside the v1 scope; use node_modules",
    );
  }
  if (yarnClassic) return;

  let rc = "";
  for (const name of [".yarnrc.yml", ".yarnrc.yaml"]) {
    try {
      rc = await readFile(join(repoRoot, name), "utf8");
      break;
    } catch {
      // Try the next conventional file name.
    }
  }
  if (/nodeLinker\s*:\s*["']?pnp\b/i.test(rc)) {
    throw new Refusal(
      "out-of-scope",
      "Yarn Plug'n'Play is outside the v1 scope; use nodeLinker: node-modules",
    );
  }
  if (!/nodeLinker\s*:\s*["']?node-modules\b/i.test(rc)) {
    throw new Refusal(
      "out-of-scope",
      "modern Yarn defaults to Plug'n'Play; declare nodeLinker: node-modules",
    );
  }
}

function npmInstallUsesLegacyPeerDeps(tokens: readonly string[]): boolean {
  let index = 0;
  while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index] ?? "")) index += 1;
  if (tokens[index] !== "npm") return false;
  index += 1;
  const valueFlags = new Set([
    "--prefix",
    "-C",
    "--cwd",
    "--userconfig",
    "--registry",
    "--loglevel",
  ]);
  while ((tokens[index] ?? "").startsWith("-")) {
    index += valueFlags.has(tokens[index] ?? "") ? 2 : 1;
  }
  const command = tokens[index];
  return (
    (command === "install" || command === "i") &&
    tokens.slice(index + 1).includes("--legacy-peer-deps")
  );
}

async function ciUsesNpmLegacyPeerDeps(repoRoot: string): Promise<boolean> {
  const directory = join(repoRoot, ".github", "workflows");
  let names: string[];
  try {
    names = await readdir(directory);
  } catch {
    return false;
  }
  for (const name of names.sort()) {
    if (!name.endsWith(".yml") && !name.endsWith(".yaml")) continue;
    let document: unknown;
    try {
      document = parse(await readFile(join(directory, name), "utf8"));
    } catch {
      continue;
    }
    if (!isRecord(document) || !isRecord(document.jobs)) continue;
    for (const job of Object.values(document.jobs)) {
      if (!isRecord(job) || !Array.isArray(job.steps)) continue;
      for (const step of job.steps) {
        if (!isRecord(step) || typeof step.run !== "string") continue;
        for (const command of commandsFromText(step.run)) {
          if (npmInstallUsesLegacyPeerDeps(command.tokens)) return true;
        }
      }
    }
  }
  return false;
}

const execFileAsync = promisify(execFile);

async function packageLockIsGitignored(repoRoot: string): Promise<boolean> {
  try {
    await execFileAsync(
      "git",
      gitArgs(["check-ignore", "-q", "package-lock.json"]),
      {
        cwd: repoRoot,
        env: gitEnv(scrubEnv(process.env, "install")).env,
      },
    );
    return true;
  } catch {
    return false;
  }
}

function lockfileLessNpmMode(
  prefix: readonly string[],
  legacyPeerDeps: boolean,
  lockfileIgnored: boolean,
): PackageManager {
  const args = [
    "install",
    "--no-package-lock",
    "--ignore-scripts",
    ...(legacyPeerDeps ? ["--legacy-peer-deps"] : []),
  ];
  return {
    kind: "npm",
    install: directCommand(prefix, args),
    updateLockfile: directCommand(prefix, args),
    runScript: (scriptName) => directCommand(prefix, ["run", scriptName]),
    lockfileLess: { legacyPeerDeps, lockfileIgnored },
  };
}

export function lockfileLessInstallNotice(
  manager: PackageManager,
): string | null {
  if (manager.lockfileLess === undefined) return null;
  const command = `npm install --no-package-lock${
    manager.lockfileLess.legacyPeerDeps ? " --legacy-peer-deps" : ""
  }`;
  const ignored = manager.lockfileLess.lockfileIgnored
    ? " (package-lock.json is gitignored)"
    : "";
  return `No lockfile in the repo${ignored}; dependencies were installed with ${command}, as CI does.`;
}

export async function detectPackageManager(
  repoRoot: string,
): Promise<PackageManager> {
  const locks = [
    { kind: "pnpm" as const, file: "pnpm-lock.yaml" },
    { kind: "yarn" as const, file: "yarn.lock" },
    { kind: "npm" as const, file: "package-lock.json" },
    { kind: "npm" as const, file: "npm-shrinkwrap.json" },
  ];
  const found: PackageManagerKind[] = [];
  for (const lock of locks) {
    if (await pathExists(join(repoRoot, lock.file))) found.push(lock.kind);
  }
  const unique = [...new Set(found)];
  if (unique.length === 0) {
    const declared = await packageManagerField(repoRoot);
    const declaredKind = declared?.split("@", 1)[0];
    if (declaredKind !== undefined && declaredKind !== "npm") {
      throw new Refusal(
        "unsupported-config",
        "no npm, pnpm or Yarn lockfile was found",
      );
    }
    return lockfileLessNpmMode(
      npmPrefix(),
      await ciUsesNpmLegacyPeerDeps(repoRoot),
      await packageLockIsGitignored(repoRoot),
    );
  }
  if (unique.length > 1) {
    throw new Refusal(
      "unsupported-config",
      "more than one package-manager lockfile was found",
    );
  }

  const kind = unique[0];
  if (kind === undefined) {
    throw new Refusal(
      "unsupported-config",
      "no package-manager lockfile was found",
    );
  }
  if (kind === "npm") {
    const prefix = npmPrefix();
    return {
      kind,
      install: directCommand(prefix, ["ci", "--ignore-scripts"]),
      updateLockfile: directCommand(prefix, NPM_UPDATE_LOCKFILE_ARGS),
      runScript: (scriptName) => directCommand(prefix, ["run", scriptName]),
    };
  }
  if (kind === "pnpm") {
    const prefix = await pnpmPrefix(repoRoot);
    return {
      kind,
      install: directCommand(prefix, [
        "install",
        "--frozen-lockfile",
        "--ignore-scripts",
      ]),
      updateLockfile: directCommand(prefix, [
        "install",
        "--lockfile-only",
        "--ignore-scripts",
      ]),
      runScript: (scriptName) => directCommand(prefix, ["run", scriptName]),
    };
  }

  const lockText = await readFile(join(repoRoot, "yarn.lock"), "utf8");
  const declared = await packageManagerField(repoRoot);
  const metadata = lockText.includes("\n__metadata:");
  const yarnClassic =
    declared?.startsWith("yarn@1.") === true ||
    (!metadata && lockText.includes("# yarn lockfile v1"));
  const rc = await yarnRc(repoRoot);
  await assertNotYarnPnp(repoRoot, yarnClassic);
  const yarnCommandPrefix = await yarnPrefix(repoRoot, rc, yarnClassic);

  if (yarnClassic) {
    return {
      kind,
      install: directCommand(yarnCommandPrefix, [
        "install",
        "--frozen-lockfile",
        "--ignore-scripts",
      ]),
      updateLockfile: directCommand(yarnCommandPrefix, [
        "install",
        "--ignore-scripts",
      ]),
      runScript: (scriptName) =>
        directCommand(yarnCommandPrefix, ["run", scriptName]),
    };
  }
  return {
    kind,
    install: directCommand(yarnCommandPrefix, ["install", "--immutable"], {
      YARN_ENABLE_SCRIPTS: "false",
    }),
    updateLockfile: directCommand(
      yarnCommandPrefix,
      ["install", "--mode=update-lockfile"],
      {
        YARN_ENABLE_SCRIPTS: "false",
        YARN_ENABLE_IMMUTABLE_INSTALLS: "false",
      },
    ),
    runScript: (scriptName) =>
      directCommand(yarnCommandPrefix, ["run", scriptName]),
  };
}

export function runPackageScriptCommand(
  manager: PackageManager,
  scriptName: string,
): PackageManagerCommand {
  return manager.runScript(scriptName);
}

function outputTail(text: string): string {
  const lines = text
    .trim()
    .split(/\r?\n/)
    .filter((line) => line !== "");
  return lines.slice(-8).join("\n");
}

async function runPackageManagerCommand(
  repoRoot: string,
  exec: Exec,
  env: RunEnv,
  shape: PackageManagerCommand,
  label: string,
): Promise<void> {
  const result = await exec.run({
    argv: shape.argv,
    cwd: repoRoot,
    env: { ...env.env, ...shape.env },
    timeoutMs: INSTALL_TIMEOUT_MS,
  });
  if (result.code !== 0 || result.timedOut) {
    const tail = outputTail(
      result.stderr !== "" ? result.stderr : result.stdout,
    );
    throw new Error(
      `${label} failed${result.timedOut ? " after the timeout" : ` with exit ${String(result.code)}`}${
        tail === "" ? "" : `:\n${tail}`
      }`,
    );
  }
}

export async function installDependencies(
  repoRoot: string,
  exec: Exec,
  env: RunEnv,
  manager: PackageManager,
): Promise<void> {
  await runPackageManagerCommand(
    repoRoot,
    exec,
    env,
    manager.install,
    `${manager.kind} install`,
  );
}

const NODE_MODULES_REMOVAL_ATTEMPTS = 5;
const NODE_MODULES_REMOVAL_RETRY_MS = 250;

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => {
    setTimeout(resolveSleep, ms);
  });
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

async function removeNodeModulesOnce(target: string): Promise<void> {
  let stat;
  try {
    stat = await lstat(target);
  } catch (error) {
    if (isEnoent(error)) return;
    throw error;
  }
  if (stat.isSymbolicLink()) {
    await unlink(target);
  } else {
    await rm(target, { recursive: true, force: true });
  }
  try {
    await lstat(target);
  } catch (error) {
    if (isEnoent(error)) return;
    throw error;
  }
  throw new Error("node_modules is still present after removal");
}

export async function removeNodeModules(repoRoot: string): Promise<void> {
  const target = join(repoRoot, "node_modules");
  let lastError: unknown;
  for (let attempt = 0; attempt < NODE_MODULES_REMOVAL_ATTEMPTS; attempt += 1) {
    try {
      await removeNodeModulesOnce(target);
      return;
    } catch (error) {
      lastError = error;
      await sleep(NODE_MODULES_REMOVAL_RETRY_MS * (attempt + 1));
    }
  }
  throw new Error(
    `could not remove node_modules: ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`,
  );
}

export async function reinstallFromEmptyNodeModules(
  repoRoot: string,
  exec: Exec,
  env: RunEnv,
  manager: PackageManager,
): Promise<void> {
  await removeNodeModules(repoRoot);
  await installDependencies(repoRoot, exec, env, manager);
}

function lockfileVersionOf(text: string): number | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (!isRecord(parsed)) return null;
    const value = parsed["lockfileVersion"];
    return typeof value === "number" ? value : null;
  } catch {
    return null;
  }
}

async function runCommand(
  repoRoot: string,
  exec: Exec,
  env: RunEnv,
  shape: PackageManagerCommand,
): Promise<{
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}> {
  return exec.run({
    argv: shape.argv,
    cwd: repoRoot,
    env: { ...env.env, ...shape.env },
    timeoutMs: INSTALL_TIMEOUT_MS,
  });
}

function failureText(
  label: string,
  result: {
    readonly code: number | null;
    readonly stdout: string;
    readonly stderr: string;
    readonly timedOut: boolean;
  },
): string {
  const tail = outputTail(result.stderr !== "" ? result.stderr : result.stdout);
  return `${label} failed${result.timedOut ? " after the timeout" : ` with exit ${String(result.code)}`}${
    tail === "" ? "" : `:\n${tail}`
  }`;
}

interface LockfileEntryBlock {
  readonly key: string;
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

interface LockfileSectionBlocks {
  readonly documentIndex: number;
  readonly entries: readonly LockfileEntryBlock[];
}

export interface PnpmLockfileMinimization {
  readonly text: string;
  readonly kept: number;
  readonly reAdded: number;
  readonly added: number;
  readonly removed: number;
}

type LockfileSectionName = "importers" | "packages" | "snapshots";

interface LockfileBlocks {
  readonly importers: LockfileSectionBlocks[];
  readonly packages: LockfileSectionBlocks[];
  readonly snapshots: LockfileSectionBlocks[];
}

function lockfileSectionName(value: unknown): LockfileSectionName | null {
  return value === "importers" || value === "packages" || value === "snapshots"
    ? value
    : null;
}

function parseLockfile(text: string): LockfileBlocks {
  const sections: {
    importers: LockfileSectionBlocks[];
    packages: LockfileSectionBlocks[];
    snapshots: LockfileSectionBlocks[];
  } = { importers: [], packages: [], snapshots: [] };
  let documentIndex = -1;
  for (const document of parseAllDocuments(text)) {
    documentIndex += 1;
    if (!isMap(document.contents)) continue;
    for (const topLevel of document.contents.items) {
      const name = isScalar(topLevel.key)
        ? lockfileSectionName(topLevel.key.value)
        : null;
      if (name === null || !isMap(topLevel.value)) continue;
      const entries: LockfileEntryBlock[] = [];
      for (const pair of topLevel.value.items) {
        if (!isScalar(pair.key) || typeof pair.key.value !== "string") {
          continue;
        }
        const keyRange = pair.key.range;
        const start = text.lastIndexOf("\n", keyRange[0] - 1) + 1;
        const valueEnd = isNode(pair.value) ? pair.value.range[2] : null;
        const newline = text.indexOf("\n", keyRange[0]);
        const end = valueEnd ?? (newline === -1 ? text.length : newline + 1);
        if (end <= start) continue;
        entries.push({
          key: pair.key.value,
          start,
          end,
          text: text.slice(start, end),
        });
      }
      sections[name].push({ documentIndex, entries });
    }
  }
  return sections;
}

function entriesByKey(
  entries: readonly LockfileEntryBlock[],
): ReadonlyMap<string, LockfileEntryBlock> {
  const map = new Map<string, LockfileEntryBlock>();
  for (const entry of entries) map.set(entry.key, entry);
  return map;
}

interface LockfileReferenceData {
  readonly roots: ReadonlySet<string>;
  readonly snapshotDependencies: ReadonlyMap<string, ReadonlySet<string>>;
}

interface LockfileEntryLocation {
  readonly sectionIndex: number;
  readonly entry: LockfileEntryBlock;
}

function scalarText(node: unknown): string | null {
  if (!isScalar(node)) return null;
  if (typeof node.value === "string") return node.value;
  const source = (node as { source?: unknown }).source;
  if (typeof source === "string") return source;
  if (typeof node.value === "number" || typeof node.value === "boolean") {
    return String(node.value);
  }
  return null;
}

function collectDependencyReferences(
  dependencies: unknown,
  add: (reference: string) => void,
): void {
  if (!isMap(dependencies)) return;
  for (const dependency of dependencies.items) {
    const name = scalarText(dependency.key);
    let version: string | null = null;
    if (isScalar(dependency.value)) {
      version = scalarText(dependency.value);
    } else if (isMap(dependency.value)) {
      for (const field of dependency.value.items) {
        if (scalarText(field.key) === "version") {
          version = scalarText(field.value);
          break;
        }
      }
    }
    if (name !== null && version !== null) {
      add(dependencyReference(name, version));
    }
  }
}

function dependencyReference(name: string, version: string): string {
  const withoutPeerSuffix = version.split("(", 1)[0] ?? version;
  if (/^(?:@[^/@]+\/[^/@]+|[^@:/]+)@/.test(withoutPeerSuffix)) {
    return version;
  }
  return `${name}@${version}`;
}

function collectDependencySections(
  container: unknown,
  add: (reference: string) => void,
): void {
  if (!isMap(container)) return;
  for (const sectionName of [
    "dependencies",
    "devDependencies",
    "optionalDependencies",
  ]) {
    for (const field of container.items) {
      if (scalarText(field.key) === sectionName) {
        collectDependencyReferences(field.value, add);
      }
    }
  }
}

function lockfileReferenceData(text: string): LockfileReferenceData[] {
  const documents: LockfileReferenceData[] = [];
  for (const document of parseAllDocuments(text)) {
    const roots = new Set<string>();
    const snapshotDependencies = new Map<string, ReadonlySet<string>>();
    if (isMap(document.contents)) {
      for (const topLevel of document.contents.items) {
        const name = scalarText(topLevel.key);
        if (name === "importers" && isMap(topLevel.value)) {
          for (const importer of topLevel.value.items) {
            collectDependencySections(importer.value, (reference) =>
              roots.add(reference),
            );
          }
        }
        if (name === "snapshots" && isMap(topLevel.value)) {
          for (const snapshot of topLevel.value.items) {
            const key = scalarText(snapshot.key);
            if (key === null) continue;
            const dependencies = new Set<string>();
            collectDependencySections(snapshot.value, (reference) =>
              dependencies.add(reference),
            );
            snapshotDependencies.set(key, dependencies);
          }
        }
      }
    }
    documents.push({ roots, snapshotDependencies });
  }
  return documents;
}

function reachableReferences(
  roots: ReadonlySet<string>,
  snapshotDependencies: ReadonlyMap<string, ReadonlySet<string>>,
): ReadonlySet<string> {
  const reached = new Set(roots);
  const queue = [...roots];
  for (let index = 0; index < queue.length; index += 1) {
    const key = queue[index];
    if (key === undefined) continue;
    for (const dependency of snapshotDependencies.get(key) ?? []) {
      if (reached.has(dependency)) continue;
      reached.add(dependency);
      queue.push(dependency);
    }
  }
  return reached;
}

function packageKeyForSnapshotKey(key: string): string {
  const peerSuffix = key.indexOf("(");
  return peerSuffix === -1 ? key : key.slice(0, peerSuffix);
}

function compareLockfileKeys(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function entryLocationsByDocument(
  sections: readonly LockfileSectionBlocks[],
): ReadonlyMap<number, ReadonlyMap<string, LockfileEntryLocation>> {
  const byDocument = new Map<number, Map<string, LockfileEntryLocation>>();
  for (const [sectionIndex, section] of sections.entries()) {
    let entries = byDocument.get(section.documentIndex);
    if (entries === undefined) {
      entries = new Map<string, LockfileEntryLocation>();
      byDocument.set(section.documentIndex, entries);
    }
    for (const entry of section.entries) {
      if (!entries.has(entry.key)) {
        entries.set(entry.key, { sectionIndex, entry });
      }
    }
  }
  return byDocument;
}

// pnpm refreshes registry metadata and occasionally re-points transitive
// versions while rewriting its lockfile. Those edits are noise in a migration
// diff, so entries that already existed are spliced back verbatim. Entries
// added or removed by the resolution itself keep the new lockfile's shape,
// subject to the dependency-reference closure below: a restored importer may
// still need a snapshot the update removed, while an added snapshot variant
// may have no remaining referrer once untouched importers are restored.
export function minimizePnpmLockfileText(
  beforeText: string,
  afterText: string,
  changedImporters: readonly string[] = [],
): PnpmLockfileMinimization {
  const beforeLockfile = parseLockfile(beforeText);
  const afterLockfile = parseLockfile(afterText);
  const changedImporterSet = new Set(changedImporters);
  const replacements: { start: number; end: number; text: string }[] = [];
  let kept = 0;
  let added = 0;
  let removed = 0;

  const minimizeSection = (name: LockfileSectionName): void => {
    const beforeSections = beforeLockfile[name];
    const afterSections = afterLockfile[name];
    const count = Math.max(beforeSections.length, afterSections.length);
    for (let index = 0; index < count; index += 1) {
      const beforeEntries = entriesByKey(beforeSections[index]?.entries ?? []);
      const afterEntries = afterSections[index]?.entries ?? [];
      const afterKeys = new Set(afterEntries.map((entry) => entry.key));
      for (const afterEntry of afterEntries) {
        const beforeEntry = beforeEntries.get(afterEntry.key);
        if (beforeEntry === undefined) {
          added += 1;
          continue;
        }
        if (name === "importers" && changedImporterSet.has(afterEntry.key)) {
          continue;
        }
        replacements.push({
          start: afterEntry.start,
          end: afterEntry.end,
          text: beforeEntry.text,
        });
        kept += 1;
      }
      for (const beforeEntry of beforeSections[index]?.entries ?? []) {
        if (!afterKeys.has(beforeEntry.key)) removed += 1;
      }
    }
  };

  minimizeSection("importers");
  minimizeSection("packages");
  minimizeSection("snapshots");

  let text = afterText;
  for (const replacement of replacements.sort(
    (left, right) => right.start - left.start,
  )) {
    text =
      text.slice(0, replacement.start) +
      replacement.text +
      text.slice(replacement.end);
  }

  interface SectionChange {
    readonly name: "packages" | "snapshots";
    readonly sectionIndex: number;
    readonly dropped: Set<string>;
    readonly inserted: Map<string, string>;
  }

  const initialLockfile = parseLockfile(text);
  const initialReferences = lockfileReferenceData(text);
  const beforeReferences = lockfileReferenceData(beforeText);
  const sectionChanges = new Map<string, SectionChange>();
  const changeFor = (
    name: "packages" | "snapshots",
    sectionIndex: number,
  ): SectionChange => {
    const key = `${name}:${String(sectionIndex)}`;
    let change = sectionChanges.get(key);
    if (change === undefined) {
      change = {
        name,
        sectionIndex,
        dropped: new Set<string>(),
        inserted: new Map<string, string>(),
      };
      sectionChanges.set(key, change);
    }
    return change;
  };

  const beforePackages = entryLocationsByDocument(beforeLockfile.packages);
  const beforeSnapshots = entryLocationsByDocument(beforeLockfile.snapshots);
  const afterPackages = entryLocationsByDocument(afterLockfile.packages);
  const afterSnapshots = entryLocationsByDocument(afterLockfile.snapshots);
  const initialPackages = entryLocationsByDocument(initialLockfile.packages);
  const initialSnapshots = entryLocationsByDocument(initialLockfile.snapshots);
  const documentCount = Math.max(
    initialReferences.length,
    beforeReferences.length,
  );

  for (
    let documentIndex = 0;
    documentIndex < documentCount;
    documentIndex += 1
  ) {
    const initial = initialReferences[documentIndex] ?? {
      roots: new Set<string>(),
      snapshotDependencies: new Map<string, ReadonlySet<string>>(),
    };
    const before = beforeReferences[documentIndex] ?? {
      roots: new Set<string>(),
      snapshotDependencies: new Map<string, ReadonlySet<string>>(),
    };
    const snapshotDependencies = new Map<string, ReadonlySet<string>>();
    for (const [key, dependencies] of initial.snapshotDependencies) {
      snapshotDependencies.set(key, dependencies);
    }
    for (const [key, dependencies] of before.snapshotDependencies) {
      if (!snapshotDependencies.has(key)) {
        snapshotDependencies.set(key, dependencies);
      }
    }
    const referenced = reachableReferences(initial.roots, snapshotDependencies);
    const neededPackageKeys = new Set<string>();
    for (const reference of referenced) {
      neededPackageKeys.add(reference);
      neededPackageKeys.add(packageKeyForSnapshotKey(reference));
    }

    const reinsertMissing = (
      name: "packages" | "snapshots",
      key: string,
      beforeLocations: ReadonlyMap<string, LockfileEntryLocation> | undefined,
      initialLocations: ReadonlyMap<string, LockfileEntryLocation> | undefined,
    ): void => {
      if (initialLocations?.has(key) === true) return;
      const location = beforeLocations?.get(key);
      if (location === undefined) return;
      if (initialLockfile[name][location.sectionIndex] === undefined) return;
      changeFor(name, location.sectionIndex).inserted.set(
        key,
        location.entry.text,
      );
    };

    for (const reference of referenced) {
      reinsertMissing(
        "snapshots",
        reference,
        beforeSnapshots.get(documentIndex),
        initialSnapshots.get(documentIndex),
      );
    }
    for (const key of neededPackageKeys) {
      reinsertMissing(
        "packages",
        key,
        beforePackages.get(documentIndex),
        initialPackages.get(documentIndex),
      );
    }

    const dropUnreferenced = (
      name: "packages" | "snapshots",
      needed: ReadonlySet<string>,
      beforeLocations: ReadonlyMap<string, LockfileEntryLocation> | undefined,
      afterLocations: ReadonlyMap<string, LockfileEntryLocation> | undefined,
    ): void => {
      for (const [key, location] of afterLocations ??
        new Map<string, LockfileEntryLocation>()) {
        if (beforeLocations?.has(key) === true) continue;
        if (needed.has(key)) continue;
        changeFor(name, location.sectionIndex).dropped.add(key);
      }
    };

    dropUnreferenced(
      "snapshots",
      referenced,
      beforeSnapshots.get(documentIndex),
      afterSnapshots.get(documentIndex),
    );
    dropUnreferenced(
      "packages",
      neededPackageKeys,
      beforePackages.get(documentIndex),
      afterPackages.get(documentIndex),
    );
  }

  const sectionReplacements: { start: number; end: number; text: string }[] =
    [];
  let reAdded = 0;
  let droppedAdded = 0;
  for (const change of sectionChanges.values()) {
    const section = initialLockfile[change.name][change.sectionIndex];
    if (section === undefined || section.entries.length === 0) continue;
    const finalEntries = new Map<string, string>();
    for (const entry of section.entries) {
      finalEntries.set(entry.key, entry.text);
    }
    for (const key of change.dropped) {
      if (finalEntries.delete(key)) droppedAdded += 1;
    }
    for (const [key, entryText] of change.inserted) {
      if (!finalEntries.has(key)) reAdded += 1;
      finalEntries.set(key, entryText);
    }
    if (change.dropped.size === 0 && change.inserted.size === 0) continue;
    const first = section.entries[0];
    const last = section.entries[section.entries.length - 1];
    if (first === undefined || last === undefined) continue;
    const rendered = [...finalEntries.entries()]
      .sort(([left], [right]) => compareLockfileKeys(left, right))
      .map(([, entryText]) => entryText)
      .join("\n");
    sectionReplacements.push({
      start: first.start,
      end: last.end,
      text: rendered,
    });
  }
  for (const replacement of sectionReplacements.sort(
    (left, right) => right.start - left.start,
  )) {
    text =
      text.slice(0, replacement.start) +
      replacement.text +
      text.slice(replacement.end);
  }

  added -= droppedAdded;
  removed -= reAdded;
  return { text, kept, reAdded, added, removed };
}

function importerForPackageJson(file: string): string | null {
  const normalized = file.replace(/\\/g, "/").replace(/^\.\//, "");
  if (normalized === "package.json") return ".";
  const suffix = "/package.json";
  if (!normalized.endsWith(suffix)) return null;
  return normalized.slice(0, -suffix.length);
}

function changedPnpmImporters(
  changedPackageJsons: readonly string[],
): string[] {
  const importers = new Set<string>();
  for (const file of changedPackageJsons) {
    const importer = importerForPackageJson(file);
    if (importer !== null) importers.add(importer);
  }
  return [...importers];
}

async function npmVersionOf(
  repoRoot: string,
  exec: Exec,
  env: RunEnv,
): Promise<string> {
  const result = await exec.run({
    argv: [...npmPrefix(), "--version"],
    cwd: repoRoot,
    env: env.env,
    timeoutMs: 30000,
  });
  return result.stdout.trim() !== "" ? result.stdout.trim() : "10";
}

// npm 10 crashes writing this lockfile transition (arborist edgesOut); npm 11
// does not. The repository's own npm tries first; only the exact crash falls
// back to a pinned npm 11.6.1 through npx, with the original lockfile restored
// first. npm 11 can omit optional transitive entries npm 10 still requires in
// the lockfile, so the repository's own npm then makes a second pass over that
// intermediate result. The install afterwards stays the repository's own npm.
async function updateNpmLockfile(
  repoRoot: string,
  exec: Exec,
  env: RunEnv,
  manager: PackageManager,
): Promise<void> {
  const label = `${manager.kind} lockfile update`;
  const lockNames = ["package-lock.json", "npm-shrinkwrap.json"] as const;
  const before = new Map<string, string>();
  for (const name of lockNames) {
    try {
      before.set(name, await readFile(join(repoRoot, name), "utf8"));
    } catch {
      // absent: nothing to restore for this one
    }
  }
  const first = await runCommand(repoRoot, exec, env, manager.updateLockfile);
  if (first.code === 0 && !first.timedOut) return;
  const combined = `${first.stdout}\n${first.stderr}`;
  if (!combined.includes(NPM10_EDGES_OUT_CRASH)) {
    throw new Error(failureText(label, first));
  }
  for (const [name, text] of before) {
    await writeFile(join(repoRoot, name), text, "utf8");
  }
  const npx = npxPrefix();
  if (npx === undefined) {
    throw new Error(failureText(label, first));
  }
  const fallbackShape: PackageManagerCommand = {
    argv: [...npx, "--yes", NPM11_PIN, ...NPM_UPDATE_LOCKFILE_ARGS],
    env: manager.updateLockfile.env,
  };
  const second = await runCommand(repoRoot, exec, env, fallbackShape);
  if (second.code !== 0 || second.timedOut) {
    throw new Error(
      `${failureText(label, first)}\nretry with ${NPM11_PIN}: ${failureText(label, second)}`,
    );
  }
  const version = await npmVersionOf(repoRoot, exec, env);
  const third = await runCommand(repoRoot, exec, env, manager.updateLockfile);
  if (third.code !== 0 || third.timedOut) {
    throw new Error(
      `${NPM11_PIN} wrote an intermediate lockfile, but npm ${version} could not finalize it for npm ci: ${failureText(label, third)}`,
    );
  }
  for (const [name, text] of before) {
    const written = await readFile(join(repoRoot, name), "utf8");
    const was = lockfileVersionOf(text);
    const isNow = lockfileVersionOf(written);
    if (was !== null && isNow !== was) {
      throw new Error(
        `${NPM11_PIN} and npm ${version} wrote lockfileVersion ${String(isNow)} but the repository had ${String(was)}`,
      );
    }
  }
  const lockfileName = before.has("npm-shrinkwrap.json")
    ? "npm-shrinkwrap.json"
    : "package-lock.json";
  process.stderr.write(
    `Notice: npm ${version} could not update ${lockfileName} (a known npm 10 crash); npm 11.6.1 wrote an intermediate lockfile and npm ${version} finalized it.\n`,
  );
}

export interface UpdateLockfileOptions {
  readonly changedPackageJsons?: readonly string[];
}

async function updatePnpmLockfileAndReinstall(
  repoRoot: string,
  exec: Exec,
  env: RunEnv,
  manager: PackageManager,
  options: UpdateLockfileOptions,
): Promise<readonly string[]> {
  const lockfilePath = join(repoRoot, "pnpm-lock.yaml");
  const before = await readFile(lockfilePath, "utf8");
  await runPackageManagerCommand(
    repoRoot,
    exec,
    env,
    manager.updateLockfile,
    "pnpm lockfile update",
  );
  const after = await readFile(lockfilePath, "utf8");
  const minimized = minimizePnpmLockfileText(
    before,
    after,
    changedPnpmImporters(options.changedPackageJsons ?? []),
  );
  if (minimized.text !== after) {
    await writeFile(lockfilePath, minimized.text, "utf8");
  }
  const countsNotice = `Lockfile: kept ${String(minimized.kept)} unchanged entries verbatim, re-added ${String(minimized.reAdded)}, ${String(minimized.added)} added, ${String(minimized.removed)} removed`;
  process.stderr.write(`${countsNotice}\n`);
  const notices = [countsNotice];

  await removeNodeModules(repoRoot);
  const verification = await runCommand(repoRoot, exec, env, manager.install);
  if (verification.code === 0 && !verification.timedOut) return notices;
  await writeFile(lockfilePath, after, "utf8");
  const fallbackNotice =
    "Lockfile: minimized pnpm-lock.yaml failed pnpm install --frozen-lockfile --ignore-scripts; kept the unmodified post-install lockfile.";
  process.stderr.write(`${fallbackNotice}\n`);
  notices.push(fallbackNotice);
  await removeNodeModules(repoRoot);
  await installDependencies(repoRoot, exec, env, manager);
  return notices;
}

export async function updateLockfileAndReinstall(
  repoRoot: string,
  exec: Exec,
  env: RunEnv,
  manager: PackageManager,
  options: UpdateLockfileOptions = {},
): Promise<readonly string[]> {
  if (manager.lockfileLess !== undefined) {
    await reinstallFromEmptyNodeModules(repoRoot, exec, env, manager);
    return [];
  }
  if (manager.kind === "pnpm") {
    return updatePnpmLockfileAndReinstall(
      repoRoot,
      exec,
      env,
      manager,
      options,
    );
  }
  if (manager.kind === "npm") {
    await updateNpmLockfile(repoRoot, exec, env, manager);
  } else {
    await runPackageManagerCommand(
      repoRoot,
      exec,
      env,
      manager.updateLockfile,
      `${manager.kind} lockfile update`,
    );
  }
  await reinstallFromEmptyNodeModules(repoRoot, exec, env, manager);
  return [];
}

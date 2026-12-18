import { randomBytes } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

export interface CountRunner {
  readonly driver: string;
  readonly metaKey: string;
  readonly projectsFile: string;
  readonly cleanup: () => Promise<void>;
}

// Vitest 5 removed the vitest/runners entry and exports TestRunner from vitest.
const runner = (
  k: string,
) => `const runners = await import("vitest/runners").catch(() => import("vitest"));
import { chai } from "vitest";
const Base = runners.VitestTestRunner ?? runners.TestRunner;
const P = chai.Assertion.prototype, W = Symbol("w"), ext = Symbol("ext");
// Snapshot matchers stay unwrapped: Vitest finds an inline snapshot's call
// site from the stack, and a wrapper frame would become that call site. Their
// passing calls are counted from the file's snapshot state instead.
const snap = new Set("toMatchSnapshot toMatchInlineSnapshot toThrowErrorMatchingSnapshot toThrowErrorMatchingInlineSnapshot toMatchFileSnapshot".split(" "));
const core = new Set("constructor assert withTest withContext a an include includes contain contains equal equals eq eql eqls above gt greaterThan least gte greaterThanOrEqual below lt lessThan most lte lessThanOrEqual within instanceof instanceOf property ownProperty haveOwnProperty ownPropertyDescriptor haveOwnPropertyDescriptor length lengthOf match matches string key keys throw throws Throw respondTo respondsTo satisfy satisfies closeTo approximately members oneOf change changes increase increases decrease decreases by fail iterable containSubset".split(" "));
let n = 0;
const wrap = () => { for (const k of Object.getOwnPropertyNames(P)) { if (core.has(k) || snap.has(k)) continue; const d = Object.getOwnPropertyDescriptor(P, k); if (!d.configurable || typeof d.value !== "function" || d.value[W]) continue; const f = d.value; const g = function (...a) { const r = f.apply(this, a); if (r && typeof r.then === "function" && !(r instanceof chai.Assertion)) { r.then(() => { n++; }, () => {}); return r; } n++; return r; }; g[W] = true; Object.defineProperty(P, k, { ...d, value: g }); } };
export default class extends Base {
  constructor(...a) { super(...a); wrap(); }
  onBeforeRunSuite(...a) { wrap(); return super.onBeforeRunSuite?.(...a); }
  onBeforeTryTask(t, ...a) { const r = super.onBeforeTryTask?.(t, ...a); wrap(); return r; }
  onAfterRunTask(t, ...a) { const s = t.file && this.snapshotClient?.getSnapshotState?.(t.file.filepath); const per = (value) => value && typeof value.get === "function" ? value.get(t.id) ?? 0 : 0; const snaps = s ? per(s.matched) + per(s.added) + per(s.updated) : 0; t.meta[${JSON.stringify(k)}] = n + snaps; n = 0; return super.onAfterRunTask?.(t, ...a); }
}
`;

const driver = `import fs from "node:fs"; import { createRequire } from "node:module"; import path from "node:path"; import { pathToFileURL } from "node:url";
const root = path.dirname(createRequire(path.join(process.cwd(), "package.json")).resolve("vitest/package.json"));
const { parseCLI, startVitest } = await import(pathToFileURL(path.join(root, "dist/node.js")).href);
const vitestVersion = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
const args = Number.parseInt(vitestVersion, 10) < 4 ? process.argv.slice(2).map((arg) => arg === "--update=none" ? "--update=false" : arg) : process.argv.slice(2);
const { filter, options } = parseCLI(["vitest", ...args]);
const runner = path.join(import.meta.dirname, "runner.mjs");
const injector = {
  onInit(ctx) {
    const seen = new Set();
    const projects = [];
    const add = (project) => {
      if (!project || seen.has(project)) return;
      seen.add(project);
      try {
        if (project.config) project.config.runner = runner;
      } catch {}
      projects.push({
        name: typeof project.name === "string" ? project.name : "",
        root: typeof project.config?.root === "string" ? project.config.root : "",
      });
    };
    const resolvedProjects = ctx?.projects ?? [];
    for (const project of resolvedProjects) add(project);
    try {
      if (resolvedProjects.length === 0) add(ctx?.getRootProject?.());
    } catch {}
    try {
      fs.writeFileSync(path.join(import.meta.dirname, "projects.json"), JSON.stringify(projects));
    } catch {}
  },
};
const cliReporters = options.reporter === undefined ? [] : Array.isArray(options.reporter) ? options.reporter : [options.reporter];
options.reporters = [...cliReporters, injector];
delete options.reporter;
const ctx = await startVitest("test", filter, { ...options, watch: false, run: true, dangerouslyIgnoreUnhandledErrors: false, runner });
await ctx?.close();
`;

export async function prepareCountRunner(
  repoRoot: string,
): Promise<CountRunner> {
  const id = randomBytes(8).toString("hex");
  const dir = path.join(repoRoot, "node_modules", ".parallel-blitz-" + id);
  const metaKey = "pb" + id;
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "runner.mjs"), runner(metaKey));
  await writeFile(path.join(dir, "driver.mjs"), driver);
  return {
    driver: path.join(dir, "driver.mjs"),
    metaKey,
    projectsFile: path.join(dir, "projects.json"),
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}

// Corpus loading for the rule-governance metrics (docs/governance/rule-admission.md).
//
// Two sources:
//   - "fixtures": the test files under verification/fixtures/*/input, always
//     available, small, and written alongside the rules (so never held out).
//   - "repos": test files of real repositories pinned in governance/corpus.json,
//     fetched into a local cache by scripts/governance/corpus-fetch.mjs. Third-
//     party sources are never committed; only the manifest is.
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

export const TEST_FILE =
  /(?:\.(?:test|spec)\.[cm]?[jt]sx?$)|(?:(?:^|\/)__tests__\/.*\.[cm]?[jt]sx?$)/;

export function defaultCacheDir() {
  return (
    process.env.PARALLEL_BLITZ_CORPUS_CACHE ??
    path.join(os.homedir(), ".cache", "parallel-blitz", "corpus")
  );
}

export async function readManifest(root = repoRoot) {
  const text = await fs.readFile(
    path.join(root, "governance", "corpus.json"),
    "utf8",
  );
  const manifest = JSON.parse(text);
  if (manifest.schema !== "parallel-blitz/corpus@1") {
    throw new Error(`unexpected corpus schema ${String(manifest.schema)}`);
  }
  return manifest;
}

async function walk(directory, relative, out) {
  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const childRelative =
      relative === "" ? entry.name : `${relative}/${entry.name}`;
    const childPath = path.join(directory, entry.name);
    if (entry.isDirectory()) await walk(childPath, childRelative, out);
    else if (entry.isFile()) out.push(childRelative);
  }
}

export async function listTestFiles(directory) {
  const files = [];
  await walk(directory, "", files);
  return files.filter((file) => TEST_FILE.test(file)).sort();
}

/** Fixture corpus: one item per test file in verification/fixtures/<f>/input. */
export async function loadFixtureCorpus(root = repoRoot) {
  const fixturesDir = path.join(root, "verification", "fixtures");
  const items = [];
  const fixtures = (await fs.readdir(fixturesDir, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const fixture of fixtures) {
    const inputDir = path.join(fixturesDir, fixture, "input");
    for (const file of await listTestFiles(inputDir)) {
      items.push({
        id: `fixtures/${fixture}/${file}`,
        group: `fixtures/${fixture}`,
        split: "fixture",
        filePath: file,
        source: await fs.readFile(path.join(inputDir, file), "utf8"),
      });
    }
  }
  return items;
}

/** Repo corpus: cached test files of the repositories in governance/corpus.json. */
export async function loadRepoCorpus({
  root = repoRoot,
  cacheDir = defaultCacheDir(),
  split,
} = {}) {
  const manifest = await readManifest(root);
  const items = [];
  const missing = [];
  for (const entry of manifest.repos) {
    if (split !== undefined && entry.split !== split) continue;
    const dir = path.join(cacheDir, entry.id);
    const files = await listTestFiles(dir);
    if (files.length === 0) {
      missing.push(entry.id);
      continue;
    }
    for (const file of files) {
      items.push({
        id: `repos/${entry.id}/${file}`,
        group: `repos/${entry.id}`,
        split: entry.split,
        filePath: file,
        source: await fs.readFile(path.join(dir, file), "utf8"),
      });
    }
  }
  return { items, missing };
}

export async function loadCorpus(options = {}) {
  const sources = options.sources ?? ["fixtures", "repos"];
  const items = [];
  let missing = [];
  if (sources.includes("fixtures"))
    items.push(...(await loadFixtureCorpus(options.root)));
  if (sources.includes("repos")) {
    const repos = await loadRepoCorpus(options);
    items.push(...repos.items);
    missing = repos.missing;
  }
  return { items, missing };
}

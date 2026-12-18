// Downloads the test files of every repository in governance/corpus.json at
// its pinned commit into the local corpus cache (default
// ~/.cache/parallel-blitz/corpus/<id>/, override PARALLEL_BLITZ_CORPUS_CACHE).
// Only test files are fetched, and nothing is written inside this repository.
//
// Usage: node scripts/governance/corpus-fetch.mjs [--only <id,...>] [--force]
// Uses `gh api` for the tree (authenticated, so rate limits are generous) and
// raw.githubusercontent.com for file contents.
import { execFileSync } from "node:child_process";
import { existsSync, promises as fs } from "node:fs";
import path from "node:path";
import { TEST_FILE, defaultCacheDir, readManifest } from "./lib/corpus.mjs";

const args = process.argv.slice(2);
const onlyIndex = args.indexOf("--only");
const only =
  onlyIndex >= 0 ? new Set(args[onlyIndex + 1].split(",")) : undefined;
const force = args.includes("--force");
const cacheDir = defaultCacheDir();
const manifest = await readManifest();

async function fetchText(url) {
  for (let attempt = 1; ; attempt += 1) {
    const response = await fetch(url);
    if (response.ok) return response.text();
    if (attempt >= 3)
      throw new Error(`${url}: HTTP ${String(response.status)}`);
    await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
  }
}

for (const entry of manifest.repos) {
  if (only !== undefined && !only.has(entry.id)) continue;
  const dir = path.join(cacheDir, entry.id);
  const marker = path.join(dir, ".corpus-sha");
  if (!force && existsSync(marker)) {
    const pinned = (await fs.readFile(marker, "utf8")).trim();
    if (pinned === entry.sha) {
      console.log(`${entry.id}: cached`);
      continue;
    }
  }
  const tree = JSON.parse(
    execFileSync(
      "gh",
      ["api", `repos/${entry.repo}/git/trees/${entry.sha}?recursive=1`],
      { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
    ),
  );
  if (tree.truncated) console.log(`${entry.id}: warning, tree truncated`);
  const prefix = entry.subdir === undefined ? "" : `${entry.subdir}/`;
  const files = tree.tree
    .filter((node) => node.type === "blob" && node.path.startsWith(prefix))
    .map((node) => node.path.slice(prefix.length))
    .filter((file) => !file.includes("node_modules/") && TEST_FILE.test(file));
  await fs.rm(dir, { recursive: true, force: true });
  let written = 0;
  const queue = [...files];
  const workers = Array.from({ length: 8 }, async () => {
    for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
      const url = `https://raw.githubusercontent.com/${entry.repo}/${entry.sha}/${prefix}${file}`;
      const target = path.join(dir, file);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, await fetchText(url));
      written += 1;
    }
  });
  await Promise.all(workers);
  await fs.writeFile(marker, `${entry.sha}\n`);
  console.log(`${entry.id}: ${String(written)} test files`);
}

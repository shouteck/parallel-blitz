// Confidence on real repositories: runs the full CLI (all six gates) on pinned
// checkouts of corpus repositories and reports how many come out green.
// Definitions: docs/governance/rule-admission.md, section 4.10.
//
// Usage:
//   node scripts/governance/confidence.mjs [--engine <ref>|worktree]
//        [--split all|train|holdout] [--only id,id] [--json <file>]
//
// Needs the network (clones and package installs) and takes minutes per
// repository. Results are cached per engine commit in
// ~/.cache/parallel-blitz/confidence. Run it through the heavy-job lock.
import { spawnSync } from "node:child_process";
import { promises as fs } from "node:fs";
import { buildRef, resolveRef } from "./lib/build-ref.mjs";
import { measureConfidence } from "./lib/confidence.mjs";
import { readManifest, repoRoot } from "./lib/corpus.mjs";

function option(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : fallback;
}
const log = (line) => {
  console.error(`[confidence] ${line}`);
};

const engineRef = option("--engine", "worktree");
let build;
if (engineRef === "worktree") {
  const status = spawnSync("git", ["status", "--porcelain"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  if (status.stdout.trim() !== "")
    throw new Error(
      "confidence caches results per commit: commit the worktree first, or pass --engine <ref>",
    );
  const built = spawnSync("pnpm", ["build"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  if (built.status !== 0)
    throw new Error(`pnpm build failed:\n${built.stderr}`);
  build = { sha: resolveRef(repoRoot, "HEAD"), dir: repoRoot };
} else {
  build = await buildRef(repoRoot, engineRef, { log });
}

const split = option("--split", "all");
const only = option("--only", undefined)?.split(",");
const manifest = await readManifest();
const entries = manifest.repos.filter(
  (entry) =>
    (split === "all" || entry.split === split) &&
    (only === undefined || only.includes(entry.id)),
);
const summary = await measureConfidence(build, entries, { log });

console.log(
  `confidence (${build.sha.slice(0, 9)}, ${split}): ${String(summary.green)} green, ${String(summary.draft)} draft, ${String(summary.refused)} refused, ${String(summary.other)} error; confidence ${summary.confidence === null ? "n/a" : String(summary.confidence)}`,
);
for (const row of summary.rows)
  console.log(
    `  ${row.id}: ${row.outcome} (${String(row.gatesPassed)}/${String(row.gates)} gates, ${String(row.stopped)} stopped, ${String(row.seconds)} s)${row.detail === undefined ? "" : ` ${row.detail}`}`,
  );
const jsonFile = option("--json", undefined);
if (jsonFile !== undefined)
  await fs.writeFile(
    jsonFile,
    `${JSON.stringify({ schema: "parallel-blitz/confidence@1", engine: build.sha, split, ...summary }, null, 2)}\n`,
  );

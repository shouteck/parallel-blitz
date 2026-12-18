// Measures one engine build over the corpus: health (blocked, crashes,
// idempotence) and per-rule support. Optionally runs leave-one-out
// interactions for every rule (redundancy and rule dependencies).
//
// Usage:
//   node scripts/governance/measure.mjs [--build <dir>] [--sources fixtures,repos]
//        [--interactions] [--json <file>]
// --build defaults to this repository (its dist/ must be built: pnpm build).
import { promises as fs } from "node:fs";
import path from "node:path";
import { loadCorpus, repoRoot } from "./lib/corpus.mjs";
import { runPool } from "./lib/pool.mjs";
import { leaveOneOut, ruleSupport, summarize } from "./lib/metrics.mjs";
import { readRegistry } from "./lib/registry.mjs";

function option(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

const buildDir = path.resolve(option("--build", repoRoot));
const sources = option("--sources", "fixtures,repos").split(",");
const { items, missing } = await loadCorpus({ sources });
if (missing.length > 0)
  console.log(
    `corpus: ${String(missing.length)} repos not cached (run scripts/governance/corpus-fetch.mjs): ${missing.join(", ")}`,
  );
const results = await runPool(buildDir, items, "measure");
const health = summarize(items, results);
const support = ruleSupport(items, results);
const registry = await readRegistry(repoRoot).catch(() => ({ rules: [] }));
const ruleIds = registry.rules.map((rule) => rule.id);

const rules = ruleIds.map((id) => {
  const entry = support.get(id);
  return {
    id,
    items: entry?.items ?? 0,
    repos: entry?.repos.size ?? 0,
    fixtureGroups: entry ? entry.groups.size - entry.repos.size : 0,
  };
});

let interactions = null;
if (process.argv.includes("--interactions")) {
  interactions = [];
  for (const rule of ruleIds) {
    const firedItems = items.filter((item) =>
      results.get(item.id).fired?.includes(rule),
    );
    const without = await runPool(buildDir, firedItems, "traced", {
      disabledRules: [rule],
    });
    const loo = leaveOneOut(rule, items, results, without);
    interactions.push({
      rule,
      firedOn: loo.firedOn,
      redundant: loo.redundant,
      enables: Object.fromEntries(loo.enables),
      suppresses: Object.fromEntries(loo.suppresses),
    });
  }
}

const report = {
  schema: "parallel-blitz/measure@1",
  build: buildDir,
  corpus: {
    items: items.length,
    fixtures: items.filter((item) => item.split === "fixture").length,
    train: items.filter((item) => item.split === "train").length,
    holdout: items.filter((item) => item.split === "holdout").length,
    missingRepos: missing,
  },
  health: {
    ...health,
    nonIdempotentCount: health.nonIdempotent.length,
  },
  rules,
  interactions,
};

const jsonOut = option("--json", undefined);
if (jsonOut !== undefined)
  await fs.writeFile(jsonOut, `${JSON.stringify(report, null, 2)}\n`);

console.log(
  `corpus: ${String(report.corpus.items)} test files (${String(report.corpus.fixtures)} fixture, ${String(report.corpus.train)} train, ${String(report.corpus.holdout)} holdout)`,
);
console.log(
  `health: blocked ${String(health.blocked)} (${(health.blockedRate * 100).toFixed(1)}%), crashes ${String(health.threw)}, non-idempotent ${String(health.nonIdempotent.length)}`,
);
const dead = rules.filter((rule) => rule.items === 0).map((rule) => rule.id);
console.log(
  `rules: ${String(rules.length)} registered, ${String(rules.length - dead.length)} fire on the corpus${dead.length > 0 ? `; never fire: ${dead.join(", ")}` : ""}`,
);
if (interactions !== null) {
  const redundantRules = interactions.filter(
    (entry) => entry.firedOn > 0 && entry.redundant === entry.firedOn,
  );
  console.log(
    `interactions: ${String(redundantRules.length)} rules fully redundant where they fire${redundantRules.length > 0 ? `: ${redundantRules.map((entry) => entry.rule).join(", ")}` : ""}`,
  );
}

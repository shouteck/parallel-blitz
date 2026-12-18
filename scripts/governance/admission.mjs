// Rule admission report: measures a candidate engine against a base engine
// on the corpus and checks governance/policy.json. Method and definitions:
// docs/governance/rule-admission.md.
//
// Usage:
//   node scripts/governance/admission.mjs [--base <ref>] [--candidate <ref>]
//        [--scope <rule,...>] [--sources fixtures,repos] [--interactions]
//        [--mutation <rule-mutation report.json>] [--confidence] [--out <dir>]
//
//   --base        git ref of the engine to compare against (default origin/main)
//   --candidate   git ref, or "worktree" for this checkout (default worktree;
//                 the script runs `pnpm build` first)
//   --scope       rules the change adds, modifies or removes. Defaults to the
//                 rules added or removed in governance/rules.json, plus those
//                 whose registry entry changed. An empty scope declares a
//                 behaviour-neutral change: no output may change.
//   --confidence  also run the full CLI on every corpus repository with both
//                 engines (network, minutes per repository; cached per commit)
//   --out         where report.md, report.json and changes.diff go (default
//                 governance-report/ in the current directory)
//
// Run it through the heavy-job lock on shared machines; it uses every core.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildRef, resolveRef } from "./lib/build-ref.mjs";
import { complexityDelta, engineComplexity } from "./lib/complexity.mjs";
import { measureConfidence } from "./lib/confidence.mjs";
import { loadCorpus, readManifest, repoRoot } from "./lib/corpus.mjs";
import { runPool } from "./lib/pool.mjs";
import { checkRegistry, readRegistry } from "./lib/registry.mjs";

function option(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : fallback;
}
const log = (line) => {
  console.error(`[admission] ${line}`);
};
const hash = (text) => createHash("sha256").update(text).digest("hex");

const policy = JSON.parse(
  await fs.readFile(path.join(repoRoot, "governance", "policy.json"), "utf8"),
);
const baseRef = option("--base", "origin/main");
const candidateRef = option("--candidate", "worktree");
const sources = option("--sources", "fixtures,repos").split(",");
const outDir = path.resolve(option("--out", "governance-report"));

// 1. Engines.
const base = await buildRef(repoRoot, baseRef, { log });
let candidateDir = repoRoot;
let candidateLabel = "worktree";
if (candidateRef === "worktree") {
  log("building worktree");
  const build = spawnSync("pnpm", ["build"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  if (build.status !== 0)
    throw new Error(`pnpm build failed:\n${build.stdout}${build.stderr}`);
} else {
  const built = await buildRef(repoRoot, candidateRef, { log });
  candidateDir = built.dir;
  candidateLabel = `${candidateRef} (${built.sha.slice(0, 9)})`;
}

// Confidence results are cached per engine; a dirty worktree gets its own key.
function candidateCacheKey() {
  if (candidateRef !== "worktree") return resolveRef(repoRoot, candidateRef);
  const head = resolveRef(repoRoot, "HEAD");
  const diff = spawnSync("git", ["diff", "HEAD"], {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  }).stdout;
  return diff === "" ? head : `${head}-dirty-${hash(diff).slice(0, 12)}`;
}

// 2. Registries and scope.
const baseRegistry = await readRegistry(base.dir).catch(() => ({ rules: [] }));
const candidateRegistry = await readRegistry(candidateDir);
const baseById = new Map(baseRegistry.rules.map((rule) => [rule.id, rule]));
const candidateById = new Map(
  candidateRegistry.rules.map((rule) => [rule.id, rule]),
);
const hasBaseRegistry = baseRegistry.rules.length > 0;
const newRules = [...candidateById.keys()].filter(
  (id) => hasBaseRegistry && !baseById.has(id),
);
const removedRules = [...baseById.keys()].filter(
  (id) => !candidateById.has(id),
);
const revisedEntries = [...candidateById.keys()].filter(
  (id) =>
    baseById.has(id) &&
    JSON.stringify(baseById.get(id)) !== JSON.stringify(candidateById.get(id)),
);
const scopeOption = option("--scope", undefined);
const scope =
  scopeOption === undefined
    ? [...newRules, ...revisedEntries, ...removedRules]
    : scopeOption.split(",").filter((id) => id !== "");
const scopeKind = (id) =>
  !baseById.has(id) ? "added" : !candidateById.has(id) ? "removed" : "modified";
const scopeAdded = scope.filter((id) => scopeKind(id) === "added");
const scopeModified = scope.filter((id) => scopeKind(id) === "modified");
const scopeRemoved = scope.filter((id) => scopeKind(id) === "removed");
const scopeInBase = scope.filter((id) => baseById.has(id));
const registryProblems = await checkRegistry(candidateDir, candidateRegistry);

// 3. Corpus.
const { items, missing } = await loadCorpus({ sources });
const corpusHash = hash(
  items.map((item) => `${item.id}\0${hash(item.source)}`).join("\n"),
);
log(
  `corpus: ${String(items.length)} test files${missing.length > 0 ? `, ${String(missing.length)} repos not cached` : ""}`,
);

// 4. Base measurement (cached by engine sha and corpus).
const cacheDir = path.join(os.homedir(), ".cache", "parallel-blitz", "measure");
await fs.mkdir(cacheDir, { recursive: true });
const baseCache = path.join(
  cacheDir,
  `${base.sha}-${corpusHash.slice(0, 16)}.json`,
);
let baseResults;
if (existsSync(baseCache)) {
  baseResults = new Map(
    Object.entries(JSON.parse(await fs.readFile(baseCache, "utf8"))),
  );
  log("base: cached");
} else {
  log(`base: measuring ${baseRef}`);
  const plain = await runPool(base.dir, items, "plain");
  const recheckItems = items
    .filter((item) => !plain.get(item.id).blocked)
    .map((item) => ({ ...item, source: plain.get(item.id).out }));
  const recheck = await runPool(base.dir, recheckItems, "recheck");
  baseResults = new Map();
  for (const item of items) {
    const result = plain.get(item.id);
    baseResults.set(item.id, {
      outHash: hash(result.out),
      blocked: result.blocked,
      threw: result.threw,
      idempotent: result.blocked ? null : recheck.get(item.id).idempotent,
    });
  }
  await fs.writeFile(
    baseCache,
    JSON.stringify(Object.fromEntries(baseResults)),
  );
}

// 5. Candidate measurement.
log("candidate: measuring");
const candidatePlain = await runPool(candidateDir, items, "plain");
const changed = items.filter((item) => {
  const b = baseResults.get(item.id);
  const c = candidatePlain.get(item.id);
  return hash(c.out) !== b.outHash || c.blocked !== b.blocked;
});
const recheckChanged = changed
  .filter((item) => !candidatePlain.get(item.id).blocked)
  .map((item) => ({ ...item, source: candidatePlain.get(item.id).out }));
const candidateRecheck = await runPool(candidateDir, recheckChanged, "recheck");
const candidateIdempotent = (item) => {
  const c = candidatePlain.get(item.id);
  if (c.blocked) return null;
  if (candidateRecheck.has(item.id))
    return candidateRecheck.get(item.id).idempotent;
  return baseResults.get(item.id).idempotent;
};

// 6. Scope attribution. Containment: with the scope rules disabled in both
// engines, candidate and base agree on every file, (C - S)(f) = (B - S)(f).
// For a pure addition this is non-interference, (C - N)(f) = B(f).
let without = null;
let baseWithout = null;
if (scope.length > 0) {
  log(`scope: ${scope.map((id) => `${id} (${scopeKind(id)})`).join(", ")}`);
  without = await runPool(candidateDir, items, "plain", {
    disabledRules: scope,
  });
  if (scopeInBase.length > 0)
    baseWithout = await runPool(base.dir, items, "plain", {
      disabledRules: scopeInBase,
    });
}
const baseOff = (item) => {
  if (baseWithout === null) return baseResults.get(item.id);
  const off = baseWithout.get(item.id);
  return { outHash: hash(off.out), blocked: off.blocked };
};
const affected =
  without === null
    ? []
    : items.filter((item) => {
        const full = candidatePlain.get(item.id);
        const off = without.get(item.id);
        return full.out !== off.out || full.blocked !== off.blocked;
      });
const baseAffected =
  baseWithout === null
    ? []
    : items.filter((item) => {
        const b = baseResults.get(item.id);
        const off = baseOff(item);
        return b.outHash !== off.outHash || b.blocked !== off.blocked;
      });
const uncontained =
  without === null
    ? []
    : items.filter((item) => {
        const off = without.get(item.id);
        const b = baseOff(item);
        return hash(off.out) !== b.outHash || off.blocked !== b.blocked;
      });
const realRepos = (list) =>
  new Set(
    list.filter((item) => item.split !== "fixture").map((item) => item.group),
  );
const repoSupport = realRepos(affected);
const baseRepoSupport = realRepos(baseAffected);
// Existing output that the change rewrites (neither side blocked): reviewers
// judge each of these against the documentation; changes.diff shows them.
const rewritten = changed.filter(
  (item) =>
    item.split !== "fixture" &&
    !baseResults.get(item.id).blocked &&
    !candidatePlain.get(item.id).blocked,
);

// 7. Health deltas.
const delta = {
  newlyBlocked: [],
  newlyUnblocked: [],
  newlyCrashing: [],
  newNonIdempotent: [],
};
for (const item of items) {
  const b = baseResults.get(item.id);
  const c = candidatePlain.get(item.id);
  if (!b.blocked && c.blocked) delta.newlyBlocked.push(item.id);
  if (b.blocked && !c.blocked) delta.newlyUnblocked.push(item.id);
  if (!b.threw && c.threw) delta.newlyCrashing.push(item.id);
  if (b.idempotent !== false && candidateIdempotent(item) === false)
    delta.newNonIdempotent.push(item.id);
}
const splits = {};
for (const split of ["fixture", "train", "holdout"]) {
  const list = items.filter((item) => item.split === split);
  splits[split] = {
    items: list.length,
    changed: changed.filter((item) => item.split === split).length,
    affectedByScope: affected.filter((item) => item.split === split).length,
    baseBlocked: list.filter((item) => baseResults.get(item.id).blocked).length,
    candidateBlocked: list.filter((item) => candidatePlain.get(item.id).blocked)
      .length,
  };
}

// 8. Interactions of the scope rules (optional): traced runs on affected items.
let interactions = null;
if (process.argv.includes("--interactions") && scope.length > 0) {
  const traced = await runPool(candidateDir, affected, "traced");
  interactions = [];
  for (const rule of scope) {
    const tracedWithout = await runPool(candidateDir, affected, "traced", {
      disabledRules: [rule],
    });
    const enables = new Map();
    const suppresses = new Map();
    let firedOn = 0;
    for (const item of affected) {
      const withFired = new Set(
        (traced.get(item.id).fired ?? []).filter((id) => id !== rule),
      );
      if (!(traced.get(item.id).fired ?? []).includes(rule)) continue;
      firedOn += 1;
      const withoutFired = new Set(tracedWithout.get(item.id).fired ?? []);
      for (const other of withFired)
        if (!withoutFired.has(other))
          enables.set(other, (enables.get(other) ?? 0) + 1);
      for (const other of withoutFired)
        if (!withFired.has(other))
          suppresses.set(other, (suppresses.get(other) ?? 0) + 1);
    }
    interactions.push({
      rule,
      firedOn,
      enables: Object.fromEntries(enables),
      suppresses: Object.fromEntries(suppresses),
    });
  }
}

// 9. Complexity.
const complexityBase = await engineComplexity(base.dir);
const complexityCandidate = await engineComplexity(candidateDir);
const complexity = complexityDelta(complexityBase, complexityCandidate);
const complexityWarnings = Object.entries(policy.complexityWarnPercent)
  .filter(([key, limit]) => (complexity[key]?.percent ?? 0) > limit)
  .map(
    ([key, limit]) =>
      `${key} grew ${String(complexity[key].percent)}% (warn above ${String(limit)}%)`,
  );

// 10. Mutation (optional, from scripts/governance/rule-mutation.mjs).
let mutation = null;
const mutationFile = option("--mutation", undefined);
if (mutationFile !== undefined)
  mutation = JSON.parse(await fs.readFile(mutationFile, "utf8"));

// 11. Confidence (optional): full runs on every corpus repository. This is a
// regression check (a repository that migrated green must stay green), so
// train repositories count as much as holdout ones.
let confidence = null;
if (process.argv.includes("--confidence")) {
  const entries = (await readManifest()).repos;
  const candidateKey = candidateCacheKey();
  const baseConfidence = await measureConfidence(base, entries, { log });
  const candidateConfidence = await measureConfidence(
    { sha: candidateKey, dir: candidateDir },
    entries,
    { log },
  );
  const outcomeOf = (summary, id) =>
    summary.rows.find((row) => row.id === id)?.outcome;
  confidence = {
    base: baseConfidence,
    candidate: candidateConfidence,
    newlyFailing: entries
      .filter(
        (entry) =>
          outcomeOf(baseConfidence, entry.id) === "green" &&
          outcomeOf(candidateConfidence, entry.id) !== "green",
      )
      .map((entry) => entry.id),
    newlyGreen: entries
      .filter(
        (entry) =>
          outcomeOf(baseConfidence, entry.id) !== "green" &&
          outcomeOf(candidateConfidence, entry.id) === "green",
      )
      .map((entry) => entry.id),
  };
}

// 12. Verdict.
const failures = [];
const warnings = [...complexityWarnings];
if (registryProblems.length > 0)
  failures.push(`registry: ${registryProblems.join("; ")}`);
if (scope.length === 0 && changed.length > 0)
  failures.push(
    `behaviour-neutral change (empty scope) changed ${String(changed.length)} outputs`,
  );
if (scope.length > 0 && policy.requireContainment && uncontained.length > 0)
  failures.push(
    `containment: with the scope rules disabled, ${String(uncontained.length)} outputs still differ from the base (the change reaches beyond its declared rules)`,
  );
if (changed.length > 0)
  for (const id of scopeModified)
    if (candidateById.get(id)?.status === "legacy")
      failures.push(
        `registry: ${id} is modified but still legacy; give it documentation, a scope statement and fixtures, and mark it admitted`,
      );
if (rewritten.length > 0)
  warnings.push(
    `${String(rewritten.length)} existing outputs on real repositories change: the PR must say why each new output is correct (see changes.diff)`,
  );
if (delta.newlyBlocked.length > policy.maxNewlyBlocked)
  failures.push(`${String(delta.newlyBlocked.length)} files newly blocked`);
if (delta.newlyCrashing.length > policy.maxNewlyCrashing)
  failures.push(
    `${String(delta.newlyCrashing.length)} files newly crash the engine`,
  );
if (delta.newNonIdempotent.length > policy.maxNewNonIdempotent)
  failures.push(
    `${String(delta.newNonIdempotent.length)} files newly non-idempotent`,
  );
let tier =
  scope.length === 0
    ? "n/a (behaviour-neutral)"
    : scopeAdded.length + scopeModified.length === 0
      ? "n/a (removal)"
      : "core";
if (tier === "core" && repoSupport.size < policy.minRepoSupport) {
  tier = "community";
  warnings.push(
    `support: the scope rules affect ${String(repoSupport.size)} real repos (core needs ${String(policy.minRepoSupport)}); admissible to the community tier only`,
  );
}
if (mutation !== null && mutation.score < policy.minMutationScore)
  warnings.push(
    `mutation score ${String(mutation.score)} below ${String(policy.minMutationScore)}: the fixtures miss some ways the rule can break; add fixtures that kill the surviving mutants`,
  );
if (
  confidence !== null &&
  confidence.newlyFailing.length > (policy.maxNewlyFailingRepos ?? 0)
)
  failures.push(
    `confidence: ${confidence.newlyFailing.join(", ")} no longer migrate green`,
  );
const verdict = failures.length === 0 ? "PASS" : "FAIL";

const report = {
  schema: "parallel-blitz/admission@1",
  verdict,
  tier,
  base: { ref: baseRef, sha: base.sha },
  candidate: candidateLabel,
  candidateSha:
    candidateRef === "worktree" ? resolveRef(repoRoot, "HEAD") : null,
  scope,
  scopeKinds: {
    added: scopeAdded,
    modified: scopeModified,
    removed: scopeRemoved,
  },
  newRules,
  removedRules,
  corpus: { items: items.length, missingRepos: missing, hash: corpusHash },
  changed: changed.map((item) => item.id),
  affectedByScope: affected.map((item) => item.id),
  uncontained: uncontained.map((item) => item.id),
  rewritten: rewritten.map((item) => item.id),
  support: { repos: [...repoSupport].sort(), items: affected.length },
  baseSupport: {
    repos: [...baseRepoSupport].sort(),
    items: baseAffected.length,
  },
  splits,
  delta,
  interactions,
  complexity,
  mutation,
  confidence,
  failures,
  warnings,
};

const list = (ids, limit = 15) =>
  ids.length === 0
    ? "none"
    : `${ids
        .slice(0, limit)
        .map((id) => `\`${id}\``)
        .join(
          ", ",
        )}${ids.length > limit ? ` and ${String(ids.length - limit)} more` : ""}`;
const md = [];
md.push(`# Rule admission report: ${verdict}`);
md.push("");
md.push(
  `- Base: \`${baseRef}\` (${base.sha.slice(0, 9)}); candidate: ${candidateLabel}`,
);
md.push(
  `- Scope: ${scope.length === 0 ? "none (behaviour-neutral change)" : scope.map((id) => `\`${id}\` (${scopeKind(id)})`).join(", ")}`,
);
md.push(`- Tier: ${tier}`);
md.push(
  `- Corpus: ${String(items.length)} test files (${String(splits.fixture.items)} fixture, ${String(splits.train.items)} train, ${String(splits.holdout.items)} holdout)${missing.length > 0 ? `; not cached: ${missing.join(", ")}` : ""}`,
);
md.push("");
if (failures.length > 0) {
  md.push("## Failures");
  for (const failure of failures) md.push(`- ${failure}`);
  md.push("");
}
if (warnings.length > 0) {
  md.push("## Warnings");
  for (const warning of warnings) md.push(`- ${warning}`);
  md.push("");
}
md.push("## Metrics");
md.push("");
md.push("| Metric | Value |");
md.push("| :--- | :--- |");
md.push(
  `| Blast radius (outputs changed vs base) | ${String(changed.length)} |`,
);
md.push(
  `| Support (files / real repos where the scope rules have an effect) | ${String(affected.length)} / ${String(repoSupport.size)} |`,
);
md.push(
  `| Support in base (files / real repos where the scope rules have an effect) | ${String(baseAffected.length)} / ${String(baseRepoSupport.size)} |`,
);
md.push(
  `| Containment (scope off in both, outputs still differing) | ${String(uncontained.length)} |`,
);
md.push(
  `| Existing outputs rewritten on real repos | ${String(rewritten.length)} |`,
);
md.push(
  `| Newly blocked / unblocked | ${String(delta.newlyBlocked.length)} / ${String(delta.newlyUnblocked.length)} |`,
);
md.push(`| Newly crashing | ${String(delta.newlyCrashing.length)} |`);
md.push(`| Newly non-idempotent | ${String(delta.newNonIdempotent.length)} |`);
md.push(
  `| Mutation score | ${mutation === null ? "not run" : String(mutation.score)} |`,
);
md.push(
  `| Corpus repos green (base -> candidate) | ${confidence === null ? "not run" : `${String(confidence.base.green)} -> ${String(confidence.candidate.green)} of ${String(confidence.base.rows.length)}; newly failing: ${confidence.newlyFailing.join(", ") || "none"}; newly green: ${confidence.newlyGreen.join(", ") || "none"}`} |`,
);
md.push("");
md.push(
  "| Split | Files | Changed | Affected by scope | Blocked (base -> candidate) |",
);
md.push("| :--- | ---: | ---: | ---: | :--- |");
for (const [split, s] of Object.entries(splits))
  md.push(
    `| ${split} | ${String(s.items)} | ${String(s.changed)} | ${String(s.affectedByScope)} | ${String(s.baseBlocked)} -> ${String(s.candidateBlocked)} |`,
  );
md.push("");
md.push("| Complexity | Base | Candidate | Change |");
md.push("| :--- | ---: | ---: | ---: |");
for (const [key, entry] of Object.entries(complexity))
  md.push(
    `| ${key} | ${String(entry.before)} | ${String(entry.after)} | ${entry.change > 0 ? "+" : ""}${String(entry.change)}${entry.percent === null ? "" : ` (${String(entry.percent)}%)`} |`,
  );
md.push("");
md.push("## Details");
md.push(`- Support repos: ${list([...repoSupport].sort())}`);
md.push(`- Changed: ${list(report.changed)}`);
md.push(`- Uncontained: ${list(report.uncontained)}`);
md.push(`- Rewritten existing outputs: ${list(report.rewritten)}`);
md.push(`- Newly blocked: ${list(delta.newlyBlocked)}`);
md.push(`- Newly unblocked: ${list(delta.newlyUnblocked)}`);
md.push(`- Newly non-idempotent: ${list(delta.newNonIdempotent)}`);
if (interactions !== null) {
  md.push("");
  md.push("## Interactions (leave-one-out on affected files)");
  for (const entry of interactions) {
    const fmt = (map) => {
      const pairs = Object.entries(map);
      return pairs.length === 0
        ? "none"
        : pairs.map(([id, n]) => `\`${id}\` (${String(n)})`).join(", ");
    };
    md.push(
      `- \`${entry.rule}\` fired on ${String(entry.firedOn)}; enables ${fmt(entry.enables)}; suppresses ${fmt(entry.suppresses)}`,
    );
  }
}
md.push("");

await fs.mkdir(outDir, { recursive: true });

// changes.diff: base and candidate output for every changed file.
const diffFile = path.join(outDir, "changes.diff");
if (changed.length > 0) {
  const baseChanged = await runPool(base.dir, changed, "plain");
  const scratch = mkdtempSync(path.join(os.tmpdir(), "pb-admission-"));
  const safe = (id) => id.replace(/[^\w.-]+/g, "__");
  for (const [side, results] of [
    ["base", baseChanged],
    ["candidate", candidatePlain],
  ]) {
    await fs.mkdir(path.join(scratch, side));
    for (const item of changed) {
      const result = results.get(item.id);
      await fs.writeFile(
        path.join(scratch, side, safe(item.id)),
        result.blocked ? `[blocked]\n${result.out}` : result.out,
      );
    }
  }
  const diff = spawnSync(
    "git",
    ["diff", "--no-index", "--no-color", "base", "candidate"],
    { cwd: scratch, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
  );
  await fs.writeFile(diffFile, diff.stdout);
  await fs.rm(scratch, { recursive: true, force: true });
} else {
  await fs.rm(diffFile, { force: true });
}
await fs.writeFile(
  path.join(outDir, "report.json"),
  `${JSON.stringify(report, null, 2)}\n`,
);
await fs.writeFile(path.join(outDir, "report.md"), md.join("\n"));
console.log(md.join("\n"));
console.log(`admission: ${verdict}`);
process.exit(verdict === "PASS" ? 0 : 1);

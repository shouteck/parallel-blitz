// Order dependence between rules that act on the same file.
//
// For every pair of rules (A before B in the pipeline) that both act on some
// corpus file, run those files with B moved directly in front of A. A file
// whose output or blocked state changes shows that the pair does not commute:
// the result depends on the pipeline order. This is the empirical stand-in for
// critical-pair (confluence) analysis in term rewriting. Pairs that commute on
// every file they share can be reordered freely; pairs that don't are order
// constraints to keep in mind when either rule changes.
//
// Usage:
//   node scripts/governance/order.mjs [--build] [--sources fixtures,repos]
//        [--json <file>]
//
// Run it through the heavy-job lock on shared machines; it uses every core.
import { spawnSync } from "node:child_process";
import { promises as fs } from "node:fs";
import { loadCorpus, repoRoot } from "./lib/corpus.mjs";
import { runPool } from "./lib/pool.mjs";
import { pipelineRules } from "./lib/registry.mjs";

function option(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

if (process.argv.includes("--build")) {
  const build = spawnSync("pnpm", ["build"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  if (build.status !== 0)
    throw new Error(`pnpm build failed:\n${build.stdout}${build.stderr}`);
}

const sources = option("--sources", "fixtures,repos").split(",");
const { items } = await loadCorpus({ sources });
const pipeline = await pipelineRules(repoRoot);
const position = new Map(pipeline.map((rule, index) => [rule, index]));

const traced = await runPool(repoRoot, items, "traced");
const byId = new Map(items.map((item) => [item.id, item]));

// Co-firing pairs and the files they share.
const shared = new Map(); // "A>B" -> item ids
for (const item of items) {
  const fired = (traced.get(item.id).fired ?? [])
    .filter((rule) => position.has(rule))
    .sort((a, b) => position.get(a) - position.get(b));
  for (let i = 0; i < fired.length; i += 1)
    for (let k = i + 1; k < fired.length; k += 1) {
      const key = `${fired[i]}>${fired[k]}`;
      if (!shared.has(key)) shared.set(key, []);
      shared.get(key).push(item.id);
    }
}

// Rerun each shared file with the later rule moved in front of the earlier one.
const swapped = [];
for (const [key, ids] of shared) {
  const [first, second] = key.split(">");
  const order = pipeline.filter((rule) => rule !== second);
  order.splice(order.indexOf(first), 0, second);
  for (const id of ids)
    swapped.push({ ...byId.get(id), id: `${key}\0${id}`, ruleOrder: order });
}
const plain = await runPool(repoRoot, items, "plain");
const rerun = await runPool(repoRoot, swapped, "plain");

const pairs = [];
for (const [key, ids] of shared) {
  const [first, second] = key.split(">");
  const differing = ids.filter((id) => {
    const base = plain.get(id);
    const other = rerun.get(`${key}\0${id}`);
    return base.out !== other.out || base.blocked !== other.blocked;
  });
  pairs.push({ first, second, shared: ids.length, orderDependent: differing });
}
pairs.sort(
  (a, b) =>
    b.orderDependent.length - a.orderDependent.length || b.shared - a.shared,
);
const dependent = pairs.filter((pair) => pair.orderDependent.length > 0);

console.log(
  `order: ${String(pairs.length)} co-firing rule pairs over ${String(items.length)} files; ${String(dependent.length)} depend on order`,
);
for (const pair of dependent)
  console.log(
    `  ${pair.first} -> ${pair.second}: ${String(pair.orderDependent.length)} of ${String(pair.shared)} shared files change when swapped`,
  );

const jsonFile = option("--json", undefined);
if (jsonFile !== undefined)
  await fs.writeFile(
    jsonFile,
    `${JSON.stringify({ schema: "parallel-blitz/order@1", files: items.length, pairs }, null, 2)}\n`,
  );

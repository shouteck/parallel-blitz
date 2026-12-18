// Checks governance/rules.json against the transform pipeline.
//
// Usage:
//   node scripts/governance/registry.mjs            check (exit 1 on problems)
//   node scripts/governance/registry.mjs --sync     add missing pipeline rules
//                                                   as legacy entries, keep
//                                                   existing entries, reorder
//                                                   to pipeline order
import { promises as fs } from "node:fs";
import path from "node:path";
import { repoRoot } from "./lib/corpus.mjs";
import {
  checkRegistry,
  docReferencesFor,
  pipelineRules,
  readRegistry,
} from "./lib/registry.mjs";

const file = path.join(repoRoot, "governance", "rules.json");

if (process.argv.includes("--sync")) {
  let registry;
  try {
    registry = await readRegistry(repoRoot);
  } catch {
    registry = { schema: "parallel-blitz/rules@1", rules: [] };
  }
  const existing = new Map(registry.rules.map((rule) => [rule.id, rule]));
  const rules = [];
  for (const id of await pipelineRules(repoRoot)) {
    rules.push(
      existing.get(id) ?? {
        id,
        tier: "core",
        status: "legacy",
        kind: "ast",
        docs: await docReferencesFor(repoRoot, id),
      },
    );
  }
  await fs.writeFile(
    file,
    `${JSON.stringify({ schema: "parallel-blitz/rules@1", rules }, null, 2)}\n`,
  );
  console.log(`registry: synced ${String(rules.length)} rules`);
}

const problems = await checkRegistry(repoRoot, await readRegistry(repoRoot));
if (problems.length > 0) {
  for (const problem of problems) console.log(`  - ${problem}`);
  console.log(`registry: FAIL (${String(problems.length)} problems)`);
  process.exit(1);
}
console.log("registry: PASS");

// Engine complexity ledger.
//
// Usage:
//   node scripts/governance/complexity.mjs           print current vs ledger
//   node scripts/governance/complexity.mjs --check   fail when the ledger is stale
//   node scripts/governance/complexity.mjs --write   rewrite the ledger
//
// The ledger is a ratchet you can see: a PR that grows the engine must commit
// the new ledger, so the growth appears in its diff and in the admission report.
import { promises as fs } from "node:fs";
import path from "node:path";
import { repoRoot } from "./lib/corpus.mjs";
import { complexityDelta, engineComplexity } from "./lib/complexity.mjs";

const ledgerFile = path.join(repoRoot, "governance", "complexity-ledger.json");
const current = await engineComplexity(repoRoot);

if (process.argv.includes("--write")) {
  await fs.writeFile(
    ledgerFile,
    `${JSON.stringify({ schema: "parallel-blitz/complexity@1", ...current }, null, 2)}\n`,
  );
  console.log("complexity: ledger written");
  process.exit(0);
}

const ledger = JSON.parse(await fs.readFile(ledgerFile, "utf8"));
const delta = complexityDelta(ledger, current);
const stale = Object.values(delta).some((entry) => entry.change !== 0);
for (const [key, entry] of Object.entries(delta)) {
  const percent =
    entry.percent === null
      ? ""
      : ` (${entry.percent > 0 ? "+" : ""}${String(entry.percent)}%)`;
  console.log(
    `  ${key}: ${String(entry.before)} -> ${String(entry.after)}${percent}`,
  );
}
if (process.argv.includes("--check") && stale) {
  console.log(
    "complexity: FAIL (ledger is stale; run node scripts/governance/complexity.mjs --write and commit it)",
  );
  process.exit(1);
}
console.log(`complexity: ${stale ? "changed since ledger" : "PASS"}`);

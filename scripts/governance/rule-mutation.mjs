// Per-rule mutation score: how well the fixtures and engine checks pin down
// one rule's logic. Mutates the compiled rule function (dist/), one mutant at
// a time, in a scratch copy, and counts the mutants the test suite kills.
//
// A surviving mutant means the rule's code can change without any test
// noticing: its scope is under-specified (a rule may then fire, or not fire,
// in situations nobody decided). Survivors are listed for review; some may be
// equivalent mutants (same behaviour), which no tool can rule out.
//
// Usage:
//   node scripts/governance/rule-mutation.mjs --rule <functionName>
//        [--build <dir>] [--max <n>] [--json <file>]
// Heavy: each mutant runs the fixture suite and the engine checks.
import { spawnSync } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { repoRoot } from "./lib/corpus.mjs";

function option(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : fallback;
}
const rule = option("--rule", undefined);
if (rule === undefined) {
  console.error("usage: rule-mutation.mjs --rule <functionName>");
  process.exit(2);
}
const buildDir = path.resolve(option("--build", repoRoot));
const max = Number(option("--max", "60"));
// Rules live in the pipeline file or in one of the rule modules next to it.
const engineDir = path.join("dist", "engine", "internal");
const candidates = [
  path.join(engineDir, "text-transform.js"),
  ...(await fs.readdir(path.join(buildDir, engineDir, "rules")))
    .filter((name) => name.endsWith(".js"))
    .sort()
    .map((name) => path.join(engineDir, "rules", name)),
];
let target = null;
let original = "";
let source = null;
let fn = null;
for (const candidate of candidates) {
  const text = await fs.readFile(path.join(buildDir, candidate), "utf8");
  const parsed = ts.createSourceFile(
    candidate,
    text,
    ts.ScriptTarget.Latest,
    true,
  );
  for (const statement of parsed.statements)
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === rule) {
      target = candidate;
      original = text;
      source = parsed;
      fn = statement;
    }
  if (fn !== null) break;
}
if (fn === null) {
  console.error(`rule-mutation: no function ${rule} in ${engineDir}`);
  process.exit(2);
}
const FLIPS = new Map([
  [ts.SyntaxKind.EqualsEqualsEqualsToken, "!=="],
  [ts.SyntaxKind.ExclamationEqualsEqualsToken, "==="],
  [ts.SyntaxKind.EqualsEqualsToken, "!="],
  [ts.SyntaxKind.ExclamationEqualsToken, "=="],
  [ts.SyntaxKind.AmpersandAmpersandToken, "||"],
  [ts.SyntaxKind.BarBarToken, "&&"],
  [ts.SyntaxKind.LessThanToken, ">="],
  [ts.SyntaxKind.GreaterThanToken, "<="],
  [ts.SyntaxKind.LessThanEqualsToken, ">"],
  [ts.SyntaxKind.GreaterThanEqualsToken, "<"],
]);
const mutants = [];
const lineOf = (pos) => source.getLineAndCharacterOfPosition(pos).line + 1;
const visit = (node) => {
  if (ts.isBinaryExpression(node) && FLIPS.has(node.operatorToken.kind)) {
    const op = node.operatorToken;
    mutants.push({
      kind: `operator ${op.getText()} -> ${FLIPS.get(op.kind)}`,
      line: lineOf(op.getStart()),
      start: op.getStart(),
      end: op.getEnd(),
      text: FLIPS.get(op.kind),
    });
  }
  if (
    ts.isPrefixUnaryExpression(node) &&
    node.operator === ts.SyntaxKind.ExclamationToken
  ) {
    mutants.push({
      kind: "remove negation",
      line: lineOf(node.getStart()),
      start: node.getStart(),
      end: node.operand.getStart(),
      text: "",
    });
  }
  if (ts.isIfStatement(node)) {
    const condition = node.expression;
    mutants.push({
      kind: "negate if condition",
      line: lineOf(condition.getStart()),
      start: condition.getStart(),
      end: condition.getEnd(),
      text: `!(${condition.getText()})`,
    });
  }
  if (
    ts.isReturnStatement(node) &&
    node.expression === undefined &&
    ts.isBlock(node.parent) &&
    ts.isIfStatement(node.parent.parent)
  ) {
    mutants.push({
      kind: "drop guard return",
      line: lineOf(node.getStart()),
      start: node.getStart(),
      end: node.getEnd(),
      text: ";",
    });
  }
  ts.forEachChild(node, visit);
};
ts.forEachChild(fn, visit);
mutants.sort((a, b) => a.start - b.start);
const selected = mutants.slice(0, max);

// 2. Scratch copy with the files the suite needs.
const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "pb-rule-mutation-"));
await fs.cp(path.join(buildDir, "dist"), path.join(scratch, "dist"), {
  recursive: true,
});
await fs.cp(path.join(repoRoot, "scripts"), path.join(scratch, "scripts"), {
  recursive: true,
});
for (const dir of ["verification", "governance"])
  await fs.cp(path.join(repoRoot, dir), path.join(scratch, dir), {
    recursive: true,
  });
await fs.copyFile(
  path.join(repoRoot, "vitest.verify.config.mjs"),
  path.join(scratch, "vitest.verify.config.mjs"),
);
await fs.copyFile(
  path.join(repoRoot, "package.json"),
  path.join(scratch, "package.json"),
);
await fs.symlink(
  path.join(repoRoot, "node_modules"),
  path.join(scratch, "node_modules"),
);

const suite = () => {
  const fixtures = spawnSync(
    process.execPath,
    ["verification/fixtures/run-fixtures.mjs", "--fail-fast"],
    { cwd: scratch, encoding: "utf8" },
  );
  if (fixtures.status === null)
    throw new Error(
      `fixtures did not finish: ${String(fixtures.error ?? fixtures.signal)}`,
    );
  if (fixtures.status !== 0) return "fixtures";
  const checks = spawnSync(
    process.execPath,
    [
      "node_modules/vitest/vitest.mjs",
      "run",
      "--config",
      "vitest.verify.config.mjs",
      "verification/engine/",
    ],
    { cwd: scratch, encoding: "utf8" },
  );
  if (checks.status === null)
    throw new Error(
      `engine checks did not finish: ${String(checks.error ?? checks.signal)}`,
    );
  if (checks.status !== 0) return "engine checks";
  return null;
};

const baseline = suite();
if (baseline !== null) {
  console.error(
    `rule-mutation: the unmutated suite fails (${baseline}); fix that first`,
  );
  await fs.rm(scratch, { recursive: true, force: true });
  process.exit(2);
}

const results = [];
for (const [index, mutant] of selected.entries()) {
  const mutated =
    original.slice(0, mutant.start) + mutant.text + original.slice(mutant.end);
  await fs.writeFile(path.join(scratch, target), mutated);
  const killedBy = suite();
  results.push({ ...mutant, killed: killedBy !== null, killedBy });
  console.error(
    `[${String(index + 1)}/${String(selected.length)}] line ${String(mutant.line)} ${mutant.kind}: ${killedBy === null ? "SURVIVED" : `killed (${killedBy})`}`,
  );
}
await fs.rm(scratch, { recursive: true, force: true });

const killed = results.filter((result) => result.killed).length;
const report = {
  schema: "parallel-blitz/rule-mutation@1",
  rule,
  mutants: results.length,
  enumerated: mutants.length,
  killed,
  score:
    results.length === 0 ? null : Number((killed / results.length).toFixed(3)),
  survivors: results
    .filter((result) => !result.killed)
    .map(({ kind, line }) => ({ kind, line })),
};
const jsonOut = option("--json", undefined);
if (jsonOut !== undefined)
  await fs.writeFile(jsonOut, `${JSON.stringify(report, null, 2)}\n`);
console.log(
  `rule-mutation: ${rule} score ${String(report.score)} (${String(killed)}/${String(results.length)} killed${mutants.length > results.length ? `, ${String(mutants.length)} enumerated, capped at ${String(max)}` : ""})`,
);
for (const survivor of report.survivors)
  console.log(`  survived: line ${String(survivor.line)} ${survivor.kind}`);

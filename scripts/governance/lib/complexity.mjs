// Engine complexity metrics, computed from src/engine with the TypeScript
// compiler API. Lehman's laws predict complexity grows unless it is watched;
// governance/complexity-ledger.json records the current values so every PR
// that grows the engine shows the growth in its diff.
import { promises as fs } from "node:fs";
import path from "node:path";
import ts from "typescript";

const BRANCH_KINDS = new Set([
  ts.SyntaxKind.IfStatement,
  ts.SyntaxKind.ConditionalExpression,
  ts.SyntaxKind.CaseClause,
  ts.SyntaxKind.ForStatement,
  ts.SyntaxKind.ForInStatement,
  ts.SyntaxKind.ForOfStatement,
  ts.SyntaxKind.WhileStatement,
  ts.SyntaxKind.DoStatement,
  ts.SyntaxKind.CatchClause,
]);
const BRANCH_OPERATORS = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
]);

function functionName(node) {
  if (node.name && ts.isIdentifier(node.name)) return node.name.text;
  if (
    node.parent &&
    ts.isVariableDeclaration(node.parent) &&
    ts.isIdentifier(node.parent.name)
  )
    return node.parent.name.text;
  return null;
}

/** Decision points inside node, not descending into nested named functions. */
function branchesIn(node) {
  let count = 0;
  const visit = (child) => {
    if (BRANCH_KINDS.has(child.kind)) count += 1;
    if (
      ts.isBinaryExpression(child) &&
      BRANCH_OPERATORS.has(child.operatorToken.kind)
    )
      count += 1;
    ts.forEachChild(child, visit);
  };
  ts.forEachChild(node, visit);
  return count;
}

export async function engineComplexity(repoRoot) {
  const engineDir = path.join(repoRoot, "src", "engine");
  const files = [];
  async function walk(dir) {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.name.endsWith(".ts")) files.push(full);
    }
  }
  await walk(engineDir);
  files.sort();
  const perFile = {};
  const topFunctions = [];
  let lines = 0;
  let functions = 0;
  let branches = 0;
  let pipelineRules = 0;
  for (const file of files) {
    const text = await fs.readFile(file, "utf8");
    const source = ts.createSourceFile(
      file,
      text,
      ts.ScriptTarget.Latest,
      true,
    );
    const fileLines = text.split("\n").length;
    let fileFunctions = 0;
    let fileBranches = 0;
    for (const statement of source.statements) {
      let fn = null;
      if (ts.isFunctionDeclaration(statement)) fn = statement;
      else if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          if (
            declaration.initializer &&
            (ts.isArrowFunction(declaration.initializer) ||
              ts.isFunctionExpression(declaration.initializer))
          )
            fn = declaration.initializer;
        }
      }
      if (fn === null) continue;
      const name = functionName(fn) ?? "(anonymous)";
      const start = source.getLineAndCharacterOfPosition(fn.getStart()).line;
      const end = source.getLineAndCharacterOfPosition(fn.getEnd()).line;
      const fnBranches = branchesIn(fn);
      fileFunctions += 1;
      fileBranches += fnBranches;
      topFunctions.push({
        file: path.relative(repoRoot, file),
        name,
        lines: end - start + 1,
        branches: fnBranches,
      });
    }
    pipelineRules += (text.match(/\bstep\("([A-Za-z0-9_]+)"/g) ?? []).length;
    perFile[path.relative(repoRoot, file)] = {
      lines: fileLines,
      functions: fileFunctions,
      branches: fileBranches,
    };
    lines += fileLines;
    functions += fileFunctions;
    branches += fileBranches;
  }
  topFunctions.sort((a, b) => b.branches - a.branches);
  return {
    totals: {
      files: files.length,
      lines,
      functions,
      branches,
      pipelineRules,
      branchesPerFunction: Number((branches / functions).toFixed(2)),
    },
    perFile,
    largestFunctions: topFunctions.slice(0, 15),
  };
}

/** Growth of each total, current against the ledger. */
export function complexityDelta(ledger, current) {
  const delta = {};
  for (const key of Object.keys(current.totals)) {
    const before = ledger.totals[key] ?? 0;
    const after = current.totals[key];
    delta[key] = {
      before,
      after,
      change: Number((after - before).toFixed(2)),
      percent:
        before === 0
          ? null
          : Number((((after - before) / before) * 100).toFixed(2)),
    };
  }
  return delta;
}

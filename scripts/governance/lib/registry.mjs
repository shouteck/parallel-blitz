// The rule registry (governance/rules.json): one entry per AST rule in the
// transform pipeline, in pipeline order. New rules must carry documentation,
// a scope statement and fixtures; rules that predate the registry are marked
// "legacy" (grandfathered, not exempt from the corpus metrics).
import { existsSync, promises as fs } from "node:fs";
import path from "node:path";

export const PIPELINE_FILE = "src/engine/internal/text-transform.ts";

export const RULES_DIR = "src/engine/internal/rules";

/** The pipeline file and the rule modules, in a stable order. */
export async function ruleSourceFiles(repoRoot) {
  const names = await fs.readdir(path.join(repoRoot, RULES_DIR));
  return [
    PIPELINE_FILE,
    ...names
      .filter((name) => name.endsWith(".ts"))
      .sort()
      .map((name) => `${RULES_DIR}/${name}`),
  ];
}

export async function pipelineRules(repoRoot) {
  const text = await fs.readFile(path.join(repoRoot, PIPELINE_FILE), "utf8");
  return [...text.matchAll(/\bstep\("([A-Za-z0-9_]+)"/g)].map((m) => m[1]);
}

export async function readRegistry(repoRoot) {
  const file = path.join(repoRoot, "governance", "rules.json");
  return JSON.parse(await fs.readFile(file, "utf8"));
}

/** Documentation references in the comment block right above a function. */
export async function docReferencesFor(repoRoot, functionName) {
  const pattern = new RegExp(`\\n(?:export )?function ${functionName}\\(`);
  let text = "";
  let index = -1;
  for (const file of await ruleSourceFiles(repoRoot)) {
    text = await fs.readFile(path.join(repoRoot, file), "utf8");
    index = text.search(pattern);
    if (index >= 0) break;
  }
  if (index < 0) return [];
  const before = text.slice(0, index);
  const commentEnd = before.lastIndexOf("*/");
  if (commentEnd < 0 || before.length - commentEnd > 4) return [];
  const comment = before.slice(
    before.lastIndexOf("/**", commentEnd),
    commentEnd,
  );
  const refs = new Set();
  for (const m of comment.matchAll(/https?:\/\/[^\s)>\]]+/g)) refs.add(m[0]);
  for (const m of comment.matchAll(
    /docs\/[\w./-]+\.md(?:[^\n]*?v\d+\.\d+\.\d+)?/g,
  ))
    refs.add(m[0].trim());
  return [...refs];
}

/** Structural checks; returns a list of problems (empty when valid). */
export async function checkRegistry(repoRoot, registry) {
  const problems = [];
  if (registry.schema !== "parallel-blitz/rules@1")
    problems.push(`unexpected schema ${String(registry.schema)}`);
  const pipeline = await pipelineRules(repoRoot);
  const listed = registry.rules.map((rule) => rule.id);
  const listedSet = new Set(listed);
  const pipelineSet = new Set(pipeline);
  for (const id of pipeline)
    if (!listedSet.has(id))
      problems.push(
        `rule ${id} is in the pipeline but not in governance/rules.json`,
      );
  for (const id of listed)
    if (!pipelineSet.has(id))
      problems.push(`rule ${id} is registered but not in the pipeline`);
  if (problems.length === 0 && listed.join(",") !== pipeline.join(","))
    problems.push("governance/rules.json is not in pipeline order");
  for (const rule of registry.rules) {
    if (!["core", "community"].includes(rule.tier))
      problems.push(`rule ${rule.id}: tier must be core or community`);
    if (rule.status === "legacy") continue;
    if (rule.status !== "admitted")
      problems.push(`rule ${rule.id}: status must be legacy or admitted`);
    if (!Array.isArray(rule.docs) || rule.docs.length === 0)
      problems.push(
        `rule ${rule.id}: an admitted rule needs at least one documentation reference`,
      );
    if (typeof rule.scope !== "string" || rule.scope.trim().length < 20)
      problems.push(
        `rule ${rule.id}: an admitted rule needs a scope statement (the exact situation it fixes)`,
      );
    if (!Array.isArray(rule.fixtures) || rule.fixtures.length === 0)
      problems.push(
        `rule ${rule.id}: an admitted rule needs at least one fixture or check`,
      );
    for (const fixture of rule.fixtures ?? [])
      if (!existsSync(path.join(repoRoot, fixture)))
        problems.push(`rule ${rule.id}: fixture ${fixture} does not exist`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(rule.added)))
      problems.push(`rule ${rule.id}: added must be a YYYY-MM-DD date`);
  }
  return problems;
}

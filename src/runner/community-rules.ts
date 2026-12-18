import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";

import type { CommunityRule } from "../engine/index.js";

const RULE_ID = /^[A-Za-z][A-Za-z0-9_-]{2,63}$/;

/**
 * Loads an opt-in community rule pack: an ES module that exports `rules`, an
 * array of `{ id, transform(root, { j, filePath }) }`. Community rules are not
 * part of the admitted core, so a run that uses them is reported as
 * uncertified.
 */
export async function loadCommunityRules(
  modulePath: string,
): Promise<CommunityRule[]> {
  if (!isAbsolute(modulePath))
    throw new Error(`community rule pack path must be absolute: ${modulePath}`);
  const loaded = (await import(pathToFileURL(modulePath).href)) as {
    rules?: unknown;
  };
  if (!Array.isArray(loaded.rules))
    throw new Error("community rule pack must export a `rules` array");
  const seen = new Set<string>();
  const rules: CommunityRule[] = [];
  for (const candidate of loaded.rules as unknown[]) {
    const rule = candidate as Partial<CommunityRule> | null;
    if (
      rule === null ||
      typeof rule.id !== "string" ||
      !RULE_ID.test(rule.id) ||
      typeof rule.transform !== "function"
    )
      throw new Error(
        "each community rule needs an id (letters, digits, - or _) and a transform function",
      );
    if (seen.has(rule.id))
      throw new Error(`duplicate community rule id ${rule.id}`);
    seen.add(rule.id);
    rules.push({ id: rule.id, transform: rule.transform });
  }
  return rules;
}

export function communityRulesNotice(rules: readonly CommunityRule[]): string {
  return `Uncertified: community rules ran (${rules.map((rule) => rule.id).join(", ")}). They are outside the admitted core; review their changes.`;
}

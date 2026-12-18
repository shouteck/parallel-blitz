import path from "node:path";
import { parseConfigFileTextToJson } from "typescript";
import { readTextIfExists } from "../fs-utils.js";
import { rewriteTsconfigTypesInPlace } from "../tsconfig-rewrite.js";

export function rewriteTsconfigTypes(
  text: string,
  removeJestTypes: boolean,
): string | null {
  return rewriteTsconfigTypesInPlace(text, removeJestTypes);
}

export async function tsconfigHasTypeRoots(
  repoRoot: string,
  relative: string,
  seen = new Set<string>(),
): Promise<boolean> {
  if (seen.has(relative)) return false;
  seen.add(relative);
  const text = await readTextIfExists(path.join(repoRoot, relative));
  if (text === null) return false;
  const parsed = parseConfigFileTextToJson(relative, text) as {
    config?: unknown;
  };
  if (typeof parsed.config !== "object" || parsed.config === null) return false;
  const config = parsed.config as Record<string, unknown>;
  const compilerOptions =
    typeof config.compilerOptions === "object" &&
    config.compilerOptions !== null
      ? (config.compilerOptions as Record<string, unknown>)
      : {};
  if (Object.prototype.hasOwnProperty.call(compilerOptions, "typeRoots")) {
    return true;
  }
  const extendsValues = Array.isArray(config.extends)
    ? config.extends
    : [config.extends];
  for (const value of extendsValues) {
    if (typeof value !== "string" || !value.startsWith(".")) continue;
    const base = path.posix.normalize(
      path.posix.join(path.posix.dirname(relative), value),
    );
    const candidates = base.endsWith(".json")
      ? [base]
      : [base + ".json", path.posix.join(base, "tsconfig.json")];
    for (const candidate of candidates) {
      if (await tsconfigHasTypeRoots(repoRoot, candidate, seen)) return true;
    }
  }
  return false;
}

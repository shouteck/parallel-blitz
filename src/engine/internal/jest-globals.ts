import { Refusal } from "../../contracts/index.js";

export const JEST_GLOBALS_FILE = "vitest.jest-globals.mjs";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isPrimitiveJestGlobal(value: unknown): boolean {
  return (
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value)) ||
    typeof value === "boolean" ||
    value === null
  );
}

export function primitiveJestGlobals(
  raw: Readonly<Record<string, unknown>>,
): [string, unknown][] {
  const globals = raw.globals;
  if (globals === undefined) return [];
  if (!isRecord(globals)) {
    throw new Refusal(
      "unsupported-config",
      "unsupported Jest config key: globals (must be an object)",
    );
  }
  const entries: [string, unknown][] = [];
  for (const [key, value] of Object.entries(globals)) {
    if (key === "ts-jest") continue;
    if (!isPrimitiveJestGlobal(value)) {
      throw new Refusal(
        "unsupported-config",
        `unsupported Jest config key: globals (${key}: non-primitive value)`,
      );
    }
    entries.push([key, value]);
  }
  return entries;
}

export function jestGlobalsFile(entries: readonly [string, unknown][]): string {
  return `${entries
    .map(
      ([key, value]) =>
        `globalThis[${JSON.stringify(key)}] = ${JSON.stringify(value)};`,
    )
    .join("\n")}\n`;
}

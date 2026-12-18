import type { TestCommand } from "../../../contracts/index.js";
import { Refusal } from "../../../contracts/index.js";
import { parseTestScript, tokenizeTestScript } from "./common.js";

function unsupportedIsCiTestScript(detail: string): never {
  throw new Refusal(
    "unsupported-test-script",
    `unsupported is-ci test script: ${detail}`,
  );
}

function requiredIsCiScript(
  scripts: Record<string, unknown>,
  name: string,
  role: "CI" | "local",
): string {
  const value = Object.prototype.hasOwnProperty.call(scripts, name)
    ? scripts[name]
    : undefined;
  if (typeof value !== "string") {
    unsupportedIsCiTestScript(
      `${role} script "${name}" is missing or not a string`,
    );
  }
  return value;
}

function parseIsCiTestScript(
  testScript: string,
  scripts: Record<string, unknown>,
): TestCommand | null {
  const tokens = tokenizeTestScript(testScript);
  if (tokens === null || tokens[0] !== "is-ci") {
    return null;
  }
  if (tokens.length !== 3) {
    unsupportedIsCiTestScript(
      `expected exactly two script names after is-ci, found ${String(tokens.length - 1)}`,
    );
  }
  const ciName = tokens[1] ?? "";
  const localName = tokens[2] ?? "";
  const ciScript = requiredIsCiScript(scripts, ciName, "CI");
  const localScript = requiredIsCiScript(scripts, localName, "local");
  const trimmedLocalScript = localScript.trim();
  if (
    trimmedLocalScript !== "jest --watch" &&
    trimmedLocalScript !== "jest --watchAll"
  ) {
    unsupportedIsCiTestScript(
      `local script "${localName}" must be exactly "jest --watch" or "jest --watchAll"`,
    );
  }
  const ciTokens = tokenizeTestScript(ciScript);
  if (ciTokens?.[0] === "is-ci") {
    unsupportedIsCiTestScript(
      `CI script "${ciName}" must not chain is-ci dispatch`,
    );
  }
  const parsed = parseTestScript(ciScript);
  if (parsed.scriptTail !== undefined) {
    unsupportedIsCiTestScript(
      `CI script "${ciName}" must not have a non-Jest tail`,
    );
  }
  return { ...parsed, script: ciName };
}

export function parsePackageTestScript(
  testScript: string | undefined,
  scripts: Record<string, unknown>,
): TestCommand {
  if (testScript !== undefined) {
    const dispatched = parseIsCiTestScript(testScript, scripts);
    if (dispatched !== null) {
      return dispatched;
    }
  }
  return parseTestScript(testScript);
}

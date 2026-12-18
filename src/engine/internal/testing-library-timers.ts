import {
  createSourceFile,
  isCallExpression,
  isIdentifier,
  isPropertyAccessExpression,
  ScriptKind,
  ScriptTarget,
  type Node,
} from "typescript";

export const TESTING_LIBRARY_TIMERS_FILE = "vitest.testing-library-timers.mjs";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function scriptKindFor(file: string): ScriptKind {
  switch (/\.[^.]*$/.exec(file)?.[0] ?? "") {
    case ".ts":
    case ".mts":
    case ".cts":
      return ScriptKind.TS;
    case ".tsx":
      return ScriptKind.TSX;
    case ".js":
    case ".mjs":
    case ".cjs":
      return ScriptKind.JS;
    case ".jsx":
      return ScriptKind.JSX;
    default:
      return ScriptKind.TSX;
  }
}

export function sourceCallsUseFakeTimers(
  source: string,
  file: string,
): boolean {
  const parsed = createSourceFile(
    file,
    source,
    ScriptTarget.ESNext,
    true,
    scriptKindFor(file),
  );
  const visit = (node: Node): boolean => {
    if (isCallExpression(node)) {
      const expression = node.expression;
      if (
        isPropertyAccessExpression(expression) &&
        isIdentifier(expression.expression) &&
        ["jest", "vi"].includes(expression.expression.text) &&
        expression.name.text === "useFakeTimers"
      ) {
        return true;
      }
    }
    return node.forEachChild(visit) === true;
  };
  return visit(parsed);
}

export function hasTestingLibraryDependency(
  packageJson: Record<string, unknown>,
): boolean {
  for (const key of ["dependencies", "devDependencies"]) {
    const dependencies = packageJson[key];
    if (!isRecord(dependencies)) continue;
    if (
      Object.keys(dependencies).some(
        (name) =>
          name.startsWith("@testing-library/") &&
          name !== "@testing-library/jest-dom",
      )
    ) {
      return true;
    }
  }
  return false;
}

export function jestConfigEnablesFakeTimers(
  jestRaw: Readonly<Record<string, unknown>>,
): boolean {
  if (jestRaw["timers"] === "fake" || jestRaw["timers"] === "modern") {
    return true;
  }
  const fakeTimers = jestRaw["fakeTimers"];
  return isRecord(fakeTimers) && fakeTimers["enableGlobally"] === true;
}

export function testingLibraryTimersFile(): string {
  return [
    'import { vi } from "vitest";',
    "",
    'if (typeof globalThis.jest === "undefined") {',
    "  globalThis.jest = {",
    "    advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms),",
    "  };",
    "}",
    "",
  ].join("\n");
}

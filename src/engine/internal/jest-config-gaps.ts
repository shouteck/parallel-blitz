import { Refusal } from "../../contracts/index.js";
import {
  coverageThresholds,
  isTranslatableCoverageIgnorePattern,
} from "./coverage-settings.js";
import {
  JEST_CONFIG_KEY_REGISTRY,
  conditionalRejection,
} from "./jest-config-keys.js";
import { isPrimitiveJestGlobal } from "./jest-globals.js";
import { isSupportedModuleNameMapperEntry } from "./module-name-mapper.js";

/** A part of the Jest config that has no exact Vitest translation. */
export interface JestConfigGap {
  /** The Jest option, with the entry when only one entry is left out, e.g. `moduleNameMapper "^x$"`. */
  readonly setting: string;
  readonly reason: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Splits a Jest config into the part the migration can translate exactly and
 * the parts it leaves out. Each check is the same one that used to refuse the
 * whole run, so a config that translated before is returned unchanged; the
 * parts left out are reported, and the run becomes a draft.
 */
export function splitUntranslatableJestConfig(
  raw: Readonly<Record<string, unknown>>,
  context: { readonly repoRoot: string; readonly rootDir: string },
): { raw: Record<string, unknown>; gaps: JestConfigGap[] } {
  const kept: Record<string, unknown> = { ...raw };
  const gaps: JestConfigGap[] = [];
  const leaveOut = (key: string, reason: string): void => {
    Reflect.deleteProperty(kept, key);
    gaps.push({ setting: key, reason });
  };

  for (const key of Object.keys(raw)) {
    const entry = JEST_CONFIG_KEY_REGISTRY[key];
    if (entry === undefined) {
      leaveOut(key, "not a Jest option Parallel Blitz can translate");
    } else if (entry.category === "refused") {
      leaveOut(key, `${entry.reason} has no exact Vitest equivalent`);
    } else if (entry.category === "conditional") {
      const rejection = conditionalRejection(key, raw[key], {
        rootDir: context.rootDir,
      });
      if (rejection !== null) leaveOut(key, rejection);
    }
  }

  const mapper = kept.moduleNameMapper;
  if (isRecord(mapper)) {
    const plain: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(mapper)) {
      if (isSupportedModuleNameMapperEntry(key, value)) {
        plain[key] = value;
      } else {
        gaps.push({
          setting: `moduleNameMapper ${JSON.stringify(key)}`,
          reason: "not a plain alias",
        });
      }
    }
    kept.moduleNameMapper = plain;
  }

  const ignorePatterns = kept.coveragePathIgnorePatterns;
  if (
    Array.isArray(ignorePatterns) &&
    ignorePatterns.every((pattern) => typeof pattern === "string")
  ) {
    const translatable = ignorePatterns.filter((pattern: string) => {
      if (isTranslatableCoverageIgnorePattern(pattern)) return true;
      gaps.push({
        setting: `coveragePathIgnorePatterns ${JSON.stringify(pattern)}`,
        reason: "no equivalent coverage exclude glob",
      });
      return false;
    });
    kept.coveragePathIgnorePatterns = translatable;
  }

  if (kept.coverageThreshold !== undefined) {
    try {
      coverageThresholds(
        kept.coverageThreshold,
        context.repoRoot,
        context.rootDir,
      );
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      leaveOut("coverageThreshold", error.detail);
    }
  }

  const globals = kept.globals;
  if (globals !== undefined) {
    if (!isRecord(globals)) {
      leaveOut("globals", "must be an object");
    } else {
      const primitive: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(globals)) {
        if (key === "ts-jest" || isPrimitiveJestGlobal(value)) {
          primitive[key] = value;
        } else {
          gaps.push({
            setting: `globals ${JSON.stringify(key)}`,
            reason: "not a primitive value",
          });
        }
      }
      kept.globals = primitive;
    }
  }

  return { raw: gaps.length === 0 ? { ...raw } : kept, gaps };
}

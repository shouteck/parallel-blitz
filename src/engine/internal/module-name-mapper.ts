import { normalizeRelativePath } from "./fs-utils.js";

const PREFIX_CAPTURE_KEY_PATTERN = /^\^?([A-Za-z0-9@_/-]+)\/\(\.\*\)\$?$/;
const PREFIX_CAPTURE_VALUE_PATTERN =
  /^(?:<rootDir>\/|\.?\/)?([A-Za-z0-9@._/-]*)\/?\$1$/;

const JS_SPECIFIER_STRIPPER_KEYS = new Set([
  "^(\\.{1,2}/.*)\\.js$",
  "^(\\.{1,2}/.*?)\\.js$",
]);

export interface PrefixCaptureAlias {
  readonly prefix: string;
  readonly targetDir: string;
}

export type ModuleNameMapperEntryKind =
  "plain" | "prefix-capture" | "legacy-regex" | "regex" | "unsupported";

export function parsePrefixCaptureAlias(
  key: string,
  value: string,
): PrefixCaptureAlias | null {
  const keyMatch = PREFIX_CAPTURE_KEY_PATTERN.exec(key);
  const valueMatch = PREFIX_CAPTURE_VALUE_PATTERN.exec(value);
  if (keyMatch === null || valueMatch === null) {
    return null;
  }
  const prefix = (keyMatch[1] ?? "").replace(/\/+$/u, "");
  const rawTarget = normalizeRelativePath(valueMatch[1] ?? "").replace(
    /\/+$/u,
    "",
  );
  if (prefix === "") {
    return null;
  }
  return {
    prefix,
    targetDir: rawTarget === "" ? "." : rawTarget,
  };
}

export function isJsSpecifierStripper(key: string, value: string): boolean {
  return value === "$1" && JS_SPECIFIER_STRIPPER_KEYS.has(key);
}

export function isPlainAlias(key: string, value: string): boolean {
  let literal = key;
  if (literal.startsWith("^")) literal = literal.slice(1);
  if (literal.endsWith("$")) literal = literal.slice(0, -1);
  return !/[.*+?()[\]{}|\\]/.test(literal) && !value.includes("$");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function isRegexSubpathOfPlainAlias(
  regexKey: string,
  plainFind: string,
): boolean {
  const normalizedKey = regexKey.replace(/^\^+/, "").replaceAll("\\/", "/");
  return (
    normalizedKey.startsWith(`${plainFind}/`) ||
    normalizedKey.startsWith(`${escapeRegExp(plainFind)}/`)
  );
}

function regexCaptureGroupCount(key: string): number {
  const match = new RegExp(`${key}|`).exec("");
  return match === null ? 0 : match.length - 1;
}

export function isRegexModuleNameMapperEntry(
  key: string,
  value: unknown,
): boolean {
  if (typeof value !== "string") {
    return false;
  }
  try {
    new RegExp(key);
  } catch {
    return false;
  }
  const groupCount = regexCaptureGroupCount(key);
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] !== "$") {
      continue;
    }
    const digit = value[index + 1];
    if (digit === undefined || digit < "1" || digit > "9") {
      return false;
    }
    const following = value[index + 2];
    if (following !== undefined && following >= "0" && following <= "9") {
      return false;
    }
    const group = digit.charCodeAt(0) - "0".charCodeAt(0);
    if (group > groupCount) {
      return false;
    }
  }
  const withoutRootDir = value.startsWith("<rootDir>/")
    ? value.slice("<rootDir>/".length)
    : value;
  return !withoutRootDir.startsWith("./") && !withoutRootDir.startsWith("../");
}

export function classifyModuleNameMapperEntry(
  key: string,
  value: unknown,
): ModuleNameMapperEntryKind {
  if (typeof value !== "string") {
    return "unsupported";
  }
  if (isJsSpecifierStripper(key, value)) {
    return "legacy-regex";
  }
  if (isPlainAlias(key, value)) {
    return "plain";
  }
  if (parsePrefixCaptureAlias(key, value) !== null) {
    return "prefix-capture";
  }
  if (isRegexModuleNameMapperEntry(key, value)) {
    return "regex";
  }
  return "unsupported";
}

export function isSupportedModuleNameMapperEntry(
  key: string,
  value: unknown,
): boolean {
  return classifyModuleNameMapperEntry(key, value) !== "unsupported";
}

export function stripRootDir(value: string): string {
  return normalizeRelativePath(
    value
      .replace(/^<rootDir>\/?/, "")
      .replace(/^\.\//, "")
      .replace(/^\//, ""),
  );
}

export interface AliasTarget {
  readonly value: string;
  readonly kind: "path" | "module";
}

export function isPathAliasValue(value: string): boolean {
  return (
    value.startsWith("<rootDir>") ||
    value.startsWith("./") ||
    value.startsWith("../") ||
    value.startsWith("/")
  );
}

export function plainAliases(
  moduleNameMapper: Readonly<Record<string, unknown>>,
): Record<string, AliasTarget> {
  const aliases: Record<string, AliasTarget> = {};
  for (const [rawKey, rawValue] of Object.entries(moduleNameMapper)) {
    if (typeof rawValue !== "string") {
      continue;
    }
    const prefixCapture = parsePrefixCaptureAlias(rawKey, rawValue);
    if (prefixCapture !== null) {
      aliases[prefixCapture.prefix] = {
        value: prefixCapture.targetDir,
        kind: "path",
      };
      continue;
    }
    let key = rawKey;
    if (key.startsWith("^")) key = key.slice(1);
    if (key.endsWith("$")) key = key.slice(0, -1);
    if (/[.*+?()[\]{}|\\]/.test(key) || rawValue.includes("$")) {
      continue;
    }
    aliases[key] = isPathAliasValue(rawValue)
      ? { value: stripRootDir(rawValue), kind: "path" }
      : { value: rawValue, kind: "module" };
  }
  return aliases;
}

export type MapperAliasEntryOrigin = "plain" | "prefix-capture" | "regex";

export interface MapperAliasEntry {
  readonly find: string;
  readonly value: string;
  readonly kind: "path" | "module" | "regex";
  readonly newlySupportedRegex: boolean;
  readonly origin: MapperAliasEntryOrigin;
  readonly rawKey: string;
  readonly rawValue: string;
}

function orderSubpathRegexAliases(
  entries: readonly MapperAliasEntry[],
): MapperAliasEntry[] {
  const regexEntriesByPlainIndex = new Map<number, MapperAliasEntry[]>();
  const movedRegexIndexes = new Set<number>();
  for (const [index, entry] of entries.entries()) {
    if (entry.origin !== "regex") {
      continue;
    }
    const shadowingPlainIndex = entries.findIndex(
      (candidate, candidateIndex) =>
        candidateIndex < index &&
        candidate.origin === "plain" &&
        isRegexSubpathOfPlainAlias(entry.find, candidate.find),
    );
    if (shadowingPlainIndex === -1) {
      continue;
    }
    const regexEntries =
      regexEntriesByPlainIndex.get(shadowingPlainIndex) ?? [];
    regexEntries.push(entry);
    regexEntriesByPlainIndex.set(shadowingPlainIndex, regexEntries);
    movedRegexIndexes.add(index);
  }

  const ordered: MapperAliasEntry[] = [];
  for (const [index, entry] of entries.entries()) {
    for (const regexEntry of regexEntriesByPlainIndex.get(index) ?? []) {
      ordered.push(regexEntry);
    }
    if (!movedRegexIndexes.has(index)) {
      ordered.push(entry);
    }
  }
  return ordered;
}

export function mapperAliasEntries(
  moduleNameMapper: Readonly<Record<string, unknown>>,
): MapperAliasEntry[] {
  const entries: MapperAliasEntry[] = [];
  for (const [rawKey, rawValue] of Object.entries(moduleNameMapper)) {
    if (typeof rawValue !== "string") {
      continue;
    }
    const entryKind = classifyModuleNameMapperEntry(rawKey, rawValue);
    const prefixCapture = parsePrefixCaptureAlias(rawKey, rawValue);
    if (entryKind === "prefix-capture" && prefixCapture !== null) {
      entries.push({
        find: prefixCapture.prefix,
        value: prefixCapture.targetDir,
        kind: "path",
        newlySupportedRegex: false,
        origin: "prefix-capture",
        rawKey,
        rawValue,
      });
      continue;
    }
    if (entryKind === "plain") {
      let key = rawKey;
      if (key.startsWith("^")) key = key.slice(1);
      if (key.endsWith("$")) key = key.slice(0, -1);
      entries.push({
        find: key,
        value: isPathAliasValue(rawValue) ? stripRootDir(rawValue) : rawValue,
        kind: isPathAliasValue(rawValue) ? "path" : "module",
        newlySupportedRegex: false,
        origin: "plain",
        rawKey,
        rawValue,
      });
      continue;
    }
    if (entryKind === "legacy-regex" || entryKind === "regex") {
      entries.push({
        find: rawKey,
        value: rawValue,
        kind: "regex",
        newlySupportedRegex: entryKind === "regex",
        origin: "regex",
        rawKey,
        rawValue,
      });
    }
  }
  return orderSubpathRegexAliases(entries);
}

export function moduleNameMapperRegexPattern(key: string): string {
  return `^[\\s\\S]*?(?:${key})[\\s\\S]*$`;
}

function unescapedTrailingDollar(key: string): boolean {
  if (!key.endsWith("$")) return false;
  let backslashes = 0;
  for (let index = key.length - 2; key[index] === "\\"; index -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 0;
}

function hasTopLevelAlternation(key: string): boolean {
  let depth = 0;
  let inClass = false;
  for (let index = 0; index < key.length; index += 1) {
    const char = key[index];
    if (char === "\\") {
      index += 1;
      continue;
    }
    if (inClass) {
      if (char === "]") inClass = false;
      continue;
    }
    if (char === "[") inClass = true;
    else if (char === "(") depth += 1;
    else if (char === ")") depth = Math.max(0, depth - 1);
    else if (char === "|" && depth === 0) return true;
  }
  return false;
}

function regexLiteralBody(key: string): string {
  let out = "";
  for (let index = 0; index < key.length; index += 1) {
    const char = key[index] ?? "";
    if (char === "\\") {
      out += char + (key[index + 1] ?? "");
      index += 1;
    } else {
      out += char === "/" ? "\\/" : char;
    }
  }
  return out;
}

function mapperValueReferencesCaptureGroup(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] !== "$") continue;
    const next = value[index + 1];
    if (next === "$") {
      index += 1;
      continue;
    }
    if (next !== undefined && next >= "1" && next <= "9") return true;
    if (next === "<") {
      const close = value.indexOf(">", index + 2);
      if (close > index + 2) return true;
    }
  }
  return false;
}

export function moduleNameMapperRegexLiteral(
  key: string,
  value: string,
): string {
  const startsAnchored = key.startsWith("^");
  const endsAnchored = unescapedTrailingDollar(key);
  const grouped = hasTopLevelAlternation(key) ? `(?:${key})` : key;
  const prefix = mapperValueReferencesCaptureGroup(value) ? "^.*?" : "^.*";
  let pattern: string;
  if (startsAnchored && endsAnchored && grouped === key) {
    pattern = key;
  } else if (!startsAnchored && endsAnchored) {
    pattern = `${prefix}${grouped}`;
  } else if (startsAnchored && !endsAnchored) {
    pattern = `${grouped}.*$`;
  } else {
    pattern = `${prefix}${grouped}.*$`;
  }
  return `/${regexLiteralBody(pattern)}/`;
}

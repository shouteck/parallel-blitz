import { Refusal } from "../../contracts/index.js";

function expandBraces(pattern: string): string[] {
  for (let start = 0; start < pattern.length; start += 1) {
    if (pattern[start] === "\\") {
      start += 1;
      continue;
    }
    if (pattern[start] !== "{") {
      continue;
    }
    let depth = 1;
    let end = -1;
    const commas: number[] = [];
    for (let index = start + 1; index < pattern.length; index += 1) {
      const char = pattern[index];
      if (char === "\\") {
        index += 1;
        continue;
      }
      if (char === "{") depth += 1;
      if (char === "}") depth -= 1;
      if (depth === 0) {
        end = index;
        break;
      }
      if (char === "," && depth === 1) {
        commas.push(index);
      }
    }
    if (end === -1 || commas.length === 0) {
      continue;
    }
    const body = pattern.slice(start + 1, end);
    const parts: string[] = [];
    let partStart = 0;
    for (const comma of commas) {
      parts.push(body.slice(partStart, comma - start - 1));
      partStart = comma - start;
    }
    parts.push(body.slice(partStart));
    return parts.flatMap((part) =>
      expandBraces(pattern.slice(0, start) + part + pattern.slice(end + 1)),
    );
  }
  return [pattern];
}

function expandPlainParenAlternations(pattern: string): string {
  for (let start = 0; start < pattern.length; start += 1) {
    if (pattern[start] === "\\") {
      start += 1;
      continue;
    }
    if (pattern[start] !== "(") continue;
    if (
      start > 0 &&
      ["!", "@", "?", "*", "+"].includes(pattern[start - 1] ?? "")
    ) {
      continue;
    }
    let end = -1;
    for (let index = start + 1; index < pattern.length; index += 1) {
      if (pattern[index] === "\\") index += 1;
      else if (pattern[index] === ")") {
        end = index;
        break;
      }
    }
    if (end === -1) unsupportedGlob("unterminated parenthesised alternation");
    const alternatives = pattern.slice(start + 1, end).split("|");
    if (
      alternatives.length < 2 ||
      alternatives.some((part) => !/^[A-Za-z0-9._\-/]+$/.test(part))
    ) {
      unsupportedGlob("unsupported parenthesised group");
    }
    return expandPlainParenAlternations(
      pattern.slice(0, start) +
        `{${alternatives.join(",")}}` +
        pattern.slice(end + 1),
    );
  }
  return pattern;
}

function escapeRegex(char: string): string {
  return char.replace(/[|\\{}()[\]^$+*?.]/g, "\\$&");
}

function unsupportedGlob(detail: string): never {
  throw new Refusal(
    "unsupported-config",
    `unsupported glob pattern: ${detail}`,
  );
}

function escapeClassChar(
  char: string,
  escaped: boolean,
  first: boolean,
): string {
  if (char === "\\") return "\\\\";
  if (char === "]") return "\\]";
  if (char === "-") return escaped ? "\\-" : "-";
  if (char === "^") return first || escaped ? "\\^" : "^";
  return char;
}

interface GlobParseResult {
  readonly source: string;
  readonly index: number;
}

function parseCharacterClass(pattern: string, start: number): GlobParseResult {
  let index = start + 1;
  let negated = false;
  if (pattern[index] === "!" || pattern[index] === "^") {
    negated = true;
    index += 1;
  }
  let content = "";
  let first = true;
  let closed = false;
  while (index < pattern.length) {
    const char = pattern[index] ?? "";
    if (char === "\\" && index + 1 < pattern.length) {
      content += escapeClassChar(pattern[index + 1] ?? "", true, first);
      first = false;
      index += 2;
      continue;
    }
    if (char === "]") {
      if (!first) {
        closed = true;
        index += 1;
        break;
      }
      content += "\\]";
      first = false;
      index += 1;
      continue;
    }
    content += escapeClassChar(char, false, first);
    first = false;
    index += 1;
  }
  if (!closed) {
    return { source: escapeRegex("["), index: start + 1 };
  }
  if (content.length === 0) {
    unsupportedGlob("empty character class");
  }
  return {
    source: `(?!/)[${negated ? "^" : ""}${content}]`,
    index,
  };
}

function parseExtglobAlternatives(
  pattern: string,
  start: number,
): { readonly alternatives: readonly string[]; readonly index: number } {
  const alternatives: string[] = [];
  let index = start;
  for (;;) {
    const part = parseGlobSequence(pattern, index, true);
    alternatives.push(part.source);
    index = part.index;
    if (pattern[index] === "|") {
      index += 1;
      continue;
    }
    if (pattern[index] === ")") {
      return { alternatives, index: index + 1 };
    }
    unsupportedGlob("unterminated extglob");
  }
}

function parseGlobSequence(
  pattern: string,
  start: number,
  inExtglob: boolean,
): GlobParseResult {
  let out = "";
  let index = start;
  while (index < pattern.length) {
    const char = pattern[index] ?? "";
    const next = pattern[index + 1] ?? "";
    if (inExtglob && (char === "|" || char === ")")) {
      break;
    }
    if (
      char === "/" &&
      next === "*" &&
      pattern[index + 2] === "*" &&
      index + 3 === pattern.length
    ) {
      out += "(?:/.*)?";
      index += 3;
      continue;
    }
    if (["?", "*", "+", "@", "!"].includes(char) && next === "(") {
      if (char === "!") {
        unsupportedGlob("negative extglob !(...) is not supported");
      }
      const parsed = parseExtglobAlternatives(pattern, index + 2);
      const group = `(?:${parsed.alternatives.join("|")})`;
      out +=
        char === "?"
          ? `${group}?`
          : char === "+"
            ? `${group}+`
            : char === "*"
              ? `${group}*`
              : group;
      index = parsed.index;
      continue;
    }
    if (char === "*") {
      const segmentStart = index === 0 || pattern[index - 1] === "/";
      if (next === "*" && segmentStart) {
        const after = pattern[index + 2] ?? "";
        if (after === "/") {
          out += "(?:.*/)?";
          index += 3;
        } else if (after === "") {
          out += ".*";
          index += 2;
        } else {
          out += "[^/]*";
          index += 2;
        }
      } else {
        out += "[^/]*";
        index += next === "*" ? 2 : 1;
      }
      continue;
    }
    if (char === "?") {
      out += "[^/]";
      index += 1;
      continue;
    }
    if (char === "[") {
      const parsed = parseCharacterClass(pattern, index);
      out += parsed.source;
      index = parsed.index;
      continue;
    }
    if (char === "\\" && index + 1 < pattern.length) {
      out += escapeRegex(pattern[index + 1] ?? "");
      index += 2;
      continue;
    }
    out += escapeRegex(char);
    index += 1;
  }
  return { source: out, index };
}

function globToRegexSource(glob: string): string {
  let normalized = glob.replace(/^<rootDir>\//, "");
  if (normalized.startsWith("/")) {
    normalized = normalized.slice(1);
  }
  if (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }
  return parseGlobSequence(normalized, 0, false).source;
}

export function matchesGlob(relativePath: string, glob: string): boolean {
  return expandBraces(expandPlainParenAlternations(glob)).some((expanded) => {
    const source = globToRegexSource(expanded);
    try {
      return new RegExp(`^${source}$`).test(relativePath);
    } catch {
      return false;
    }
  });
}

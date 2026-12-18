interface PropertyRange {
  readonly start: number;
  readonly end: number;
}

interface ArrayEntry extends PropertyRange {
  readonly value: string | null;
  readonly comma: number | null;
  readonly precedingComma: number | null;
}

function skipInsignificant(text: string, start: number): number {
  let pos = start;
  for (;;) {
    while (/\s/u.test(text[pos] ?? "")) pos += 1;
    if (text[pos] === "/" && text[pos + 1] === "/") {
      pos += 2;
      while (pos < text.length && text[pos] !== "\n") pos += 1;
      continue;
    }
    if (text[pos] === "/" && text[pos + 1] === "*") {
      const end = text.indexOf("*/", pos + 2);
      if (end === -1) return text.length;
      pos = end + 2;
      continue;
    }
    return pos;
  }
}

function scanString(text: string, start: number): number {
  if (text[start] !== '"') return -1;
  for (let pos = start + 1; pos < text.length; pos += 1) {
    if (text[pos] === "\\") pos += 1;
    else if (text[pos] === '"') return pos + 1;
  }
  return -1;
}

function scanValue(text: string, start: number): number {
  const first = text[start];
  if (first === '"') return scanString(text, start);
  if (first !== "{" && first !== "[") {
    let pos = start;
    while (pos < text.length && ![",", "}", "]"].includes(text[pos] ?? "")) {
      pos += 1;
    }
    return pos;
  }
  let depth = 0;
  let pos = start;
  while (pos < text.length) {
    if (text[pos] === '"') {
      const end = scanString(text, pos);
      if (end === -1) return -1;
      pos = end;
      continue;
    }
    if (text[pos] === "/" && ["/", "*"].includes(text[pos + 1] ?? "")) {
      pos = skipInsignificant(text, pos);
      continue;
    }
    if (text[pos] === "{" || text[pos] === "[") depth += 1;
    if (text[pos] === "}" || text[pos] === "]") {
      depth -= 1;
      if (depth === 0) return pos + 1;
    }
    pos += 1;
  }
  return -1;
}

function parseStringToken(token: string): string | null {
  try {
    const value: unknown = JSON.parse(token);
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}

function findProperty(
  text: string,
  objectStart: number,
  keyWanted: string,
): PropertyRange | null {
  let pos = objectStart + 1;
  while (pos < text.length) {
    pos = skipInsignificant(text, pos);
    if (text[pos] === "}") return null;
    if (text[pos] === ",") {
      pos += 1;
      continue;
    }
    const keyEnd = scanString(text, pos);
    if (keyEnd === -1) return null;
    const key = parseStringToken(text.slice(pos, keyEnd));
    pos = skipInsignificant(text, keyEnd);
    if (text[pos] !== ":") return null;
    const valueStart = skipInsignificant(text, pos + 1);
    const valueEnd = scanValue(text, valueStart);
    if (valueEnd === -1) return null;
    if (key === keyWanted) return { start: valueStart, end: valueEnd };
    pos = valueEnd;
  }
  return null;
}

function scanArrayEntries(
  text: string,
  arrayStart: number,
  arrayEnd: number,
): ArrayEntry[] {
  const entries: ArrayEntry[] = [];
  let pos = arrayStart + 1;
  let precedingComma: number | null = null;
  while (pos < arrayEnd) {
    pos = skipInsignificant(text, pos);
    if (text[pos] === "]") break;
    if (text[pos] === ",") {
      precedingComma = pos;
      pos += 1;
      continue;
    }
    const start = pos;
    const end = scanValue(text, start);
    if (end === -1 || end > arrayEnd) break;
    const token = text.slice(start, end);
    const after = skipInsignificant(text, end);
    entries.push({
      start,
      end,
      value: text[start] === '"' ? parseStringToken(token) : null,
      comma: text[after] === "," ? after : null,
      precedingComma,
    });
    pos = after;
  }
  return entries;
}

function stripJsonComments(text: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? "";
    const next = text[index + 1] ?? "";
    if (inString) {
      out += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      out += char;
      continue;
    }
    if (char === "/" && next === "/") {
      while (index < text.length && text[index] !== "\n") index += 1;
      out += "\n";
      continue;
    }
    if (char === "/" && next === "*") {
      index += 2;
      while (
        index < text.length &&
        !(text[index] === "*" && text[index + 1] === "/")
      ) {
        index += 1;
      }
      index += 1;
      continue;
    }
    out += char;
  }
  return out;
}

function stripJsonTrailingCommas(text: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? "";
    if (inString) {
      out += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      out += char;
      continue;
    }
    if (char === ",") {
      let lookahead = index + 1;
      while (/\s/u.test(text[lookahead] ?? "")) lookahead += 1;
      if (["}", "]"].includes(text[lookahead] ?? "")) continue;
    }
    out += char;
  }
  return out;
}

function validJsonc(text: string): boolean {
  try {
    JSON.parse(stripJsonTrailingCommas(stripJsonComments(text)));
    return true;
  } catch {
    return false;
  }
}

function typesArrayEntries(
  text: string,
): { entries: ArrayEntry[]; arrayStart: number; arrayEnd: number } | null {
  if (!validJsonc(text)) return null;
  const rootStart = skipInsignificant(text, 0);
  if (text[rootStart] !== "{") return null;
  const compilerOptions = findProperty(text, rootStart, "compilerOptions");
  if (compilerOptions === null || text[compilerOptions.start] !== "{") {
    return null;
  }
  const types = findProperty(text, compilerOptions.start, "types");
  if (types === null || text[types.start] !== "[") return null;
  return {
    entries: scanArrayEntries(text, types.start, types.end),
    arrayStart: types.start,
    arrayEnd: types.end,
  };
}

export function tsconfigHasJestTypes(text: string): boolean {
  const types = typesArrayEntries(text);
  return (
    types !== null &&
    types.entries.some((entry) =>
      ["jest", "@types/jest"].includes(entry.value ?? ""),
    )
  );
}

function replaceRange(
  text: string,
  start: number,
  end: number,
  replacement: string,
): string {
  return text.slice(0, start) + replacement + text.slice(end);
}

interface LineBounds {
  readonly start: number;
  readonly contentEnd: number;
  readonly nextStart: number;
}

function lineBounds(text: string, position: number): LineBounds {
  const before = text.lastIndexOf("\n", Math.max(0, position - 1));
  const start = before + 1;
  const newline = text.indexOf("\n", position);
  const lineEnd = newline === -1 ? text.length : newline;
  return {
    start,
    contentEnd:
      lineEnd > start && text[lineEnd - 1] === "\r" ? lineEnd - 1 : lineEnd,
    nextStart: newline === -1 ? text.length : newline + 1,
  };
}

function removableEntryLine(
  text: string,
  entry: ArrayEntry,
): { readonly start: number; readonly end: number } | null {
  const bounds = lineBounds(text, entry.start);
  if (!/^\s*$/u.test(text.slice(bounds.start, entry.start))) return null;
  if (
    entry.comma !== null &&
    (entry.comma < entry.end || entry.comma >= bounds.contentEnd)
  ) {
    return null;
  }
  for (let pos = entry.end; pos < bounds.contentEnd; pos += 1) {
    if (pos === entry.comma) continue;
    if (!/\s/u.test(text[pos] ?? "")) return null;
  }
  return { start: bounds.start, end: bounds.nextStart };
}

function removeMultilineTypesEntries(
  text: string,
  types: { entries: ArrayEntry[]; arrayStart: number; arrayEnd: number },
  jestEntries: readonly ArrayEntry[],
): string | null {
  const remainingEntries = types.entries.filter(
    (entry) => !["jest", "@types/jest"].includes(entry.value ?? ""),
  );
  if (remainingEntries.length === 0) return null;
  const edits: { start: number; end: number; replacement: string }[] = [];
  for (const entry of jestEntries) {
    const line = removableEntryLine(text, entry);
    if (line === null) return null;
    edits.push({ start: line.start, end: line.end, replacement: "" });
  }
  const originalLast = types.entries[types.entries.length - 1];
  const finalRemaining = remainingEntries[remainingEntries.length - 1];
  const originalTrailingComma =
    originalLast !== undefined && originalLast.comma !== null;
  if (
    originalLast !== undefined &&
    finalRemaining !== undefined &&
    finalRemaining.start !== originalLast.start &&
    !originalTrailingComma
  ) {
    if (finalRemaining.comma === null) return null;
    edits.push({
      start: finalRemaining.comma,
      end: finalRemaining.comma + 1,
      replacement: "",
    });
  }
  let out = text;
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    out = replaceRange(out, edit.start, edit.end, edit.replacement);
  }
  return out;
}

export function rewriteTsconfigTypesInPlace(
  text: string,
  removeJestTypes = false,
): string | null {
  const types = typesArrayEntries(text);
  if (types === null) return null;
  const jestEntries = types.entries.filter((entry) =>
    ["jest", "@types/jest"].includes(entry.value ?? ""),
  );
  if (jestEntries.length === 0) return null;
  const hasVitest = types.entries.some(
    (entry) => entry.value === "vitest/globals",
  );
  if (removeJestTypes) {
    const arrayText = text.slice(types.arrayStart, types.arrayEnd);
    if (!arrayText.includes("//") && !arrayText.includes("/*")) {
      const remaining = types.entries
        .filter((entry) => !["jest", "@types/jest"].includes(entry.value ?? ""))
        .map((entry) =>
          entry.value === null
            ? text.slice(entry.start, entry.end)
            : JSON.stringify(entry.value),
        );
      const compact = replaceRange(
        text,
        types.arrayStart,
        types.arrayEnd,
        `[${remaining.join(", ")}]`,
      );
      if (!arrayText.includes("\n")) {
        if (validJsonc(compact)) return compact;
      } else {
        const multiline = removeMultilineTypesEntries(text, types, jestEntries);
        if (multiline !== null && validJsonc(multiline)) return multiline;
        if (validJsonc(compact)) return compact;
      }
    }
  }
  let out = text;
  const edits: { start: number; end: number; replacement: string }[] = [];
  let replaced = false;
  for (const entry of jestEntries) {
    if (!hasVitest && !replaced && !removeJestTypes) {
      edits.push({
        start: entry.start,
        end: entry.end,
        replacement: '"vitest/globals"',
      });
      replaced = true;
      continue;
    }
    if (entry.comma !== null) {
      edits.push({ start: entry.start, end: entry.comma + 1, replacement: "" });
    } else {
      edits.push({ start: entry.start, end: entry.end, replacement: "" });
      if (entry.precedingComma !== null) {
        edits.push({
          start: entry.precedingComma,
          end: entry.precedingComma + 1,
          replacement: "",
        });
      }
    }
  }
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    out = replaceRange(out, edit.start, edit.end, edit.replacement);
  }
  return validJsonc(out) ? out : null;
}

import ts from "typescript";
import { CONSTRUCTOR_FUNCTION_SENTINEL } from "./shared.js";

export function formatCrossModuleImportActuals(
  source: string,
  calls: readonly { name: string }[],
): string {
  if (calls.length === 0) return source;
  const names = new Set(calls.map((call) => call.name));
  const lines = source.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const match =
      /^(\s*)const (actual\d*) = await vi\.importActual<(.+)>\((["'])(.*)\4\);$/.exec(
        line,
      );
    if (match === null || !names.has(match[2] ?? "") || line.length <= 80) {
      continue;
    }
    const indent = match[1] ?? "";
    const name = match[2] ?? "";
    const type = match[3] ?? "";
    const quote = match[4] ?? '"';
    const argument = match[5] ?? "";
    lines.splice(
      index,
      1,
      `${indent}const ${name} = await vi.importActual<`,
      `${indent}  ${type}`,
      `${indent}>(${quote}${argument}${quote});`,
    );
    index += 2;
  }
  return lines.join("\n");
}

export function restorePartialSpreadTrailingComments(
  source: string,
  comments: readonly { type: string; value: string }[],
): string {
  if (comments.length === 0) return source;
  const lines = source.split("\n");
  for (const comment of comments) {
    const text =
      comment.type === "CommentBlock"
        ? `/*${comment.value}*/`
        : `//${comment.value}`;
    for (let spreadIndex = 0; spreadIndex < lines.length; spreadIndex += 1) {
      if (
        !/^\s*\.\.\.actual\d*\s*,?\s*(?:\/\/.*)?$/.test(
          lines[spreadIndex] ?? "",
        )
      ) {
        continue;
      }
      if ((lines[spreadIndex] ?? "").includes(text)) break;
      let commentIndex = -1;
      for (
        let index = spreadIndex - 1;
        index >= 0 && /^\s*(?:\/\/|\/\*)/.test(lines[index] ?? "");
        index -= 1
      ) {
        if ((lines[index] ?? "").trim() === text.trim()) {
          commentIndex = index;
          break;
        }
      }
      if (commentIndex === -1) continue;
      lines.splice(commentIndex, 1);
      const targetIndex = spreadIndex - 1;
      lines[targetIndex] = `${lines[targetIndex]?.trimEnd() ?? ""} ${text}`;
      break;
    }
  }
  return lines.join("\n");
}

export function normalizeTypedImportActualPrintLayout(source: string): string {
  const lines = source.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const typedImportActual = (lines[index] ?? "").match(
      /^(\s*)(const\s+[^=]+?=\s*)\(await (vi\.importActual<typeof import\((["'][^"']*["'])\)>\(\4\))\)(\.default);$/,
    );
    if ((lines[index] ?? "").length <= 80 || typedImportActual === null) {
      continue;
    }
    const indent = typedImportActual[1] ?? "";
    const prefix = typedImportActual[2] ?? "";
    const call = typedImportActual[3] ?? "";
    const member = typedImportActual[5] ?? "";
    lines.splice(
      index,
      1,
      `${indent}${prefix}(`,
      `${indent}  await ${call}`,
      `${indent})${member};`,
    );
    index += 2;
  }
  return lines.join("\n");
}

export function formatInlineImportActualMembers(source: string): string {
  const lines = source.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (line.length <= 80) continue;
    const match =
      /^(\s*)(.*?)\(await (vi\.importActual<.+>\(["'][^"']+["']\))\)(\.[A-Za-z_$][\w$]*(?:\([^)]*\))?)(.*)$/.exec(
        line,
      );
    if (match === null) continue;
    const indent = match[1] ?? "";
    const prefix = match[2] ?? "";
    const call = match[3] ?? "";
    const member = match[4] ?? "";
    const trailing = match[5] ?? "";
    lines.splice(
      index,
      1,
      `${indent}${prefix}(`,
      `${indent}  await ${call}`,
      `${indent})${member}${trailing}`,
    );
    index += 2;
  }
  return lines.join("\n");
}

export function normalizeMergedVitestImportLayout(source: string): string {
  const lines = source.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const match = /^(\s*)import \{ (.+) \} from (["'])vitest\3;(.*)$/.exec(
      line,
    );
    const trailingLength = (match?.[4] ?? "").length;
    if (
      match === null ||
      line.length - trailingLength <= 80 ||
      !(match[2] ?? "").includes("type ")
    ) {
      continue;
    }
    const indent = match[1] ?? "";
    const specifiers = (match[2] ?? "").split(", ");
    const quote = match[3] ?? '"';
    const trailing = match[4] ?? "";
    lines.splice(
      index,
      1,
      `${indent}import {`,
      ...specifiers.map((specifier) => `${indent}  ${specifier},`),
      `${indent}} from ${quote}vitest${quote};${trailing}`,
    );
    index += specifiers.length;
  }
  return lines.join("\n");
}

export function normalizeGeneratedPrintLayout(source: string): string {
  const out = source
    .replace(
      new RegExp(`function ${CONSTRUCTOR_FUNCTION_SENTINEL}`, "g"),
      "function ",
    )
    .replace(
      /\bconst \{\s*\n\s*([A-Za-z_$][\w$]*),\s*\n\s*\}(\s*=\s*vi\.hoisted)/g,
      "const { $1 }$2",
    )
    .replace(
      /(\(__mock_[A-Za-z0-9_$]+ as (?:any|unknown)(?: as [^\n;]+)?\))\n\s+(\.[A-Za-z_$][\w$]*)/g,
      "$1$2",
    );
  const lines = out.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    if (!/^\s*vi\.setConfig\(\{$/.test(lines[index] ?? "")) continue;
    let cursor = index + 1;
    while (cursor < lines.length && !/^\s*\}\);$/.test(lines[cursor] ?? "")) {
      const line = lines[cursor] ?? "";
      if (/^\S/.test(line) || line.startsWith("  ")) break;
      if (line.startsWith(" ")) lines[cursor] = ` ${line}`;
      cursor += 1;
    }
  }
  return lines.join("\n");
}

export function moveTopLevelRequireMockImports(
  source: string,
  names: readonly string[],
): string {
  if (names.length === 0) return source;
  const lines = source.split("\n");
  for (const name of names) {
    const prefix = `import * as ${name} from `;
    const importIndex = lines.findIndex((line) => line.startsWith(prefix));
    if (
      importIndex === -1 ||
      importIndex === 0 ||
      lines[importIndex - 1] !== ""
    ) {
      continue;
    }
    let insertAfter = importIndex - 2;
    while (insertAfter >= 0 && lines[insertAfter] === "") {
      insertAfter -= 1;
    }
    if (!lines[insertAfter]?.startsWith("import ")) continue;
    const importLine = lines[importIndex];
    if (importLine === undefined) continue;
    lines.splice(importIndex, 1);
    const blankIndex = insertAfter + 1;
    while (lines[blankIndex] === "") {
      lines.splice(blankIndex, 1);
    }
    lines.splice(insertAfter + 1, 0, importLine);
    const afterImport = insertAfter + 2;
    if (lines[afterImport] !== undefined && lines[afterImport] !== "") {
      lines.splice(afterImport, 0, "");
    }
  }
  return lines.join("\n");
}

export function separateLeadingImports(source: string): string {
  const lines = source.split("\n");
  const parsed = ts.createSourceFile(
    "test.ts",
    source,
    ts.ScriptTarget.ES2022,
    true,
    ts.ScriptKind.TSX,
  );
  const importEndLines = new Map<number, number>();
  for (const statement of parsed.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const start = ts.getLineAndCharacterOfPosition(
      parsed,
      statement.getStart(parsed),
    ).line;
    const end = ts.getLineAndCharacterOfPosition(parsed, statement.end).line;
    importEndLines.set(start, end);
  }
  let lastImport = -1;
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index]?.startsWith("import ")) {
      const end = importEndLines.get(index) ?? index;
      lastImport = end;
      index = end;
      continue;
    }
    if (lastImport !== -1) break;
  }
  if (
    lastImport !== -1 &&
    lines[lastImport + 1] !== undefined &&
    lines[lastImport + 1] !== "" &&
    !lines[lastImport + 1]?.startsWith("import ")
  ) {
    lines.splice(lastImport + 1, 0, "");
  }
  return lines.join("\n");
}

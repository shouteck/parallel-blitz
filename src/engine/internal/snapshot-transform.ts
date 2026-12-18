/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- jscodeshift and TypeScript AST nodes are untyped here */
import jscodeshift from "jscodeshift";
import type * as core from "jscodeshift";

const j = jscodeshift.withParser("tsx");

const VITEST_SNAPSHOT_HEADER =
  "// Vitest Snapshot v1, https://vitest.dev/guide/snapshot.html";

export interface SnapshotTransformResult {
  readonly out: string;
  readonly blocked: readonly string[];
  readonly pattern: boolean;
}

interface TestIdentity {
  readonly jestKey: string;
  readonly vitestKey: string;
}

interface TestTemplateMatcher {
  readonly ancestors: readonly string[];
  readonly titlePattern: RegExp;
}

function isIdentifier(node: any, name?: string): boolean {
  return (
    node?.type === "Identifier" && (name === undefined || node.name === name)
  );
}

function staticString(node: any): string | null {
  if (
    ["Literal", "StringLiteral"].includes(node?.type) &&
    typeof node.value === "string"
  ) {
    return node.value as string;
  }
  if (
    node?.type === "TemplateLiteral" &&
    (node.expressions ?? []).length === 0
  ) {
    const cooked: unknown = node.quasis?.[0]?.value?.cooked;
    return typeof cooked === "string" ? cooked : null;
  }
  return null;
}

function testCalleeName(node: any): "describe" | "test" | "it" | null {
  if (isIdentifier(node)) {
    const name = node.name as string;
    return ["describe", "test", "it"].includes(name)
      ? (name as "describe" | "test" | "it")
      : null;
  }
  if (node?.type !== "MemberExpression" || node.computed === true) {
    return null;
  }
  const property = node.property;
  if (
    !isIdentifier(property) ||
    !["only", "skip", "concurrent"].includes(property.name)
  ) {
    return null;
  }
  return testCalleeName(node.object);
}

function hasEachTestCallee(node: any): boolean {
  if (node?.type === "MemberExpression") {
    return (
      isIdentifier(node.property, "each") &&
      isIdentifier(node.object) &&
      ["describe", "test", "it"].includes(node.object.name)
    );
  }
  if (node?.type === "CallExpression") {
    return hasEachTestCallee(node.callee);
  }
  return false;
}

function escapeRegExp(value: string): string {
  return value.replace(/[|\{}()[\]^$+*?.]/g, "\\$&");
}

function eachTitlePattern(template: string): RegExp {
  let source = "";
  for (let index = 0; index < template.length; index += 1) {
    const char = template[index] ?? "";
    const next = template[index + 1] ?? "";
    if (
      char === "%" &&
      ["%", "p", "s", "d", "i", "f", "j", "o", "#"].includes(next)
    ) {
      source += next === "o" ? "(.+?)" : ".+?";
      index += 1;
      continue;
    }
    if (char === "$" && next === "#") {
      source += ".+?";
      index += 1;
      continue;
    }
    if (char === "$" && /[A-Za-z_$]/.test(next)) {
      source += ".+?";
      index += 1;
      while (/[\w$]/.test(template[index + 1] ?? "")) index += 1;
      continue;
    }
    source += escapeRegExp(char);
  }
  return new RegExp(`^${source}$`, "s");
}

function normalizeInspectObject(value: string): string {
  let collapsed = "";
  let quote: string | null = null;
  let escaped = false;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index] ?? "";
    if (quote !== null) {
      collapsed += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      collapsed += char;
      continue;
    }
    if (char === "\n" || char === "\r") {
      while (/\s/.test(value[index + 1] ?? "")) index += 1;
      if (!collapsed.endsWith(" ") && collapsed.length > 0) collapsed += " ";
      continue;
    }
    collapsed += char;
  }
  let out = "";
  quote = null;
  escaped = false;
  for (let index = 0; index < collapsed.length; index += 1) {
    const char = collapsed[index] ?? "";
    if (quote !== null) {
      out += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      out += char;
      continue;
    }
    if (char === "0") {
      const before = collapsed[index - 1] ?? "";
      const after = collapsed[index + 1] ?? "";
      if (
        [":", ",", "[", "(", " ", "\t", "\n", "\r", ""].includes(before) &&
        [",", "}", "]", ")", " ", "\t", "\n", "\r", ""].includes(after)
      ) {
        out += "+0";
        continue;
      }
    }
    out += char;
  }
  return out;
}

function normalizeEachRemainder(remainder: string, pattern: RegExp): string {
  const match = pattern.exec(remainder);
  if (match === null) return remainder;
  let out = "";
  let cursor = 0;
  for (let group = 1; group < match.length; group += 1) {
    const captured = match[group];
    if (captured === undefined) continue;
    const at = remainder.indexOf(captured, cursor);
    if (at < 0) continue;
    out += remainder.slice(cursor, at) + normalizeInspectObject(captured);
    cursor = at + captured.length;
  }
  return out + remainder.slice(cursor);
}

function isTestEachDataCall(node: any): boolean {
  return (
    node?.type === "CallExpression" &&
    node.callee?.type === "MemberExpression" &&
    isIdentifier(node.callee.property, "each") &&
    isIdentifier(node.callee.object) &&
    ["test", "it"].includes(node.callee.object.name)
  );
}

function testEachTitleKind(node: any): "test" | "it" | null {
  const inner = node?.callee;
  if (!isTestEachDataCall(inner)) {
    return null;
  }
  return inner.callee.object.name as "test" | "it";
}

function enclosingDescribeTitles(path: any): string[] {
  const describes: string[] = [];
  let cursor = path.parent;
  while (cursor != null) {
    const ancestor = cursor.node;
    if (
      ancestor?.type === "CallExpression" &&
      testCalleeName(ancestor.callee) === "describe"
    ) {
      const describeTitle = staticString(ancestor.arguments?.[0]);
      if (describeTitle !== null) {
        describes.unshift(describeTitle);
      }
    }
    cursor = cursor.parent;
  }
  return describes;
}

function enclosingStaticDescribeChain(path: any): string[] | null {
  const describes: string[] = [];
  let cursor = path.parent;
  while (cursor != null) {
    const ancestor = cursor.node;
    if (
      ancestor?.type === "CallExpression" &&
      testCalleeName(ancestor.callee) === "describe"
    ) {
      const describeTitle = staticString(ancestor.arguments?.[0]);
      if (describeTitle === null) return null;
      describes.unshift(describeTitle);
    }
    cursor = cursor.parent;
  }
  return describes;
}

function isStrictTitleChainPrefix(
  prefix: readonly string[],
  chain: readonly string[],
): boolean {
  const prefixText = prefix.join(" ");
  const chainText = chain.join(" ");
  return (
    prefixText.length < chainText.length &&
    chainText.startsWith(`${prefixText} `)
  );
}

function collectTestIdentities(testSource: string): {
  readonly identities: ReadonlyMap<string, TestIdentity[]>;
  readonly templates: readonly TestTemplateMatcher[];
  readonly dynamicPrefixes: readonly string[][];
  readonly dynamic: boolean;
  readonly parseError: string | null;
} {
  let root: core.Collection;
  try {
    root = j(testSource);
  } catch (error) {
    return {
      identities: new Map(),
      templates: [],
      dynamicPrefixes: [],
      dynamic: false,
      parseError: error instanceof Error ? error.message : String(error),
    };
  }

  let dynamic = false;
  const identities = new Map<string, TestIdentity[]>();
  const templates: TestTemplateMatcher[] = [];
  const dynamicPrefixes = new Map<string, string[]>();
  root.find(j.CallExpression).forEach((path: any) => {
    const node = path.node;
    if (testEachTitleKind(node) !== null) {
      const title = staticString(node.arguments?.[0]);
      if (node.arguments?.length > 0 && title === null) {
        dynamic = true;
        return;
      }
      if (title !== null) {
        templates.push({
          ancestors: enclosingDescribeTitles(path),
          titlePattern: eachTitlePattern(title),
        });
      }
      return;
    }
    if (isTestEachDataCall(node)) {
      return;
    }
    if (hasEachTestCallee(node.callee)) {
      dynamic = true;
      return;
    }
    const calleeName = testCalleeName(node.callee);
    if (calleeName === null) {
      return;
    }
    const title = staticString(node.arguments?.[0]);
    if (node.arguments?.length > 0 && title === null) {
      if (calleeName === "test" || calleeName === "it") {
        const chain = enclosingStaticDescribeChain(path);
        if (chain !== null) {
          dynamicPrefixes.set(JSON.stringify(chain), chain);
        } else {
          dynamic = true;
        }
      } else {
        dynamic = true;
      }
      return;
    }
    if (calleeName === "describe" || title === null) {
      return;
    }

    const parts = [...enclosingDescribeTitles(path), title];
    const identity = {
      jestKey: parts.join(" "),
      vitestKey: parts.join(" > "),
    };
    const existing = identities.get(identity.jestKey) ?? [];
    existing.push(identity);
    identities.set(identity.jestKey, existing);
  });
  const chains = [...dynamicPrefixes.values()].filter(
    (chain) => chain.length > 0,
  );
  for (const [index, chain] of chains.entries()) {
    if (
      chains.some(
        (other, otherIndex) =>
          otherIndex !== index &&
          (isStrictTitleChainPrefix(chain, other) ||
            isStrictTitleChainPrefix(other, chain)),
      )
    ) {
      dynamic = true;
      break;
    }
  }
  return {
    identities,
    templates,
    dynamicPrefixes: [...dynamicPrefixes.values()],
    dynamic,
    parseError: null,
  };
}

function splitSnapshotCounter(key: string): {
  readonly base: string;
  readonly counter: string | null;
} {
  const match = /^(.*) (\d+)$/s.exec(key);
  if (match === null) {
    return { base: key, counter: null };
  }
  return { base: match[1] ?? key, counter: match[2] ?? null };
}

function escapeTemplateRaw(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/`/g, "\\`")
    .replace(/\$\{/g, "\\${");
}

export function snapshotTestPath(snapshotPath: string): string | null {
  const normalized = snapshotPath.replace(/\\/g, "/");
  if (!normalized.endsWith(".snap")) {
    return null;
  }
  const withoutSuffix = normalized.slice(0, -".snap".length);
  const parts = withoutSuffix.split("/");
  const snapshotDirectory = parts.lastIndexOf("__snapshots__");
  if (snapshotDirectory === -1) {
    return null;
  }
  parts.splice(snapshotDirectory, 1);
  return parts.join("/");
}

export function rewriteSnapshotWithTestIdentities(
  snapshotText: string,
  testSource: string,
): SnapshotTransformResult {
  const test = collectTestIdentities(testSource);
  if (test.parseError !== null) {
    return {
      out: snapshotText,
      blocked: [`cannot parse snapshot test file: ${test.parseError}`],
      pattern: false,
    };
  }
  if (test.dynamic) {
    return {
      out: snapshotText,
      blocked: ["snapshot test file uses dynamic or .each test titles"],
      pattern: false,
    };
  }

  let root: core.Collection;
  try {
    root = j(snapshotText);
  } catch (error) {
    return {
      out: snapshotText,
      blocked: [
        `cannot parse snapshot module: ${error instanceof Error ? error.message : String(error)}`,
      ],
      pattern: false,
    };
  }

  const replacements: {
    readonly path: any;
    readonly key: string;
    readonly rewritten: string;
  }[] = [];
  const blocked: string[] = [];
  root.find(j.MemberExpression).forEach((path: any) => {
    const node = path.node;
    if (!isIdentifier(node.object, "exports") || node.computed !== true) {
      return;
    }
    const property = node.property;
    let key: string | null = null;
    if (
      property?.type === "TemplateLiteral" &&
      (property.expressions ?? []).length === 0 &&
      (property.quasis ?? []).length === 1
    ) {
      key = property.quasis[0]?.value?.cooked ?? null;
    } else {
      key = staticString(property);
    }
    if (key === null) {
      blocked.push("snapshot export key is not a static template literal");
      return;
    }
    if (key.includes(" > ")) {
      return;
    }
    const { base, counter } = splitSnapshotCounter(key);
    const matches = test.identities.get(base) ?? [];
    let vitestKey: string | null = null;
    if (matches.length === 1) {
      vitestKey = matches[0]?.vitestKey ?? base;
    } else if (matches.length > 1) {
      blocked.push(`snapshot key matches multiple test identities: ${base}`);
      return;
    } else {
      const templateMatches: {
        readonly matcher: TestTemplateMatcher;
        readonly remainder: string;
      }[] = [];
      for (const matcher of test.templates) {
        let remainder = base;
        if (matcher.ancestors.length > 0) {
          const prefix = `${matcher.ancestors.join(" ")} `;
          if (!base.startsWith(prefix)) {
            continue;
          }
          remainder = base.slice(prefix.length);
        }
        if (matcher.titlePattern.test(remainder)) {
          templateMatches.push({ matcher, remainder });
        }
      }
      if (templateMatches.length === 1) {
        const match = templateMatches[0];
        if ((match?.matcher.ancestors.length ?? 0) > 0) {
          const normalized = normalizeEachRemainder(
            match?.remainder ?? "",
            match?.matcher.titlePattern as RegExp,
          );
          vitestKey = `${match?.matcher.ancestors.join(" > ") ?? ""} > ${normalized}`;
        } else {
          vitestKey = normalizeEachRemainder(
            base,
            match?.matcher.titlePattern as RegExp,
          );
        }
      } else if (templateMatches.length === 0) {
        const dynamicMatches: {
          readonly chain: readonly string[];
          readonly remainder: string;
        }[] = [];
        for (const chain of test.dynamicPrefixes) {
          if (chain.length === 0) continue;
          const prefix = chain.join(" ");
          if (base.startsWith(`${prefix} `)) {
            dynamicMatches.push({
              chain,
              remainder: base.slice(prefix.length + 1),
            });
          }
        }
        if (dynamicMatches.length === 1) {
          const match = dynamicMatches[0];
          vitestKey = `${match?.chain.join(" > ") ?? ""} > ${match?.remainder ?? ""}`;
        } else if (
          dynamicMatches.length === 0 &&
          test.dynamicPrefixes.some((chain) => chain.length === 0)
        ) {
          return;
        } else {
          blocked.push(
            dynamicMatches.length === 0
              ? `snapshot key matches no static test identity: ${base}`
              : `snapshot key matches multiple test identities: ${base}`,
          );
          return;
        }
      } else {
        blocked.push(`snapshot key matches multiple test identities: ${base}`);
        return;
      }
    }
    const rewritten = `${vitestKey}${counter === null ? "" : ` ${counter}`}`;
    if (rewritten !== key) {
      replacements.push({ path, key, rewritten });
    }
  });

  if (blocked.length > 0) {
    return {
      out: snapshotText,
      blocked: [...new Set(blocked)],
      pattern: false,
    };
  }

  for (const replacement of replacements) {
    const property = replacement.path.node.property;
    if (property?.type === "TemplateLiteral") {
      property.quasis[0].value.cooked = replacement.rewritten;
      property.quasis[0].value.raw = escapeTemplateRaw(replacement.rewritten);
    } else {
      property.value = replacement.rewritten;
      property.raw = JSON.stringify(replacement.rewritten);
    }
  }

  const usesCrLf = snapshotText.includes("\r\n");
  let out = root.toSource();
  out = out.replace(/^\/\/ Jest Snapshot v1,[^\n]*/m, VITEST_SNAPSHOT_HEADER);
  out = out.replace(/\r\n/g, "\n");
  if (usesCrLf) {
    out = out.replace(/\n/g, "\r\n");
  }
  return {
    out,
    blocked: [],
    pattern: replacements.length > 0,
  };
}

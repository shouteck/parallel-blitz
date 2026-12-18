/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- jscodeshift and TypeScript AST nodes are untyped here */
import type * as core from "jscodeshift";
import { patchOptionalCatchBindings } from "./optional-catch.js";
import {
  DOMOCK_ORIGINAL_MARKER,
  isFunctionLikeNode,
  isIdentifier,
  isModuleMockingCall,
  j,
  scanJestWordMentionIndexes,
  type TransformContext,
  type TransformOptions,
} from "./rules/shared.js";
import {
  rewriteEnvironmentPragmas,
  rewriteJestGlobalsImports,
  rewriteJestTypeImports,
  rewriteJestTypeReferences,
  rewriteVitestImports,
} from "./rules/imports.js";
import {
  reportUnsupported,
  rewriteGlobalFailCalls,
  rewriteJestMemberApi,
  rewriteJestMockExtended,
  rewriteJestSetTimeout,
  rewriteLastCallDestructuring,
  rewriteMockCallsFindNonNull,
  rewriteTestFailing,
  rewriteTimerConfig,
  rewriteTypes,
} from "./rules/api.js";
import {
  rewriteAutomockedSpyOn,
  rewriteAutomockReassignments,
  rewriteConciseMockReturningHooks,
  rewriteConstructorMocks,
  rewriteEmptyImplementations,
  rewriteMockResetImplementations,
  rewriteNavigatorAssignments,
  rewriteNestedUnmock,
} from "./rules/mock-implementations.js";
import {
  moveNestedMocks,
  rewriteBareDefaultFactories,
  rewriteBuiltinMockSpecifierParity,
  rewriteDefaultImportObjectFactories,
  rewriteHoistedFactories,
  rewritePartialFactories,
  rewriteRequireActualFactories,
  rewriteRequireActualFactoryExpressions,
  rewriteResetModulesHookMocks,
} from "./rules/mock-factories.js";
import { rewriteDoneCallbacks } from "./rules/done-callbacks.js";
import {
  rewriteJestWordsInTitles,
  rewritePercentPrettyTitles,
} from "./rules/titles.js";
import {
  rewriteDoMockBuiltinOriginal,
  rewriteRequireMockNamedImports,
  rewriteTopLevelRequireMock,
} from "./rules/require-mock.js";
import { rewriteIsolateModulesBlocks } from "./rules/isolate-modules.js";
import { rewriteRequireImports } from "./rules/require-imports.js";
import {
  rewriteDescribeBodyRequireActual,
  rewriteModuleScopeRequireActual,
  rewriteSyncRequireActualViaBeforeAll,
} from "./rules/require-actual.js";
import {
  formatCrossModuleImportActuals,
  formatInlineImportActualMembers,
  moveTopLevelRequireMockImports,
  normalizeGeneratedPrintLayout,
  normalizeMergedVitestImportLayout,
  normalizeTypedImportActualPrintLayout,
  restorePartialSpreadTrailingComments,
  separateLeadingImports,
} from "./rules/layout.js";

export {
  type TransformOptions,
  type CommunityRule,
  type RuleTraceEvent,
  canonicalBuiltin,
  isBuiltinSpecifier,
  isTypeScriptTransformFile,
} from "./rules/shared.js";

export interface SourceTransformResult {
  readonly out: string;
  readonly blocked: readonly string[];
  readonly pattern: boolean;
  readonly notices: readonly string[];
}

function preferredQuote(source: string): "single" | "double" {
  const firstModule = /(?:from|import)\s*(["'])/.exec(source);
  if (firstModule !== null) {
    return firstModule[1] === "'" ? "single" : "double";
  }
  const singles = (source.match(/'/g) ?? []).length;
  const doubles = (source.match(/"/g) ?? []).length;
  return doubles > singles ? "double" : "single";
}

function bindingPatternHasJest(pattern: any): boolean {
  if (pattern === null || typeof pattern !== "object") return false;
  if (pattern.type === "Identifier") return pattern.name === "jest";
  if (pattern.type === "RestElement")
    return bindingPatternHasJest(pattern.argument);
  if (pattern.type === "AssignmentPattern")
    return bindingPatternHasJest(pattern.left);
  if (pattern.type === "ArrayPattern") {
    return (pattern.elements ?? []).some((element: any) =>
      bindingPatternHasJest(element),
    );
  }
  if (pattern.type === "ObjectPattern") {
    return (pattern.properties ?? []).some((property: any) =>
      bindingPatternHasJest(
        property?.type === "RestElement" ? property.argument : property?.value,
      ),
    );
  }
  if (pattern.type === "TSParameterProperty") {
    return bindingPatternHasJest(pattern.parameter);
  }
  return false;
}

function nodeDeclaresLocalJest(node: any): boolean {
  if (node === null || typeof node !== "object") return false;
  if (node.type === "VariableDeclarator") {
    return bindingPatternHasJest(node.id);
  }
  if (
    isFunctionLikeNode(node) &&
    (node.params ?? []).some((param: any) => bindingPatternHasJest(param))
  ) {
    return true;
  }
  if (
    (node.type === "FunctionDeclaration" ||
      node.type === "FunctionExpression" ||
      node.type === "ClassDeclaration" ||
      node.type === "ClassExpression") &&
    node.id?.type === "Identifier" &&
    node.id.name === "jest"
  ) {
    return true;
  }
  if (node.type === "CatchClause") return bindingPatternHasJest(node.param);
  if (node.type === "ImportDeclaration") {
    return (
      node.source?.value !== "@jest/globals" &&
      (node.specifiers ?? []).some(
        (specifier: any) => specifier.local?.name === "jest",
      )
    );
  }
  return false;
}

function declaresLocalJestBinding(root: core.Collection): boolean {
  const visit = (value: any): boolean => {
    if (Array.isArray(value)) return value.some((entry) => visit(entry));
    if (value === null || typeof value !== "object") return false;
    if (nodeDeclaresLocalJest(value)) return true;
    return Object.entries(value).some(
      ([key, entry]) =>
        !["loc", "range", "start", "end", "tokens", "comments"].includes(key) &&
        visit(entry),
    );
  };
  return visit(root.nodes()[0]);
}

function collectJestCommentLines(root: core.Collection): number[] {
  const lines = new Set<number>();
  const ast: any = root.nodes()[0];
  for (const token of ast.tokens ?? []) {
    if (token?.type !== "CommentLine" && token?.type !== "CommentBlock") {
      continue;
    }
    const value = typeof token.value === "string" ? token.value : "";
    const mentions = scanJestWordMentionIndexes(value);
    const startLine = token.loc?.start?.line;
    if (mentions.length === 0 || typeof startLine !== "number") continue;
    if (token.type === "CommentLine") {
      lines.add(startLine);
      continue;
    }
    let line = startLine;
    let cursor = 0;
    for (const mention of mentions) {
      while (cursor < mention) {
        if (value[cursor] === "\n") line += 1;
        cursor += 1;
      }
      lines.add(line);
    }
  }
  return [...lines].sort((left, right) => left - right);
}

function preserveJestMockExtendedQuotes(
  source: string,
  quotes: readonly string[],
): string {
  if (quotes.length === 0) return source;
  let index = 0;
  return source.replace(
    /(["'])vitest-mock-extended\1/gu,
    (match, quote: string) => {
      const desired = quotes[index] ?? quote;
      index += 1;
      return `${desired}vitest-mock-extended${desired}`;
    },
  );
}

function importsJestFromGlobals(root: core.Collection): boolean {
  return (
    root
      .find(j.ImportDeclaration)
      .filter(
        (path: any) =>
          path.node.source?.value === "@jest/globals" &&
          (path.node.specifiers ?? []).some(
            (specifier: any) =>
              specifier.type === "ImportSpecifier" &&
              isIdentifier(specifier.imported, "jest"),
          ),
      )
      .size() > 0
  );
}

class HookMockReturnBlockFormatError extends Error {}

function formatHookMockReturnBlocks(
  source: string,
  blocks: readonly {
    marker: string;
    baseIndent: string;
    childIndent: string;
    line: number;
  }[],
): string {
  if (blocks.length === 0) return source;
  if (new Set(blocks.map((block) => block.line)).size !== blocks.length) {
    throw new HookMockReturnBlockFormatError(
      "multiple mock-returning hooks share one line",
    );
  }
  const lines = source.split("\n");
  for (const block of blocks) {
    const markerIndex = lines.findIndex((line) => line.includes(block.marker));
    if (markerIndex === -1) {
      throw new HookMockReturnBlockFormatError(
        "hook mock-return indentation marker missing",
      );
    }
    const generatedIndent = /^[ \t]*/.exec(lines[markerIndex] ?? "")?.[0] ?? "";
    lines.splice(markerIndex, 1);
    while (lines[markerIndex] === "") lines.splice(markerIndex, 1);
    let closingIndex = markerIndex;
    while (closingIndex < lines.length) {
      const line = lines[closingIndex] ?? "";
      const indent = /^[ \t]*/.exec(line)?.[0] ?? "";
      if (
        line.trimStart().startsWith("}") &&
        indent.length < generatedIndent.length
      ) {
        break;
      }
      closingIndex += 1;
    }
    if (closingIndex >= lines.length) {
      throw new HookMockReturnBlockFormatError(
        "hook mock-return block closing brace missing",
      );
    }
    for (let index = markerIndex; index < closingIndex; index += 1) {
      const line = lines[index] ?? "";
      if (line.startsWith(generatedIndent)) {
        lines[index] = block.childIndent + line.slice(generatedIndent.length);
      }
    }
    lines[closingIndex] =
      block.baseIndent + (lines[closingIndex] ?? "").trimStart();
  }
  return lines.join("\n");
}

function formatDoMockOriginalDeclarations(source: string): string {
  if (!source.includes(DOMOCK_ORIGINAL_MARKER)) return source;
  return source.replace(
    / *\/\/ __parallelBlitzDoMockOriginal\n(?:[ \t]*\n)?/g,
    "\n",
  );
}

export function transformTestSource(
  input: string,
  filePath: string,
  options?: TransformOptions,
): SourceTransformResult {
  const trailingWhitespace = /\s*$/.exec(input)?.[0] ?? "";
  const usesCrLf = input.includes("\r\n");
  const normalized = rewriteJestTypeReferences(input.replace(/\r\n/g, "\n"));
  const blocked: string[] = [];
  let root: core.Collection;
  try {
    root = j(normalized);
  } catch (error) {
    return {
      out: input,
      blocked: [
        `cannot parse ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
      ],
      pattern: false,
      notices: [],
    };
  }
  const optionalCatchPatch = patchOptionalCatchBindings(root);
  const jestCommentLines = collectJestCommentLines(root);
  const renameJestWords = !declaresLocalJestBinding(root);
  let sourceHasModuleMocking = false;
  root.find(j.CallExpression).forEach((path: any) => {
    if (isModuleMockingCall(path.node)) sourceHasModuleMocking = true;
  });
  const ctx: TransformContext = {
    filePath,
    blocked,
    partialSpreadTrailingComments: [],
    crossModuleImportActuals: [],
    topLevelRequireMockImportNames: [],
    sourceHasModuleMocking,
    explicitAnyAllowed: options?.explicitAnyAllowed === true,
    typedIsolateHelperImportActuals: false,
    mergedVitestTypeImport: false,
    pattern: false,
    eachPrettyTitleRewrites: 0,
    jestWordMentions: 0,
    jestMockExtendedQuotes: [],
    hookMockReturnBlocks: [],
    ...(options?.resolveModuleSpecifier === undefined
      ? {}
      : { resolveModuleSpecifier: options.resolveModuleSpecifier }),
  };
  const jestFromGlobals = importsJestFromGlobals(root);
  const ruleTrace = options?.ruleTrace;
  const disabledRules = options?.disabledRules;
  const contextSignature = (): string =>
    [
      blocked.length,
      ctx.partialSpreadTrailingComments.length,
      ctx.crossModuleImportActuals.length,
      ctx.topLevelRequireMockImportNames.length,
      ctx.typedIsolateHelperImportActuals,
      ctx.mergedVitestTypeImport,
      ctx.pattern,
      ctx.eachPrettyTitleRewrites,
      ctx.jestWordMentions,
      ctx.jestMockExtendedQuotes.length,
      ctx.hookMockReturnBlocks.length,
    ].join(",");
  const ruleOrder = options?.ruleOrder;
  const deferred: { readonly rule: string; readonly run: () => void }[] = [];
  const runStep = (rule: string, run: () => void): void => {
    if (disabledRules?.has(rule) === true) return;
    if (ruleTrace === undefined) {
      run();
      return;
    }
    const treeBefore = root.toSource();
    const contextBefore = contextSignature();
    run();
    ruleTrace({
      rule,
      changed:
        root.toSource() !== treeBefore || contextSignature() !== contextBefore,
    });
  };
  const step = (rule: string, run: () => void): void => {
    if (ruleOrder === undefined) runStep(rule, run);
    else deferred.push({ rule, run });
  };
  step("rewriteJestGlobalsImports", () => {
    rewriteJestGlobalsImports(root, ctx);
  });
  step("rewriteJestMockExtended", () => {
    rewriteJestMockExtended(
      root,
      ctx,
      options?.jestMockExtendedDeclared === true,
    );
  });
  step("rewriteJestTypeImports", () => {
    rewriteJestTypeImports(root, ctx);
  });
  step("rewriteTypes", () => {
    rewriteTypes(root, jestFromGlobals);
  });
  step("rewriteJestMemberApi", () => {
    rewriteJestMemberApi(root, ctx);
  });
  step("rewriteAutomockedSpyOn", () => {
    rewriteAutomockedSpyOn(root, ctx);
  });
  step("rewriteNestedUnmock", () => {
    rewriteNestedUnmock(root, ctx);
  });
  step("rewriteGlobalFailCalls", () => {
    rewriteGlobalFailCalls(root);
  });
  step("rewriteTestFailing", () => {
    rewriteTestFailing(root, ctx);
  });
  step("rewriteLastCallDestructuring", () => {
    rewriteLastCallDestructuring(root, ctx);
  });
  step("rewriteMockCallsFindNonNull", () => {
    rewriteMockCallsFindNonNull(root, ctx);
  });
  step("rewriteRequireActualFactories", () => {
    rewriteRequireActualFactories(root, ctx);
  });
  step("rewritePartialFactories", () => {
    rewritePartialFactories(root, ctx);
  });
  step("rewriteRequireActualFactoryExpressions", () => {
    rewriteRequireActualFactoryExpressions(root, ctx);
  });
  step("rewriteBareDefaultFactories", () => {
    rewriteBareDefaultFactories(root, ctx, options);
  });
  step("rewriteDefaultImportObjectFactories", () => {
    rewriteDefaultImportObjectFactories(root, ctx, options);
  });
  step("rewriteBuiltinMockSpecifierParity", () => {
    rewriteBuiltinMockSpecifierParity(root, ctx, options);
  });
  step("rewriteResetModulesHookMocks", () => {
    rewriteResetModulesHookMocks(root, ctx);
  });
  step("rewriteHoistedFactories", () => {
    rewriteHoistedFactories(root, ctx);
  });
  step("moveNestedMocks", () => {
    moveNestedMocks(root, ctx);
  });
  step("rewriteTimerConfig", () => {
    rewriteTimerConfig(root);
  });
  step("rewriteJestSetTimeout", () => {
    rewriteJestSetTimeout(root);
  });
  step("rewriteMockResetImplementations", () => {
    rewriteMockResetImplementations(root, ctx);
  });
  step("rewriteConciseMockReturningHooks", () => {
    rewriteConciseMockReturningHooks(root, ctx, normalized);
  });
  step("rewriteEmptyImplementations", () => {
    rewriteEmptyImplementations(root);
  });
  step("rewriteConstructorMocks", () => {
    rewriteConstructorMocks(root, ctx);
  });
  step("rewriteDoneCallbacks", () => {
    rewriteDoneCallbacks(root, ctx);
  });
  step("rewritePercentPrettyTitles", () => {
    rewritePercentPrettyTitles(root, ctx);
  });
  if (renameJestWords)
    step("rewriteJestWordsInTitles", () => {
      rewriteJestWordsInTitles(root, ctx);
    });
  step("rewriteAutomockReassignments", () => {
    rewriteAutomockReassignments(root, ctx);
  });
  step("rewriteNavigatorAssignments", () => {
    rewriteNavigatorAssignments(root, ctx);
  });
  step("rewriteRequireMockNamedImports", () => {
    rewriteRequireMockNamedImports(root, ctx);
  });
  step("rewriteTopLevelRequireMock", () => {
    rewriteTopLevelRequireMock(root, ctx);
  });
  step("rewriteIsolateModulesBlocks", () => {
    rewriteIsolateModulesBlocks(root, ctx);
  });
  step("rewriteDoMockBuiltinOriginal", () => {
    rewriteDoMockBuiltinOriginal(root, ctx);
  });
  step("rewriteRequireImports", () => {
    rewriteRequireImports(root, ctx);
  });
  step("rewriteEnvironmentPragmas", () => {
    rewriteEnvironmentPragmas(root);
  });
  step("rewriteModuleScopeRequireActual", () => {
    rewriteModuleScopeRequireActual(root, ctx, options?.setupFile === true);
  });
  step("rewriteDescribeBodyRequireActual", () => {
    rewriteDescribeBodyRequireActual(root, ctx);
  });
  step("rewriteSyncRequireActualViaBeforeAll", () => {
    rewriteSyncRequireActualViaBeforeAll(root, ctx);
  });
  for (const rule of options?.communityRules ?? [])
    step(rule.id, () => {
      try {
        rule.transform(root, { j, filePath });
      } catch (error) {
        blocked.push(
          `community rule ${rule.id} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    });
  step("reportUnsupported", () => {
    reportUnsupported(root, ctx);
  });
  step("rewriteVitestImports", () => {
    rewriteVitestImports(
      root,
      options?.sortImports === true,
      options?.typescriptVersion,
      ctx,
    );
  });
  if (ruleOrder !== undefined) {
    const position = (rule: string): number => {
      const index = ruleOrder.indexOf(rule);
      return index < 0 ? ruleOrder.length : index;
    };
    const ordered = deferred
      .map((entry, index) => ({ entry, index }))
      .sort(
        (a, b) =>
          position(a.entry.rule) - position(b.entry.rule) || a.index - b.index,
      );
    for (const { entry } of ordered) runStep(entry.rule, entry.run);
  }
  optionalCatchPatch.restore();
  let out = root.toSource({
    quote: preferredQuote(normalized),
    trailingComma: true,
    arrowParensAlways: true,
  });
  out = formatDoMockOriginalDeclarations(out);
  try {
    out = formatHookMockReturnBlocks(out, ctx.hookMockReturnBlocks);
  } catch (error) {
    if (error instanceof HookMockReturnBlockFormatError) {
      return {
        out: input,
        blocked: [
          `cannot place the block body for a mock-returning hook in ${filePath}`,
        ],
        pattern: false,
        notices: [],
      };
    }
    throw error;
  }
  for (const placeholder of optionalCatchPatch.placeholders) {
    if (out.includes(placeholder)) {
      throw new Error(
        "optional catch placeholder leaked into transformed output",
      );
    }
  }
  out = out.replace(/\r\n/g, "\n");
  out = restorePartialSpreadTrailingComments(
    out,
    ctx.partialSpreadTrailingComments,
  );
  out = formatCrossModuleImportActuals(out, ctx.crossModuleImportActuals);
  out = formatInlineImportActualMembers(out);
  out = moveTopLevelRequireMockImports(out, ctx.topLevelRequireMockImportNames);
  out = separateLeadingImports(out);
  out = normalizeGeneratedPrintLayout(out);
  out = preserveJestMockExtendedQuotes(out, ctx.jestMockExtendedQuotes);
  if (ctx.typedIsolateHelperImportActuals) {
    out = normalizeTypedImportActualPrintLayout(out);
  }
  if (ctx.mergedVitestTypeImport) {
    out = normalizeMergedVitestImportLayout(out);
  }
  out = out.trimEnd();
  if (usesCrLf) out = out.replace(/\n/g, "\r\n");
  out += trailingWhitespace;
  const count = ctx.eachPrettyTitleRewrites;
  const notices: string[] = [];
  if (count > 0) {
    notices.push(
      `Rewrote ${String(count)} Jest %p title placeholder${count === 1 ? "" : "s"} to %j in ${filePath}.`,
    );
  }
  if (jestCommentLines.length > 0) {
    const lineWord = jestCommentLines.length === 1 ? "line" : "lines";
    const mentionVerb = jestCommentLines.length === 1 ? "mentions" : "mention";
    notices.push(
      `Left ${String(jestCommentLines.length)} comment ${lineWord} that ${mentionVerb} Jest in ${filePath} (${lineWord} ${jestCommentLines.join(", ")}) for the maintainer to reword.`,
    );
  }
  if (ctx.jestWordMentions > 0) {
    notices.push(
      `Renamed ${String(ctx.jestWordMentions)} Jest mentions to Vitest in test titles of ${filePath}.`,
    );
  }
  return {
    out,
    blocked: [...new Set(blocked)],
    pattern: ctx.pattern,
    notices,
  };
}

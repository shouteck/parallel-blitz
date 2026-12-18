/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-non-null-assertion, @typescript-eslint/no-unsafe-return -- jscodeshift and TypeScript AST nodes are untyped here */
import type * as core from "jscodeshift";
import {
  identifier,
  isIdentifier,
  j,
  literal,
  transferComments,
  type TransformContext,
  TYPE_MAP,
} from "./shared.js";

const VALUE_APIS = [
  "afterAll",
  "afterEach",
  "beforeAll",
  "beforeEach",
  "describe",
  "expect",
  "it",
  "test",
  "vi",
] as const;

const NON_VALUE_KEY_TYPES = new Set([
  "ClassMethod",
  "ClassPrivateMethod",
  "ClassProperty",
  "ClassPrivateProperty",
  "MethodDefinition",
  "PropertyDefinition",
  "TSDeclareMethod",
  "ObjectMethod",
  "ObjectProperty",
  "Property",
  "TSPropertySignature",
  "TSMethodSignature",
]);

const LABEL_STATEMENT_TYPES = new Set([
  "LabeledStatement",
  "BreakStatement",
  "ContinueStatement",
]);

export function rewriteJestGlobalsImports(
  root: core.Collection,
  ctx: TransformContext,
): void {
  root.find(j.ImportDeclaration).forEach((path: any) => {
    const node = path.node;
    if (node.source.value !== "@jest/globals") {
      return;
    }
    if (
      (node.specifiers ?? []).some(
        (specifier: any) => specifier.type !== "ImportSpecifier",
      )
    ) {
      ctx.blocked.push("unsupported @jest/globals import form");
      return;
    }
    for (const specifier of node.specifiers ?? []) {
      if (isIdentifier(specifier.imported, "jest")) {
        const imported = identifier("vi");
        transferComments(specifier.imported, imported);
        specifier.imported = imported;
        if (isIdentifier(specifier.local, "jest")) {
          const local = identifier("vi");
          transferComments(specifier.local, local);
          specifier.local = local;
        }
      }
    }
    node.source = literal("vitest");
  });
}

export function rewriteJestTypeImports(
  root: core.Collection,
  ctx: TransformContext,
): void {
  root.find(j.ImportDeclaration).forEach((path: any) => {
    const node = path.node;
    const typeImport =
      node.importKind === "type" ||
      ((node.specifiers ?? []).length > 0 &&
        (node.specifiers ?? []).every(
          (specifier: any) =>
            specifier.type === "ImportSpecifier" &&
            specifier.importKind === "type",
        ));
    if (
      !typeImport ||
      !["jest-mock", "@jest/globals"].includes(node.source?.value)
    ) {
      return;
    }
    let unsupported = false;
    for (const specifier of node.specifiers ?? []) {
      if (
        specifier.type !== "ImportSpecifier" ||
        !isIdentifier(specifier.imported) ||
        TYPE_MAP[specifier.imported.name] === undefined
      ) {
        unsupported = true;
        break;
      }
    }
    if (unsupported) {
      ctx.blocked.push("unsupported Jest type import");
      return;
    }
    node.specifiers = (node.specifiers ?? []).map((specifier: any) => {
      const original = specifier.imported.name;
      const localName = isIdentifier(specifier.local)
        ? specifier.local.name
        : original;
      const replacement = {
        type: "ImportSpecifier",
        imported: identifier(TYPE_MAP[original]!),
        local: identifier(localName),
        importKind: "value",
      };
      transferComments(specifier, replacement);
      return replacement;
    });
    node.source = literal("vitest");
    node.importKind = "type";
  });
}

export function rewriteEnvironmentPragmas(root: core.Collection): void {
  const program = root.nodes()[0]?.program;
  for (const statement of program?.body ?? []) {
    for (const comment of statement.comments ?? []) {
      if (typeof comment.value === "string") {
        comment.value = comment.value.replace(
          /@jest-environment\b/g,
          "@vitest-environment",
        );
      }
    }
  }
}

function importSpecifiers(names: readonly string[]): any[] {
  return names.map((name) => j.importSpecifier(identifier(name)));
}

function aliasedImportSpecifier(imported: string, local: string): any {
  return {
    type: "ImportSpecifier",
    imported: identifier(imported),
    local: identifier(local),
    importKind: "value",
  };
}

function sortImportGroup(node: any): number {
  const specifiers = node.specifiers ?? [];
  if (specifiers.length === 0) return 0;
  if (
    specifiers.some(
      (specifier: any) => specifier.type === "ImportNamespaceSpecifier",
    )
  ) {
    return 1;
  }
  return specifiers.length === 1 ? 3 : 2;
}

function sortImportFirstName(node: any): string | undefined {
  const specifier = node.specifiers?.[0];
  return specifier?.local?.name ?? specifier?.imported?.name;
}

function sortImportPairValid(previous: any, next: any): boolean {
  const previousGroup = sortImportGroup(previous);
  const nextGroup = sortImportGroup(next);
  if (nextGroup < previousGroup) return false;
  if (nextGroup !== previousGroup) return true;
  const previousName = sortImportFirstName(previous);
  const nextName = sortImportFirstName(next);
  return (
    previousName === undefined ||
    nextName === undefined ||
    nextName >= previousName
  );
}

function sortImportMembersValid(node: any): boolean {
  const names = (node.specifiers ?? [])
    .filter((specifier: any) => specifier.type === "ImportSpecifier")
    .map((specifier: any) => specifier.local?.name ?? specifier.imported?.name);
  return names.every(
    (name: string, index: number) => index === 0 || name >= names[index - 1]!,
  );
}

function sortImportsAlreadyValid(body: readonly any[]): boolean {
  const imports = body.filter(
    (statement) => statement.type === "ImportDeclaration",
  );
  return imports.every(
    (node, index) =>
      sortImportMembersValid(node) &&
      (index === 0 || sortImportPairValid(imports[index - 1], node)),
  );
}

function insertImportSorted(body: any[], node: any): void {
  const entries = body
    .map((statement, index) => ({ statement, index }))
    .filter(({ statement }) => statement.type === "ImportDeclaration");
  let order = entries.length;
  for (let index = 0; index <= entries.length; index += 1) {
    const previous = index === 0 ? undefined : entries[index - 1]?.statement;
    const next = entries[index]?.statement;
    if (
      (previous === undefined || sortImportPairValid(previous, node)) &&
      (next === undefined || sortImportPairValid(node, next))
    ) {
      order = index;
      break;
    }
  }
  const bodyIndex =
    entries.length === 0
      ? 0
      : order < entries.length
        ? entries[order]!.index
        : entries[entries.length - 1]!.index + 1;
  body.splice(bodyIndex, 0, node);
}

function typescriptSupportsInlineTypeImports(
  version: string | null | undefined,
): boolean {
  if (version == null) return true;
  const match = /(?:^|\D)(\d+)\.(\d+)(?:\.\d+)?(?:\D|$)/.exec(version);
  if (match === null) return true;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return major > 4 || (major === 4 && minor >= 5);
}

function compareImportSpecifierNames(a: any, b: any): number {
  const aName = a.local?.name ?? a.imported?.name ?? "";
  const bName = b.local?.name ?? b.imported?.name ?? "";
  return aName < bName ? -1 : aName > bName ? 1 : 0;
}

export function rewriteVitestImports(
  root: core.Collection,
  sortImports: boolean,
  typescriptVersion: string | null | undefined,
  ctx: TransformContext,
): void {
  const program = root.nodes()[0]?.program;
  if (program === undefined) return;
  const originalFirstStatement = program.body[0];
  const values = new Set<string>();
  const types = new Map<string, string>();
  const separator = String.fromCharCode(0);
  const typeKey = (imported: string, local: string) =>
    `${imported}${separator}${local}`;
  const addType = (imported: string, local = imported) => {
    types.set(typeKey(imported, local), imported);
  };
  const appendComments = (
    map: Map<string, any[]>,
    key: string,
    comments: readonly any[] | undefined,
  ) => {
    if (comments === undefined || comments.length === 0) return;
    map.set(key, [...(map.get(key) ?? []), ...comments]);
  };
  const valueSpecifierComments = new Map<string, any[]>();
  const typeSpecifierComments = new Map<string, any[]>();
  const typeImportLeading: any[] = [];
  const typeImportTrailing: any[] = [];
  const valueImportLeading: any[] = [];
  const valueImportTrailing: any[] = [];
  const body: any[] = [];
  for (const statement of program.body) {
    if (
      statement.type === "ImportDeclaration" &&
      statement.source.value === "vitest" &&
      (statement.specifiers ?? []).every(
        (specifier: any) => specifier.type === "ImportSpecifier",
      )
    ) {
      const typeStatement =
        statement.importKind === "type" ||
        ((statement.specifiers ?? []).length > 0 &&
          (statement.specifiers ?? []).every(
            (specifier: any) => specifier.importKind === "type",
          ));
      const leading = typeStatement ? typeImportLeading : valueImportLeading;
      const trailing = typeStatement ? typeImportTrailing : valueImportTrailing;
      leading.push(
        ...(statement.comments ?? []).filter(
          (comment: any) =>
            comment.leading === true &&
            comment.parallelBlitzKeepWithStatement !== true,
        ),
      );
      trailing.push(
        ...(statement.comments ?? []).filter(
          (comment: any) => comment.trailing === true,
        ),
      );
      for (const specifier of statement.specifiers ?? []) {
        const imported = specifier.imported.name;
        const local = specifier.local?.name ?? imported;
        if (
          statement.importKind === "type" ||
          specifier.importKind === "type"
        ) {
          addType(imported, local);
          appendComments(
            typeSpecifierComments,
            typeKey(imported, local),
            specifier.comments,
          );
        } else {
          values.add(imported);
          appendComments(valueSpecifierComments, imported, specifier.comments);
        }
      }
    } else {
      body.push(statement);
    }
  }
  program.body = body;
  root.find(j.Identifier).forEach((path: any) => {
    const name = path.node.name;
    if (!(VALUE_APIS as readonly string[]).includes(name)) return;
    const parent = path.parent?.node;
    if (
      parent?.type === "MemberExpression" &&
      parent.property === path.node &&
      parent.computed !== true
    ) {
      return;
    }
    if (
      NON_VALUE_KEY_TYPES.has(parent?.type) &&
      parent.key === path.node &&
      parent.computed !== true &&
      parent.shorthand !== true
    ) {
      return;
    }
    if (LABEL_STATEMENT_TYPES.has(parent?.type) && parent.label === path.node) {
      return;
    }
    if (path.scope?.lookup(name) != null) return;
    values.add(name);
  });
  root.find(j.TSTypeReference).forEach((path: any) => {
    const typeName = path.node.typeName;
    if (
      isIdentifier(typeName) &&
      Object.values(TYPE_MAP).includes(typeName.name)
    )
      addType(typeName.name);
  });
  const imports: any[] = [];
  let typeImport: any = null;
  let valueImport: any = null;
  const mergeTypeImport =
    types.size > 0 &&
    values.size > 0 &&
    typescriptSupportsInlineTypeImports(typescriptVersion);
  if (mergeTypeImport) ctx.mergedVitestTypeImport = true;
  const buildTypeSpecifiers = () =>
    [...types.keys()]
      .map((key) => {
        const [imported, local] = key.split(separator);
        const specifier = aliasedImportSpecifier(imported!, local!);
        const comments = typeSpecifierComments.get(key);
        if (comments !== undefined) specifier.comments = [...comments];
        return specifier;
      })
      .sort((a, b) =>
        sortImports
          ? a.local.name < b.local.name
            ? -1
            : a.local.name > b.local.name
              ? 1
              : 0
          : a.local.name.localeCompare(b.local.name),
      );
  if (types.size > 0 && !mergeTypeImport) {
    typeImport = j.importDeclaration(buildTypeSpecifiers(), literal("vitest"));
    typeImport.importKind = "type";
    imports.push(typeImport);
  }
  if (values.size > 0) {
    const valueSpecifiers = importSpecifiers([...values].sort()).map(
      (specifier: any) => {
        const comments = valueSpecifierComments.get(specifier.imported.name);
        if (comments !== undefined) specifier.comments = [...comments];
        return specifier;
      },
    );
    const specifiers = mergeTypeImport
      ? [
          ...buildTypeSpecifiers().map((specifier: any) => {
            specifier.importKind = "type";
            return specifier;
          }),
          ...valueSpecifiers,
        ].sort(compareImportSpecifierNames)
      : valueSpecifiers;
    valueImport = j.importDeclaration(specifiers, literal("vitest"));
    imports.push(valueImport);
  }
  if (imports.length > 0) {
    const first = program.body[0];
    const canSortInsert = sortImports && sortImportsAlreadyValid(program.body);
    if (canSortInsert) {
      for (const node of imports) insertImportSorted(program.body, node);
    } else {
      program.body.splice(0, 0, ...imports);
    }
    const insertedAtZero =
      program.body[0] === typeImport || program.body[0] === valueImport;
    const firstLeading =
      insertedAtZero && first === originalFirstStatement
        ? (first?.comments ?? []).filter(
            (comment: any) =>
              comment.leading === true &&
              comment.parallelBlitzKeepWithStatement !== true,
          )
        : [];
    if (
      insertedAtZero &&
      first === originalFirstStatement &&
      firstLeading.length > 0
    ) {
      first.comments = (first.comments ?? []).filter(
        (comment: any) => comment.leading !== true,
      );
    }
    const zeroImport = insertedAtZero ? program.body[0] : undefined;
    if (typeImport !== null) {
      typeImport.comments = [
        ...typeImportLeading,
        ...(zeroImport === typeImport ? firstLeading : []),
        ...typeImportTrailing,
      ];
    }
    if (valueImport !== null) {
      const mergedTrailing = mergeTypeImport
        ? [...typeImportTrailing, ...valueImportTrailing]
        : valueImportTrailing;
      valueImport.comments = [
        ...(mergeTypeImport ? typeImportLeading : []),
        ...valueImportLeading,
        ...(zeroImport === valueImport ? firstLeading : []),
        ...mergedTrailing.slice(0, 1),
      ];
      const deferredTrailing = mergedTrailing.slice(1).map((comment: any) => ({
        ...comment,
        leading: true,
        trailing: false,
      }));
      if (deferredTrailing.length > 0) {
        const importIndex = (program.body as any[]).indexOf(valueImport);
        const next = program.body[importIndex + 1];
        if (next === undefined) {
          valueImport.comments.push(...mergedTrailing.slice(1));
        } else {
          next.comments = [...deferredTrailing, ...(next.comments ?? [])];
        }
      }
    }
  }
}

export function rewriteJestTypeReferences(source: string): string {
  return source.replace(
    /\/\/\/\s*<reference\s+types\s*=\s*(["'])jest\1\s*\/>/g,
    '/// <reference types="vitest/globals" />',
  );
}

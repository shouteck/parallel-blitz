/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-member-access -- jscodeshift and TypeScript AST nodes are untyped here */
import type * as core from "jscodeshift";
import jscodeshift from "jscodeshift";

const j = jscodeshift.withParser("tsx");
const PLACEHOLDER_PREFIX = "__parallelBlitzOptionalCatchBinding";

export interface OptionalCatchPatch {
  readonly placeholders: readonly string[];
  readonly restore: () => void;
}

/** ast-types' scope scanner cannot scan a null optional catch binding. */
export function patchOptionalCatchBindings(
  root: core.Collection,
): OptionalCatchPatch {
  const names = new Set<string>();
  root.find(j.Identifier).forEach((path: any) => {
    if (typeof path.node.name === "string") names.add(path.node.name);
  });
  const placeholders: string[] = [];
  const nodes: any[] = [];
  root.find(j.CatchClause).forEach((path: any) => {
    if (path.node.param !== null) return;
    let suffix = 0;
    let name = PLACEHOLDER_PREFIX;
    while (names.has(name)) {
      suffix += 1;
      name = `${PLACEHOLDER_PREFIX}${String(suffix)}`;
    }
    names.add(name);
    placeholders.push(name);
    path.node.param = { type: "Identifier", name };
    nodes.push(path.node);
  });
  return {
    placeholders,
    restore: () => {
      for (const node of nodes) node.param = null;
    },
  };
}

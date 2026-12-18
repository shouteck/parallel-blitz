// Runs one engine build over corpus items and measures it.
//
// An engine build is a directory containing dist/engine/index.js (the repo
// itself, or a ref built by lib/build-ref.mjs). Everything here goes through
// transformTestSourceForCheck with the same options for every build, so two
// builds are compared on identical inputs.
import path from "node:path";
import { pathToFileURL } from "node:url";

export async function loadEngine(buildDir) {
  const entry = path.join(buildDir, "dist", "engine", "index.js");
  const engine = await import(pathToFileURL(entry).href);
  if (typeof engine.transformTestSourceForCheck !== "function") {
    throw new Error(`${entry} has no transformTestSourceForCheck`);
  }
  return engine;
}

function safeTransform(engine, source, filePath, options) {
  try {
    return engine.transformTestSourceForCheck(source, filePath, options);
  } catch (error) {
    return {
      out: source,
      blocked: [
        `engine threw: ${error instanceof Error ? error.message : String(error)}`,
      ],
      pattern: false,
      notices: [],
      threw: true,
    };
  }
}

/**
 * Transforms one item. With trace, also records which AST rules fired
 * (changed the tree or context). Rules are only traced on engines that
 * support it (older refs ignore the option; firing is then unknown).
 * An item may carry ruleOrder to run the pipeline in a different order.
 */
export function runItem(engine, item, { trace = false, disabledRules } = {}) {
  const fired = [];
  let traced = false;
  const options = {};
  if (trace) {
    options.ruleTrace = (event) => {
      traced = true;
      if (event.changed) fired.push(event.rule);
    };
  }
  if (disabledRules !== undefined) options.disabledRules = disabledRules;
  if (item.ruleOrder !== undefined) options.ruleOrder = item.ruleOrder;
  const result = safeTransform(engine, item.source, item.filePath, options);
  return {
    out: result.out,
    blocked: result.blocked.length > 0,
    threw: result.threw === true,
    fired: trace && traced ? fired : null,
  };
}

/** Idempotence: transforming the output again must not change it. */
export function isIdempotent(engine, item, out) {
  const again = safeTransform(engine, out, item.filePath, {});
  return again.out === out;
}

/**
 * Measures a build over a corpus: per-item output hash, blocked state,
 * fired rules and idempotence. Blocked items are not checked for
 * idempotence (the engine refuses them; their output is not shipped).
 */
export async function measure(engine, items, { trace = true } = {}) {
  const results = new Map();
  for (const item of items) {
    const run = runItem(engine, item, { trace });
    const idempotent = run.blocked ? null : isIdempotent(engine, item, run.out);
    results.set(item.id, { ...run, idempotent });
  }
  return results;
}

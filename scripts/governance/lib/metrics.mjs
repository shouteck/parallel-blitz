// Pure metric computations over measured corpus results (lib/engine.mjs).
// Definitions are in docs/governance/rule-admission.md, section 4.

/** Per-rule support: items and distinct groups (fixture or repo) where it fired. */
export function ruleSupport(items, results) {
  const support = new Map();
  for (const item of items) {
    const fired = results.get(item.id)?.fired;
    if (fired == null) continue;
    for (const rule of new Set(fired)) {
      const entry = support.get(rule) ?? {
        items: 0,
        repoItems: 0,
        groups: new Set(),
        repos: new Set(),
      };
      entry.items += 1;
      entry.groups.add(item.group);
      if (item.split !== "fixture") {
        entry.repoItems += 1;
        entry.repos.add(item.group);
      }
      support.set(rule, entry);
    }
  }
  return support;
}

/** Corpus-wide health of one build. */
export function summarize(items, results) {
  let blocked = 0;
  let threw = 0;
  const nonIdempotent = [];
  for (const item of items) {
    const result = results.get(item.id);
    if (result.blocked) blocked += 1;
    if (result.threw) threw += 1;
    if (result.idempotent === false) nonIdempotent.push(item.id);
  }
  return {
    items: items.length,
    blocked,
    threw,
    blockedRate: items.length === 0 ? 0 : blocked / items.length,
    nonIdempotent,
  };
}

function bySplit(items) {
  const splits = new Map();
  for (const item of items) {
    const list = splits.get(item.split) ?? [];
    list.push(item);
    splits.set(item.split, list);
  }
  return splits;
}

/**
 * Base vs candidate comparison.
 *
 * scopeRules: the rules the change declares it adds or expands. Every item
 * whose output changes must have fired at least one of them in the candidate
 * (containment). An empty scope declares a behaviour-neutral change: then no
 * output may change at all.
 */
export function compare(items, base, candidate, { scopeRules = [] } = {}) {
  const scope = new Set(scopeRules);
  const changed = [];
  const uncontained = [];
  const newlyBlocked = [];
  const newlyUnblocked = [];
  const newlyThrew = [];
  const newNonIdempotent = [];
  for (const item of items) {
    const b = base.get(item.id);
    const c = candidate.get(item.id);
    if (b.out !== c.out || b.blocked !== c.blocked) {
      changed.push(item.id);
      const fired = c.fired ?? [];
      if (!fired.some((rule) => scope.has(rule))) uncontained.push(item.id);
    }
    if (!b.blocked && c.blocked) newlyBlocked.push(item.id);
    if (b.blocked && !c.blocked) newlyUnblocked.push(item.id);
    if (!b.threw && c.threw) newlyThrew.push(item.id);
    if (b.idempotent !== false && c.idempotent === false)
      newNonIdempotent.push(item.id);
  }
  const splits = {};
  for (const [split, list] of bySplit(items)) {
    const ids = new Set(list.map((item) => item.id));
    splits[split] = {
      items: list.length,
      changed: changed.filter((id) => ids.has(id)).length,
      baseBlocked: list.filter((item) => base.get(item.id).blocked).length,
      candidateBlocked: list.filter((item) => candidate.get(item.id).blocked)
        .length,
    };
  }
  return {
    changed,
    uncontained,
    newlyBlocked,
    newlyUnblocked,
    newlyThrew,
    newNonIdempotent,
    splits,
  };
}

/**
 * Leave-one-out interaction for one rule over the items where it fired.
 * withoutResults maps item id to the candidate's result with the rule disabled.
 *   redundant: items where disabling the rule leaves the output unchanged
 *              (another rule already produced the same result: subsumption).
 *   enables:   rules that fire only when this rule ran.
 *   suppresses: rules that fire only when this rule did not run.
 */
export function leaveOneOut(rule, items, results, withoutResults) {
  let firedOn = 0;
  let redundant = 0;
  const enables = new Map();
  const suppresses = new Map();
  for (const item of items) {
    const full = results.get(item.id);
    if (full.fired == null || !full.fired.includes(rule)) continue;
    firedOn += 1;
    const without = withoutResults.get(item.id);
    if (without.out === full.out && without.blocked === full.blocked)
      redundant += 1;
    const withSet = new Set(full.fired.filter((name) => name !== rule));
    const withoutSet = new Set(without.fired ?? []);
    for (const other of withSet)
      if (!withoutSet.has(other))
        enables.set(other, (enables.get(other) ?? 0) + 1);
    for (const other of withoutSet)
      if (!withSet.has(other))
        suppresses.set(other, (suppresses.get(other) ?? 0) + 1);
  }
  return { rule, firedOn, redundant, enables, suppresses };
}

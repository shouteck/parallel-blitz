import { readFile } from "node:fs/promises";
import type { Exec, RunEnv, TestKey, TestStatus } from "../contracts/index.js";
import { eachTitleScan } from "./assertions.js";
import {
  alignTitles,
  compileEachTemplate,
  compileFormatTemplate,
  type EachTemplate,
  fileRowsInReportOrder,
  gitShow,
  type OrderedTestRow,
  pairRuntimeIntegerEachRows,
  type ParityProblem,
  parseKey,
  percentPToJson,
  qualifiesEachTemplate,
  templateCaptures,
} from "./common.js";

function hasPercentPToken(text: string): boolean {
  let index = 0;
  while (index < text.length - 1) {
    if (text[index] !== "%") {
      index += 1;
      continue;
    }
    const token = text[index + 1] ?? "";
    if (token === "%") {
      index += 2;
      continue;
    }
    if (token === "p") return true;
    index += 2;
  }
  return false;
}

const EACH_P_DIFFERING_TOKEN =
  /(?<![\w$-])(?:-Infinity|Infinity|NaN)(?![\w$-])|(?<![\w$-])-0(?![\w$.-])/g;

function canonicalizePercentPTitle(title: string): string {
  return title.replace(EACH_P_DIFFERING_TOKEN, (token) =>
    token === "-0" ? "0" : "null",
  );
}

function jsonEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (
    typeof left !== "object" ||
    typeof right !== "object" ||
    left === null ||
    right === null
  ) {
    return false;
  }
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const leftObject = left as Record<string, unknown>;
  const rightObject = right as Record<string, unknown>;
  const keys = Object.keys(leftObject);
  return (
    keys.length === Object.keys(rightObject).length &&
    keys.every(
      (key) =>
        Object.hasOwn(rightObject, key) &&
        jsonEqual(leftObject[key], rightObject[key]),
    )
  );
}

function sameJsonText(left: string, right: string): boolean {
  if (left === right) return true;
  try {
    return jsonEqual(JSON.parse(left), JSON.parse(right));
  } catch {
    return false;
  }
}

function normalizeZeroSign(value: string): string {
  return /^[+-]0$/.test(value) ? "0" : value;
}

function aggregateKind(value: string): "{" | "[" | undefined {
  const match = /^(?:[A-Za-z_$][\w$]*\s*)?([{[])/.exec(value);
  return match?.[1] === "{" || match?.[1] === "[" ? match[1] : undefined;
}

function isVitestTruncatedStringValue(value: string): boolean {
  return value.length === 40 && value.startsWith("'") && value.endsWith("…'");
}

function unquoteVitestValue(value: string): string | null {
  const quoted = /^(['"`])([\s\S]*)\1$/.exec(value);
  return quoted === null
    ? null
    : (quoted[2] ?? "").replace(/\\(['"`\\])/g, "$1");
}

function quotedVitestValueCompatible(
  jestValue: string,
  vitestValue: string,
): boolean {
  const body = unquoteVitestValue(vitestValue);
  if (body === null) return false;
  if (body === jestValue) return true;
  if (!body.endsWith("…")) return false;
  const prefix = body.slice(0, -1);
  return prefix.length >= 10 && jestValue.startsWith(prefix);
}

interface PrintedCallableValue {
  readonly base: string | undefined;
  readonly kind: string;
  readonly name: string;
}

function printedCallableValue(value: string): PrintedCallableValue | null {
  const match =
    /^(class|function)\s+([A-Za-z_$][\w$]*)(?:\s+extends\s+([^\s{]+))?/.exec(
      value,
    );
  if (match === null) return null;
  return { kind: match[1] ?? "", name: match[2] ?? "", base: match[3] };
}

function printedCallableValuesCompatible(
  jestValue: string,
  vitestValue: string,
): boolean {
  const jest = printedCallableValue(jestValue);
  const vitest = printedCallableValue(vitestValue);
  return (
    jest !== null &&
    vitest !== null &&
    jest.kind === vitest.kind &&
    jest.name === vitest.name &&
    jest.base === vitest.base
  );
}

function placeholderValueCompatible(
  placeholder: string,
  jestValue: string,
  vitestValue: string,
): boolean {
  const jest = normalizeZeroSign(jestValue);
  const vitest = normalizeZeroSign(vitestValue);
  if (jest === vitest) return true;
  if (vitest === "undefined" && jest === placeholder) return true;
  if (unquoteVitestValue(vitest) !== null) {
    return quotedVitestValueCompatible(jest, vitest);
  }
  const jestKind = aggregateKind(jest);
  return jestKind !== undefined && jestKind === aggregateKind(vitest);
}

const EACH_SPLIT_LIMIT = 64;

function* literalPositions(
  title: string,
  literal: string,
  start: number,
): Iterable<number> {
  if (literal.length === 0) {
    for (let position = start; position <= title.length; position += 1) {
      yield position;
    }
    return;
  }
  let position = title.indexOf(literal, start);
  while (position !== -1) {
    yield position;
    position = title.indexOf(literal, position + 1);
  }
}

function placeholderCapturesCompatible(
  template: EachTemplate,
  jestCaptures: readonly string[],
  vitestCaptures: readonly string[],
): boolean {
  return template.placeholders.every((placeholder, index) =>
    placeholderValueCompatible(
      placeholder,
      jestCaptures[index] ?? "",
      vitestCaptures[index] ?? "",
    ),
  );
}

function alternativeVitestCapturesCompatible(
  template: EachTemplate,
  jestCaptures: readonly string[],
  regexVitestCaptures: readonly string[],
  vitestTitle: string,
): boolean {
  const placeholderCount = template.placeholders.length;
  if (template.literals.length !== placeholderCount + 1) return false;
  const values = Array.from({ length: placeholderCount }, () => "");
  const completion = new Map<string, boolean>();
  let tried = 0;

  function canComplete(literalIndex: number, offset: number): boolean {
    const key = `${String(literalIndex)}:${String(offset)}`;
    const prior = completion.get(key);
    if (prior !== undefined) return prior;
    const literal = template.literals[literalIndex];
    let complete = false;
    if (literal !== undefined && vitestTitle.startsWith(literal, offset)) {
      const valueStart = offset + literal.length;
      if (literalIndex === placeholderCount) {
        complete = valueStart === vitestTitle.length;
      } else {
        const nextLiteral = template.literals[literalIndex + 1] ?? "";
        for (const position of literalPositions(
          vitestTitle,
          nextLiteral,
          valueStart,
        )) {
          if (canComplete(literalIndex + 1, position)) {
            complete = true;
            break;
          }
        }
      }
    }
    completion.set(key, complete);
    return complete;
  }

  function search(literalIndex: number, offset: number): boolean {
    if (tried >= EACH_SPLIT_LIMIT) return false;
    const literal = template.literals[literalIndex];
    if (literal === undefined || !vitestTitle.startsWith(literal, offset)) {
      return false;
    }
    const valueStart = offset + literal.length;
    if (literalIndex === placeholderCount) {
      if (valueStart !== vitestTitle.length) return false;
      if (
        values.every((value, index) => value === regexVitestCaptures[index])
      ) {
        return false;
      }
      tried += 1;
      return placeholderCapturesCompatible(template, jestCaptures, values);
    }
    const nextLiteral = template.literals[literalIndex + 1] ?? "";
    for (const position of literalPositions(
      vitestTitle,
      nextLiteral,
      valueStart,
    )) {
      values[literalIndex] = vitestTitle.slice(valueStart, position);
      const nextOffset = position;
      if (
        canComplete(literalIndex + 1, nextOffset) &&
        search(literalIndex + 1, nextOffset)
      ) {
        return true;
      }
      if (tried >= EACH_SPLIT_LIMIT) return false;
    }
    return false;
  }

  return search(0, 0);
}

function eachTitlesCompatible(
  template: EachTemplate,
  jestTitle: string,
  vitestTitle: string,
): boolean {
  if (jestTitle === vitestTitle) return true;
  const jestValues = template.regex.exec(jestTitle);
  const vitestValues = template.regex.exec(vitestTitle);
  if (jestValues === null || vitestValues === null) return false;
  if (template.json !== undefined) {
    return template.json.every((isJson, index) => {
      const jestValue = jestValues[index + 1] ?? "";
      const vitestValue = vitestValues[index + 1] ?? "";
      const placeholder = template.placeholders[index] ?? "";
      if (!isJson) {
        return (
          jestValue === vitestValue ||
          (placeholder === "%s" &&
            printedCallableValuesCompatible(jestValue, vitestValue))
        );
      }
      if (sameJsonText(jestValue, vitestValue)) return true;
      return (
        vitestValue === "undefined" &&
        (jestValue === placeholder || jestValue === percentPToJson(placeholder))
      );
    });
  }
  const jestCaptures = jestValues.slice(1);
  const vitestCaptures = vitestValues.slice(1);
  return (
    placeholderCapturesCompatible(template, jestCaptures, vitestCaptures) ||
    alternativeVitestCapturesCompatible(
      template,
      jestCaptures,
      vitestCaptures,
      vitestTitle,
    )
  );
}

interface TitleCalibrationPair {
  readonly baseline: OrderedTestRow;
  readonly vitest: OrderedTestRow;
}

function titlePathKey(ancestors: readonly string[], title: string): string {
  return JSON.stringify([ancestors, title]);
}

function pushTitleCalibrationRow(
  groups: Map<string, OrderedTestRow[]>,
  row: OrderedTestRow,
  title: string,
): void {
  const key = titlePathKey(row.ancestors, title);
  const rows = groups.get(key) ?? [];
  rows.push(row);
  groups.set(key, rows);
}

function calibratePercentPTitlePairs(input: {
  readonly baseline: readonly OrderedTestRow[];
  readonly vitest: readonly OrderedTestRow[];
  readonly pairedBaselineKeys: ReadonlySet<TestKey>;
  readonly pairedVitestKeys: ReadonlySet<TestKey>;
}): TitleCalibrationPair[] {
  const baselineExact = new Set(
    input.baseline.map((row) => titlePathKey(row.ancestors, row.title)),
  );
  const vitestExact = new Set(
    input.vitest.map((row) => titlePathKey(row.ancestors, row.title)),
  );
  const baselineGroups = new Map<string, OrderedTestRow[]>();
  const vitestGroups = new Map<string, OrderedTestRow[]>();
  for (const row of input.baseline) {
    if (input.pairedBaselineKeys.has(row.key)) continue;
    if (vitestExact.has(titlePathKey(row.ancestors, row.title))) continue;
    const title = canonicalizePercentPTitle(row.title);
    if (title === row.title) continue;
    pushTitleCalibrationRow(baselineGroups, row, title);
  }
  for (const row of input.vitest) {
    if (input.pairedVitestKeys.has(row.key)) continue;
    if (baselineExact.has(titlePathKey(row.ancestors, row.title))) continue;
    pushTitleCalibrationRow(vitestGroups, row, row.title);
  }

  const pairs: TitleCalibrationPair[] = [];
  for (const [key, baselineRows] of baselineGroups) {
    const vitestRows = vitestGroups.get(key);
    if (vitestRows === undefined || vitestRows.length !== baselineRows.length) {
      continue;
    }
    if (
      !baselineRows.every(
        (row, index) => row.status === vitestRows[index]?.status,
      )
    ) {
      continue;
    }
    for (const [index, baseline] of baselineRows.entries()) {
      const vitest = vitestRows[index];
      if (vitest !== undefined) pairs.push({ baseline, vitest });
    }
  }
  return pairs;
}

interface ClassifiedLevel {
  readonly text: string;
  readonly template: EachTemplate | null;
  readonly ambiguous: boolean;
  readonly matches: readonly EachTemplate[];
}

interface EachRowGroup {
  readonly levelTemplates: readonly (EachTemplate | null)[];
  readonly baseline: OrderedTestRow[];
  readonly vitest: OrderedTestRow[];
}

function hasAmbiguousTruncatedStringValues(group: EachRowGroup): boolean {
  for (
    let levelIndex = 0;
    levelIndex < group.levelTemplates.length;
    levelIndex += 1
  ) {
    const template = group.levelTemplates[levelIndex];
    if (template === null || template === undefined) continue;
    const values = new Map<string, Set<string>>();
    for (let rowIndex = 0; rowIndex < group.baseline.length; rowIndex += 1) {
      const baselineRow = group.baseline[rowIndex];
      const vitestRow = group.vitest[rowIndex];
      if (baselineRow === undefined || vitestRow === undefined) continue;
      const baselineLevel = [...baselineRow.ancestors, baselineRow.title][
        levelIndex
      ];
      const vitestLevel = [...vitestRow.ancestors, vitestRow.title][levelIndex];
      if (baselineLevel === undefined || vitestLevel === undefined) continue;
      const jestCaptures = templateCaptures(template, baselineLevel);
      const vitestCaptures = templateCaptures(template, vitestLevel);
      if (jestCaptures === null || vitestCaptures === null) continue;
      for (let index = 0; index < template.placeholders.length; index += 1) {
        const vitestValue = vitestCaptures[index] ?? "";
        if (!isVitestTruncatedStringValue(vitestValue)) continue;
        const key = `${String(index)}\0${vitestValue}`;
        const jestValues = values.get(key) ?? new Set<string>();
        jestValues.add(jestCaptures[index] ?? "");
        values.set(key, jestValues);
      }
    }
    for (const jestValues of values.values()) {
      if (jestValues.size > 1) return true;
    }
  }
  return false;
}

/**
 * Jest and Vitest render `.each` title placeholders differently, so gate 2's
 * canonical keys disagree on identical tests. When the multiset comparison
 * leaves missing/added rows in a file, re-identify those rows by the source
 * title templates and their report-order positions, then check every rendered
 * placeholder value at every path level, including describe ancestors.
 * Leniency applies only to rows inside groups that pair cleanly; everything
 * else stays reported exactly as the multiset found it. Files whose title
 * templates or static titles changed between HEAD and the working tree get no
 * leniency.
 */
export async function repairEachTitleParity(input: {
  repoRoot: string;
  baseline: ReadonlyMap<TestKey, TestStatus>;
  vitest: ReadonlyMap<TestKey, TestStatus>;
  exec: Exec;
  env: RunEnv;
  problems: readonly ParityProblem[];
}): Promise<{
  readonly problems: ParityProblem[];
  readonly repairedRows: number;
  readonly runtimeIntegerRows: number;
  readonly pairedKeys: ReadonlyMap<TestKey, TestKey>;
  readonly notices: readonly string[];
}> {
  const candidateFiles = new Set<string>();
  for (const problem of input.problems) {
    if (
      (problem.kind === "missing" || problem.kind === "added") &&
      problem.file !== null
    ) {
      candidateFiles.add(problem.file);
    }
  }
  if (candidateFiles.size === 0) {
    return {
      problems: [...input.problems],
      repairedRows: 0,
      runtimeIntegerRows: 0,
      pairedKeys: new Map(),
      notices: [],
    };
  }
  const missingKeys = new Set(
    input.problems
      .filter(
        (problem) => problem.kind === "missing" && problem.baseKey !== null,
      )
      .map((problem) => problem.baseKey as string),
  );
  const repairedBaseKeys = new Set<string>();
  const pairedKeys = new Map<TestKey, TestKey>();
  const notices: string[] = [];
  let repairedRows = 0;
  let runtimeIntegerRows = 0;
  for (const file of [...candidateFiles].sort()) {
    const beforeSource = await gitShow(
      input.repoRoot,
      file,
      input.exec,
      input.env,
    );
    if (beforeSource === null) continue;
    let afterSource: string;
    try {
      afterSource = await readFile(`${input.repoRoot}/${file}`, "utf8");
    } catch {
      continue;
    }
    const beforeTitles = eachTitleScan(file, beforeSource);
    const afterTitles = eachTitleScan(file, afterSource);
    const pairs = alignTitles(beforeTitles, afterTitles);
    if (pairs === null) continue;
    const rewrittenTitles = new Set(
      pairs
        .filter((pair) => pair.before !== pair.after)
        .map((pair) => pair.before),
    );

    const runtimeIntegerPairing = pairRuntimeIntegerEachRows({
      file,
      source: beforeSource,
      left: input.baseline,
      right: input.vitest,
    });
    const runtimeIntegerBaselineKeys = new Set<TestKey>();
    const runtimeIntegerVitestKeys = new Set<TestKey>();
    for (const [vitestKey, baselineKey] of runtimeIntegerPairing.pairs) {
      pairedKeys.set(vitestKey, baselineKey);
      runtimeIntegerBaselineKeys.add(baselineKey);
      runtimeIntegerVitestKeys.add(vitestKey);
      const baselineParsed = parseKey(baselineKey);
      const vitestParsed = parseKey(vitestKey);
      if (baselineParsed !== null) {
        repairedBaseKeys.add(baselineParsed.baseKey);
        if (missingKeys.has(baselineParsed.baseKey)) repairedRows += 1;
      }
      if (vitestParsed !== null) repairedBaseKeys.add(vitestParsed.baseKey);
    }
    runtimeIntegerRows += runtimeIntegerPairing.rows;

    const compileTemplates = (
      titles: readonly string[],
    ): Map<string, EachTemplate> => {
      const templates = new Map<string, EachTemplate>();
      for (const title of titles) {
        if (templates.has(title)) continue;
        if (rewrittenTitles.has(title)) {
          const compiled = compileFormatTemplate(title);
          if (compiled !== null) templates.set(title, compiled);
        } else if (qualifiesEachTemplate(title)) {
          templates.set(title, compileEachTemplate(title));
        } else {
          const compiled = compileFormatTemplate(title);
          if (compiled !== null) templates.set(title, compiled);
        }
      }
      return templates;
    };
    const testTemplates = compileTemplates(
      beforeTitles
        .filter((entry) => entry.kind === "test-template")
        .map((entry) => entry.text),
    );
    const describeTemplates = compileTemplates(
      beforeTitles
        .filter((entry) => entry.kind === "describe-template")
        .map((entry) => entry.text),
    );
    const testStatics = new Set(
      beforeTitles
        .filter((entry) => entry.kind === "test-static")
        .map((entry) => entry.text),
    );
    const describeStatics = new Set(
      beforeTitles
        .filter((entry) => entry.kind === "describe-static")
        .map((entry) => entry.text),
    );
    const testSourceIndexes = new Map<string, number[]>();
    beforeTitles.forEach((entry, index) => {
      if (entry.kind !== "test-static" && entry.kind !== "test-template") {
        return;
      }
      const indexes = testSourceIndexes.get(entry.text) ?? [];
      indexes.push(index);
      testSourceIndexes.set(entry.text, indexes);
    });
    const testSourceIndexAtOrAfter = (
      text: string,
      lowerBound: number,
    ): number | undefined =>
      testSourceIndexes.get(text)?.find((index) => index >= lowerBound);

    const classifyLevel = (
      text: string,
      templates: ReadonlyMap<string, EachTemplate>,
      statics: ReadonlySet<string>,
    ): ClassifiedLevel => {
      if (statics.has(text)) {
        return { text, template: null, ambiguous: false, matches: [] };
      }
      const matched = [...templates.values()].filter((candidate) =>
        candidate.regex.test(text),
      );
      return {
        text,
        template: matched.length === 1 ? (matched[0] ?? null) : null,
        ambiguous: matched.length > 1,
        matches: matched,
      };
    };
    const levelKey = (
      level: ClassifiedLevel,
    ): readonly ["literal" | "template", string] =>
      level.template === null
        ? ["literal", level.text]
        : ["template", level.template.text];

    const groups = new Map<string, EachRowGroup>();
    const assignRows = (
      rows: readonly OrderedTestRow[],
      side: "baseline" | "vitest",
    ): void => {
      let lowerBound = 0;
      for (const row of rows) {
        const classified = classifyLevel(row.title, testTemplates, testStatics);
        let testLevel = classified;
        let sourceIndex: number | undefined;
        if (classified.ambiguous) {
          const candidates = classified.matches.flatMap((template) => {
            const index = testSourceIndexAtOrAfter(template.text, lowerBound);
            return index === undefined ? [] : [{ template, index }];
          });
          const smallest = Math.min(
            ...candidates.map((candidate) => candidate.index),
          );
          const nearest = candidates.filter(
            (candidate) => candidate.index === smallest,
          );
          if (nearest.length !== 1) continue;
          const chosen = nearest[0];
          if (chosen === undefined) continue;
          testLevel = {
            ...classified,
            template: chosen.template,
            ambiguous: false,
          };
          sourceIndex = chosen.index;
        } else {
          sourceIndex = testSourceIndexAtOrAfter(
            classified.template === null
              ? classified.text
              : classified.template.text,
            lowerBound,
          );
        }
        if (sourceIndex !== undefined) lowerBound = sourceIndex;
        const levels = [
          ...row.ancestors.map((title) =>
            classifyLevel(title, describeTemplates, describeStatics),
          ),
          testLevel,
        ];
        const key = JSON.stringify(levels.map(levelKey));
        const group = groups.get(key) ?? {
          levelTemplates: levels.map((level) => level.template),
          baseline: [],
          vitest: [],
        };
        group[side].push(row);
        groups.set(key, group);
      }
    };
    const baselineRows = fileRowsInReportOrder(input.baseline, file).filter(
      (row) => !runtimeIntegerBaselineKeys.has(row.key),
    );
    const vitestRows = fileRowsInReportOrder(input.vitest, file).filter(
      (row) => !runtimeIntegerVitestKeys.has(row.key),
    );
    assignRows(baselineRows, "baseline");
    assignRows(vitestRows, "vitest");

    for (const group of groups.values()) {
      if (group.baseline.length !== group.vitest.length) continue;
      if (hasAmbiguousTruncatedStringValues(group)) continue;
      let paired = true;
      for (let index = 0; index < group.baseline.length; index += 1) {
        const baselineRow = group.baseline[index];
        const vitestRow = group.vitest[index];
        if (baselineRow === undefined || vitestRow === undefined) break;
        if (baselineRow.status !== vitestRow.status) {
          paired = false;
          break;
        }
        const baselineLevels = [...baselineRow.ancestors, baselineRow.title];
        const vitestLevels = [...vitestRow.ancestors, vitestRow.title];
        for (
          let levelIndex = 0;
          levelIndex < baselineLevels.length;
          levelIndex += 1
        ) {
          const baselineLevel = baselineLevels[levelIndex] ?? "";
          const vitestLevel = vitestLevels[levelIndex] ?? "";
          if (baselineLevel === vitestLevel) continue;
          const template = group.levelTemplates[levelIndex];
          if (
            template === null ||
            template === undefined ||
            !eachTitlesCompatible(template, baselineLevel, vitestLevel)
          ) {
            paired = false;
            break;
          }
        }
        if (!paired) break;
      }
      if (!paired) continue;
      for (const row of group.baseline) {
        repairedBaseKeys.add(row.baseKey);
        if (missingKeys.has(row.baseKey)) repairedRows += 1;
      }
      for (let index = 0; index < group.vitest.length; index += 1) {
        const row = group.vitest[index];
        const baselineRow = group.baseline[index];
        if (row === undefined || baselineRow === undefined) continue;
        repairedBaseKeys.add(row.baseKey);
        pairedKeys.set(row.key, baselineRow.key);
      }
    }

    if (
      beforeTitles.some(
        (entry) =>
          entry.kind.endsWith("-template") && hasPercentPToken(entry.text),
      )
    ) {
      const pairedBaselineKeys = new Set(pairedKeys.values());
      const pairedVitestKeys = new Set(pairedKeys.keys());
      for (const pair of calibratePercentPTitlePairs({
        baseline: baselineRows,
        vitest: vitestRows,
        pairedBaselineKeys,
        pairedVitestKeys,
      })) {
        pairedKeys.set(pair.vitest.key, pair.baseline.key);
        repairedBaseKeys.add(pair.baseline.baseKey);
        repairedBaseKeys.add(pair.vitest.baseKey);
        if (missingKeys.has(pair.baseline.baseKey)) repairedRows += 1;
        notices.push(
          `title calibration: ${pair.baseline.title} ~ ${pair.vitest.title}`,
        );
      }
    }
  }
  return {
    problems: input.problems.filter(
      (problem) =>
        problem.baseKey === null ||
        !repairedBaseKeys.has(problem.baseKey) ||
        (problem.kind !== "missing" && problem.kind !== "added"),
    ),
    repairedRows,
    runtimeIntegerRows,
    pairedKeys,
    notices,
  };
}

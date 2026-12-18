// Read a Node version range (npm semver syntax, the common forms) without a
// dependency. true: the version is in the range; false: it is not; null: any
// part of the range can't be read.

export interface PartialVersion {
  readonly major: number | null;
  readonly minor: number | null;
  readonly patch: number | null;
}

interface FullVersion {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
}

function parseFullVersion(text: string): FullVersion | null {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (match === null) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

function compareVersions(a: FullVersion, b: FullVersion): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}

// "22", "22.x", "22.1", "22.1.x", "22.1.0", "x", with an optional leading v;
// a pre-release tail is ignored. null when the shape can't be read.
function parsePartial(text: string): PartialVersion | null {
  let body = text;
  if (/^[vV]/.test(body)) body = body.slice(1);
  body = body.replace(/-[^\s]*$/, "");
  if (body === "" || body === "*" || /^[xX]$/.test(body)) {
    return { major: null, minor: null, patch: null };
  }
  const parts = body.split(".");
  if (parts.length > 3) return null;
  const numbers: Array<number | null> = [];
  for (const part of parts) {
    if (part === "*" || /^[xX]$/.test(part)) {
      numbers.push(null);
    } else if (/^\d+$/.test(part)) {
      numbers.push(Number(part));
    } else {
      return null;
    }
  }
  // a wildcard may not be followed by a concrete part
  for (let index = 0; index < numbers.length; index += 1) {
    if (
      numbers[index] === null &&
      numbers.slice(index + 1).some((n) => n !== null)
    ) {
      return null;
    }
  }
  while (numbers.length < 3) numbers.push(null);
  const [major, minor, patch] = numbers;
  return { major: major ?? null, minor: minor ?? null, patch: patch ?? null };
}

type Operator = "" | "=" | "^" | "~" | ">" | ">=" | "<" | "<=";

// the [inclusive, exclusive) span a comparison describes; exclusive null
// means unbounded above
interface Span {
  readonly lower: FullVersion | null;
  readonly upper: FullVersion | null;
  readonly includeUpper: boolean;
}

function floorOf(partial: PartialVersion): FullVersion {
  return {
    major: partial.major ?? 0,
    minor: partial.minor ?? 0,
    patch: partial.patch ?? 0,
  };
}

function ceilingOf(partial: PartialVersion): FullVersion {
  if (partial.patch !== null) {
    return floorOf(partial);
  }
  if (partial.minor !== null) {
    return { major: partial.major ?? 0, minor: partial.minor + 1, patch: 0 };
  }
  return { major: (partial.major ?? 0) + 1, minor: 0, patch: 0 };
}

function caretUpper(partial: PartialVersion): FullVersion {
  return { major: (partial.major ?? 0) + 1, minor: 0, patch: 0 };
}

function tildeUpper(partial: PartialVersion): FullVersion {
  if (partial.minor !== null) {
    return { major: partial.major ?? 0, minor: partial.minor + 1, patch: 0 };
  }
  return { major: (partial.major ?? 0) + 1, minor: 0, patch: 0 };
}

function spanFor(operator: Operator, partial: PartialVersion): Span | null {
  const floor = floorOf(partial);
  const ceiling = ceilingOf(partial);
  switch (operator) {
    case "":
    case "=": {
      if (partial.major === null)
        return { lower: null, upper: null, includeUpper: false };
      if (partial.patch === null) {
        return { lower: floor, upper: ceiling, includeUpper: false };
      }
      // exact: lower inclusive, upper is the same point but excluded by a patch step
      return {
        lower: floor,
        upper: {
          major: floor.major,
          minor: floor.minor,
          patch: floor.patch + 1,
        },
        includeUpper: false,
      };
    }
    case "^": {
      if (partial.major === null)
        return { lower: null, upper: null, includeUpper: false };
      return { lower: floor, upper: caretUpper(partial), includeUpper: false };
    }
    case "~": {
      if (partial.major === null)
        return { lower: null, upper: null, includeUpper: false };
      return { lower: floor, upper: tildeUpper(partial), includeUpper: false };
    }
    case ">=": {
      return { lower: floor, upper: null, includeUpper: false };
    }
    case ">": {
      // strictly above: for a partial, above the whole partial range
      if (partial.patch === null) {
        return { lower: ceiling, upper: null, includeUpper: false };
      }
      return {
        lower: {
          major: floor.major,
          minor: floor.minor,
          patch: floor.patch + 1,
        },
        upper: null,
        includeUpper: false,
      };
    }
    case "<": {
      return { lower: null, upper: floor, includeUpper: false };
    }
    case "<=": {
      // a partial upper end covers all of it: <=22 includes every 22.x.y
      if (partial.patch === null) {
        return { lower: null, upper: ceiling, includeUpper: false };
      }
      return {
        lower: null,
        upper: {
          major: floor.major,
          minor: floor.minor,
          patch: floor.patch + 1,
        },
        includeUpper: false,
      };
    }
    default:
      return null;
  }
}

function inSpan(version: FullVersion, span: Span): boolean {
  if (span.lower !== null && compareVersions(version, span.lower) < 0)
    return false;
  if (span.upper !== null) {
    const cmp = compareVersions(version, span.upper);
    if (span.includeUpper ? cmp > 0 : cmp >= 0) return false;
  }
  return true;
}

const OPERATOR_PATTERN = /^(>=|<=|>|<|\^|~|=)?\s*(.+)$/;

interface Comparator {
  readonly operator: Operator;
  readonly partial: PartialVersion;
}

// one whitespace-separated comparator, with the sign possibly separated by a space
function parseComparator(text: string): Comparator | null {
  const match = OPERATOR_PATTERN.exec(text.trim());
  if (match === null) return null;
  const body = match[2];
  if (body === undefined) return null;
  const operator = (match[1] ?? "") as Operator;
  const partial = parsePartial(body);
  if (partial === null) return null;
  return { operator, partial };
}

const LONE_SIGN = /^(>=|<=|>|<|\^|~|=)$/;

// the tokens of one alternative, joining a lone sign with what follows it
function tokenize(alternative: string): string[] | null {
  const raw = alternative
    .trim()
    .split(/\s+/)
    .filter((piece) => piece !== "");
  const tokens: string[] = [];
  for (const piece of raw) {
    const last = tokens.length > 0 ? tokens[tokens.length - 1] : undefined;
    if (last !== undefined && LONE_SIGN.test(last) && !LONE_SIGN.test(piece)) {
      tokens[tokens.length - 1] = last + piece;
    } else {
      tokens.push(piece);
    }
  }
  const finalToken = tokens.length > 0 ? tokens[tokens.length - 1] : undefined;
  if (finalToken !== undefined && LONE_SIGN.test(finalToken)) {
    return null;
  }
  return tokens;
}

function evaluateAlternative(
  alternative: string,
  version: FullVersion,
): boolean | null {
  const trimmed = alternative.trim();
  if (trimmed === "") return true;
  // hyphen range: `a - b`, both ends included, a partial upper end covers all of it
  const hyphenParts = trimmed.split(/\s+-\s+/);
  if (
    hyphenParts.length === 2 &&
    hyphenParts.every((piece) => piece.trim() !== "")
  ) {
    const [lowerText, upperText] = hyphenParts as [string, string];
    const lower = parsePartial(lowerText.trim());
    const upper = parsePartial(upperText.trim());
    if (lower === null || upper === null) return null;
    if (lower.major === null || upper.major === null) return null;
    const lowerFloor = floorOf(lower);
    if (compareVersions(version, lowerFloor) < 0) return false;
    if (upper.patch !== null) {
      const upperFloor = floorOf(upper);
      return compareVersions(version, upperFloor) <= 0;
    }
    const upperCeiling = ceilingOf(upper);
    return compareVersions(version, upperCeiling) < 0;
  }
  if (hyphenParts.length > 2) return null;
  const tokens = tokenize(trimmed);
  if (tokens === null) return null;
  // every token must be readable before any is evaluated: an unreadable part
  // makes the answer null even when another part already decided it
  const spans: Span[] = [];
  for (const token of tokens) {
    const comparator = parseComparator(token);
    if (comparator === null) return null;
    const span = spanFor(comparator.operator, comparator.partial);
    if (span === null) return null;
    spans.push(span);
  }
  return spans.every((span) => inSpan(version, span));
}

/** true: the version is in the range; false: it isn't; null: the range can't be read. */
export function nodeRangeAccepts(
  range: string,
  version: string,
): boolean | null {
  const full = parseFullVersion(version);
  if (full === null) return null;
  if (range.trim() === "") return true;
  const alternatives = range.split("||");
  const outcomes: boolean[] = [];
  for (const alternative of alternatives) {
    const outcome = evaluateAlternative(alternative, full);
    if (outcome === null) return null;
    outcomes.push(outcome);
  }
  return outcomes.some((held) => held);
}

/**
 * The lowest version a Node range admits, keeping which parts were written:
 * "22" gives { major: 22, minor: null }, ">=22.0.0 <22.12" gives 22.0.0. null
 * when the range can't be read; a major of null means no lower bound.
 */
export function nodeRangeFloor(range: string): PartialVersion | null {
  let lowest: PartialVersion | null = null;
  for (const alternative of range.split("||")) {
    const trimmed = alternative.trim();
    let floor: PartialVersion = { major: null, minor: null, patch: null };
    let upperOnly = false;
    const hyphenParts = trimmed.split(/\s+-\s+/);
    const tokens =
      hyphenParts.length === 2 ? [hyphenParts[0] ?? ""] : tokenize(trimmed);
    if (tokens === null) return null;
    for (const token of tokens) {
      const comparator = parseComparator(token);
      if (comparator === null) return null;
      const { operator, partial } = comparator;
      if (operator === "<" || operator === "<=") {
        upperOnly = true;
        continue;
      }
      if (partial.major === null) continue;
      const lower: PartialVersion =
        operator === ">"
          ? (spanFor(">", partial)?.lower ?? floorOf(partial))
          : partial;
      if (
        floor.major === null ||
        compareVersions(floorOf(lower), floorOf(floor)) > 0
      ) {
        floor = lower;
      }
    }
    if (floor.major === null && upperOnly) {
      floor = { major: 0, minor: 0, patch: 0 };
    }
    if (lowest === null) {
      lowest = floor;
    } else if (floor.major === null || lowest.major === null) {
      lowest = floor.major === null ? floor : lowest;
    } else {
      const cmp = compareVersions(floorOf(floor), floorOf(lowest));
      if (cmp < 0 || (cmp === 0 && floor.minor !== null)) lowest = floor;
    }
  }
  return lowest;
}

// Provenance: copied and trimmed from omakase-box packages/box-bounty/scan.ts
// at commit 436531855487ea1c380e0db46fc46b3feb3d2ab3. omakase-box is
// Copyright 2026 shouteck and licensed under the Apache License, Version 2.0.
// Git patch scanning and binary-file classification are intentionally omitted.

export interface SecretRule {
  readonly name: string;
  readonly pattern: RegExp;
}

// The stated list. Each name is what a hit reports.
export const SECRET_RULES: readonly SecretRule[] = [
  {
    name: "private-key-block",
    pattern: /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY(?: BLOCK)?-----/,
  },
  {
    name: "github-token",
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,})\b/,
  },
  { name: "gitlab-token", pattern: /\bglpat-[A-Za-z0-9_-]{15,}\b/ },
  { name: "aws-access-key-id", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: "slack-token", pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { name: "openai-key", pattern: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
  { name: "stripe-key", pattern: /\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}\b/ },
  { name: "google-api-key", pattern: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  {
    name: "jwt",
    pattern:
      /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  },
  {
    name: "passworded-connection-string",
    pattern:
      /\b(?:mongodb(?:\+srv)?|postgres(?:ql)?|mysql|mariadb|redis|amqps?|mssql|cockroachdb):\/\/[^\s:'/@]+:[^\s'"@]+@/,
  },
  // A long random-looking string assigned to a key/secret/token/password-
  // like name: `name = "value"`, `name: "value"` or the bare `name=value`
  // env-file spelling. Long enough and mixed enough that ordinary code
  // mentioning such names does not match.
  {
    name: "assigned-secret",
    pattern:
      /\b(?:[a-z0-9_.[\]-]*?(?:secret|token|passw(?:or)?d|api[-_]?key|access[-_]?key|private[-_]?key|client[-_]?secret|auth[-_]?token)[a-z0-9_.[\]-]*)\s*[:=]\s*(?:['"]([A-Za-z0-9+/=_.~-]{20,})['"]|([A-Za-z0-9+/=~-]{20,})(?![A-Za-z0-9+/=_.~(]))/i,
  },
];

// "Long random": at least two character classes among lower, upper, digit —
// "application/octet-stream" or a sentence is not a secret.
const randomEnough = (value: string): boolean =>
  [/[a-z]/, /[A-Z]/, /[0-9]/].filter((re) => re.test(value)).length >= 2;

export interface ScanHit {
  readonly path: string;
  readonly line: number;
  readonly rule: string;
}

function scanLine(
  path: string,
  lineNo: number,
  text: string,
  hits: ScanHit[],
): void {
  for (const rule of SECRET_RULES) {
    const found = rule.pattern.exec(text);
    if (found === null) continue;
    if (
      rule.name === "assigned-secret" &&
      !randomEnough(found[1] ?? found[2] ?? "")
    ) {
      continue;
    }
    hits.push({ path, line: lineNo, rule: rule.name });
    return;
  }
}

export function scanText(path: string, text: string): ScanHit[] {
  const hits: ScanHit[] = [];
  text.split("\n").forEach((line, index) => {
    scanLine(path, index + 1, line, hits);
  });
  return hits;
}

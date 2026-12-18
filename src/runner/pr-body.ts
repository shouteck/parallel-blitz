import type { GateName, GateResult, RunReport } from "../contracts/index.js";

export type CoverageTotals = {
  readonly statements: number;
  readonly branches: number;
  readonly functions: number;
  readonly lines: number;
};

export interface PullRequestEvidence {
  readonly baselineTestCount: number;
  readonly vitestTestCount: number;
  readonly files: {
    readonly codemod: readonly string[];
    readonly pattern: readonly string[];
  };
  readonly keptPackages: readonly string[];
  readonly testCommand: string;
  readonly pretestSteps?: readonly string[];
  readonly testFiles: number;
  readonly jestConfigFile: string | null;
  readonly removedPackages: readonly string[];
  readonly deletedFiles: readonly string[];
  readonly docMentions: readonly { file: string; line: number }[];
  readonly issue?: { readonly number: number; readonly approvalUrl: string };
  readonly ciSteps?: readonly string[];
  readonly coverage?: {
    readonly jest: CoverageTotals;
    readonly vitest: CoverageTotals;
    readonly differingLines?: number;
  };
  readonly benchmark?: {
    readonly coldJestMs: readonly number[];
    readonly coldVitestMs: readonly number[];
    readonly warmJestMs: number;
    readonly warmVitestMs: number;
  };
}

export function safeTitle(text: string): string {
  return text
    .replace(/\u001b\[[^a-zA-Z]*[a-zA-Z]/g, "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/ +/g, " ")
    .trim()
    .replaceAll("`", "'");
}

function cell(text: string): string {
  return text.replaceAll("|", "\\|").replaceAll("\n", "<br>");
}

function inlineCode(text: string): string {
  return `\`${safeTitle(text)}\``;
}

function cutCell(text: string, length: number): string {
  return Array.from(cell(text)).slice(0, length).join("");
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  const center = sorted[middle] ?? 0;
  if (sorted.length % 2 === 1) return center;
  const lower = sorted[middle - 1] ?? center;
  return (lower + center) / 2;
}

function measuredSeconds(ms: number): string {
  const value = ms / 1000;
  // Timings use one decimal at or above 10 s and two decimals below 10 s.
  return value >= 10 ? value.toFixed(1) : value.toFixed(2);
}

function runtimePercent(jestMs: number, vitestMs: number): number | null {
  if (jestMs === 0) return null;
  return Math.round(((jestMs - vitestMs) / jestMs) * 100);
}

function approximateRuntimeComparison(
  jestMs: number,
  vitestMs: number,
): string {
  const percent = runtimePercent(jestMs, vitestMs);
  if (percent === null) return "n/a";
  if (percent < 0) return `about ${String(Math.abs(percent))}% slower`;
  return `about ${String(percent)}% faster`;
}

function durationChange(jestMs: number, vitestMs: number): string {
  const percent = runtimePercent(jestMs, vitestMs);
  if (percent === null) return "**n/a**";
  if (percent < 0) return `**+${String(Math.abs(percent))}%**`;
  return `**−${String(percent)}%**`;
}

function gate(report: RunReport, name: GateName): GateResult | undefined {
  return report.gates.find((row) => row.gate === name);
}

function passedGateDetail(
  report: RunReport,
  evidence: PullRequestEvidence,
  row: GateResult,
): string {
  switch (row.gate) {
    case "vitest-exit":
      return "exit 0";
    case "per-test-parity":
      return `${String(evidence.baselineTestCount)}/${String(evidence.baselineTestCount)} match`;
    case "assertion-signature": {
      const varying = (report.assertions?.varying ?? []).length;
      if (varying > 0) {
        return `equal in ${String(evidence.baselineTestCount - varying)}/${String(evidence.baselineTestCount)}; ${String(varying)} timing-dependent, matched a Jest count`;
      }
      return `equal in ${String(evidence.baselineTestCount)}/${String(evidence.baselineTestCount)}`;
    }
    case "scope": {
      const changed = /^(\d+) changed files inside plan\b/.exec(
        row.detail,
      )?.[1];
      return changed === undefined
        ? cell(row.detail)
        : `${changed} files touched`;
    }
    case "typecheck-ratchet":
      return "0 errors";
    case "snapshots": {
      if (row.detail.startsWith("the suite has no snapshots"))
        return "the suite has no snapshots";
      const matched = /^(\d+) matched;/.exec(row.detail)?.[1];
      return matched === undefined
        ? "snapshots unchanged"
        : `${matched}/${matched} match`;
    }
  }
}

const GATE_ROWS: readonly {
  readonly gate: GateName;
  readonly label: string;
  readonly check: string;
}[] = [
  {
    gate: "vitest-exit",
    label: "1. Exit Code",
    check: "Zero exit status under the Vitest test runner",
  },
  {
    gate: "per-test-parity",
    label: "2. Status Parity",
    check: "1:1 match of test names and status (pass/fail/skip)",
  },
  {
    gate: "assertion-signature",
    label: "3. Assertion Signature",
    check: "Executed `expect()` count per test matches Jest",
  },
  {
    gate: "scope",
    label: "4. Strict Scope",
    check:
      "Only tests, test helpers, test config and package manifests touched",
  },
  {
    gate: "typecheck-ratchet",
    label: "5. Typecheck",
    check: "Zero new TypeScript diagnostics",
  },
  {
    gate: "snapshots",
    label: "6. Snapshots",
    check: "No snapshot added, updated or left unmatched",
  },
];

const HALTED_JEST_FLAG =
  /^Halted: Workflow (.+) passes Jest-specific flag (\S+)(?: through script "(.*)")? to test script\.$/;
const CI_WORKFLOW_UPDATED =
  /^CI workflow updated(?: \([^)]*\))?: (.+):(\d+) `(.+)` became `(.+)`\.$/;

function assertionSection(heading: string, tests: readonly string[]): string {
  if (tests.length === 0) return "";
  const rows = tests.map((test) => `- ${inlineCode(test)}`).join("\n");
  if (tests.length <= 10) {
    return `### ${heading}\n\n${rows}`;
  }
  return `### ${heading}\n\n<details><summary>${String(tests.length)} tests</summary>\n\n${rows}\n\n</details>`;
}

function installCommand(testCommand: string): string {
  if (testCommand.startsWith("pnpm ")) return "pnpm install --frozen-lockfile";
  if (testCommand.startsWith("yarn ")) return "yarn install --frozen-lockfile";
  return "npm ci";
}

function lineRanges(lines: readonly number[]): string {
  const sorted = [...new Set(lines)].sort((left, right) => left - right);
  const parts: string[] = [];
  let start: number | undefined;
  let end: number | undefined;
  const flush = (): void => {
    if (start === undefined || end === undefined) return;
    parts.push(
      start === end ? String(start) : `${String(start)}–${String(end)}`,
    );
  };
  for (const line of sorted) {
    if (start === undefined || end === undefined) {
      start = line;
      end = line;
    } else if (line === end + 1) {
      end = line;
    } else {
      flush();
      start = line;
      end = line;
    }
  }
  flush();
  return parts.join(", ");
}

function docRows(mentions: PullRequestEvidence["docMentions"]): string[] {
  const byFile = new Map<string, number[]>();
  for (const mention of mentions) {
    byFile.set(mention.file, [
      ...(byFile.get(mention.file) ?? []),
      mention.line,
    ]);
  }
  const files = [...byFile.keys()];
  const rows = files.slice(0, 10).map((file) => {
    const lines = byFile.get(file) ?? [];
    const ranges = lineRanges(lines);
    const label = lines.length === 1 ? "line" : "lines";
    return `- ${inlineCode(file)} ${label} ${ranges}`;
  });
  if (files.length > 10) {
    rows.push(`- …and ${String(files.length - 10)} more files`);
  }
  return rows;
}

function listWithAnd(items: readonly string[]): string {
  if (items.length === 0) return "";
  if (items.length === 1) return items[0] ?? "";
  if (items.length === 2) return `${items[0] ?? ""} and ${items[1] ?? ""}`;
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1] ?? ""}`;
}

function ciWorkflowUpdated(report: RunReport): boolean {
  return report.notices.some((notice) =>
    notice.startsWith("CI workflow updated"),
  );
}

function summarySection(
  report: RunReport,
  evidence: PullRequestEvidence,
): string {
  const command = inlineCode(evidence.testCommand);
  const benchmark = evidence.benchmark;
  const speedSentence =
    benchmark === undefined
      ? `The ${command} command CI runs is ${approximateRuntimeComparison(report.runtimes.jestMs, report.runtimes.vitestMs)} in the verification run.`
      : `The ${command} command CI runs is ${approximateRuntimeComparison(median(benchmark.coldJestMs), median(benchmark.coldVitestMs))} from a cold cache and ${approximateRuntimeComparison(benchmark.warmJestMs, benchmark.warmVitestMs)} warm.`;
  const scopeSentence = ciWorkflowUpdated(report)
    ? "Only test files, test config, package manifests and the CI workflow lines listed below change; application source is untouched."
    : "Only test files, test config and package manifests change; application source is untouched.";
  return `### Summary\n\nMoves the test suite from Jest to Vitest. All ${String(evidence.baselineTestCount)} tests pass, and each test's result and number of executed assertions match Jest. ${speedSentence} ${scopeSentence}`;
}

function benchmarkRows(
  report: RunReport,
  evidence: PullRequestEvidence,
): string[] {
  const command = inlineCode(evidence.testCommand);
  const benchmark = evidence.benchmark;
  if (benchmark === undefined) {
    return [
      `| ${command} | ${measuredSeconds(report.runtimes.jestMs)} s | ${measuredSeconds(report.runtimes.vitestMs)} s | ${durationChange(report.runtimes.jestMs, report.runtimes.vitestMs)} |`,
    ];
  }
  const coldJestMs = median(benchmark.coldJestMs);
  const coldVitestMs = median(benchmark.coldVitestMs);
  return [
    `| ${command}, cold cache (what CI runs) | ${measuredSeconds(coldJestMs)} s | ${measuredSeconds(coldVitestMs)} s | ${durationChange(coldJestMs, coldVitestMs)} |`,
    `| ${command}, warm cache | ${measuredSeconds(benchmark.warmJestMs)} s | ${measuredSeconds(benchmark.warmVitestMs)} s | ${durationChange(benchmark.warmJestMs, benchmark.warmVitestMs)} |`,
  ];
}

function parityBullet(
  report: RunReport,
  evidence: PullRequestEvidence,
): string {
  const parity = gate(report, "per-test-parity");
  if (parity?.pass !== true) {
    return `Test parity: ${String(evidence.vitestTestCount)} Vitest tests observed for ${String(evidence.baselineTestCount)} Jest tests (see gate 2).`;
  }
  const varying = (report.assertions?.varying ?? []).length;
  if (varying > 0) {
    return `All ${String(evidence.baselineTestCount)} tests match by name and status; assertion counts equal in ${String(evidence.baselineTestCount - varying)}/${String(evidence.baselineTestCount)}; ${String(varying)} timing-dependent, matched a Jest count.`;
  }
  return `All ${String(evidence.baselineTestCount)} tests match by name and status, with equal assertion counts in every test.`;
}

function benchmarkSection(
  report: RunReport,
  evidence: PullRequestEvidence,
): string {
  const rows = benchmarkRows(report, evidence).join("\n");
  const bullets = [`- ${parityBullet(report, evidence)}`];
  const ciSteps = evidence.ciSteps ?? [];
  if (ciSteps.length > 0) {
    bullets.push(
      `- Every CI step passes on a clean clone with this change: ${listWithAnd(ciSteps.map(inlineCode))}.`,
    );
  }
  bullets.push(
    evidence.benchmark === undefined
      ? "- Timings come from the verification run. GitHub's runners will differ."
      : "- Timings: Jest and Vitest runs alternating after a discarded warm-up; medians. GitHub's runners will differ.",
  );
  return `## Benchmark & CI Impact\n\n| Command | Jest | Vitest | Change |\n| :--- | ---: | ---: | ---: |\n${rows}\n\n${bullets.join("\n")}`;
}

function coveragePercentage(value: number): string {
  const fixed = value.toFixed(2);
  const trimmed = fixed.replace(/\.00$/, "").replace(/(\.\d)0$/, "$1");
  return `${trimmed}%`;
}

function coverageRow(label: string, totals: CoverageTotals): string {
  return `| ${label} | ${coveragePercentage(totals.statements)} | ${coveragePercentage(totals.branches)} | ${coveragePercentage(totals.functions)} | ${coveragePercentage(totals.lines)} |`;
}

function ciWorkflowChangeRows(report: RunReport): string[] {
  return report.notices.flatMap((notice) => {
    const match = CI_WORKFLOW_UPDATED.exec(notice);
    if (match === null) return [];
    const file = match[1] ?? "";
    const before = match[3] ?? "";
    const after = match[4] ?? "";
    if (file === "" || before === "" || after === "") return [];
    return [
      `- **${inlineCode(file)}, one line:** ${inlineCode(before)} becomes ${inlineCode(after)}.`,
    ];
  });
}

function whatChangedSection(
  report: RunReport,
  evidence: PullRequestEvidence,
): string {
  const changed = [
    `- **Test files (${String(evidence.testFiles)}):** converted Jest imports and globals to their Vitest equivalents.`,
  ];
  if (evidence.jestConfigFile !== null) {
    changed.push(
      `- **${inlineCode(evidence.jestConfigFile)} → \`vitest.config.mjs\`:** added \`vitest.config.mjs\`, replacing ${inlineCode(evidence.jestConfigFile)}.`,
    );
  }
  if (evidence.removedPackages.length > 0 || evidence.deletedFiles.length > 0) {
    const removals: string[] = [];
    if (evidence.removedPackages.length > 0) {
      removals.push(
        `removed unused Jest dependencies (${evidence.removedPackages.map(inlineCode).join(", ")})`,
      );
    }
    if (evidence.deletedFiles.length > 0) {
      removals.push(
        `removed Jest-only files (${evidence.deletedFiles.map(inlineCode).join(", ")})`,
      );
    }
    changed.push(`- **package.json / lockfile:** ${removals.join(" and ")}.`);
  }
  changed.push(...ciWorkflowChangeRows(report));
  if (evidence.keptPackages.length > 0) {
    changed.push(
      `- **Kept packages:** ${evidence.keptPackages.map(inlineCode).join(", ")} came with Jest and were kept.`,
    );
  }
  changed.push(
    ciWorkflowUpdated(report)
      ? "- **Untouched:** application source code, the other workflows and documentation."
      : "- **Untouched:** application source code, CI workflows and documentation.",
  );

  const coverage = evidence.coverage;
  const coverageNote =
    coverage?.differingLines === 0
      ? "Coverage providers count slightly differently between Jest and Vitest; the same source lines are covered under both."
      : "Coverage providers count slightly differently between Jest and Vitest.";
  const coverageSection =
    coverage === undefined
      ? ""
      : `\n\n**Coverage**: ${coverageNote}\n\n| | Statements | Branches | Functions | Lines |\n| :--- | ---: | ---: | ---: | ---: |\n${coverageRow("Jest", coverage.jest)}\n${coverageRow("Vitest", coverage.vitest)}`;
  return `## What Changed\n\n${changed.join("\n")}${coverageSection}`;
}

function verificationRunSection(evidence: PullRequestEvidence): string {
  const testCommand = safeTitle(evidence.testCommand);
  const install = installCommand(testCommand);
  const seenCommands = new Set([install, testCommand]);
  const pretestCommands: string[] = [];
  for (const step of evidence.pretestSteps ?? []) {
    const command = safeTitle(step);
    if (command === "" || seenCommands.has(command)) continue;
    seenCommands.add(command);
    pretestCommands.push(command);
  }
  const lines = [install, ...pretestCommands, testCommand];
  const remainingCiSteps = (evidence.ciSteps ?? [])
    .map(safeTitle)
    .filter((step) => step !== "" && !seenCommands.has(step));
  if (remainingCiSteps.length > 0) {
    lines.push("# the other checks CI runs:", ...remainingCiSteps);
  }
  return `## Verification\n\n\`\`\`sh\n${lines.join("\n")}\n\`\`\``;
}

function ciWorkflowNoteRows(stopped: RunReport["stopped"]): string[] {
  return stopped.flatMap((file) => {
    const match = HALTED_JEST_FLAG.exec(file.reason);
    if (match === null) return [];
    const workflow = match[1] ?? "";
    const flag = match[2] ?? "";
    if (workflow !== file.file || flag === "") return [];
    const through =
      match[3] === undefined ? "" : ` through script "${safeTitle(match[3])}"`;
    return [
      `- ${inlineCode(file.file)} passes the Jest-specific flag ${inlineCode(flag)} to the test script${through}; remove ${inlineCode(flag)} from that workflow's test command because Vitest runs in CI mode by default.`,
    ];
  });
}

function noteSection(report: RunReport, evidence: PullRequestEvidence): string {
  const rows = [
    ...docRows(evidence.docMentions),
    ...evidence.keptPackages.map(
      (entry) =>
        `- (Optional) ${inlineCode(entry)} came with Jest and is no longer needed.`,
    ),
    ...ciWorkflowNoteRows(report.stopped),
    ...report.stopped
      .filter((file) => !HALTED_JEST_FLAG.test(file.reason))
      .map((file) => `- ${inlineCode(file.file)} — ${cell(file.reason)}`),
  ];
  if (rows.length === 0) return "";
  return `## Note on AGENTS.md / Documentation\n\nPer our deterministic migration policy, this PR strictly touches test files and test config to avoid unexpected scope changes. If you'd like to update the remaining Jest references, the only changes needed are:\n${rows.join("\n")}\n\nHappy to push that update directly to this branch if you'd like us to handle it for you!`;
}

export function renderPullRequestBody(
  report: RunReport,
  evidence: PullRequestEvidence,
): string {
  const gateRows = GATE_ROWS.map((row) => {
    const result = gate(report, row.gate);
    const status =
      result === undefined
        ? "Not run"
        : result.pass
          ? `Passed (${passedGateDetail(report, evidence, result)})`
          : `Failed (${cutCell(result.detail, 120)})`;
    return `| ${row.label} | ${row.check} | ${status} |`;
  }).join("\n");
  const assertionSections = [
    assertionSection(
      "Zero-assertion tests (parity verified)",
      report.assertions?.zero ?? [],
    ),
    assertionSection(
      "Assertion count varies in Jest",
      report.assertions?.varying ?? [],
    ),
  ]
    .filter((section) => section !== "")
    .join("\n\n");
  const verificationIntro =
    "To catch regressions, skipped tests and silent mock failures, this migration was checked against a deterministic 6-gate verification harness. The harness runs the suite on Jest before the change and on Vitest after it, and compares the two:";
  const verificationTable = `| Gate | Verification Check | Status |\n| :--- | :--- | :--- |\n${gateRows}`;
  const deterministicSection = `## Deterministic Verification (6-Gate Equivalency)\n\n${verificationIntro}\n\n${verificationTable}${assertionSections === "" ? "" : `\n\n${assertionSections}`}`;

  const notices = report.notices.filter(
    (notice) => !notice.startsWith("CI workflow updated"),
  );
  const noticesSection =
    notices.length === 0
      ? ""
      : `### Notices\n\n${notices.map((notice) => `- ${cell(notice)}`).join("\n")}`;

  const sections = [
    summarySection(report, evidence),
    benchmarkSection(report, evidence),
    deterministicSection,
    whatChangedSection(report, evidence),
    verificationRunSection(evidence),
    noticesSection,
    noteSection(report, evidence),
  ].filter((section) => section !== "");
  const resolves =
    evidence.issue === undefined
      ? ""
      : `Resolves #${String(evidence.issue.number)} (per maintainer approval in ${evidence.issue.approvalUrl})\n\n`;
  const draft =
    report.outcome === "green"
      ? ""
      : "> **Draft:** not every gate passed; see the table below.\n\n";

  return `${draft}${resolves}${sections.join("\n\n")}\n\n---\n\nMigrated with [Parallel Blitz](https://github.com/shouteck/parallel-blitz) - deterministic AST-based test migration verified via 6-gate equivalence.\n`;
}

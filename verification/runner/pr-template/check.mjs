import assert from "node:assert/strict";
import { test, beforeAll } from "vitest";
import { renderPullRequestBody } from "../../../dist/runner/pr-body.js";

const makePassingGates = (testCount, changedFiles) => [
  {
    gate: "vitest-exit",
    pass: true,
    detail: "Vitest exited 0 with a verifier-controlled JSON report",
  },
  {
    gate: "per-test-parity",
    pass: true,
    detail: `${String(testCount)} baseline tests match by canonical key and status`,
  },
  {
    gate: "assertion-signature",
    pass: true,
    detail: `compared ${String(testCount)} statically named tests; aggregate fallback used on 0 files; executed assertions equal in ${String(testCount)} tests`,
  },
  {
    gate: "scope",
    pass: true,
    detail: `${String(changedFiles)} changed files inside plan`,
  },
  {
    gate: "typecheck-ratchet",
    pass: true,
    detail: "0 current diagnostics; none new",
  },
  {
    gate: "snapshots",
    pass: true,
    detail: "no snapshots added, updated or unmatched; updates disabled",
  },
];
const passingGates = makePassingGates(130, 18);
const gainedNotice =
  "Assertions ran only under Vitest: test/environment.test.ts > uses TextEncoder";
const greenReport = {
  schema: "parallel-blitz/run@1",
  outcome: "green",
  gates: passingGates,
  stopped: [],
  notices: [gainedNotice],
  assertions: {
    zero: ["test/example.test.ts > zero assertions"],
    varying: ["test/timing.test.ts > timing dependent"],
    gained: ["test/environment.test.ts > uses TextEncoder"],
  },
  stages: {
    codemod: 18,
    pattern: 0,
    stopped: 0,
  },
  runtimes: {
    jestMs: 11_400,
    vitestMs: 1_700,
  },
};
const greenEvidence = {
  baselineTestCount: 130,
  vitestTestCount: 130,
  files: {
    codemod: ["test/example.test.ts", "vitest.config.mjs"],
    pattern: [],
  },
  keptPackages: ["jest-environment-jsdom ^29.7.0"],
  testCommand: "npm test",
  testFiles: 12,
  jestConfigFile: "jest.config.ts",
  removedPackages: ["@jest/globals", "@types/jest", "jest", "ts-jest"],
  deletedFiles: ["tests/import_meta_transformer.js"],
  docMentions: [
    { file: "docs/LOAD_FROM_GOOGLE_DRIVE.md", line: 224 },
    { file: "docs/LOAD_FROM_GOOGLE_DRIVE.md", line: 225 },
    { file: "docs/LOAD_FROM_GOOGLE_DRIVE.md", line: 226 },
    { file: "docs/LOAD_FROM_GOOGLE_DRIVE.md", line: 520 },
    { file: "docs/PLAYWRIGHT_DESIGN.md", line: 210 },
  ],
};
const footer =
  "Migrated with [Parallel Blitz](https://github.com/shouteck/parallel-blitz) - deterministic AST-based test migration verified via 6-gate equivalence.";
let green;
let greenMarkers;
let previousGreenMarker;
let gateRows;
let greenLines;
let approvalUrl;
let full;
let fullMarkers;
let previousFullMarker;
let positiveDifferingCoverage;
let sameLineCoverage;
let minimal;
let trimmedCoverage;
let withCiUpdate;
let draft;
let failedParityRow;
let noteIndex;
let stoppedIndex;
let halted;
let haltedWorkflowNote;
let haltedNoteIndex;
let haltedNoteSection;
beforeAll(async () => {
  green = renderPullRequestBody(greenReport, greenEvidence);
  greenMarkers = [
    "### Summary",
    "## Benchmark & CI Impact",
    "## Deterministic Verification (6-Gate Equivalency)",
    "## What Changed",
    "## Verification",
    "### Notices",
    "## Not changed automatically",
  ];
  previousGreenMarker = -1;

  gateRows = green.split("\n").filter((line) => /^\| \d\. /.test(line));
  greenLines = green.trimEnd().split("\n");

  approvalUrl =
    "https://github.com/SylarLong/iztro/issues/323#issuecomment-7428512565";
  const iztroCiNotice =
    "CI workflow updated: .github/workflows/Release.yaml:57 `yarn test --runInBand` became `yarn test`.";
  const iztroReport = {
    ...greenReport,
    gates: makePassingGates(594, 23),
    notices: [iztroCiNotice],
    assertions: { zero: [], varying: [], gained: [] },
    runtimes: { jestMs: 45_000, vitestMs: 23_100 },
  };
  const fullEvidence = {
    baselineTestCount: 594,
    vitestTestCount: 594,
    files: {
      codemod: ["src/__tests__/example.test.ts", "vitest.config.mjs"],
      pattern: [],
    },
    keptPackages: [],
    testCommand: "yarn test",
    testFiles: 18,
    jestConfigFile: "jestconfig.json",
    removedPackages: ["@types/jest", "jest", "ts-jest"],
    deletedFiles: [],
    docMentions: [{ file: "AGENTS.md", line: 33 }],
    issue: { number: 323, approvalUrl },
    ciSteps: [
      "yarn install --frozen-lockfile",
      "yarn test",
      "yarn lint",
      "yarn build",
    ],
    coverage: {
      jest: {
        statements: 99.89,
        branches: 97.93,
        functions: 100,
        lines: 99.87,
      },
      vitest: {
        statements: 99.86,
        branches: 98.08,
        functions: 100,
        lines: 99.85,
      },
    },
    benchmark: {
      coldJestMs: [45_000],
      coldVitestMs: [23_100],
      warmJestMs: 42_000,
      warmVitestMs: 14_800,
    },
  };
  full = renderPullRequestBody(iztroReport, fullEvidence);
  fullMarkers = [
    "### Summary",
    "## Benchmark & CI Impact",
    "## Deterministic Verification (6-Gate Equivalency)",
    "## What Changed",
    "## Verification",
    "## Not changed automatically",
  ];
  previousFullMarker = 0;
  positiveDifferingCoverage = renderPullRequestBody(iztroReport, {
    ...fullEvidence,
    coverage: { ...fullEvidence.coverage, differingLines: 3 },
  });
  sameLineCoverage = renderPullRequestBody(iztroReport, {
    ...fullEvidence,
    coverage: { ...fullEvidence.coverage, differingLines: 0 },
  });

  const minimalEvidence = {
    ...greenEvidence,
    keptPackages: [],
    docMentions: [],
  };
  minimal = renderPullRequestBody(greenReport, minimalEvidence);

  trimmedCoverage = renderPullRequestBody(greenReport, {
    ...minimalEvidence,
    coverage: {
      jest: {
        statements: 99.8,
        branches: 100,
        functions: 99.86,
        lines: 99.8,
      },
      vitest: {
        statements: 99.8,
        branches: 100,
        functions: 99.86,
        lines: 99.8,
      },
    },
  });

  const ciNotice =
    "CI workflow updated: .github/workflows/ci.yml:12 `yarn test --ci` became `yarn test`.";
  withCiUpdate = renderPullRequestBody(
    { ...greenReport, notices: [ciNotice] },
    minimalEvidence,
  );

  const draftReport = {
    ...greenReport,
    outcome: "draft",
    stopped: [
      {
        file: "test/example.test.ts",
        reason: "still fails under Vitest",
      },
    ],
    gates: passingGates.map((row) =>
      row.gate === "per-test-parity"
        ? {
            ...row,
            pass: false,
            detail: "missing-in-vitest: test/example.test.ts > dropped test",
          }
        : row,
    ),
  };
  draft = renderPullRequestBody(draftReport, {
    ...greenEvidence,
    docMentions: [],
  });
  failedParityRow = draft
    .split("\n")
    .find((line) => line.startsWith("| 2. Status Parity |"));
  noteIndex = draft.indexOf("## Not changed automatically");
  stoppedIndex = draft.indexOf(
    "- `test/example.test.ts` — still fails under Vitest",
  );

  const haltedReport = {
    ...greenReport,
    stopped: [
      {
        file: ".github/workflows/ci.yml",
        reason:
          'Halted: Workflow .github/workflows/ci.yml passes Jest-specific flag --ci through script "test" to test script.',
      },
    ],
  };
  halted = renderPullRequestBody(haltedReport, minimalEvidence);
  haltedWorkflowNote =
    '- `.github/workflows/ci.yml` passes the Jest-specific flag `--ci` to the test script through script "test"; remove `--ci` from that workflow\'s test command because Vitest runs in CI mode by default.';
  haltedNoteIndex = halted.indexOf("## Not changed automatically");
  haltedNoteSection = halted.slice(haltedNoteIndex);
});

test("pr-template: the green footer separator comes after the summary", () => {
  assert.ok(
    green.indexOf("\n---\n") > previousGreenMarker,
    "the green footer separator is missing or out of order",
  );
});

test("pr-template: the verification-run summary comparison is present", () => {
  assert.ok(
    green.includes(
      "The `npm test` command CI runs is about 85% faster in the verification run.",
    ),
    "the verification-run summary comparison is missing",
  );
});

test("pr-template: the verification-run benchmark row uses the expected time format", () => {
  assert.ok(
    green.includes("| `npm test` | 11.4 s | 1.70 s | **−85%** |"),
    "the verification-run benchmark row or time formatting is wrong",
  );
});

test("pr-template: the untouched-scope summary sentence is present", () => {
  assert.ok(
    green.includes(
      "Only test files, test config and package manifests change; application source is untouched.",
    ),
    "the untouched-scope summary sentence is missing",
  );
});

test("pr-template: the gate table has six rows", () => {
  assert.equal(
    gateRows.length,
    6,
    `expected 6 gate rows, got ${String(gateRows.length)}`,
  );
});

test("pr-template: every gate row passed", () => {
  assert.ok(
    gateRows.every((row) => row.includes("| Passed (")),
    `not every gate row passed:\n${gateRows.join("\n")}`,
  );
});

test("pr-template: the 130/130 figure appears in the gate table", () => {
  assert.ok(
    (green.match(/130\/130/g) ?? []).length >= 1,
    "the 130/130 figure does not appear in the gate table",
  );
});

test("pr-template: the varying assertion wording is present", () => {
  assert.ok(
    green.includes(
      "equal in 129/130; 1 timing-dependent, matched a Jest count",
    ),
    "the varying assertion wording is missing",
  );
});

test("pr-template: the zero-assertion subsection renders as before", () => {
  assert.ok(
    green.includes(
      "### Zero-assertion tests (parity verified)\n\n- `test/example.test.ts > zero assertions`",
    ),
    "the zero-assertion subsection does not render as before",
  );
});

test("pr-template: the varying-assertion subsection renders as before", () => {
  assert.ok(
    green.includes(
      "### Assertion count varies in Jest\n\n- `test/timing.test.ts > timing dependent`",
    ),
    "the varying-assertion subsection does not render as before",
  );
});

test("pr-template: the What Changed bullets use bold labels", () => {
  assert.ok(
    green.includes("- **Test files (12):**") &&
      green.includes("- **`jest.config.ts` → `vitest.config.mjs`:**") &&
      green.includes("- **package.json / lockfile:**") &&
      green.includes("- **Untouched:**"),
    "the What Changed bullets do not use bold labels",
  );
});

test("pr-template: the docs recommendation collapses consecutive lines", () => {
  assert.ok(
    green.includes("- `docs/LOAD_FROM_GOOGLE_DRIVE.md` lines 224–226, 520"),
    "the docs recommendation does not collapse consecutive lines",
  );
});

test("pr-template: the kept-package recommendation is present", () => {
  assert.ok(
    green.includes(
      "- (Optional) `jest-environment-jsdom ^29.7.0` came with Jest and is no longer needed.",
    ),
    "the kept-package recommendation is missing",
  );
});

test("pr-template: the gained-assertions notice renders under Notices", () => {
  assert.ok(
    green.includes(`### Notices\n\n- ${gainedNotice}`),
    "the gained-assertions notice does not render under Notices",
  );
});

test("pr-template: Notices come just before the Note section", () => {
  assert.ok(
    green.indexOf("### Notices") <
      green.indexOf("## Not changed automatically"),
    "Notices do not come just before the Note section",
  );
});

test("pr-template: the footer matches exactly", () => {
  assert.ok(
    greenLines.at(-1) === footer &&
      greenLines.at(-2) === "" &&
      greenLines.at(-3) === "---",
    "the footer does not match exactly",
  );
});

test("pr-template: the Resolves line starts the full-evidence body", () => {
  assert.ok(
    full.startsWith(
      `Resolves #323 (per maintainer approval in ${approvalUrl})\n\n`,
    ),
    "the Resolves line is missing or does not start the full-evidence body",
  );
});

test("pr-template: the full-evidence footer is present and in order", () => {
  assert.ok(
    full.indexOf("\n---\n") > previousFullMarker &&
      full.trimEnd().endsWith(footer),
    "the full-evidence footer is missing or out of order",
  );
});

test("pr-template: the full-evidence benchmark summary sentence is present", () => {
  assert.ok(
    full.includes(
      "The `yarn test` command CI runs is about 49% faster from a cold cache and about 65% faster warm.",
    ),
    "the full-evidence benchmark summary sentence is missing",
  );
});

test("pr-template: the cold-cache benchmark row matches iztro", () => {
  assert.ok(
    full.includes(
      "| `yarn test`, cold cache (what CI runs) | 45.0 s | 23.1 s | **−49%** |",
    ),
    "the cold-cache benchmark row does not match iztro",
  );
});

test("pr-template: the warm-cache benchmark row matches iztro", () => {
  assert.ok(
    full.includes("| `yarn test`, warm cache | 42.0 s | 14.8 s | **−65%** |"),
    "the warm-cache benchmark row does not match iztro",
  );
});

test("pr-template: the clean-clone CI step bullet is present", () => {
  assert.ok(
    full.includes(
      "- Every CI step passes on a clean clone with this change: `yarn install --frozen-lockfile`, `yarn test`, `yarn lint` and `yarn build`.",
    ),
    "the clean-clone CI step bullet is missing",
  );
});

test("pr-template: the Verification block lists the remaining CI steps", () => {
  assert.ok(
    full.includes(
      "```sh\nyarn install --frozen-lockfile\nyarn test\n# the other checks CI runs:\nyarn lint\nyarn build\n```",
    ),
    "the Verification block does not list the remaining CI steps",
  );
});

test("pr-template: the full-evidence summary mentions the changed CI workflow line", () => {
  assert.ok(
    full.includes(
      "Only test files, test config, package manifests and the CI workflow lines listed below change; application source is untouched.",
    ),
    "the full-evidence summary does not mention the changed CI workflow line",
  );
});

test("pr-template: the full-evidence CI workflow change bullet is present", () => {
  assert.ok(
    full.includes(
      "- **`.github/workflows/Release.yaml`, one line:** `yarn test --runInBand` becomes `yarn test`.",
    ),
    "the full-evidence CI workflow change bullet is missing",
  );
});

test("pr-template: the full-evidence Untouched bullet excludes the changed workflow", () => {
  assert.ok(
    full.includes(
      "- **Untouched:** application source code, the other workflows and documentation.",
    ),
    "the full-evidence Untouched bullet does not exclude the changed workflow",
  );
});

test("pr-template: the Jest coverage row matches the expected percentages", () => {
  assert.ok(
    full.includes("| Jest | 99.89% | 97.93% | 100% | 99.87% |"),
    "the Jest coverage row is missing or incorrect",
  );
});

test("pr-template: the Vitest coverage row matches the expected percentages", () => {
  assert.ok(
    full.includes("| Vitest | 99.86% | 98.08% | 100% | 99.85% |"),
    "the Vitest coverage row is missing or incorrect",
  );
});

test("pr-template: coverage without differing-lines evidence avoids claiming identical line coverage", () => {
  assert.ok(
    full.includes(
      "**Coverage**: Coverage providers count slightly differently between Jest and Vitest.\n\n| |",
    ) && !full.includes("the same source lines are covered under both"),
    "coverage without differing-lines evidence must not claim identical line coverage",
  );
});

test("pr-template: coverage with differing lines avoids claiming identical line coverage", () => {
  assert.ok(
    positiveDifferingCoverage.includes(
      "**Coverage**: Coverage providers count slightly differently between Jest and Vitest.\n\n| |",
    ) &&
      !positiveDifferingCoverage.includes(
        "the same source lines are covered under both",
      ),
    "coverage with differing lines must not claim identical line coverage",
  );
});

test("pr-template: coverage with zero differing lines claims identical line coverage", () => {
  assert.ok(
    sameLineCoverage.includes(
      "Coverage providers count slightly differently between Jest and Vitest; the same source lines are covered under both.",
    ),
    "coverage with zero differing lines does not claim identical line coverage",
  );
});

test("pr-template: the full-evidence documentation recommendation is present", () => {
  assert.ok(
    full.includes("- `AGENTS.md` line 33"),
    "the full-evidence documentation recommendation is missing",
  );
});

test("pr-template: the body is written for the repository owner, not as outreach", () => {
  for (const body of [green, draft, halted, full]) {
    for (const phrase of ["Per our", "Happy to push", "for you!", " us "]) {
      assert.ok(
        !body.includes(phrase),
        `body contains ${JSON.stringify(phrase)}`,
      );
    }
  }
});

test("pr-template: minimal evidence omits a Resolves line", () => {
  assert.ok(
    !minimal.startsWith("Resolves #"),
    "minimal evidence unexpectedly has a Resolves line",
  );
});

test("pr-template: minimal evidence omits benchmark rows", () => {
  assert.ok(
    !minimal.includes("cold cache") && !minimal.includes("warm cache"),
    "minimal evidence unexpectedly has benchmark rows",
  );
});

test("pr-template: minimal evidence omits a coverage table", () => {
  assert.ok(
    !minimal.includes("| | Statements | Branches | Functions | Lines |"),
    "minimal evidence unexpectedly has a coverage table",
  );
});

test("pr-template: minimal evidence omits extra CI steps", () => {
  assert.ok(
    !minimal.includes("# the other checks CI runs:"),
    "minimal evidence unexpectedly has extra CI steps",
  );
});

test("pr-template: minimal evidence with nothing to recommend has a Note section", () => {
  assert.ok(
    !minimal.includes("## Not changed automatically"),
    "minimal evidence with nothing to recommend has a Note section",
  );
});

test("pr-template: coverage percentages trim trailing zeros as required", () => {
  assert.ok(
    trimmedCoverage.includes("| Jest | 99.8% | 100% | 99.86% | 99.8% |") &&
      !trimmedCoverage.includes("99.80%") &&
      !trimmedCoverage.includes("100.00%"),
    "coverage percentages do not trim trailing zeros as required",
  );
});

test("pr-template: a CI workflow update adjusts the summary scope sentence", () => {
  assert.ok(
    withCiUpdate.includes(
      "Only test files, test config, package manifests and the CI workflow lines listed below change; application source is untouched.",
    ),
    "a CI workflow update does not adjust the summary scope sentence",
  );
});

test("pr-template: a CI workflow update renders as a What Changed bullet", () => {
  assert.ok(
    withCiUpdate.includes(
      "- **`.github/workflows/ci.yml`, one line:** `yarn test --ci` becomes `yarn test`.",
    ),
    "a CI workflow update does not render as a What Changed bullet",
  );
});

test("pr-template: a CI workflow update adjusts the Untouched bullet", () => {
  assert.ok(
    withCiUpdate.includes(
      "- **Untouched:** application source code, the other workflows and documentation.",
    ),
    "a CI workflow update does not adjust the Untouched bullet",
  );
});

test("pr-template: a CI workflow update does not add a Notices section", () => {
  assert.ok(
    !withCiUpdate.includes("### Notices"),
    "a CI-workflow-updated notice still appears in the Notices section",
  );
});

test("pr-template: the Draft banner is present and first", () => {
  assert.ok(
    draft.startsWith(
      "> **Draft:** not every gate passed; see the table below.\n\n",
    ),
    "the Draft banner is missing or not first",
  );
});

test("pr-template: the failed gate row uses Failed ()", () => {
  assert.ok(
    failedParityRow !== undefined && failedParityRow.includes("| Failed ("),
    `the failed gate row does not use Failed (): ${String(failedParityRow)}`,
  );
});

test("pr-template: the failed-parity wording is present", () => {
  assert.ok(
    draft.includes(
      "Test parity: 130 Vitest tests observed for 130 Jest tests (see gate 2).",
    ),
    "the failed-parity wording is missing",
  );
});

test("pr-template: the stopped file is listed in the Note section", () => {
  assert.ok(
    noteIndex !== -1 && stoppedIndex > noteIndex,
    "the stopped file is not listed in the Note section",
  );
});

test("pr-template: the halted CI workflow recommendation is present", () => {
  assert.ok(
    halted.includes(haltedWorkflowNote),
    "the halted CI workflow recommendation is missing",
  );
});

test("pr-template: the halted CI workflow Note section is present", () => {
  assert.ok(
    haltedNoteIndex !== -1,
    "the halted CI workflow Note section is missing",
  );
});

test("pr-template: the halted CI workflow recommendation appears exactly once", () => {
  assert.equal(
    haltedNoteSection.split(haltedWorkflowNote).length - 1,
    1,
    "the halted CI workflow recommendation does not appear exactly once",
  );
});

test("pr-template: the halted CI workflow entry omits the raw stopped bullet", () => {
  assert.ok(
    !haltedNoteSection.includes("Halted: Workflow"),
    "the halted CI workflow entry is duplicated as a raw stopped bullet",
  );
});

test("pr-template: green headings appear in the required order", () => {
  for (const marker of greenMarkers) {
    const index = green.indexOf(marker);
    assert.ok(
      index > previousGreenMarker,
      `green heading missing or out of order: ${marker}`,
    );
    previousGreenMarker = index;
  }
});

test("pr-template: full-evidence headings appear in the required order", () => {
  for (const marker of fullMarkers) {
    const index = full.indexOf(marker);
    assert.ok(
      index > previousFullMarker,
      `full-evidence heading missing or out of order: ${marker}`,
    );
    previousFullMarker = index;
  }
});

const snapshotCell = (detail) => {
  const gates = passingGates.map((gate) =>
    gate.gate === "snapshots" ? { ...gate, detail } : gate,
  );
  const body = renderPullRequestBody({ ...greenReport, gates }, greenEvidence);
  return /\| 6\. Snapshots \|[^|]*\| ([^|]*) \|/.exec(body)?.[1];
};

test("pr-template: the snapshot row reports matched snapshots, not an empty suite", () => {
  assert.equal(
    snapshotCell(
      "3 matched; no snapshots added, updated or unmatched; updates disabled",
    ),
    "Passed (3/3 match)",
  );
  assert.equal(
    snapshotCell("the suite has no snapshots; updates disabled"),
    "Passed (the suite has no snapshots)",
  );
  assert.equal(
    snapshotCell("no snapshots added, updated or unmatched; updates disabled"),
    "Passed (snapshots unchanged)",
  );
});

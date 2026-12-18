# Contributing to Parallel Blitz

Parallel Blitz is a deterministic Jest-to-Vitest migration engine. The most valuable contribution is a migration rule for a Jest pattern the engine does not handle yet. Bug reports with a minimal failing test file come a close second.

Rules are held to a measured standard, so the engine stays general as it grows. The method is in [docs/governance/rule-admission.md](docs/governance/rule-admission.md). This page is the practical version.

## Before you start

- **Open an issue first** with the "Rule proposal" form. Include the smallest Jest test file that shows the pattern and the Vitest output you expect. Many patterns are already handled, or are better served by an existing rule's documented behaviour.
- **One change per pull request.** One rule added, changed or removed, with its fixtures and one admission report.
- **Add, change or remove, whichever is correct.** If an existing rule is wrong or too narrow for your case, fix that rule rather than working around it. Arrival order doesn't decide which rule stays; measured results do. The rules that exist today are grandfathered, and the checks below apply to what your change touches.

## Adding or changing a rule

1. **Fixture.** Add a fixture under `verification/fixtures/<next number>-<name>/` with `input/` and `expected-output/`, or a focused check under `verification/engine/<name>/check.mjs`. Keep it minimal.
2. **Rule.** Add the rule function to the module for its family in `src/engine/internal/rules/` (or a new module) and register it in the pipeline in `src/engine/internal/text-transform.ts` with `step("<name>", () => { … })`. Scope it to the exact situation it fixes. Base it on documentation: the Vitest or Jest docs, or an official migration guide. Cite that documentation in a comment above the function.
3. **Registry.** Add the rule to `governance/rules.json`, in pipeline order. When you change an existing rule, update its entry the same way (a `legacy` entry becomes `admitted` with documentation, scope and fixtures); the changed entry is how the admission report knows the rule is in scope:

   ```json
   {
     "id": "rewriteSomething",
     "tier": "core",
     "status": "admitted",
     "kind": "ast",
     "docs": ["https://vitest.dev/api/vi.html#vi-mock"],
     "scope": "The exact situation the rule handles, and what it leaves alone.",
     "fixtures": ["verification/fixtures/f200-something"],
     "added": "2026-12-18"
   }
   ```

4. **Complexity ledger.** Run `pnpm governance:complexity -- --write` and commit `governance/complexity-ledger.json`.
5. **Admission report.**

   ```sh
   pnpm governance:corpus                      # once; downloads the corpus test files
   pnpm governance:mutation -- --rule rewriteSomething --json mutation.json
   pnpm governance:admission -- --base origin/main --mutation mutation.json
   ```

   Paste `governance-report/report.md` into the pull request. If existing outputs change, the report lists them and writes `governance-report/changes.diff`. Explain in the pull request why each new output is correct, citing documentation.

6. **Full verification.** Run `pnpm verify` (every check, including the registry and complexity steps). Its final line goes in the pull request.

## What the admission report checks

| Check            | Meaning                                                                                                                     |
| :--------------- | :-------------------------------------------------------------------------------------------------------------------------- |
| Containment      | With your rules switched off in both, the engine matches `main` exactly: every output you alter is explained by your rules. |
| Health           | No file becomes blocked, crashes the engine, or stops being idempotent.                                                     |
| Confidence       | With `--confidence`, every corpus repository that migrated green on `main` still does.                                      |
| Mutation score   | (warning) The fixtures and checks pin your rule's logic down (score ≥ 0.6).                                                 |
| Support          | (warning) Your rule has an effect in at least 2 real repositories of the corpus.                                            |
| Rewritten output | (warning) Existing outputs that change are listed with a diff for review.                                                   |

Only containment, health and confidence fail a change; the warnings are for review. A rule that passes everything except support goes into the **community tier** and is promoted to core once more repositories show the pattern. Failing support is not a rejection. Community rules ship in a rule pack that users opt into:

```js
// my-rules.mjs, used with: parallel-blitz --rules ./my-rules.mjs
export const rules = [
  {
    id: "rewriteSomething",
    transform(root, { j, filePath }) {
      // jscodeshift edits on root
    },
  },
];
```

A run that uses a rule pack is reported as uncertified. For a change with a wide blast radius, also run `pnpm governance:confidence` (full runs on the corpus repositories) or add `--confidence` to the admission run.

## Testing

The engine is a compiler: the same input must always give the same output, and a change must not alter outputs it doesn't mean to. Tests are built around that. Add a test when it pins down behaviour someone relies on or reproduces a bug; don't add tests for their own sake.

**The layers, from smallest to largest:**

| Layer      | What it proves                                                                                                                                                                                                        | Where                             |
| :--------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------- |
| Fixtures   | A rule turns this exact input into this exact output, byte for byte, or refuses it with this reason.                                                                                                                  | `verification/fixtures/`          |
| Checks     | A behaviour that a fixture can't show: refusals and their messages, config and package rewrites, CLI output, security boundaries, the verifier's gates. Black-box, through public entry points.                       | `verification/*/<name>/check.mjs` |
| Corpus     | A change alters only the outputs it declares, on 839 real test files from 18 repositories. Every file is also checked for crashes, blocking and idempotence (running the engine twice gives the same output as once). | `pnpm governance:admission`       |
| Mutation   | A rule's fixtures fail when its logic is broken. Low scores mean the fixtures don't pin the rule down.                                                                                                                | `pnpm governance:mutation`        |
| Confidence | Whole repositories that migrated green still migrate green, with all six gates.                                                                                                                                       | `pnpm governance:confidence`      |

`pnpm verify` runs the fixtures, the checks and the governance checks. The corpus, mutation and confidence runs are part of the admission report.

**What a change needs:**

- **A new rule:** a fixture where it fires, and a fixture (or a case in the same one) at the edge of its scope where it must leave the code alone or refuse.
- **A changed rule:** a fixture showing the new behaviour. Existing fixtures that change must be explained like any other changed output.
- **A bug fix:** a fixture or check that fails before the fix and passes after it.
- **A refactor:** no new tests; the admission report must show 0 changed outputs.

**What we don't write:**

- Tests of private helpers. Test the rule through its input and output, so the code can be restructured freely.
- Tests that depend on timing, the network or the machine. The default suite runs offline.
- Snapshot dumps nobody reads. An expected output is reviewed like code.

## Removing a rule

Remove the rule and its registry entry. The admission report shows its support in `main`: a rule that never acts, or whose output another rule already produces, removes with a blast radius of 0. If removing it changes outputs, explain why the new outputs are correct.

## Other changes

- **Refactors, speed work, tooling:** run the admission report with an empty scope (`--scope ''`). It must show a blast radius of 0.
- **Workflows and non-engine files:** keep changes small and explain why. In a target repository the engine edits only the CI steps and lint config that call Jest, and never prose.

## Commits

- Sign your commits (GitHub must show them as Verified).
- Write a commit subject that says what changed. Keep each commit to one logical change.

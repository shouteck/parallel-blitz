# Adding, changing or removing a rule

A migration rule turns one Jest pattern into its Vitest equivalent. Rules are held to a measured standard so the engine stays general as it grows: every change is checked against 839 test files from 18 real repositories. The method behind it is in [governance/rule-admission.md](governance/rule-admission.md); this page is the practical version. Only changes to how test files are rewritten need these steps: the rules in `src/engine/internal/rules/`, their pipeline in `src/engine/internal/text-transform.ts`, and `governance/rules.json`. Other changes, in the engine or elsewhere, follow CONTRIBUTING alone.

Before you start, open a [rule proposal](https://github.com/shouteck/parallel-blitz/issues/new?template=rule-proposal.yml) with the smallest Jest test file that shows the pattern and the Vitest output you expect. Any change to a rule's output is a rule proposal, a rename included. Many patterns are already handled. If an existing rule is wrong or too narrow for your case, change that rule rather than working around it: measured results decide which rule stays, not arrival order.

What a rule change needs:

- **A new rule:** a fixture where it fires, and a fixture (or a case in the same one) at the edge of its scope where it must leave the code alone or refuse.
- **A changed rule:** a fixture showing the new behaviour. Existing fixtures and checks that change must be explained like any other changed output.

## Steps

1. **Fixture.** Add a fixture under `verification/fixtures/f<highest existing number + 1>-<name>/` with `input/` and `expected-output/`, or a focused check under `verification/engine/<name>/check.mjs`. Keep it minimal. `node verification/fixtures/run-fixtures.mjs --update` writes the engine's output into `expected-output/`; check the diff before you commit it.
2. **Rule.** Add the rule function to the module for its family in `src/engine/internal/rules/` (or a new module) and register it in the pipeline in `src/engine/internal/text-transform.ts` with `step("<name>", () => { … })`. Scope it to the exact situation it fixes. Base it on documentation: the Vitest or Jest docs, or an official migration guide. Cite that documentation in a comment above the function.
3. **Registry.** Add the rule to `governance/rules.json`, in pipeline order. When you change an existing rule, update its entry the same way (a `legacy` entry becomes `admitted` with documentation, scope and fixtures); the changed entry is how the admission report knows the rule is in scope. A changed rule keeps its tier; the support check decides the tier of new rules only:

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

   Running it yourself is optional but gives early feedback; a maintainer runs it before merging either way. The mutation step runs the fixtures once per mutant and is the slowest part: for a small change, run the admission without `--mutation`. The corpus (about 6 MB, 18 repositories) is downloaded once into `~/.cache/parallel-blitz/corpus` (set `PARALLEL_BLITZ_CORPUS_CACHE` to move it). If existing outputs change, the report lists them and writes `governance-report/changes.diff`. Each changed output needs a reason it is correct, citing documentation; for an output that behaves the same and only reads differently, such as a rename, say so. Put it in the pull request, or the maintainer will ask.

6. **Full verification.** Run `pnpm verify` (every check, including the registry and complexity steps).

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

## Removing a rule

Remove the rule and its registry entry. The admission report shows its support in `main`: a rule that never acts, or whose output another rule already produces, removes with a blast radius of 0. If removing it changes outputs, explain why the new outputs are correct.

## Behaviour-neutral engine changes

Refactors and speed work in the engine run the admission report with an empty scope (`pnpm governance:admission -- --base origin/main --scope ''`). It must show a blast radius of 0.

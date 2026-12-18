# Architecture

Parallel Blitz migrates one repository's Jest test suite to Vitest and proves the result with six gates. Everything is deterministic code: the same repository at the same commit always gets the same change.

## Principles

1. **Deterministic.** Every rewrite is an AST rule or a precondition-checked pattern. No model, no heuristics that depend on timing or the network.
2. **Fail visibly.** Anything that can't be done safely is reported with a reason: a file that needs attention, a gate that failed or could not be checked, or (only when nothing can run) a refusal. A gate is never weakened, and only a run where every gate passes is green; a partial run still leaves its useful work in place.
3. **Planned files only.** Only planned files may change: test files, test setup, snapshots, test config, package metadata, and the CI steps and lint config that call Jest. Application source and prose are never edited.
4. **The gates are the product.** Green means every gate passed on the real run.

## The run

```
pre-flight -> plan -> baseline -> codemod -> pattern -> verify -> style -> gates -> report -> (pull request)
```

1. **Pre-flight.** Check the Node version, a clean working tree, untracked `node_modules`, and that every Node version the repository's CI tests is in range. Refuse early with the reason. Given a directory inside a workspace, migrate that package.
2. **Plan.** Statically list every file that may change (tests, setup, snapshots, config, package metadata). Nothing outside the plan is ever written. Parse the `test` script; an unsupported shape is refused. Jest settings that have no exact Vitest equivalent (an unknown key, a custom snapshot serialiser, a regex `moduleNameMapper`, a non-primitive global) are split off when the config is read: the rest is translated, and each one left out is listed in the report and as a TODO line in `vitest.config.mjs`.
3. **Baseline.** Install with lifecycle scripts off, run the build steps the test script depends on, then run Jest three times with the JSON reporter. Tests that already fail under Jest are expected to fail the same way under Vitest; tests whose result changes between runs are left out of the comparison and listed. If Jest produces no report at all, the migration still runs and the gates that need a Jest result say they were not checked. Record the TypeScript diagnostics with the repository's own compiler (a project with no tracked tsconfig has none). Jest 27 and 28 report no per-test assertion counts, so for them only the static assertion signature is compared, and the migrated config keeps their snapshot format.
4. **Codemod.** The AST rules in `src/engine/internal/rules/` (imports, API renames, titles, mock factories, mock implementations, `requireActual`, `requireMock`, `isolateModules`, done callbacks), run in order by `src/engine/internal/text-transform.ts`, plus the config, package and snapshot migration. The rules run as one ordered pipeline and are listed in `governance/rules.json`.
5. **Pattern.** Context-dependent rewrites with explicit preconditions, such as `vi.hoisted` only when a mock factory captures outer state.
6. **Verify.** Run Vitest. A test file that still fails stays migrated with a `// TODO(parallel-blitz): <reason>` header and is reported (unless it fails exactly as it did under Jest), with the reason from the playbook (`playbook/roadblocks`) when one matches. The base commit is saved in the git directory so `parallel-blitz verify` can re-check the gates after the user's own fixes.
7. **Style.** Format and lint the changed files with the repository's own Prettier and ESLint, layout fixes only. A new lint or format error stops the file.
8. **Gates, report and pull request.** Green when all six gates pass and every file converted; otherwise a draft that lists every file that needs attention and every failed gate. The change stays in the working tree; `--pr` commits it to a branch and opens the pull request.

## Gates

1. **Vitest exits 0**, with a JSON reporter writing to a file the run controls.
2. **Per-test parity.** Identity is the repository-relative file path, ancestor titles, title and a duplicate ordinal, compared as a multiset. Every baseline test is present with the same status. `.each` rows whose titles render differently in the two runners are paired by title template and row order, with every rendered value checked.
3. **Assertion signature.** Per test, the static count of `expect` calls and matchers, and the skip and only flags, may not go down.
4. **Scope.** The changed files are a subset of the plan.
5. **Typecheck ratchet.** No new TypeScript diagnostics against the baseline in any tracked tsconfig, and none may still list Jest's types.
6. **Snapshots.** Verification never writes snapshots: none added, updated or unmatched.

Releases also run differential mutation testing (`verification/release/mutation.mjs`): faults injected into real projects must get the same reaction from the Jest suite and the migrated Vitest suite.

## Modules

One TypeScript package. Each module exposes only its `index.ts`; dependency-cruiser enforces the table.

```
src/
  contracts/   shared types and the --json report schema
  security/    environment scrub, public-text sanitising, secret scan, git defences
  engine/      AST rules, pattern rewrites, config and snapshot migration, playbook loading
                 internal/plan.ts + planning/        what may change (test script, configs, setup)
                 internal/text-transform.ts + rules/ the AST rule pipeline
                 internal/deterministic.ts + apply/  config, package.json and tsconfig rewrites
  verifier/    baseline (jest-run), Vitest runs, test parity, each-title pairing, gate details
  runner/      the run sequence, package-manager install, CI command analysis, GitHub pull request
  cli/         argument parsing and output
action/        GitHub Action entry that calls the CLI core
playbook/      roadblock records: stop reasons for known failure signatures
governance/    rule registry, admission policy, complexity ledger, measurement corpus
verification/  fixtures and black-box checks (outside the product graph)
```

| Module                     | May depend on                         |
| -------------------------- | ------------------------------------- |
| contracts                  | nothing                               |
| security, engine, verifier | contracts                             |
| runner                     | contracts, security, engine, verifier |
| cli                        | contracts, runner                     |

`engine` and `verifier` do no networking, and run processes only through an injected `exec(argv, env)` port, never shell strings.

## Trust boundary

- **Environment scrub.** Installs and test runs get an allowlisted environment, never `GITHUB_TOKEN` or other credentials. Installs alone keep the registry credentials `NPM_TOKEN` and `NODE_AUTH_TOKEN`.
- **Public text.** Every reason, notice and gate detail that reaches the report or a pull request is sanitised: known secret values and secret shapes are redacted, control characters stripped, length capped.
- **Git.** Hardened arguments, Git's ownership check respected, objects checked on fetch.
- **GitHub.** Only with `--pr`. The token never goes in argv, a file or the general child environment: API calls get it on an isolated child's stdin, and only the one `git push` gets it, through a credential helper. The branch `parallel-blitz/jest-to-vitest` and its pull request are updated rather than duplicated.

## Rule governance

How rules are added, changed or removed without the engine deteriorating is in [governance/rule-admission.md](governance/rule-admission.md).

# Changelog

## 0.1.1 (2026-12-19)

- A test whose number of assertions changes between Jest runs (for example a property test with random inputs) is listed as varying and left out of the count comparison, instead of failing the assertion check. It still fails if it ran no assertions under Vitest.
- A CI step whose script the migration rewrites to Vitest (`jest --coverage`, `jest --updateSnapshot`, `jest -u`) no longer halts the migration.
- Pointing the CLI at a subfolder of a repository that has no root `package.json` now gives a clear refusal instead of a crash.
- The hoisted `requireActual` variable is named after its module (for example `actualFs`).
- For contributors: a shorter guide and pull request template, `pnpm check <path>`, `pnpm transform <file>` and `run-fixtures --update`. `pnpm verify` no longer depends on the machine it runs on.

## 0.1.0 (2026-12-18)

First public release.

- `parallel-blitz [dir]` migrates the repository, or the workspace package, in `dir` and leaves the change in the working tree. A test file that still fails stays migrated with a `// TODO(parallel-blitz)` comment saying why.
- A failing or flaky Jest suite no longer stops the migration: tests that already failed under Jest are expected to fail the same way, flaky tests are left out of the comparison, and the report says what could not be checked.
- Plain JavaScript projects and Jest 27 and 28 are supported. Jest config settings with no exact Vitest equivalent are left out of `vitest.config.mjs` with a TODO line and listed in the report, instead of stopping the migration.
- `parallel-blitz verify` re-checks the six gates after your own fixes, including after you commit.
- `--pr` commits to `parallel-blitz/jest-to-vitest` and opens a pull request, using `GITHUB_TOKEN` or your `gh` login.
- CI workflow steps and the ESLint config that call Jest are migrated too. Build steps the test script depends on run before Jest; a failed build is reported, not fatal.
- `--rules <file>` runs an opt-in community rule pack; such runs are reported as uncertified.
- Rule changes are admitted by measurement: see [docs/governance/rule-admission.md](docs/governance/rule-admission.md).
- MIT licence. The model-assisted repair path and the licence key are gone: the engine is fully deterministic and runs offline apart from package installs.

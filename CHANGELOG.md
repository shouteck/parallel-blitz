# Changelog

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

# Contributing to Parallel Blitz

Thanks for helping. Bug reports, fixes and new migration rules are all welcome.

## Report a bug

Open a [bug report](https://github.com/shouteck/parallel-blitz/issues/new?template=bug-report.yml) with the command you ran and what it printed. A link to a public repository, or the smallest test file that shows the problem, makes it much faster to fix.

For a Jest pattern the engine does not migrate, or migrates wrongly, use the [rule proposal](https://github.com/shouteck/parallel-blitz/issues/new?template=rule-proposal.yml) form instead.

## Set up

You need Node 20 or later and pnpm.

```sh
git clone https://github.com/shouteck/parallel-blitz.git
cd parallel-blitz
pnpm install
pnpm verify   # builds, lints, typechecks and runs every check
```

`pnpm verify` needs internet access: some checks install Vitest or Jest into small test projects, the way a real migration does.

To try your build on a project: `node dist/cli/index.js <path to a Jest project>`.

## Make a change

- **One change per pull request.** Open an issue first for anything bigger than a small fix, so we can agree on the approach.
- **Add a test that fails before your change and passes after it.** Most changes need one of two kinds:
  - a fixture, `verification/fixtures/f<next number>-<name>/` with `input/` and `expected-output/`, when the engine's output for a test file changes;
  - a check, `verification/<area>/<name>/check.mjs`, for everything else: CLI output, config and package rewrites, the verifier's gates.

  Copy a neighbouring one; they are short.

- **Run `pnpm verify`** before you open the pull request. While you work, run one check with `pnpm build && pnpm exec vitest run --config vitest.verify.config.mjs <path to check.mjs>` (checks run against `dist/`, so rebuild after editing `src/`). A check that installs packages or runs a real test suite goes in the `integration` list in `vitest.verify.config.mjs`.

Adding, changing or removing a **migration rule** takes a few more steps (a registry entry and an admission report that measures the rule on real repositories). They are in [docs/adding-a-rule.md](docs/adding-a-rule.md). Changes outside `src/engine/` (the CLI, runner and verifier) don't need an admission report.

## Review

Keep the pull request description short: what changed, why, and the issue it fixes. You don't need to paste test output or reports. Before merging, a maintainer runs `pnpm verify` on your branch, and for engine changes the admission report, and asks you about anything that changed unexpectedly.

## How we test

The engine is a compiler: the same input always gives the same output, and a change must not alter outputs it doesn't mean to.

- Test behaviour through inputs and outputs, not private helpers.
- No tests that depend on timing or on the machine they run on.
- Add a test when it pins down behaviour someone relies on or reproduces a bug, not for its own sake.

## Code of conduct

This project follows the [Code of Conduct](.github/CODE_OF_CONDUCT.md). Report security issues privately through [a security advisory](https://github.com/shouteck/parallel-blitz/security/advisories/new).

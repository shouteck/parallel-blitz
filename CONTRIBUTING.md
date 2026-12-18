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

1. For anything bigger than a small fix, open an issue first so we can agree on the approach.
2. Make one change per pull request, with a test that fails before it and passes after:
   - a **fixture** (`verification/fixtures/f<next number>-<name>/` with `input/` and `expected-output/`) when the engine's output changes;
   - a **check** (`verification/<area>/<name>/check.mjs`) for everything else.

   Copy a neighbouring one.

3. Run one check with `pnpm check <path>` while you work, and everything with `pnpm verify` before you open the pull request.

Changing a migration rule takes a few more steps: see [docs/adding-a-rule.md](docs/adding-a-rule.md).

## Review

Keep the pull request description short: what changed, why, and the issue it fixes. You don't need to paste test output or reports. Before merging, a maintainer runs `pnpm verify` on your branch, and for engine changes the admission report, and asks you about anything that changed unexpectedly.

## How we test

The engine is a compiler: the same input always gives the same output, and a change must not alter outputs it doesn't mean to.

- Test behaviour through inputs and outputs, not private helpers.
- No tests that depend on timing or on the machine they run on.
- Add a test when it pins down behaviour someone relies on or reproduces a bug, not for its own sake.

## Code of conduct

This project follows the [Code of Conduct](.github/CODE_OF_CONDUCT.md). Report security issues privately through [a security advisory](https://github.com/shouteck/parallel-blitz/security/advisories/new).

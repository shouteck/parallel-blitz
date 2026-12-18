# Parallel Blitz

A command-line tool that migrates Jest test suites to Vitest and proves the migrated suite behaves the same.

Parallel Blitz is a codemod: it parses your test files, setup files and Jest config into syntax trees (ASTs) and rewrites them with deterministic transforms. Every transform is a documented rule, so the same commit always produces the same change, and there is no text search-and-replace or guessing. It then runs your suite under Jest and under Vitest and compares them test by test. A migration only counts as done when every test is still there, with the same result and the same assertions.

<p align="center">
  <img alt="Public repositories migrated with Parallel Blitz, and their combined GitHub stars over time" src="docs/assets/migrations.svg" width="760">
</p>

## Usage

In a clean git checkout of your project:

```sh
npx github:shouteck/parallel-blitz
```

```text
Parallel Blitz: draft, 2 items need attention
  41 files converted
  Gates: 5 of 6 pass
    x per-test-parity: 2 tests fail under Vitest
  Runtime: Jest 18.4s -> Vitest 3.1s (median)

Files that need you:
  src/clock.test.ts: fails under Vitest: expected 3 to be 4
  src/env.test.ts: jest.isolateModules has no Vitest equivalent

Next: fix the items above (failing files start with a TODO(parallel-blitz) comment), then run `parallel-blitz verify`.
```

The change is left in your working tree. Review it with `git diff`, fix what is listed, then check again with `npx github:shouteck/parallel-blitz verify`. All commands and options (`--help` prints the same):

```text
Usage: parallel-blitz [dir] [options]
       parallel-blitz verify [dir]

Migrates the Jest tests in a project to Vitest and checks the result with six
gates. Run it in a clean git checkout; the change is left in your working tree.

Commands:
  (none)          migrate the project in dir and check the result
  verify          check the result again after you fix something

Arguments:
  dir             the project folder (default: the current folder);
                  in a monorepo, one package, such as packages/core

Options:
  --pr            commit to a new branch and open a pull request
                  (uses GITHUB_TOKEN, or your gh login)
  --rules <file>  also apply a community rule pack (the run is marked
                  uncertified)
  --json          print the full report as JSON
  -h, --help      show this help
  -v, --version   print the version

Examples:
  npx github:shouteck/parallel-blitz
      migrate the project in the current folder
  npx github:shouteck/parallel-blitz packages/core --pr
      migrate one monorepo package and open a pull request
  npx github:shouteck/parallel-blitz verify
      check the result again after your fixes
```

Exit codes: `0` all gates pass, `2` draft, `3` refused, `4` error.

## How it works

1. **Baseline.** Installs dependencies, runs any build step your test script depends on, then runs Jest three times to record every test's result and assertion count.
2. **Rewrite.** Applies the AST rules (imports, `jest.*` APIs, mock factories, `requireActual`, done callbacks, test titles) and migrates the Jest config, `package.json`, snapshots, and the CI steps and lint config that call Jest. Application code and docs are never edited.
3. **Verify.** Runs Vitest and checks six gates:
   1. **Vitest exits 0.**
   2. **Per-test parity.** Every Jest test is still there, with the same result.
   3. **Assertion signature.** No test lost an `expect` call or matcher, or gained a skip.
   4. **Scope.** No file outside the migration plan changed.
   5. **Typecheck ratchet.** No new TypeScript errors (passes with a note in a project with no `tsconfig.json`).
   6. **Snapshots.** None added, updated or left unmatched.

Things to know before you run it:

- **It runs your tests**, Jest three times and Vitest at least once, so it takes a few times longer than your suite.
- **It needs a clean git checkout** and leaves the change uncommitted in your working tree. Nothing is committed or pushed unless you pass `--pr`.
- **A partial migration is still kept.** A test file that still fails stays migrated with a `// TODO(parallel-blitz)` comment saying why, and the report lists it. Run `parallel-blitz verify` after fixing it.
- **An imperfect Jest suite is fine.** Tests that already fail under Jest are expected to fail the same way, tests whose result changes between runs are left out of the comparison, and the report says what could not be checked.
- **Jest settings without an exact Vitest equivalent are left out, not guessed.** Each one gets a `// TODO(parallel-blitz)` line at the top of `vitest.config.mjs`, and the report lists it, so the result is a draft until you port it.

The design is in [docs/architecture.md](docs/architecture.md).

## GitHub Actions

```yaml
on: workflow_dispatch
permissions: { contents: write, pull-requests: write }
jobs:
  migrate:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 24 }
      - uses: shouteck/parallel-blitz/action@main
        # with:
        #   package: packages/core
```

Before the first run, turn on **Settings → Actions → General → Workflow permissions → Allow GitHub Actions to create and approve pull requests**. Without it GitHub lets the action push its branch but refuses to open the pull request.

The action opens the pull request (a draft when a gate fails). The workflow token can't push changes to workflow files, so CI files are left alone unless you pass a token with the `workflow` scope and `edit-workflows: true`.

## Requirements

- Node 20, 22 or 24+
- A TypeScript or JavaScript project using Jest 27 to 30. TypeScript projects on Jest 29 or 30 are the well-tested path; JavaScript projects and older Jest get a best-effort result, and the gates report anything that didn't carry over. With Jest 27 or 28, Vitest keeps your existing snapshot format and the executed assertion counts are not compared, because those Jest versions don't report them.
- npm, pnpm or Yarn, installing into `node_modules` (not Yarn Plug'n'Play). pnpm and Yarn need a committed lockfile; npm works without one.
- In a monorepo (pnpm, npm or Yarn v1 workspaces), run it on one package at a time
- It migrates to Vitest 4, or Vitest 3 when your CI still tests Node 18

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). New rules are admitted by measurement against real repositories; the method is in [docs/governance/rule-admission.md](docs/governance/rule-admission.md).

Merged pull requests that keep the "Migrated with Parallel Blitz" line count toward the chart above. If you removed it, add your pull request to [docs/stats/registry.json](docs/stats/registry.json).

## License

[MIT](LICENSE)

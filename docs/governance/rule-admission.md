# Rule admission: keeping the engine general as it grows

Status: v1.1, 2026-12-18 (additions, modifications and removals under one measure). Tooling: `scripts/governance/`, data: `governance/`.

## 1. Problem

Parallel Blitz turns Jest test code into Vitest test code with deterministic AST rules. Every rule we add helps the repositories that use the pattern it handles. Each rule also adds code paths, and it changes the input that later rules see. Left unchecked, that produces what we call engine deterioration:

- A rule written for one repository changes output in repositories it was never meant to touch.
- Rules start to depend on each other in ways nobody chose.
- The engine grows faster than its tests can pin it down, so behaviour drifts without anyone noticing.

This document defines how a rule earns its place in the core engine, so the engine can accept contributions (from maintainers and from anyone else) without deteriorating. Each step is measured, not judged by reviewers alone.

## 2. Model

### 2.1 The engine is a rewrite system

`transformTestSource` (`src/engine/internal/text-transform.ts`) parses a test file and applies an ordered pipeline of AST rules (42 today), which live in `src/engine/internal/rules/`, one module per rule family. Each rule rewrites the tree, may block the file, and may record context for the text passes that run after printing. Formally, this is a term-rewriting system applied in a fixed order.

Two classical properties make such a system safe to extend (Baader and Nipkow, 1998):

- **Confluence:** the result does not depend on the order the rules run in.
- **Termination:** rewriting reaches a fixed point.

Conflicts between rules show up as _critical pairs_: inputs that two rules both match and rewrite differently (Knuth and Bendix, 1970). LLVM's Alive project shows the same discipline for peephole rules in a compiler. Every rule states its precondition precisely and is verified before it is accepted (Lopes et al., 2015).

We cannot prove our rules correct the way Alive does. Instead, this document defines empirical equivalents that the tooling measures on a corpus of real test files:

| Theory                       | Our measure                                                                                      |
| :--------------------------- | :----------------------------------------------------------------------------------------------- |
| Termination / fixed point    | **Idempotence**: transforming the output again changes nothing (4.5).                            |
| Critical pairs / confluence  | **Interactions**: leave-one-out ablation shows which rules enable or suppress which (4.7).       |
| Precondition of a rule       | **Containment**: outputs change only where the new rule acts (4.3).                              |
| Rule does not disturb others | **Non-interference**: with the new rule switched off, the engine matches the base exactly (4.4). |

### 2.2 Additions, modifications and removals are measured the same way

An engine change may add a rule, modify an existing one, or remove one. The test is whether the result is correct, and every kind of change is measured by the same admission script.

An additions-only policy looks safe but fails in two ways:

- **It is not sufficient.** The pipeline is sequential, so a new rule changes the tree that every later rule sees. A pure addition can change or suppress what an existing rule does. A new helper shared with an old rule, or a new context flag, can change old behaviour even with the new rule switched off.
- **It rewards arrival order.** If the first rule for a pattern is too broad or slightly wrong, additions-only forces everyone after it to add narrower rules around it. The engine then grows a layer of exceptions, and the earliest contributor decides the shape of the core whether or not they were right.

So the policy is about measurement, not about the kind of edit:

- **The rules that exist today are grandfathered** (`status: "legacy"` in the registry). Nobody has to justify them retroactively.
- **What a change touches must meet today's bar.** A new rule, or an existing rule that a change modifies, needs documentation, a scope statement and fixtures, and its entry is marked `admitted`. A modified legacy rule is upgraded in the same pull request.
- **Every changed output must be explained by the declared rules** (containment, 4.3), and must not newly block, crash or break idempotence (4.5).
- **When existing output changes, the pull request says why the new output is correct**, citing Vitest or Jest documentation. The admission report lists every such file and writes a diff of each, so reviewers judge the actual outputs and not the description.

### 2.3 The distribution is a long tail, not a bell curve

Test-code patterns follow the heavy-tailed distribution typical of API usage in software. A small head of patterns appears almost everywhere, and a long tail appears in only a few repositories each (Baxter et al., 2006; Lämmel, Pek and Starek, 2011). Our own baseline shows the same shape (section 8).

Two consequences follow:

- Each new rule serves fewer repositories than the last. Without a cutoff, the engine chases the tail forever, and that is where deterioration comes from.
- The cutoff should be explicit and measured. A rule enters the core engine when its pattern recurs across several independent repositories (_support_, 4.2). Tail patterns are still served, through an opt-in community tier that cannot affect certified output (section 5).

## 3. Corpus

All metrics are computed on a corpus of test files, kept in three splits:

| Split     | Source                                                                                                                                                | Purpose                                                                                                 |
| :-------- | :---------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------ |
| `fixture` | `verification/fixtures/*/input` (159 files)                                                                                                           | Always available, but written alongside the rules, so it never counts as support and is never held out. |
| `train`   | Real repositories the engine was developed against: five reference suites and repositories whose migrations went upstream (`governance/corpus.json`). | Where rules are expected to fire.                                                                       |
| `holdout` | Real repositories never used to develop a rule.                                                                                                       | Measures generalisation. A change that hurts held-out repositories is overfitting.                      |

Protocol for the held-out split:

- A repository is added to `holdout` **before** anyone works on it, never after.
- Once a rule is written for it, it moves to `train`, with the date recorded in `movedToTrain`.
- New target repositories are added to `holdout` at the moment they are picked. Measuring the engine on them before any work starts gives an unbiased pass-rate estimate.

Only the manifest (`governance/corpus.json`: repository, pinned commit, optional subdirectory, split, date) is committed. `scripts/governance/corpus-fetch.mjs` downloads the test files at the pinned commit into `~/.cache/parallel-blitz/corpus`. Third-party sources never enter this repository.

Corpus v1 (2026-12-18): 18 repositories (12 train, 6 holdout) plus the fixtures, for 839 test files.

## 4. Metrics

Notation:

- _B_: the base engine (usually `origin/main`). _C_: the candidate engine.
- _S_: the scope, meaning the rules the change adds, modifies or removes. By default _S_ is the rules added to or removed from `governance/rules.json`, plus the rules whose registry entry changed. A change to an existing rule updates that rule's entry (at least its documentation or scope statement), so it is picked up automatically. `--scope` overrides the default.
- _C − S_ and _B − S_: the candidate and the base with the rules in _S_ disabled, through the engine's `disabledRules` ablation option. A rule absent from an engine is simply not run, so a removed rule is "disabled" in _C_ by definition.
- For a corpus file _f_, _X(f)_ is engine _X_'s output and blocked state for _f_.

### 4.1 Blast radius

The set of files whose output or blocked state differs between _B_ and _C_: Δ = { f : B(f) ≠ C(f) }.

A change with an empty scope declares itself behaviour-neutral (a refactor, a speed change, instrumentation), and then Δ must be empty.

### 4.2 Support

**Marginal support** is the set of files where the scope has an effect: A = { f : C(f) ≠ (C − S)(f) }. _Support (repos)_ counts the distinct real repositories in A. Fixtures are excluded, because they are written for the rule.

Marginal support is measured by ablation, not by whether the rule's code ran. A rule that runs but changes nothing has no support. This is the support notion of association-rule mining (Agrawal, Imieliński and Swami, 1993) applied to rules and repositories. It formalises our standing "sole blocker for several repos" criterion.

**Fired support** (`measure.mjs`) uses the engine's `ruleTrace` hook instead. It counts the files where a rule changed the printed tree or the transform context. It is cheaper to read across all rules at once, and it is used for the periodic health report.

**Support in base** is the same measure on the base engine: A_B = { f : B(f) ≠ (B − S)(f) }. For a modification it shows the rule's reach before and after the change. For a removal it shows what the removed rule did. A rule with no support in base (it never acts, or another rule already produces the same output) can be removed with a blast radius of 0.

### 4.3 Containment

With the scope disabled in both engines, they agree on every file: (C − S)(f) = (B − S)(f) for all f.

This works the same way for every kind of change:

- **Addition:** _B − S_ is _B_, so the check says the candidate with its new rules switched off is the base. This is non-interference: the new rules add behaviour and change nothing else.
- **Modification:** whatever the modified rules now do differently, everything outside them is unchanged.
- **Removal:** the removed rules were the only thing that changed.

It implies Δ ⊆ A ∪ A_B: every changed output is explained by the declared rules. A file that fails containment means the change reached beyond its declared rules, for example through an undeclared edit to another rule, a shared helper, or the transform context.

### 4.4 Existing output that changes

Δ restricted to real-repository files that neither engine blocks is the set of existing outputs the change rewrites. For a pure addition it is usually the files where the new rule now acts. For a modification or removal it also includes outputs users already rely on.

This is not a failure. Correct output wins, whichever rule produced it first. The admission report lists these files and writes `changes.diff` (base output against candidate output for every changed file). The pull request explains, with documentation, why the new output is correct, and reviewers read the diff.

### 4.5 Health: blocking, crashes, idempotence

- **Blocked rate:** the share of files the engine refuses.
- **Crashes:** the engine threw.
- **Idempotence:** for each file that isn't blocked, C(C(f)) = C(f).

A change may not newly block a file, newly crash, or newly break idempotence (`governance/policy.json`). Newly unblocked files are reported as a gain.

### 4.6 Held-out behaviour

Every metric above is also broken down by split. Changes on held-out files are the generalisation signal:

- A rule written for `train` repositories that also improves `holdout` (newly unblocked files, effects with no new blocking) generalises.
- A rule that blocks or breaks held-out files overfits.

### 4.7 Interactions

Leave-one-out ablation, over the files where rule _R_ has an effect:

- **Enables:** rules that act only when _R_ ran. _R_ creates their input.
- **Suppresses:** rules that act only when _R_ did not run. _R_ consumes their input.
- **Redundancy:** the files where _R_ fired, yet disabling _R_ leaves the output unchanged (another rule already produces the same result). This is the redundancy and subsumption anomaly from knowledge-base verification (Preece and Shinghal, 1994).

The interaction graph is our empirical stand-in for critical-pair analysis. A new rule with many edges into existing rules carries more risk and gets closer review. It is not rejected automatically.

### 4.8 Mutation score per rule

`rule-mutation.mjs` mutates the compiled rule function one change at a time and counts the mutants that the fixture suite and engine checks kill (Jia and Harman, 2011):

- flip `===`, `&&` and comparison operators;
- remove a negation;
- negate an `if` condition;
- drop a guard `return`.

A surviving mutant means the rule's logic can change without any test noticing, so its scope is not pinned down. A score below `minMutationScore` (0.6) is a warning, not a failure: survivors are listed (some may be equivalent mutants) and reviewers decide whether more fixtures are needed.

This is Gate 7 (mutation testing) applied to the engine's own rules.

### 4.9 Complexity ledger

Lehman's laws of software evolution say a system's complexity increases unless work is done to reduce it (Lehman, 1980).

`complexity.mjs` computes totals for `src/engine` and commits them to `governance/complexity-ledger.json`:

- files, lines and functions;
- decision points (if, conditional, `&&`/`||`/`??`, case, loops, catch);
- decision points per function;
- pipeline rules.

`pnpm verify` fails when the ledger is stale. A PR that grows the engine therefore shows the growth in its own diff. Growth above `complexityWarnPercent` per PR is a warning that asks for justification in the PR.

### 4.10 Confidence

_Confidence_ is the share of in-scope real repositories (not refused at pre-flight) where a full run of the CLI comes out green: all six gates pass and no file stops.

The corpus metrics above transform single files, so they cannot see failures that only show up when the suite runs. `confidence.mjs` clones each corpus repository at its pinned commit, runs `parallel-blitz <dir> --json` (`dir` is the package for a monorepo entry) and records the outcome, the gates passed and the first stop reason. Results are cached per engine commit and repository commit, so the base engine is measured once.

`admission.mjs --confidence` runs it for both engines. It covers train and holdout repositories alike, since it is a regression check rather than an estimate of generalization. A repository that was green on the base and is not green on the candidate fails admission (`maxNewlyFailingRepos`, 0). A repository that turns green is reported as a gain. It needs the network and several minutes per repository, so it is opt-in: run it for changes with a wide blast radius, and before releases.

### 4.11 Order dependence

The pipeline is sequential, so two rules that act on the same file may give a different result in the other order. `order.mjs` finds every pair of rules that act on a shared corpus file, reruns those files with the later rule moved directly in front of the earlier one (the engine's `ruleOrder` option), and lists the pairs whose output changes. Those pairs do not commute: they are the empirical counterpart of non-joinable critical pairs (Knuth and Bendix, 1970). Pairs that commute on every shared file can be reordered or merged freely; pairs that don't are order constraints for anyone changing either rule.

## 5. Admission policy and tiers

`scripts/governance/admission.mjs` computes everything in section 4 for a base and a candidate. It writes `report.md`, `report.json` and `changes.diff`, and gives a verdict:

| Check             | Fails admission when                                                                                                            |
| :---------------- | :------------------------------------------------------------------------------------------------------------------------------ |
| Registry          | A pipeline rule is not in `governance/rules.json`, or a new entry lacks documentation, a scope statement, a fixture, or a date. |
| Behaviour-neutral | The scope is empty and any output changed.                                                                                      |
| Containment       | With the scope rules disabled in both engines, any output differs.                                                              |
| Legacy upgrade    | A modified rule that changes output is still marked `legacy`.                                                                   |
| Health            | Any file is newly blocked, crashing, or not idempotent.                                                                         |
| Confidence        | A corpus repository that migrated green on the base no longer does (when run with `--confidence`).                              |
| Support           | (warning) Fewer than `minRepoSupport` real repositories: the rule is admissible to the community tier only.                     |
| Rewritten output  | (warning) Existing outputs on real repositories change: the PR must justify each one (4.4).                                     |
| Mutation          | (warning) The rule's mutation score is below 0.6 (when run): reviewers decide whether more fixtures are needed.                 |
| Complexity        | (warning) The engine grows by more than 1% in lines, branches or branches per function.                                         |

Only checks that protect existing users fail admission: a change may not alter outputs outside its declared rules, break a file that migrated before, or stop a repository from migrating green. Everything else is a signal the PR explains. A rule may touch any file a migration needs, including CI workflows and application config; the confidence run measures the effect on whole repositories. Thresholds live in `governance/policy.json`. `minRepoSupport` is 2 for the current 18-repository corpus and rises to 3 once the corpus passes 50 repositories.

**Tiers:**

- **Core:** passes every check, including support. It runs by default, and its output is certified by the Seven Gates.
- **Community:** passes every check except support. These are tail patterns. They run only when a user opts in with `--rules <file>`, an ES module that exports `rules`, an array of `{ id, transform(root, { j, filePath }) }`. Community rules run after the core rewrites and before unsupported patterns are reported and imports are assembled, so they can handle a pattern the core would otherwise block. They are traced and ablated like core rules, a rule that throws blocks its file instead of crashing the run, and the run's report carries an "Uncertified" notice naming them. When a community rule's support grows (new corpus repositories exhibit its pattern), it is promoted to core through the same admission script. This is how the engine serves the tail without the tail shaping the core.

A change to an existing rule keeps the rule's tier: support decides the tier of new rules, and moving an existing rule between tiers is a change of its own.

The core is the head of the distribution, defined by measurement and not by taste. Everyone else is served, but cannot move the core without evidence.

## 6. Contribution workflow

1. **Fixture first.** Reduce the failing case to a fixture: a minimal input and the expected output, as in `verification/fixtures`. The contributor's own repository is never needed.
2. **Rule and registry entry.** Choose the change that gives the correct result:
   - a **new rule**, scoped to the exact situation it fixes;
   - a **change to an existing rule**, when that rule is wrong or too narrow for the situation (widening, narrowing, or correcting it);
   - a **removal**, when a rule never acts or another rule already produces its output (4.2, 8).

   Then update `governance/rules.json`. A new or modified rule has `status: "admitted"`, the documentation it relies on (Vitest or Jest docs, or an official migration guide), a scope statement, its fixtures, and the date. A removed rule's entry is deleted with it.

3. **Complexity.** Run `node scripts/governance/complexity.mjs --write` and commit the ledger.
4. **Admission.** Run `node scripts/governance/admission.mjs --base origin/main` (and `rule-mutation.mjs --rule <name>` for each new or modified rule), then paste `report.md` into the PR. When existing outputs change, explain each in the PR and attach or link `changes.diff`.
5. **Verify-all** as for every change.
6. **Review.** Look at the rewritten outputs in `changes.diff`, the interaction edges, the held-out changes, and the complexity growth, which are the parts that need judgement. When two proposals for the same pattern compete, the one with the better measured result wins (correct output, wider support, fewer blocked files, smaller complexity growth), not the one that arrived first.

Behaviour-neutral changes (refactors, speed work, instrumentation) run the same admission with an empty scope and must show a blast radius of 0.

## 7. Tooling reference

| Command                                                                                                | What it does                                                                                          |
| :----------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------- |
| `pnpm governance:corpus`                                                                               | Fetch or refresh the corpus cache from `governance/corpus.json`.                                      |
| `pnpm governance:admission -- --base origin/main [--scope r1,r2] [--interactions] [--mutation m.json]` | Admission report for the working tree (or `--candidate <ref>`).                                       |
| `pnpm governance:measure -- [--interactions] [--json out.json]`                                        | Health and per-rule fired support for one build. With `--interactions`, the full leave-one-out graph. |
| `pnpm governance:mutation -- --rule <name> [--json out.json]`                                          | Mutation score of one rule.                                                                           |
| `pnpm governance:registry [-- --sync]`                                                                 | Check the registry against the pipeline (`--sync` adds missing rules as legacy).                      |
| `pnpm governance:complexity [-- --check / --write]`                                                    | Compare against, check, or rewrite the complexity ledger.                                             |
| `pnpm governance:order -- [--json out.json]`                                                           | Rule pairs whose result depends on pipeline order (4.11).                                             |
| `pnpm governance:confidence -- [--engine <ref>] [--split holdout\|train\|all]`                         | Full CLI runs on pinned corpus repositories (4.10). Needs the network.                                |

Implementation notes:

- **Engine hooks.** `TransformOptions.ruleTrace`, `disabledRules` and `ruleOrder` are observation, ablation and reordering hooks; `communityRules` is the opt-in rule-pack hook. When none is set, the pipeline runs exactly as before. `verification/engine/rule-trace/check.mjs` locks that, and the instrumentation's own admission run showed a blast radius of 0 across all 839 corpus files.
- **Builds.** `--base` and `--candidate` refs are built once into `~/.cache/parallel-blitz/builds/<sha>` as detached worktrees. Base measurements are cached per engine commit and corpus hash.
- **Cost.** Measurements run in worker threads. An admission run takes a few minutes and uses every core.
- **Scope of measurement.** Measurements use `transformTestSourceForCheck` with the same options for every build. Rules that depend on repository facts (for example default-import mock exposure) fire less here than in a full run. See section 9.

## 8. Baseline (2026-12-18, the engine just before 0.1.0)

- **Corpus:** 839 test files (159 fixture, 214 train, 466 holdout).
- **Health:** 26 files blocked (3.1%: 8 fixtures that are meant to block, 18 holdout files), 0 crashes, 0 non-idempotent outputs.
- **Instrumentation:** admission of the tracing and ablation hooks against `origin/main` with an empty scope gave a blast radius of 0, so the change is behaviour-neutral.
- **Fired support is long-tailed.** Three rules act on most files: `rewriteVitestImports` (794 files), `rewriteJestMemberApi` (331) and `rewriteJestGlobalsImports` (86). Most rules act on fewer than 10 files.
- **Rules that never fire on the corpus:** `rewriteBuiltinMockSpecifierParity`, `rewriteConciseMockReturningHooks`, `rewriteAutomockReassignments` and `rewriteDescribeBodyRequireActual`. They rely on repository facts or on patterns the corpus does not contain yet. They stay for now: their fixtures are their evidence, and they are on a watch list. If the corpus grows past 50 repositories and they still never act, they are candidates for removal through admission.
- **Interactions** (leave-one-out over the 38 rules that fire): no rule is fully redundant, and there are 33 enable or suppress edges.
  - Most edges are the expected ordering dependencies. `rewriteJestMemberApi` turns `jest.*` into `vi.*` and so enables 15 later rules (the mock-factory rules match `vi.mock`). Every rule that handles a pattern suppresses `reportUnsupported`, which would otherwise block the file.
  - One finding: `rewriteRequireActualFactories` is redundant on 13 of the 14 files where it fires. When it is disabled, `rewriteRequireActualFactoryExpressions` (which it otherwise suppresses) produces the same output. That is a subsumption pair in the sense of 4.7. It is not urgent, because the output is the same either way. The next change to either rule should consider merging the two.
- **Validation of the admission script:** two throwaway candidates on top of this branch.
  - A toy rule (`toBeTruthy()` to `toBe(true)`) passed: blast radius 30, support 30 files across 8 real repositories, containment and non-interference clean.
  - The same toy rule plus a silent edit to an existing rule (`rewriteGlobalFailCalls`) failed. Containment and non-interference both named exactly the 4 files that use `fail()`.
- **Mutation:** `rewriteGlobalFailCalls` scored 1.0 (6 of 6 mutants killed by the fixtures).

**Phase 2 measurements (2026-12-18, engine 1456939):**

- **Order dependence:** 139 rule pairs act on a shared corpus file, and 44 of them change output when swapped. Nearly all involve the two hub rules: `rewriteJestMemberApi` must run before the mock-factory, timer and hoisting rules (they match `vi.*`), and every rewrite must run before `rewriteVitestImports` assembles the import list. Both are designed constraints. The remaining pairs act on 1 to 3 files each and are listed by `pnpm governance:order`; anyone changing one of those rules should check its partner.
- **Mutation scores** (40 mutants each, the largest rules by code size): `rewriteVitestImports` 0.93, `rewriteSyncRequireActualViaBeforeAll` 0.90, `rewriteTopLevelRequireMock` 0.88, `rewriteDoMockBuiltinOriginal` 0.78 and `rewriteRequireImports` 0.45. `rewriteRequireImports` is weakly pinned: 22 mutants survive, so its fixtures miss many ways it could change. It is the first candidate for new fixtures, and any change to it deserves a close review.
- **Confidence:** all 6 holdout repositories are refused by the CLI at their pinned commits (two ask for Node versions this run cannot use, ^25.5 and 16.x; Jest 26; a testRegex with no exact Vitest form; a yarn-chained test script; a workspace root). Full-run confidence therefore runs over the whole corpus, train included (4.10).

The full baseline with the interaction graph is produced by `pnpm governance:measure -- --interactions --json governance-report/baseline.json`.

## 9. Limitations and threats to validity

- **Single-file view.** Corpus metrics transform single files without repository facts and without running tests. They catch structural deterioration (leaks, interference, blocking, idempotence) but not runtime behaviour. The fixtures, the Seven Gates, and confidence (4.10) cover that.
- **Corpus size.** 18 repositories are enough to catch leaks, but too few to estimate support for rare patterns precisely. Growing the corpus is part of normal target work: every new target repository is added to `holdout` before work starts.
- **Order.** `order.mjs` swaps each co-firing pair once. Order dependence between rules that never act on the same corpus file, or that only shows under a longer reordering, is invisible.
- **Trace granularity.** Tracing is per rule. A rule that handles several sub-patterns reports as one.
- **Equivalent mutants** inflate the survivor count. Survivors are reviewed, not auto-failed below the threshold.
- **Held-out leakage.** Held-out repositories stay held out only if the protocol in section 3 is followed. The `added` and `movedToTrain` dates make that auditable.

## 10. Roadmap

Done: confidence on held-out repositories (4.10), community rule packs (section 5), order dependence (4.11). The admission report runs locally (`pnpm governance:admission`); the repository has no CI for now.

Next:

1. **Corpus growth** to 50+ repositories, stratified by stack (plain Node, React Testing Library, heavy mocking, fake timers, snapshots, monorepo packages). Then raise `minRepoSupport` to 3.
2. **Confidence in CI** once the corpus runs fit a hosted runner's time limit.
3. **Mutation scores for every rule.** Run `rule-mutation.mjs` across the registry and record each score, so changes to a weakly pinned rule are flagged in review.

## References

- Agrawal, R., Imieliński, T., Swami, A. (1993). Mining association rules between sets of items in large databases. SIGMOD.
- Baader, F., Nipkow, T. (1998). _Term Rewriting and All That_. Cambridge University Press.
- Baxter, G. et al. (2006). Understanding the shape of Java software. OOPSLA.
- Jia, Y., Harman, M. (2011). An analysis and survey of the development of mutation testing. IEEE TSE 37(5).
- Knuth, D. E., Bendix, P. B. (1970). Simple word problems in universal algebras. In _Computational Problems in Abstract Algebra_.
- Lämmel, R., Pek, E., Starek, J. (2011). Large-scale, AST-based API-usage analysis of open-source Java projects. SAC.
- Lehman, M. M. (1980). Programs, life cycles, and laws of software evolution. Proceedings of the IEEE 68(9).
- Lopes, N. P., Menendez, D., Nagarakatte, S., Regehr, J. (2015). Provably correct peephole optimizations with Alive. PLDI.
- McKeeman, W. M. (1998). Differential testing for software. Digital Technical Journal 10(1).
- Padioleau, Y., Lawall, J., Hansen, R. R., Muller, G. (2008). Documenting and automating collateral evolutions in Linux device drivers. EuroSys.
- Preece, A. D., Shinghal, R. (1994). Foundation and application of knowledge base verification. International Journal of Intelligent Systems 9(8).

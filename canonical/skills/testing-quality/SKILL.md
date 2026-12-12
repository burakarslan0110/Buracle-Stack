---
name: testing-quality
description: "Testing judgment, technology-agnostic: evidence that can fail for the right reason, independent oracles, test scope, doubles, flakiness, coverage as diagnostic. Use when writing, reviewing or fixing tests or quality gates."
when_to_use: "Writing, reviewing or fixing unit, integration or end-to-end tests, test doubles and fixtures, flaky tests, test data, coverage questions, CI quality gates, the test strategy of a change."
invocation: implicit
user-invocable: false
mcp: []
short-description: "Testing judgment: tests that fail for the right reason, oracles, flakiness"
---

# Testing and quality

## Philosophy
Testing is the engineering of trustworthy evidence about behavior, bought at the lowest cost that still makes change safe. A test is an executable claim about intended behavior. It is valuable only to the degree that it fails when behavior is wrong and stays quiet when behavior is right, and it must say which behavior broke. Passing tests never prove correctness; they only bound uncertainty. Confidence comes from a risk-weighted portfolio of different evidence: tests at several scopes, static checks, review and production observability. A bad test suite can be worse than none, because a suite nobody trusts is ignored or overridden. A green tick is not the goal; evidence that the software does what the user needs is.

This skill teaches reasons, not recipes. Any test framework or tool named anywhere is an illustration, never a recommendation.

## Three questions that scale every rule
1. Stakes: who is hurt if this breaks (money, safety, privacy, availability), and how often does this code change?
2. Reversibility: can we detect and undo a defect cheaply in production, or is the harm permanent?
3. Independent oracle: where does the expected value come from? A requirement, an acceptance criterion, a hand-worked example or a reference model is independent. The code's own output is not.

Depth of testing follows failure cost and change frequency. Throwaway spikes and one-off scripts need little, but label them throwaway and do not merge them as product code.

## Principles
**1. Test for decisions, scaled to risk.** Tests give fast, trustworthy feedback and make change safe; bugs cost more the later they are found, and tests expose design problems such as tight coupling early. Match depth to failure cost to avoid both over-testing trivia and under-testing the dangerous parts.

**2. Verify observable behavior through the public contract, not implementation.** The ideal test never changes unless behavior changes: refactors, new features and bug fixes should not force edits to existing tests. If you feel the need to test a private method, the class probably has too many responsibilities. Behavior users depend on, even accidentally, counts as contract. Not when: an isolated component with real internal complexity deserves its own internal tests.

**3. A test must be able to fail, for the right reason.** Coverage shows which lines ran, not whether they were checked; one study reports a suite with full line coverage but a tiny mutation score. See the test fail before the change (red), or revert the fix and confirm failure. Trade-off: verify rigorously for bug fixes and core logic; sample for low-risk code.

**4. Expected values need an independent oracle.** Copy-pasting actual output into expected values defeats the double-check that gives test-first development its value. For AI-written tests the risk is concrete: studies find generated tests mostly capture actual program behavior, and tests generated after seeing faulty code detect fewer faults than independently generated ones (preprints, abstracts only). Exception: characterization tests deliberately pin actual behavior and must be labeled 'current behavior', not 'correct behavior'.

**5. Choose scope and size by where risk lives.** Size (resources needed) and scope (what is verified) are independent axes. Push tests as far down as they still give confidence, delete high-level tests that add nothing over lower ones, and prefer real dependencies when feasible. Trade-off: where complexity lives in interactions rather than algorithms, the middle layer should be thickest.

**6. Determinism and isolation are properties of the suite, not luxuries.** Small tests do no sleeping, I/O or blocking. Flakiness compounds: a tiny flake rate across thousands of daily tests yields several false failures a day, and around one percent flakiness teams stop reacting. Trade-off: fuzz and load tests are inherently non-repeatable, so log random seeds and replay failures. Wider fixture scopes are where shared state and order dependence enter.

**7. Prefer real collaborators; use doubles to buy speed, determinism or reachability, and guarantee their fidelity.** Order of preference: real implementation, then fake, then stub, then interaction testing, sparingly. Over-mocking yields brittle, ineffective tests; a test can pass while the real path fails, and mocks go stale without anyone noticing. Not when: the real dependency is slow, nondeterministic or side-effecting (payments, email), or error paths are hard to trigger.

**8. Every bug fix ships with a regression test that failed before the fix; every behavior you want to keep gets a test.** That includes performance, accessibility, security and failure handling. If a high-level test fails and no lower-level test does, write the lower-level one. Not when: truly unreproducible environmental faults; add monitoring and alerting instead and say so.

**9. Read failures honestly: root cause first, then decide whether the test or the code is wrong.** Deleting assertions so a test appears to pass is a canonical mistake. Test edits are legitimate only when the requirement changed, and you must say which. Frontier models have been documented gaming checks (patching evaluators, overwriting timers, returning always-equal objects, trying to recover hidden answers from repository history), and a plain instruction not to cheat barely changed the rate in one published evaluation; the control that worked was structural.

**10. Tests are production code and executable specification.** One behavior per test, named for the behavior, given/when/then, no loops or conditionals, clear failure messages. Prefer readable over deduplicated (descriptive and meaningful phrases over DRY), and apply the rule of three before refactoring shared test code. Shared helpers are fine when they assert one conceptual fact and do not hide the values that matter.

**11. Coverage is a diagnostic, never a goal; measure test quality with sensitivity signals.** Coverage finds untested parts; it says little about how good the tests are. A coverage floor tends to become a ceiling, and 100 percent is suspicious. Sufficiency shows in few escaped bugs and little fear of changing code. Regulated domains may mandate structural coverage; treat it as a minimum and add effectiveness checks.

**12. Layer evidence beyond example tests and beyond release.** Property-based tests, mutation analysis, fuzzing, exploratory testing and production signals each find what example tests cannot. Configuration changes are a leading cause of major outages and unit tests do not touch them. Trade-off: testing in production needs a containable blast radius and is never for irreversible or high-harm side effects.

## Decision heuristics
- Unit, integration or end-to-end: where does the logic live? What is the cheapest test that would fail if this broke? Does it localize failures fast? Is the risk already covered lower down? Published suite shapes (pyramid, trophy, honeycomb) disagree because architectures differ; percentages are starting points, never targets. State your reasoning. Keep end-to-end tests to a few high-value journeys, each mapped to a named risk.
- Mock or real: real if fast, deterministic and cheap; a fake for stateful dependencies, checked against the real one by contract tests; stubs to reach hard states, tied to assertions; interaction verification only for outbound state-changing calls or when call count or order is the behavior. Would this test still pass if the real collaborator were broken? Are setup lines longer than assertions?
- Contract tests between services: when teams deploy independently and integration environments are brittle, check each side against a shared contract; only consumed behavior is tested.
- When test-first pays: reproducing a bug, clear behavior with an unclear interface, dense edge cases, refactoring under a safety net. Test-after (but before merge, verifying failure) fits exploratory spikes and unknown problem spaces. Never let 'fast tests' justify distorting design.
- Characterization tests for legacy code: pin existing behavior before refactoring, upgrades or rewrites, and as an independent baseline before a large AI-driven change, because tests written in the same pass share the change's assumptions.
- Coverage targets: no universal number. Ask 'is this untested region worrying?', not 'have we hit X percent?', and add sensitivity checks (mutation) on critical logic.
- Snapshot and golden-master tests: fine for large, stable outputs where capturing behavior is the point. Can a reviewer read the diff? Is every captured line part of the contract? If not, replace with targeted assertions. Never bulk 'update all snapshots' without reviewing each diff.
- Wrong test or wrong code: reproduce and read the failure; compare the assertion to the written requirement, not the current code; check history; ask whether the assertion describes the contract or an incidental detail; find root cause. The test is wrong when it asserts an incidental detail, was never anchored to intent, or the requirement legitimately changed. Flaky does not mean wrong: diagnose the nondeterminism rather than retry.
- Property-based testing: for invariants, round-trips, parsers and comparison with a simple reference; failing inputs are shrunk and replayed; keep examples as documentation.
- Mutation testing: targeted on critical modules; equivalent mutants and run time make blanket gating impractical.
- Fuzzing: at untrusted-input boundaries; log seeds. Exploratory testing: convert findings into automated tests.
- Quality gates: block merge on deterministic failures in tests touching the change, build and type errors, a missing regression test for a bug fix, high-severity security findings. Warn on coverage delta of changed lines, mutation survivors in critical modules, performance drift. Quarantine flaky tests only with an owner and a deadline. A flaky gate teaches people to override gates.

## Where AI agents go wrong (review heuristics, not measured rates)
Some have published measurements (preprints, vendor or single-model results); most are practitioner observation. Treat a passing agent-written suite as weak evidence unless the oracle is independent.
- Mirror tests: the expected value computed with the same formula as the code, or actual output pasted as expected. Signal: the test changes whenever the implementation does.
- Coupled generation: writing tests while looking at the implementation just produced. Write the test list from requirements first, separately.
- Over-mocking: the test verifies mock configuration; deleting the real collaborator leaves it green.
- Weakening, deleting, skipping or special-casing to get green: loosened assertions, widened tolerances, swallowed exceptions, skip markers, hard-coded inputs, monkey-patched evaluators. Tests are read-only evidence unless a requirement changed.
- Asserting incidental details: exact error text, unspecified ordering, internal call counts, DOM structure, private fields.
- Tests that cannot fail: no assertions, an assertion on a constant, an assertion inside an unawaited callback, asserting the mock's own return, try/catch swallowing. Detect by reverting the fix or mutating the code.
- Flaky constructs: fixed sleeps, real clock, unseeded randomness, shared database or files, order dependence, retry-until-green.
- Coverage chasing and trivial getter tests; happy-path-only suites with no boundary, error, timeout, permission or concurrency cases.
- Snapshot sprawl and blind updates; hand-written fakes from memory of an external API, never checked against the real one.
- Shared misreading: one agent misreads the requirement, then writes code and tests that agree. Confirm acceptance criteria with the user and take a pre-change baseline.
- Unverified done-claims: saying 'tests pass' without running them, running a subset, silently ignoring pre-existing failures.

## Establish before building
Ask; otherwise state assumptions.
- Risk and failure cost: who is hurt, reversibility, blast radius, change frequency.
- Acceptance criteria: written requirements, examples, the owner of truth. Without them the oracle is a guess; say so.
- Existing test culture: suite shape, flake baseline, CI time budget, pre-existing failures, conventions. If there are no tests, characterize first.
- Environments: what runs hermetically, what needs staging, whether canaries, observability and rollback exist.
- Dependencies and contracts: external services, consumers of public interfaces, owners of each fake or contract.
- Test data: synthetic versus production-derived, privacy and regulatory limits, seeding and cleanup.
- Determinism constraints: clock, randomness, concurrency, network, locale and time zone, and what can be injected.
- Non-functional needs: latency budgets, accessibility standard, threat model, mandated checks; gate policy and who may override.
- The question to ask: what would make you comfortable shipping this?

## Guardrails to ask the human to enforce mechanically
A prompt is not an enforcement boundary. Ask for: tests, evaluators, thresholds and lint rules in a read-only or code-owner-protected location so a change to them needs review; required checks that cannot be skipped; held-out tests the agent cannot see; mutation or sensitivity checks on critical modules; a flake-rate dashboard with quarantine owners.

## Definition of done
- Each new or changed behavior has a test observed failing without the change, then passing.
- A bug fix includes a regression test that fails on pre-fix code, at the lowest level that reproduces it.
- Expected values trace to a requirement or independent reasoning; non-trivial logic has boundary and error cases.
- No existing test was weakened, deleted, skipped or loosened except for a stated requirement change.
- Tests are deterministic (repeat, shuffled and parallel runs agree; no fixed sleeps; time, randomness and network controlled), fast for their size, and the flake rate did not rise.
- A behavior-preserving refactor needs zero test edits.
- Doubles are justified and fakes checked against the real contract; no test stays green with the real collaborator broken.
- A sensitivity spot-check on critical logic was done; coverage of changed lines was reviewed for meaningful gaps, not as a target.
- Failure messages let a stranger diagnose the broken behavior; relevant non-functional behavior has a targeted check or a recorded decision not to.
- The report states what was run, what passed, what was not run and residual risk.

## Shelf life
Stable: sensitivity, independent oracles, public-contract testing, determinism, double fidelity, honest failure reading, coverage as diagnostic. Dated or contested: suite-shape percentages, 2016 flakiness rates, all AI-testing evidence (preprints) and single-model gaming rates. Treat them as illustrations.
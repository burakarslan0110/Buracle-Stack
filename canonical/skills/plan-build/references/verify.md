# Verify phase (feature)

Outcome: the plan is VERIFIED on evidence, or it goes back to implement with the gaps written down, or it is handed back at the budget's cap. Tests passing is necessary, never sufficient: the real program must show the behavior.

Two rules keep this phase short. **Evidence is reused:** a row recorded in implement stands while no file it covers changed since. **The final tree is proven once:** every code fix (review findings included) lands first, then one final run covers all of them together. Evidence about code that changed afterwards is no evidence.

## V0. Setup

1. `buracle plan status --json`: status COMPLETE. If `phase` is not `verify`, run `buracle plan set phase verify`. Mark the phase: `buracle flow phase verify`. Re-read the whole plan. Read the `Budget:` line: the fix rounds and review launches left.
2. Worktree run: work and run commands under the worktree path (`buracle worktree detect --json`).
3. Scope: `buracle review-scope --json` (add `--slug <slug>` in a worktree run). It returns `mode`, `base_ref`, `diff_range` and possibly `warning`. A `warning` means the diff is probably wrong or empty (uncommitted worktree changes, wrong base): resolve it before anything else, because every later check reads this diff. When the warning says no default branch was found, or that HEAD is the default branch, re-run it with `--base <ref>` naming the branch or commit this run started from (a branch made with `buracle worktree branch` records its base, so review-scope already uses it); never assemble a range by hand.
4. Plan against diff: `buracle plan audit --json` (same `--slug` and `--base` as step 3) compares every task's Files with the diff. Exit 0: the diff matches. Exit 2: each warning (`unimplemented`, `delete-pending`, `rename-mismatch`, `unplanned`, `inventory-open`; `buracle plan --help` explains them) is missing work or an unexplained file. An existing Test path the diff leaves alone is only `info`: fine when the task only runs that test.

   Work that is missing is a gap (V7). A file you changed without a reason on record gets a Deviation entry, or you undo your own change. Never revert a file this run did not change: in `working-tree` mode the diff can include the user's own edits. Name those in the report and leave them out of `changed_files`.
5. Your todo tool: one item per step V1 to V9.

## V1. Launch the changes review

Launch the `changes-review` agent with your subagent tool, in the background when the harness supports it, using the input block from SKILL.md (*Review agents*): `plan_file`, `slug`, `base_ref`, `diff_range`, `worktree_path` (worktree runs), `changed_files`, `audit` (the V0 audit result: "clean", or its warning lines), `test_commands` (the full checks), `evidence` (the `## Evidence` rows from implement), and `user_request` if you still have it verbatim. Record it at once: `buracle plan review start --role changes --handle <the agent's id or session id>`. The same holds for every other reviewer of this diff, such as one the user asks for in another terminal or on another model: launch it now, on the same diff, and record it with `--also`. With `reviews.companion` not `off`, start the second opinion too (SKILL.md, *Review agents*, `--role changes`). Run V2 while they work; collect the reports in V3.

The run launches this review once. A second verify pass after a fix round does not launch it again: it gets the scoped re-review of V3 when its fixes added a code path.

**Review off** (`reviews.changes: false` in `buracle config get plan`; a Bugfix plan ignores it, see [bugfix-verify.md](bugfix-verify.md) BV1): do not launch it. In V3, review the diff yourself against the concerns in changes-review's instructions (plan deviations, correctness, regressions, error handling, security, tests, docs) and add "independent review off (plan.reviews.changes)" under `## Unverified`.

## V2. Cheap checks

These read the diff; none of them runs the suite again.

- Diff hygiene, using `rg` scoped to the changed files: no `BURACLE-DEBUG`, no stray debug prints, no tests you focused or skipped (`.only`, `.skip`, `xit`, skip markers), no commented-out code blocks, no secrets, no new `TODO` or `FIXME`.
- Size: a changed source file over about 800 lines gets a note; over 1,000 lines, split it or justify it.
- Docs: if user-facing behavior, CLI flags, configuration or an API changed, the README, docs or help text changed with it.
- Shortcuts: `rg -n "SHORTCUT:"` over the changed files. Each marker names its limit and what should trigger the upgrade; a marker without both is a gap. List every marker under `## Follow-ups`.
- Tests against the plan: each `New test:` behavior has its test, and no test checks unchanged behavior, a constant, text or a mock of the code under test.

## V3. Review triage

Collect the changes-review report (wait for it if it is still running) and validate it (SKILL.md, *Review agents*); collect the second opinion too when one runs. Then, for both reports alike:

- Check each finding against the code before acting; reviewers can be wrong.
- **In scope** (the file is listed in the plan's tasks or Deviations, or this run changed the line): fix every `must_fix` and `should_fix` now, together with your V2 notes. After each fix, run only the tests that cover the changed lines. V6 runs the full checks once for all fixes together.
- **Out of scope:** do not fix it; list it under `## Follow-ups`.
- **Truths:** a `failed` truth is a gap until fixed. Every `unverified` truth must be settled by your own evidence: note which V4 or V5 row will settle it. A truth nobody settles goes to `## Unverified`.
- Decline a finding only when it is wrong or conflicts with the approved plan, and write the reason under `## Review Notes`.
- **Scoped re-review:** only when a fix added a function, an API or a code path, and only while the budget has a review launch left: record it with `buracle plan review start` and launch changes-review once more with `changed_files` set to the files those fixes touched and `focus: the fixes for <finding titles>`, and triage it the same way. The second opinion does not run again. A fix that added no code path gets no re-review.
- Record the collected review once the fixes are in: `buracle plan review done --role changes --verdict <pass|needs_changes|incomplete>`. A later stale-review warning from `approve-result` or `verify` needs a re-run only when the later change added a code path; otherwise say in the report why it needs none.

From here on the code is final. A later fix (a failing scenario, a DoD gap) runs the tests that cover it, and V6 covers it.

## V4. Run the real program

Run each changed surface once, on the final code, with the evidence the *Verification* table of the working rules names for it (the `buracle` skill, `references/working-rules.md`): a CLI with realistic arguments and one error case, an API on a running server with one invalid request, a UI in chrome-devtools with one empty or error state, a job by its effect and logs, a migration on a copy with its rollback. A task whose `Verify:` row already exercised the surface that way, on files that have not changed since, is that surface's evidence: point at its row.

**Prove you are running the new code.** Before starting a server, check that its port is free (`lsof -i :<port>`): a busy port means an old process would answer. Stop it if this run started it, otherwise use another port. Rebuild and restart, then confirm through something only the new code produces (a new field, a log line, a version string). Evidence from a stale process is no evidence.

Never point at production or shared environments without the user's explicit permission.

## V5. E2E scenarios

Run each `SC-n` scenario from the plan once against the running program; UI scenarios go through chrome-devtools, one at a time in your own session. With 2 or more non-UI scenarios, give each to a read-only lane with the program's address and the scenario text (SKILL.md, *Lanes and documents*), and check one of their transcripts yourself. Record the outcome:

```markdown
## E2E Results
| Scenario | Result | Evidence |
|---|---|---|
| SC-1 | pass | 100× 200, then 429 with Retry-After: 37; key B 200 (curl transcript in Evidence) |
```

A failing scenario is in scope: fix it, run the tests that cover the fix, and re-run that scenario once. Still failing: it is a gap (V7).

## V6. Final run and DoD audit

1. **Final run.** On the final tree, run the long checks the plan deferred to the end, always, and the full checks once: the full test suite, the type check, lint and the build. Record each as an `## Evidence` row and count the run with `buracle plan budget --full-check`, which records the tree it proved. Skip the full checks only when `buracle plan budget` prints `Tree: unchanged since the full-check run` of the last wave; git's status and diff stat do not show a committed edit. A V4 or V5 row recorded before a later fix that touched its surface is re-run, or marked "superseded" with the new row next to it.
2. **DoD audit.** Check every DoD bullet of every task, and the plan's "Done when" lines, against the evidence you now hold. Add one row per mitigation in `## Risks` (the code or check that shows it is in place; an accepted risk or "None." needs no row) and one row per `## Inventory` row (the test or run that shows the old behavior still works where its task keeps it):

```markdown
## DoD Audit
| Task | Result | Evidence or gap |
|---|---|---|
| 1 | met | Evidence rows 1–3, SC-1 |
| Risk: the migration is reversible | met | Evidence row 6: the down migration restores all 120 rows |
```

Then settle each `unverified` truth from V3 with the row that covers it, or move it to `## Unverified`.

## V7. Decide

Everything green: the user's code notes and the result review below, then V8. Otherwise:

1. Add or extend `## Gaps` with one line per failure, prefixed with the iteration: `- Iteration 1: SC-2 fails, 429 missing Retry-After (Evidence row 7)`.
2. **Budget left** (`iterations` below the size's fix rounds in `buracle plan budget`): append fix tasks at the end of `## Tasks` (`### Task N: Fix …`, with Files and a DoD that ends in `Verify:`), raise `iterations` by one (`buracle plan set iterations <n>`), run `buracle plan set status IN_PROGRESS` and `buracle plan set phase implement`, and continue with [implement.md](implement.md). No user prompt is needed. The next verify pass re-checks only what the fix tasks touched, then V6 once.
3. **At the cap**, or when closing a gap needs a product decision: hand back. `buracle plan pause --kind decision --reason "budget: <the open gaps>"`, show the gaps with their evidence, and ask: one more fix round / accept them as known issues (they move to `## Unverified`) / stop. One more round is the user's grant, never yours: record it with `buracle plan budget --grant`, which raises the limits by one round and ends the stop guard's hand-back note, then go back to step 2.

### The user's code notes

The user may pin notes to changed lines in the review page (`/brain review`). Before the result review, and again after the user answers it, run `buracle plan notes --kind code --json` (add `--slug <slug>` in a worktree run). Each open note is a required change at its file and lines; a note on a file this run did not change is a question for the user. Fix each one, run the tests that cover it and record them in `## Evidence`, then mark it with `buracle plan notes --done <id>[,<id>]`. No notes is never an approval. This check always runs before V8: the merge removes the worktree the notes point at.

### The result review

While `plan.resultApproval` is on (the default), the user reviews the verified result before anything is merged or marked verified. This is the one planned stop between the approved plan and VERIFIED; `buracle plan verify` refuses until the approval is recorded.

1. `buracle plan pause --kind decision --reason "result review"`.
2. Show at most 15 lines: what changed, the checks that passed (command → result), the runtime evidence, `## Unverified`, the review findings you declined and the `Budget:` line. In a worktree run, put the V8 merge choice into the same structured-question tool call.
3. Ask with your structured-question tool: approve the result (recommended) / request changes / I will test it first.
   - Approve: `buracle plan approve-result` (it ends the pause), then V8 and V9.
   - Request changes (in the reply, or as notes on the review page; read them as above): `buracle plan resume`. Make a small in-scope fix and run the tests that cover it; send anything larger through the loop back above. The edit makes the final run stale (`buracle plan budget` says `Tree: changed`), so run V6 step 1 again after the last edit, then ask again from step 1. `approve-result` and `verify` warn while the tree changed after the last full-check run.
   - Test first: keep the pause and end the turn; ask again when the user reports back.

Only an explicit approval of this result counts. A bare "continue", silence or green checks are no approval, and Buracle Stack keeps the pause on a bare "continue".

## V8. Worktree merge

Worktree runs only, before marking anything verified (a run on a branch made with `buracle worktree branch` has nothing to merge; the report names the branch):

1. Commit everything in the worktree; `git -C <worktree> status --porcelain` must print nothing.
2. If the result review already took the merge choice, act on it. Otherwise `buracle plan pause --kind decision --reason "merge decision"`, show the summary from `buracle worktree diff <slug> --json` and ask with your structured-question tool: squash-merge into the base, then remove the worktree and its branch (recommended) / keep the worktree for manual review / discard the work. Then `buracle plan resume`.
3. Squash-merge with git in the main checkout, on the base branch (the CLI does not merge): `git merge --squash <branch>`, then `git commit` with a message of your own. Then:
   - **Merged**: the post-merge check below, then `buracle worktree cleanup <slug>` (after the merge it needs no `--force`).
   - **A conflict or an error**: undo the attempt with `git reset --merge`; never stash or discard the user's own changes. If the base moved on, merge it into the worktree branch (`git -C <worktree> merge <base>`; never rebase), resolve conflicts in files this run changed, re-run the checks and retry once; otherwise pause and ask. Never clean up in this state.
4. **Post-merge check.** `git diff --quiet <branch> HEAD` exits 0 when the merged tree is the tree V6 proved: record "post-merge: same tree as the final run" and run nothing more. Exit 1 (the base moved on): the full checks once in the main checkout plus one smoke run of a changed entry point, as `## Evidence` rows marked post-merge, counted with `buracle plan budget --full-check`. A failure is fixed on the base branch as a separate commit (`fix: post-merge regression from plan-build/<slug>`), then the failing check runs again. Do not verify before all of them are green.
5. Keep: leave the worktree; the report names the branch and path. Discard: confirm a second time, then `buracle worktree cleanup <slug> --discard`, `buracle plan unregister` and `buracle flow end --outcome cancelled`. A discarded plan is not VERIFIED.

## V9. Mark verified

Only when `## Evidence` (with the final run, and the post-merge row after a merge), `## E2E Results` and `## DoD Audit` are complete and green, or the user accepted the listed gaps:

1. Write `## Unverified`: each check you could not run, why, and the risk it leaves. Write "none" if there is nothing.
2. `buracle plan verify`
3. Notification, memories and the final report: SKILL.md, *Done means*.

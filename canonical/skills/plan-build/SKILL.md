---
name: plan-build
description: >-
  Plan-driven development through a plan file in docs/plan-build/: explore and clarify, write and
  review the plan, get approval, implement task by task with TDD, then verify with real
  evidence until the plan is VERIFIED. Covers features and bugfixes (behavior contract,
  reproduce first, root-cause fix). Also pauses, resumes or continues an existing plan.
  Run only when the user explicitly asks for plan-build.
when_to_use: >-
  The user invokes plan-build by name, passes a docs/plan-build/*.md file, or asks to write a plan and
  implement it, or to continue a plan.
invocation: explicit
argument-hint: "<task | docs/plan-build/<file>.md | pause | resume> [--worktree | --new-branch | --current-branch]"
mcp: [semble, codegraph, context7, web-search, web-fetch, grep, chrome-devtools, buracle-memory]
short-description: Plan, approve, TDD-implement and verify work through a plan file
---

# Plan-build

Drive one unit of work through three phases (plan, implement, verify) around a Markdown plan file. The plan file is the source of truth, the `buracle` CLI owns its state machine, and Buracle Stack's stop guard keeps an approved run going until it is VERIFIED.

## Ground rules

1. **The plan file decides.** Re-read it when a phase starts, after a compaction, and after any pause; in the task loop, read only the task's card. Progress exists only as `- [x] Task N done` lines.
2. **State moves only through `buracle plan …`.** Never hand-edit `status`, `approved` or `phase`; raise `iterations` with `buracle plan set iterations <n>`. Edit the body freely.
3. **No production code before approval.** The plan phase reads, searches and writes the plan, nothing else.
4. **Test first, where behavior changes.** A task whose `New test:` names a behavior starts with a failing test at a public entry point, then the smallest code that passes it. No test by rote.
5. **Evidence or it didn't happen, once.** Claim only what you ran, with the command and its result. A recorded row stands until a file it covers changes; never prove the same tree twice. Checks you could not run go under `## Unverified`.
6. **No budget, evidence decides.** A plan has as many tasks as the work needs and runs as long as the work takes. A task runs its `Verify:` and the tests it affects; the full checks run at the end of a wave and on the final tree. Stop a loop on evidence, not on a count: when the same failure comes back with nothing new learned, or only the user can lift the blocker, pause with `--kind decision` and ask.
7. **Approved means autonomous.** Never ask "should I continue?" or "should I keep waiting?". The stop guard blocks ending the run before VERIFIED; the only escape is a pause (see *Talking to the user*), or a declared wait while outside work runs (*Waiting for work*). The planned stop is the result review at the end of verify ([references/verify.md](references/verify.md) V7); `plan.modelSwitch: manual` adds one right after approval ([references/plan.md](references/plan.md) P9).
8. **Your tools are your choice.** *Tools* below says which one is fast for what; using another one is no mistake and no deviation.

## Start: route by state

Strip `--worktree`, `--new-branch` or `--current-branch` from the request text: the flag answers the isolation question of [references/plan.md](references/plan.md) P4, and P9 applies it.

1. Classify the request:
   - `pause`, or the user asks you to stop or wait: run `buracle plan pause --kind discussion --reason "<their words>"`, give a status of at most 5 lines, end the turn.
   - `resume`, or the user says to continue: run `buracle plan resume`, then step 2.
   - A plan path (a PRD is handled in the next bullet): read its frontmatter. A captured native plan (`SAVED` or type `Plan`) goes straight to step 3. Otherwise run `buracle plan validate <path>` (fix errors before implementing from it), then `buracle plan register <absolute path> --phase <p>` with the phase its state implies (`plan` while `approved: false`, `verify` when `COMPLETE`, otherwise `implement`), then step 3.
   - A PRD path (`docs/requirements/*.md` or the old `docs/prd/*.md`, frontmatter `type: prd`), alone or inside the request: requirements input, not a plan. Treat it as the task description in step 2; [references/plan.md](references/plan.md) P2 says how to carry it into the plan.
   - Abandon (`abandon`, or the user cancels the plan): confirm with your structured-question tool, then `buracle plan unregister` and `buracle flow end --outcome cancelled`. The file stays as it is.
   - A task description: step 2.
2. Run `buracle plan status --json`. After a resume, route the bound plan in step 3. For a new task, if an unfinished plan is already bound to this session, ask with your structured-question tool: continue that plan, or start the new one (`buracle plan unregister` first; the old plan can be resumed later by its path).
3. Route by the plan's frontmatter:

| State | Next |
|---|---|
| No plan; new or changed behavior | [references/plan.md](references/plan.md) |
| No plan; something that used to work is broken | [references/bugfix-plan.md](references/bugfix-plan.md) |
| `approved: false` (status `PENDING`) | The plan reference for its type; resume at the first unfinished step |
| `approved: true`; status `APPROVED`, `IN_PROGRESS` or `PENDING` | [references/implement.md](references/implement.md) |
| `COMPLETE` | [references/verify.md](references/verify.md) (Feature) or [references/bugfix-verify.md](references/bugfix-verify.md) (Bugfix) |
| `VERIFIED` | Done. Summarize its `## Evidence` section and change nothing. |
| `SAVED` or type `Plan` | A captured native plan. Start [references/plan.md](references/plan.md) with it as input; never execute it directly. |
| type `Build` | Not a plan-build plan. Point the user to the `goal-build` skill. |

Bug or feature? A bug is existing behavior that broke ("it broke", "it no longer works", an error, a crash, wrong output, a regression). Ask once with your structured-question tool only when it is genuinely unclear. A vague idea without a clear outcome belongs in the `requirements` skill; suggest that instead of planning.

Read the phase reference in full before acting on it, and again after a compaction. `<slug>` is the value `buracle plan init` printed (`buracle plan status --json` shows it too).

## Phases at a glance

**Plan.** `buracle plan init --type feature|bugfix --title "<title>" --json`, then `buracle plan register <path> --phase plan`. Explore, clarify, write, then `buracle plan validate <path> --strict` until exit 0, then the `plan-build-review` agent, then the approval gate, which first folds in the notes the user pinned to the plan in the review page (`buracle plan notes <path> --kind plan --json`). Exit: `buracle plan set approved true`, `buracle plan set status APPROVED`, `buracle plan set phase implement`, then the chosen isolation: `buracle worktree create <slug> --json` or `buracle worktree branch <slug> --json`. A planning turn cannot end (unless paused) while the plan has validation errors; clear the `--strict` warnings yourself. With `plan.nativePlanMode: on`, a feature plan is written in the harness's own plan mode and approved on leaving it ([references/native-plan.md](references/native-plan.md)).

**Implement.** `buracle plan set status IN_PROGRESS`, mirror open tasks into your todo tool, then wave by wave, per task: RED test where `New test:` names one, minimal code, GREEN, `Verify:`, tick the box. The full checks run once at the end of each wave. Record departures from the plan in `## Deviations`. Exit: every `buracle plan audit --json` warning cleared or explained (a `## Deviations` line, or a file the user changed named in the report), `buracle plan complete`, `buracle plan set phase verify`, then straight into verify.

**Verify.** `buracle review-scope --json`, `buracle plan audit --json`, one `changes-review` in the background, cheap diff checks, the triage and its fixes. Then, on the final code: the real program once per changed surface, the E2E scenarios, one final full run, a DoD audit. Pass: the user's code notes, the result review (`buracle plan approve-result`), the worktree merge ([references/verify.md](references/verify.md) V8), `buracle plan verify`. Fail: fix tasks and `iterations` plus one, and back to implement.

## Progress

Buracle Stack shows the run live, in the workflow band above the prompt and in the status line. Keep it current with `buracle flow`; the calls are cheap and best effort, so a failing one never stops the run.

- Start or resume: `buracle flow start plan-build --title "<plan title>"` (harmless when a hook already started it).
- Each phase: `buracle flow phase <id>` with `plan`, `approve` (the approval gate), `implement`, `verify`. Every phase reference makes this call at its start.
- End: `buracle flow end --outcome done` after `buracle plan verify`; `--outcome cancelled` when the plan is abandoned or its worktree discarded.

## Talking to the user

Write the plan and the reply in the user's language, chosen as *Language* in the *Plain language* rule says, in the ASD-STE100 structural style of that rule. A plan you revise keeps its own language. Keep the markers Buracle Stack reads (listed in the *Plain language* rule; `## Inventory` and `## Deviations` among them, which the validator and `buracle plan audit` read by these English names), commands and identifiers verbatim.

The stop guard, the escape hatch and the pause before a question are in the `buracle` skill, *Plans and the stop guard*.

**Asking.** Pause first, as that skill says. Then ask with your structured-question tool: 2 to 4 concrete options, your recommendation first. If it is unavailable, ask in plain text with numbered options and end the turn. After the answer, run `buracle plan resume` and act on it.

**Waiting for work.** When you wait for work that runs outside the turn (CI, a deploy, a long build or download, a job elsewhere), run `buracle plan pause --for background --reason "<what you wait for>"` and end the turn. It is no question and no approval: ask nothing and send no empty turns. When the work or a message wakes you, check its result first, then go on; Buracle Stack resumes the plan. Where nothing wakes the session, the command refuses and says so: run the work in the foreground or poll it in the turn. For lanes or other agents use `--for workers`.

Not questions: progress updates, waiting for a build, choosing between equivalent internals. Decide, record the choice if it matters, keep going.

Go by the meaning of the reply, in whatever language it comes:

| User says | Means | Do |
|---|---|---|
| approve, yes, ok, lgtm | approve (as the answer to the approval question) | resume, run the approval steps |
| change, fix, add, remove, no | revise | edit the plan, re-validate, ask again |
| stop, wait, pause, hold on | pause | `buracle plan pause --kind discussion`, short status, end the turn |
| continue, go on, resume | resume, but no answer to an open decision or manual step (Buracle Stack keeps that pause) | `buracle plan resume`, continue where the plan says; with an open decision, ask it again |
| done, finished | manual step finished | check the result, resume |
| cancel, abandon, drop it | abandon | confirm, then `buracle plan unregister` |

Any other message during a run is steering: answer briefly, fold it into the plan (record a Deviation if scope changes) and keep working. If Buracle Stack reports the run as paused, answer and wait for the user to say "continue".

## Tools

- semble finds code by intent in one call, and `find_related` the pattern to copy, which helps while you explore for the plan.
- Before you change a shared symbol, codegraph shows its callers quickly, so no caller breaks unseen.
- When you are not sure of a library API, context7 has the docs of the installed version.
- For release notes and outside facts, a web search plus the primary source settles what the code cannot.
- In verify, chrome-devtools, the harness's own browser tool or `playwright-cli` shows what a user of a UI sees.

Read the line ranges you need, and narrow long test, build and log output while keeping the counts and every failure. An empty search result is not proof of absence: rephrase or switch tools.

## Lanes and documents

Work that splits runs in parallel per the *Parallel agents* rule: you are the lead, each lane is an agent you launch with your subagent tool, and you integrate.

| Phase | Lanes | Mode | Each lane returns | Then you |
|---|---|---|---|---|
| plan (P3) | 2 to 4 explorers: the code map of the touched modules; the tests, fixtures and commands; the docs and prior decisions in memory; outside facts and prior art | read-only | `path:line` facts and the exact commands | write the plan from the reports |
| implement (I1) | one lane per group of unticked tasks whose files do not overlap and that wait for no unfinished task | editing; with 2 or more lanes, each in `buracle worktree create <slug>-<n>` | the commits on its branch, the RED and GREEN output, the `Verify:` result | `git merge --squash` of each lane branch in plan order (*Worktrees* in the `buracle` skill), the ticks, then the full checks once after the wave's last merge |
| verify (V1 to V5) | the changes review in the background; one lane per non-UI `SC-n` scenario when there are 2 or more | read-only | the JSON report; the scenario's command → result | run V2 yourself meanwhile, fix in V3, then the final run and the DoD audit (V6) on all the evidence |

Tasks that share files or build on each other stay in your session, in order. Only you write the plan file.

Write the plan per the *Plain language* rule: in the user's language, the main message first, and a Mermaid diagram of the change's flow in the file when the change touches more than two modules. The user approves the plan file itself. The final report goes in the reply, in the user's language, with a flow shown as a numbered list or a table.

## Review agents

Launch reviewers with your subagent tool and pass inputs as labeled lines. In the input blocks of this skill, the first line names the agent to launch (where the harness lists Buracle Stack's agents under a prefix, as in `buracle:changes-review`, use the listed name) and the remaining lines are its prompt. Run reviewers in the background when the harness supports it and meanwhile keep to work that does not edit files under review; collect the final message before deciding anything.

```text
changes-review
plan_file: /abs/repo/docs/plan-build/2026-10-08-rate-limit.md
slug: rate-limit
base_ref: main
diff_range: main...HEAD
worktree_path: /abs/repo/.worktrees/rate-limit
changed_files: src/middleware/rate-limit.ts, src/server.ts, tests/middleware/rate-limit.test.ts
audit: clean (buracle plan audit: 3 changed paths, 0 warnings)
test_commands: bun test; bunx tsc --noEmit
evidence: Task 1 Verify `bun test tests/middleware/rate-limit.test.ts` → 6 pass, 0 fail
Return only your JSON report.
```

Leave out lines that don't apply (`worktree_path` outside worktree runs). Every reviewer launch gets a record right away, in the background or not and wherever it runs (a subagent, a worker, another terminal or another model): `buracle plan review start --role plan|changes --handle <the agent's id or session id>`. After a compaction you collect the reviewer instead of launching a second one (the restore text names it). Add `--also` for a reviewer that runs beside another one of the same role. After the triage, `buracle plan review done --role <role> --verdict <pass|needs_changes|incomplete>` anchors it; a later warning from `approve-result` or `verify` that the changes review is stale means a scoped re-run only when the change added a code path. `plan.reviews.plan` and `plan.reviews.changes` (`buracle config get plan`) can switch a reviewer off; the phase references say what replaces it. The final message must be one JSON object: `verdict` (`pass` or `needs_changes`), `summary` (starting with the reviewed file's path), `findings` (`severity` `must_fix`, `should_fix` or `suggestion`, with `category`, `title`, `evidence`, `suggested_fix`, optional `file` and `line`), optional `goal_score` (0–100), and from the changes review `truths` (`verified`, `failed` or `unverified`, with `evidence`). Missing, malformed, or about another file: relaunch once; if it fails again, review against the same concerns yourself and say so. Check every finding against the code before acting. Fix `must_fix`. Fix `should_fix` or record why not under `## Review Notes`. Apply cheap in-scope suggestions.

**Second opinion** (`reviews.companion` in `buracle config get plan`, `off` by default): right after a reviewer starts, run `buracle plan review companion start --role plan|changes --input -` with the reviewer's input lines (all but the first) on stdin, as a heredoc. It runs the same review read-only on another installed harness, in the background, once per plan and role. Before the triage, `buracle plan review companion collect --role <role> --wait 90 --json` (again while it says `running`). Triage its findings like the reviewer's and weigh both equally; it records itself. When it says `unavailable` or `failed`, go on without it and write one line under `## Review Notes`.

## When things go wrong

- `buracle: command not found`: stop and tell the user Buracle Stack is not installed or not on PATH. Never imitate the CLI by editing session state by hand.
- A `buracle plan …` command exits 2 with "no session": continue from the plan file, tell the user once that the stop guard is not protecting this run, and suggest `buracle doctor`.
- `buracle plan validate` exits 1 (errors) or 2 (warnings under `--strict`): fix and re-run until exit 0.
- `buracle plan complete` or `buracle plan verify` refuses: read the reason (usually unticked tasks or a missing evidence section) and fix that; never work around it (`plan set phase done` runs the same check).
- The same failure again with nothing new learned, or a blocker only the user can clear: pause with `--kind decision`, explain it and offer options (new approach / accept as a known issue / stop).
- Context filling up: keep checkboxes, Deviations and evidence current in the plan; it is your memory across a compaction.

## Done means

`buracle plan verify` succeeded and the plan holds complete `## Evidence` (ending with the final run, plus the post-merge row after a worktree merge), `## E2E Results` and `## DoD Audit` sections (a Bugfix plan instead: `## Evidence` with the RED proof, the fix-location check, the symptom re-run and the final run), plus `## Unverified`. Then:

1. `buracle flow end --outcome done`
2. Memory: the session is captured on its own. Write one by hand (`memory_write`, after a `memory_search`) only for an important decision or gotcha that would be lost otherwise.
3. Final report:

```text
**<title>**: VERIFIED · iterations: <n>
Changed: <files, grouped by area>
Evidence: <surface: command → result>, one per line
E2E: SC-1 pass · SC-2 pass
Review: <fixed> / <declined, with reasons> / <follow-ups>
Unverified: <items, or "none">
Merge: <squash-merged into main, post-merge row green | kept at plan-build/<slug> | on branch plan-build/<slug> | not isolated>
```

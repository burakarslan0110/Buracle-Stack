---
title: Workflows
description: The three ways to work with an agent, the four Buracle Stack workflows with their phases and loops, and the other commands you can start.
order: 2
---

Open your harness in a project and work the way you already do. Every way of working below runs under the same [guards](guards.md) and the same [memory](memory.md).

- A direct request. Ask for the change, and the agent works on it without a workflow.
- The harness's own plan mode. When you approve a plan there, Buracle Stack saves it to `docs/plan-build/`. OpenCode has no approval step, so it saves a draft. See [plan mode per harness](harnesses.md#plan-mode).
- A Buracle Stack workflow. It starts only when you call it by name.

## Start a workflow

Type the workflow and your request, for example `/plan-build add CSV export to the reports page`. Codex starts skills with `$` (`$plan-build`) and Pi with `/skill:` (`/skill:plan-build`). The other harnesses use `/`.

## The four workflows

| Workflow | Use it when | What you get |
|---|---|---|
| `/plan-build` | You want a reviewed plan approved before any code is written | A plan in `docs/plan-build/`, a failing test before each change, reviews, a run of the real program and your sign-off |
| `/goal-build` | The end state is clear and the path is found by building | A locked contract in `docs/goal-build/` with at least three pass/fail criteria, two to four build rounds (by the [run size](#run-size-and-budget)) judged on running evidence, and a final verification |
| `/bugfix` | One behavior is broken and you want proof that it is fixed | The failure reproduced, the root cause as `file:line`, a failing test, the fix and an end-to-end check |
| `/requirements` | The problem or the scope is still unclear | A few rounds of questions and an approved PRD in `docs/requirements/`, ready to hand to plan-build or goal-build |

`/plan-build` also takes `pause`, `resume` or the path of an existing plan, such as `/plan-build docs/plan-build/2026-11-17-csv-export.md`.

The [workflow switches](console.md#settings) decide how they run: which approvals they ask for, which reviews run, whether they ask questions and whether another harness gives a second opinion.

## How each workflow runs

Each workflow moves through its phases in order and loops back when a check fails. Plan-build, goal-build and bugfix start every behavior change with a failing test and send the result to an independent review. Requirements writes no code at all. [Use cases](flows.md) shows each one as a full session.

### plan-build

Use it when you want a reviewed plan approved before any code. Case: [a feature with a fuzzy scope](flows.md#a-feature-with-a-fuzzy-scope).

1. Plan. The agent explores the code, asks up to three questions per round (two rounds at most), picks the [run size](#run-size-and-budget) (`small` or `standard`, only you choose `large`) and writes the plan to `docs/plan-build/`. Each task names its `New test:`, the behavior it tests and the entry point, or `none` with the reason.
2. Plan review. `buracle plan validate` checks the format and the size's limits, and one plan-build-review run checks coverage, risks, task order and tests.
3. Your approval. You approve the plan, or pin notes to it on the review page and ask for changes.
4. Build. A task whose `New test:` names a behavior starts with that failing test (RED), then the smallest code that passes it (GREEN). A task runs its own `Verify:` and the tests it affects. The full checks (suite, types, lint and build) run once at the end of each wave.
5. Verify. One changes-review, then, on the final code, the real program on every changed surface, the E2E scenarios and one final run of the full checks.
6. Your sign-off. You approve the result, ask for changes or test it first. A worktree run is merged after your approval.
7. `VERIFIED`. `buracle plan verify` checks the evidence sections and closes the run.

When a check fails and the run size has a fix round left, the agent adds fix tasks to the plan and goes back to Build. The next verify pass checks only what the fix touched. At the cap, the agent hands back with the open gaps: you grant one more round, accept them as known issues or stop.

### goal-build

Use it when the end state is clear and the path is found by building. Case: [a goal you can measure](flows.md#a-goal-you-can-measure).

1. Goal and oracle. The agent restates the goal and finds the oracle, the one signal that proves it. All its questions come in this phase.
2. Contract. At least three pass/fail criteria and the tasks, in `docs/goal-build/`.
3. Review and lock. The goal-build-review agent checks every criterion, then the agent locks the contract. After the lock, a criterion changes only when you rewrite it or when it cannot be judged as written.
4. Build round. The agent builds every open task.
5. Judge. Each criterion is ruled pass or fail on evidence from the running program. Missing evidence counts as a fail, and the oracle is judged last.
6. Verify. changes-review and the full checks. `plan.goalVerification` can turn this phase off.
7. Hand back. A report with one outcome: done (`VERIFIED`), round limit, blocked or not achievable.

Failing criteria become the next round's tasks. A round proves again only what changed since the last one. The run size caps the judge rounds (small 2, standard 3, large 4). At the cap the agent hands back, whatever the state.

### bugfix

Use it when one behavior is broken and you want proof that it is fixed. Case: [a bug users can see](flows.md#a-bug-users-can-see).

1. Reproduce. The agent runs the failing case and reads the whole output.
2. Root cause. It names the cause as `file:line`, with what the code does and what it should do.
3. RED. A test at the entry point you use fails for the reported reason.
4. Fix at the source. The change goes into the code that creates the bad state.
5. Prove. The original case runs again on the real program.
6. Quality gate. The full suite, types, lint and build, then one changes-review and at most one round of fixes.
7. Finish. You choose to commit, ask for changes or get an explanation. A worktree run is squash-merged here.

A test that passes before the fix means the root cause is wrong, so the agent goes back to the investigation. It does the same when the test still fails after the fix (it reverts its edit first) and when you ask for changes. Bugfix has no plan file, so the stop guard does not hold it open. It has [its own budget](#the-budget-of-a-bugfix).

### requirements

Use it when the problem or the scope is still unclear. Case: [a feature with a fuzzy scope](flows.md#a-feature-with-a-fuzzy-scope).

1. Understand. The agent restates the idea and grounds it in the code and the memory.
2. Research. The agent picks a tier: skip, quick (a few facts it checks itself), standard or deep (through the `/research` skill).
3. Ideate. Three to five directions in prose, when you have not named a solution yet.
4. Clarify. Questions on the audience, the core flow, the constraints and the success signal.
5. Propose. Two or three approaches in a table, with effort and risks. You pick one.
6. Converge. What is in and out of scope, and requirements R1 to Rn, each with a priority.
7. PRD and your approval. The PRD goes to `docs/requirements/` and onto the review page for your notes.
8. Hand off. The agent prints the `/plan-build` or `/goal-build` command, and you run it.

When you ask for changes, the agent edits the PRD in place and asks again. After three rounds it asks whether to keep going. No code is written before the approval.

## Run size and budget

Every plan-build and goal-build run has a run size: `small`, `standard` or `large`. The agent picks `small` or `standard` while it plans. Only you choose `large`: the agent's `buracle plan set size large` waits for your yes. A plan that says `large` without that yes counts as `standard`. A plan that names no size takes `plan.size`, which is `standard` by default. The size sets the run's budget:

| Size | Active hours | Tasks | Waves | Full-check runs | Review launches | Fix rounds | Judge rounds |
|---|---|---|---|---|---|---|---|
| `small` | 2 | 6 | 1 | 3 | 2 | 1 | 2 |
| `standard` | 3 | 16 | 3 | 5 | 3 | 1 | 3 |
| `large` | 6 | 30 | 5 | 7 | 4 | 2 | 4 |

- Active time leaves out only the time the run waits for you: a question, an approval or your next message. The time it waits for workers, reviewers and long commands counts.
- `buracle plan budget` shows what the run used against these limits. `buracle plan status` shows the same as three lines: `Budget:` (the size and the use), `Phases:` (the time spent in each phase) and `Tree:` (whether a file changed since the last full-check run).
- The agent runs `buracle plan budget --full-check` after each run of the full checks, so the run counts it and records the tree it proved. When that tree has not changed, the final run is skipped. Long checks that the plan deferred to the end still run.
- `buracle plan validate` warns when a plan has more tasks or waves than its size allows. The other commands warn when a limit is passed.
- Every reviewer counts as a review launch, also one that runs in a worker, in another terminal or on another model.
- When a limit is passed in the middle of a turn, the agent gets a note at its next tool call, and again every 30 minutes.
- At a cap, the agent pauses and hands back instead of starting another round. One more round is your decision: the agent records it with `buracle plan budget --grant`.

### The budget of a bugfix

A `/bugfix` run has no size. Its budget is always the same: 2 active hours, 1 review, 1 fix round and 2 long runs. A long run is a measurement or a test run of more than about ten minutes. The agent runs it in full once before the fix and once on the final code, and compares attempts on a small sample in between.

At a limit, the agent finishes the step in progress and hands back with every open point. You grant one more round, accept the open points or stop. `buracle flow budget` shows what the run has used.

## Where the work happens

With branch isolation on (`plan.branchIsolation`, the default), plan-build, goal-build and bugfix ask where to work. A flag after the request answers that question in advance:

| Flag | Where the work happens |
|---|---|
| `--worktree` | A new worktree on its own branch |
| `--new-branch` | A new branch in your checkout |
| `--current-branch` | The branch you are on |

When work in a worktree is verified, plan-build offers to squash-merge it into the base branch, keep it for your review or discard it. Goal-build squash-merges it when the build is verified, and bugfix when the fix is proven. [Choose where the work runs](flows.md#choose-where-the-work-runs) says when to pick each flag.

## The stop guard

While a plan is registered and not yet `VERIFIED`, the stop guard keeps the agent's turn going, so an approved run does not stop halfway. Before the agent asks you a real question or hands work back, it records a pause with `buracle plan pause`.

To pause the run yourself, send a message that is only "stop", "wait" or "hold on" (in English or Turkish). Say "continue" or run `/plan-build resume` to go on. [Pause, resume or drop a run](flows.md#pause-resume-or-drop-a-run) lists every control word. You can turn the guard off with `buracle config set plan.stopGuard false`. An agent cannot change that setting.

## Orchestrators and several terminals

A plan's independent lanes can run outside the harness: in an orchestrator's worker panes, or in other terminals you open yourself. Buracle Stack recognizes three orchestrators by the variables they set:

| Orchestrator | What Buracle Stack sees by itself | What you set |
|---|---|---|
| Orca | Every agent pane, and the messages that wake a session | Nothing |
| herdr | Every pane | Nothing. A prompt that another agent sends through herdr looks like one you typed |
| t3code | Claude Code, Pi, ACP agents and its terminals, and the messages that wake a session | For Codex and OpenCode: `BURACLE_ORCHESTRATED=1` in the provider's environment variables (Settings, Providers), because one server process carries all threads |

A message that wakes a session is not a message from you. It approves nothing, and the time the run waited for it counts as active time.

For any other orchestrator, for your own terminals, or to give a session a fixed role, set `BURACLE_ORCHESTRATED` in the session's environment:

| Value | The session |
|---|---|
| `worker` | Runs one lane brief. Its turn is never held at the end, and it cannot change the plan state of the lead (register, pause, set, verify or approve). Its questions and its requests for hard-to-undo commands go to its coordinator, not to you |
| `lead` | Hands the briefs out and keeps every hold and approval |
| Any other value, such as `1` | Is orchestrated in an unknown role. It keeps its plan, holds and approvals, and its turn may end while it waits for workers |
| `0`, `false`, `no` or `off` | Is not orchestrated, even inside an orchestrator's pane |

`buracle lanes brief <plan>` writes one self-contained brief per independent lane of the plan's open tasks. Tasks that write a common file, or depend on each other, share a lane. The briefs go to `<git common dir>/buracle/lanes/<slug>/`, which every worktree of the repository can read and git does not track.

While its workers run, the lead says in one line that it waits for their reports and ends its turn. The stop guard lets that turn end when the last message names the workers, lanes or agents it waits for, in English or Turkish. A wait for your approval is still held. A lead can also pause with `buracle plan pause --for workers`. The run's clock goes on during that pause.

In a worktree that an orchestrator or `git worktree add` made, `buracle worktree detect`, `buracle worktree branch` and `buracle review-scope` work too. They read the base from the branch's history and create no worktree of their own.

## Check the diff against the plan

`buracle plan audit` compares the files the plan lists with the diff. It reports planned work that is missing and changes that no task planned, and exits with code 2 when it finds any.

## Other commands

| Command | What it does |
|---|---|
| `/research <question>` | Researches with cited sources: web search, full page reads, library docs, public code and the memory |
| `/inspect <question>` | Traces one question through the code that runs and answers with `file:line` evidence. It changes nothing |
| `/dead-code` | Finds unused files and exports, checks each one against independent signals and returns a staged removal plan. It deletes nothing |
| `/project-rules` | Writes or refreshes `AGENTS.md` and path rules from commands it ran, then runs `buracle project sync` and `buracle project check` |
| `/new-skill` | Turns a procedure you repeat into a skill, or improves an existing one |
| `/find-skill <need>` | Finds a skill for a need and installs it for every harness after an audit |
| `/share-skill [<id>]` | Shares the skills you added to one harness by hand with the harnesses that lack them. It asks you about each skill and shares nothing without your yes |
| `/ab-test` | Measures whether a skill or rule change alters agent behavior, with paired runs in throwaway config folders |
| `/brain` | Opens the [Buracle Stack Console](console.md), and `/brain review` opens its review page |
| `/remember <text>` | Saves the text to the memory as a capture |
| `/aside <question>` | Asks a side question without touching the session |
| `/buracle-status` | Shows the plan, workflow and memory status |

The last four are not native commands in every harness. See [commands per harness](harnesses.md#commands-per-harness).

## Domain skills

Buracle Stack ships 12 domain skills with engineering judgment that does not depend on one technology: `backend-engineering`, `cloud-infrastructure`, `data-engineering`, `devops-delivery`, `frontend-engineering`, `llmops`, `mlops`, `observability-reliability`, `performance-engineering`, `security-engineering`, `system-architecture` and `testing-quality`. You do not start them yourself. The agent loads them.

The routing note names the fitting skill when the prompt names its topic ("fix the flaky test"), when the agent edits a file of that work, or when new code imports one of its packages. Each skill is named at most once per session, and never to a subagent. The workflows name them at their own steps too: for example, plan-build names `system-architecture` for a structural change, and bugfix names `testing-quality` when it reproduces the bug. `buracle config set skills.autoload false` turns the routing note off, and the agent then picks skills from their descriptions only.

## Rules and your language

Four short rules load in every session, under 8 KB together, and `buracle rules lint` checks that limit. Longer guidance sits in skill references that the agent reads when it needs them.

Plans, PRDs and reports follow your language. Only the markers Buracle Stack reads, such as `VERIFIED`, stay in English.

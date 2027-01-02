# Parallel agents: the lane protocol

The always-loaded *Parallel agents* rule holds the core. Read this file before you launch lanes. Every workflow names its lanes in its skill; this is the protocol they share on every harness. You are the lead.

- **A lane is a part you can hand over and check on its own:** one plan task, one research angle, one hypothesis to refute, one entry point to trace, one criterion to judge, one review. Parts that share files or need each other's results stay in one lane, in order.
- **Fan out when it pays.** Launch lanes when there are at least 2 independent parts, each needs more than a few tool calls, and their write sets do not overlap. Launch them all at once, in the background where the harness allows, then work on what no lane owns. No lane for a lookup you can do in one call.
- **Read-only lanes** explore, trace, refute, judge or review; they need no worktree. **Editing lanes:** when 2 or more run at the same time, each gets its own worktree from `buracle worktree create <slug>-<n>` (it also sets `worktree: true` on the plan: when the run is not in a worktree, undo that with `buracle plan set worktree false`). A single editing lane may work in your tree while you do not edit.
- **No worktree, no parallel editing lane.** When editing lanes run at the same time and one lane's worktree cannot be created, that lane does not start: run its tasks yourself, in order, or report the blocker; never run it in the shared checkout next to another editor. A lane briefed to work in its own worktree that finds itself in the shared checkout stops and reports `blocked`.
- **Brief each lane as a peer**, because it does not see your conversation: the goal; the inputs (task text, files, facts already known, what is ruled out); the tools that fit, when that helps (codegraph and semble need the project root); read-only or the paths it may write; what it must not touch (the plan or run file, memory writes, other lanes' files, git history); when to stop (the same failure again with nothing new learned); and the report: status (`done`, `blocked` or `no_progress`), a summary, and evidence as claim plus `path:line` or command → result, in at most about 400 words that point at files and lines instead of pasting code, diffs or logs.
- **You integrate and verify.** A lane's report is a lead, not evidence: check 2 of its claims yourself and read every diff. Merge editing lanes in dependency order (`git merge --squash <branch>` in your checkout, then `git commit`; recipes in the `buracle` skill). After every merge, run the focused checks of the merged lane's files; the full checks run once per wave, after its last merge. Only you tick plan boxes and write the plan or run file.
- **Decisions stay with you.** A lane never asks the user, never runs a `buracle plan` or `buracle flow` command that changes state (plan pause, resume, set, complete, verify, register, unregister; flow start, phase, end), and never approves a plan, a merge or a sign-off. It returns `blocked` with the question and its options, and you ask the user.
- **Limits.** At most about 4 lanes at once. Run `buracle usage --json` before 3 or more lanes and narrow the fan-out when a window is nearly used up. Stop a lane that reports no progress twice. Lanes never start lanes: when you are a lane yourself, or the harness has no agent tool, do the same lanes yourself, in order, with the same reports.
- **Per harness.** One lane is one agent, and all lanes of a fan-out start together. Buracle Stack's review agents (plan-build-review, goal-build-review, changes-review) exist on every harness but Pi.

| Harness | Launch | Continue and stop |
|---|---|---|
| Claude Code | The `Agent` tool, one call per lane in a single message, in the background. Read-only lanes can use the `Explore` type | `SendMessage` to the agent ID the launch returned (not `Explore`), `TaskStop` |
| Codex | `spawn_agent`, then `wait_agent` | `close_agent` |
| OpenCode | The `subagent` tool, in the background for long lanes | You cannot stop one yourself (see the last section) |
| Oh My Pi | One `task` call with one batch item per lane | `write proc://<id>/kill` |
| Qwen Code | The `agent` tool, one call per lane. It runs in the background by default | `send_message`, `task_stop` |
| AGY CLI | One `invoke_subagent` call with one entry per lane | `manage_subagents` (action kill) |
| Pi | No subagent tool: do the lanes yourself, in order, or use external workers | None |

- **Never name a lane in Claude Code or Qwen Code.** While agent teams are on, a call with a `name` starts a teammate instead of a subagent. A teammate's report arrives late, in pieces and twice. Buracle Stack's lanes are subagents, never an agent team, and each result arrives once, when the lane ends.

## Two ways to run a lane

- **Subagents (the default).** You launch each lane with the harness's own agent tool, as above. Use this way unless one of the two cases below holds.
- **External workers.** Use this way when the session is orchestrated or when the user asks for it. Orchestrated means that an orchestrator (Orca, herdr or t3code) started the session, or that `BURACLE_ORCHESTRATED` is set in its environment. Something outside the harness then runs each lane: the orchestrator's own workers, or the user in another terminal. The orchestrator's sidebar shows its own workers and their permission prompts, but it does not show subagents or the worktrees under `.worktrees/`.
- **One way per fan-out.** Never run the same lane both ways.

## Lanes on external workers

1. `buracle lanes brief <plan-or-contract> --json` writes one brief per independent lane of the open tasks. Open tasks that write a common file, or that name each other under `Depends on:`, share a lane. A task with no `**Files:**` list stays with you (`kept`). Each brief holds the fields of a lane brief above and the base branch. Add `--tasks 2,4` to hand out only some tasks, and `--base <ref>` when the lanes start from another branch.
2. Hand each brief file to the worker that runs it: the orchestrator's dispatch command, or the user in another terminal. Hand over the whole file unchanged: Buracle Stack recognizes a worker by the brief in its prompt, whatever runs it. `BURACLE_ORCHESTRATED=worker` in the worker's environment says the same and is not needed. Ask for a worktree of the worker's own, made from the base branch. When the runner makes the worktree, Buracle Stack makes none: `buracle worktree detect`, `buracle worktree branch` and `buracle review-scope` work in any worktree of the repository and read its base from its branch.
3. While the workers run, say in one line that you wait for their reports and end the turn. Under an orchestrator, the stop guard lets a stop through when the last message reports such a wait, and the orchestrator wakes you when a report arrives. Otherwise, pause with `buracle plan pause --for workers --reason "<which lanes>"`, and run `buracle plan resume` when the reports are in. Use another kind of pause only for a wait for the user.
4. Integrate each report as above. Check 2 of its claims and read the lane's diff (`git diff <base>...<lane branch>`). Merge in dependency order with the checks as above, and tick the boxes yourself.

## The worker side

When you run a lane brief, you are a worker and not the lead:

- Do only the brief. Change no plan state: do not register a plan, pause, resume, set, complete, verify or approve. Do not start a workflow. Buracle Stack denies these commands in a session whose prompt held a lane brief (or that has `BURACLE_ORCHESTRATED=worker` set) and never holds its turn.
- Never ask the user and never wait for an answer. Put the question, its options and your recommendation in a `blocked` report and end the turn. The same holds for a command that needs the user's consent.
- Work in your own worktree, as the brief says. Commit there.
- End the turn with the report in the brief's format: `done`, `blocked` or `no_progress`, with evidence. The end of your turn, or the runner's report message, is your result.
- A dispatched worker that runs a whole workflow, without a lane brief, is not a lane: it keeps its plan and pauses as usual. It sends its questions and approvals to its coordinator, never to the user.

## Stopping what you launched

- A stop or cancel also covers what this session launched: stop its running lanes (the table above) and its background commands too.
- **What you cannot stop yourself, the user stops.** Codex background terminals: ask the user to run `/stop` (`/ps` lists them). OpenCode subagents and shell commands: ask the user to select it in the subagent or shell list of the TUI and press ctrl+d (Interrupt subagent, Kill shell command).
- Check what this session started; a list of other sessions does not prove that nothing runs. If you cannot stop something, name the exact command or key and wait.

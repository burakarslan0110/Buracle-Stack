# Buracle Stack architecture

A short map for contributors: where code lives, how one source becomes the configuration of seven harnesses (Claude
Code, Codex CLI, OpenCode, Oh My Pi, Qwen Code, Pi and AGY CLI), and which invariants hold it together.
The user guide is at [stack.buracle.dev](https://stack.buracle.dev) (source in `site/` on the `dev` branch), [COMPATIBILITY.md](COMPATIBILITY.md) lists what each harness supports and
[AGENTS.md](AGENTS.md) has the rules for changing code. The "DESIGN §n" and "CONTRACTS §n" notes that comments cite are
not in this repository; the code and tests are the reference.

## Layers

| Layer | Holds | Rule |
| --- | --- | --- |
| `canonical/` | Skills, rules, review agents and YAML data (`hooks.yaml`, `mcp.yaml`, `tools.yaml`, `statusline.yaml`, `buracle.yaml`, `notices.yaml`, `tips.yaml`) | Names no harness. Its one generated file is `skills/buracle/references/commands.md` |
| `src/core/` | Pure logic: guards, explicit skill invocations, plan and flow state, harness profiles, status rendering, memory formats, redaction | No IO, clock or randomness; relative imports only (`tests/core/purity.test.ts`). Copied unchanged into the Claude plugin |
| `src/engine/` | IO: paths, files, processes, git, config, the transaction engine, toolchain, install and update | Every write into a harness folder goes through `src/engine/txn.ts` |
| `src/adapters/` | One folder per harness, plus `shared/` (the hook pipeline and common code) | An adapter decodes its host's payloads and encodes its answers; decisions come from `core` and the pipeline |
| `src/workflow/` | Plans, flows, worktrees, review scope, project sync, lint, the session store, the second opinion | |
| `src/memory/` | The Brain on CortexDB: store, MCP server, capture, handoff, backup, the Console (`src/memory/ui/`) | Prefixed ids live in `src/memory/store.ts` only |
| `src/usage/` | Per-harness usage collectors and status bars | |
| `harness/` | Generated output listed in `harness/.manifest.json`; not committed on any branch | Never edited by hand |

The CLI is `src/cli/main.ts` (a thin entry), `src/cli/router.ts` and one module per command in `src/cli/commands/`.

## The four pillars

Skills. A skill is a folder under `canonical/skills/` with a `SKILL.md` and optional `references/`, `scripts/` and
`evals/`. The text is the same for every harness, with no placeholders or harness-only blocks (`buracle skills lint`
rejects them). The build renders each skill once into `harness/agents-skills/<id>`, and `buracle install` writes it to
`~/.agents/skills/<id>`, which Codex, OpenCode, Oh My Pi, Qwen Code and Pi read themselves. AGY CLI reads only its own
skills folder, so the install links each skill into it. Claude Code reads the plugin's bundled copy.
No phrase or file loads a skill: one loads from an exact invocation, or the agent picks it from its description.

Skill sharing finds skills the user put into one harness's own skill folder. The user starts it with the explicit
`share-skill` skill, which runs `skills scan` and `skills share`. `src/core/skill-share.ts` classifies the user-level
folders the profiles name (`readsAgentsDir`, `readsClaudeUserDir`, `linkDir`); `src/workflow/skill-share.ts`
keeps the answers in `state/skill-share.json` and, only under `skills.share: ask` (the default is `off`), takes the
session-start snapshot behind a stat-signature cache; `src/workflow/skill-share-apply.ts` runs `skills scan` and `skills share`. A share lints and
audits the skill, then writes one transaction with owner `skill-share`: a copy into `~/.agents/skills` and links from
the folders that hold links. It never writes over another skill of the same id, and a link out of the skill refuses it.

Hooks. `canonical/hooks.yaml` lists 26 hooks (`H01` to `H28`; `H26` and `H27` are retired and ids are never reused).
Each names what it does, whether it can block, whether it fails open or closed, and its binding per harness. Every
harness runs the same pipeline behind them.

MCP. `canonical/mcp.yaml` declares each server: how to launch it, its API-key variable and the needs it serves. A
server ships to every harness unless it says `except: [<harness>]` or `harnesses: [...]`. Each entry runs
`buracle mcp run <id>`, a thin forwarder (context7, semble, web-search and web-fetch share one backend per machine,
chrome-devtools starts lazily, codegraph runs once per session). No hook
chooses a tool: `canonical/rules/always/tooling.md` lists what works well for which need, and the agent decides.

Brain. One CortexDB file serves every harness through the `buracle-memory` MCP server and `buracle mem`.

Rules and review agents travel with them. `canonical/rules/always/` loads in every session and stays under 8,000 bytes
(`buracle rules lint`); `canonical/rules/paths/` loads when the agent first touches a matching file. Review agents in
`canonical/agents/` share text through `{{include:review-shared#<part>}}`, expanded by `resolveAgents`
(`src/adapters/shared/agents.ts`). Every harness gets the always-on
rules. Pi has no path rules (a note brings the matching one with the first edit of a file) and no review agents (it has no subagents).

## Events and the shared pipeline

`src/core/events.ts` defines seven events: `sessionStart`, `prompt`, `preTool`, `postTool`, `stop`, `preCompact` and
`sessionEnd`. A harness profile maps them to native events; an event the host lacks maps to `null`, and
`src/adapters/shared/host-limits.ts` records the gap and the fallback (AGY CLI has no `preCompact` or `sessionEnd`).

`src/adapters/shared/pipeline/` has one file per event. Each function takes a typed input and a `PipelineDeps` object
and returns a typed decision. It never reads a native payload or writes a native answer. Adapters call it two ways:

- Command hooks (Claude Code, Codex, Qwen Code, AGY CLI): the host runs `buracle hook <harness> <event>`; the adapter
  (`src/adapters/<harness>/hook.ts`) decodes the JSON, calls the pipeline and prints the answer. `dispatchHook`
  (`src/cli/commands/hook.ts`) catches every error. The Claude Code and Codex hooks read `harness/hook-data.json`.
- In-process runtimes (OpenCode, Oh My Pi, Pi): a plugin or extension inside the host makes the same calls
  (`src/adapters/opencode/runtime/plugin.ts`, `src/adapters/omp/runtime/extension.ts`,
  `src/adapters/pi/runtime/extension.ts`; Oh My Pi and Pi share `src/adapters/shared/pi-family/`). The build bundles
  each runtime with Bun.

A denial reads `Buracle Stack H<nn>: <reason>`. Hooks fail open: a step that throws is logged and skipped. The exceptions are
the guards (`H01`, `H02`, `H20`) on `PreToolUse` of the command-hook harnesses (`GUARD_EVENTS` in
`src/engine/hook-fail.ts`), which deny when they cannot run.

## HarnessProfile

A harness is data first. `src/core/harness/<id>.ts` exports one `HarnessProfile` (type in `profile.ts`), listed in
`index.ts`. The `Harness` type, tool tables, labels and everything below derive from it: identity and config folder,
how skills are read and invoked, how plan mode is entered, how MCP tool names are spelled, the canonical-to-native event
map, and the native tool names by kind. Code outside `src/core/harness/` never switches on a harness name. When a field
is missing, add it to the type.

To add a harness:

1. A profile file and its line in `src/core/harness/index.ts`.
2. A minimum version in `src/engine/update/min-versions.ts` and any gaps in `host-limits.ts`.
3. An adapter in `src/adapters/<id>/` implementing `Adapter` from `src/adapters/registry.ts` (`detect`, `build`,
   `installPlan`, `doctor`, and `hook` or an in-process runtime), kept thin.
4. Bindings in `canonical/hooks.yaml` and `canonical/statusline.yaml`, and an `except:` in `canonical/mcp.yaml` for any
   server it should not get.

For a command-hook harness the shared wiring lives in `src/adapters/shared/command-host/` (`commandDeps`, `runFrame`
and the common events), with the codec in `shared/claude-dialect.ts` for Claude-shaped hosts. Qwen Code and AGY CLI use
it. `tests/adapters/parity.test.ts` fails until everything is consistent.

## Transactions and the ownership ledger

Every write into a harness folder is a `Plan` (`{ id, harness, ops }`) applied by `applyPlans()` in `src/engine/txn.ts`.
Ops include `file`, the JSON, JSONC and YAML merges, `toml-tables`, `md-block`, `symlink`, `remove` and `exec`, and each
names its `owner`. A transaction takes a lock, backs up what it will touch under `~/.buracle/backups/<txn>`, journals,
writes atomically, verifies, and records each path in the ledger `~/.buracle/state/owned.json`.

The ledger protects user files. A file that is not in the ledger, or whose hash changed since Buracle Stack wrote it, becomes a
conflict and the user's version stays. Uninstall removes only what the ledger shows Buracle Stack wrote. An unreadable ledger
stops the run. A failed transaction rolls back, and a journal a crash left unfinished is repaired by `repairUnsettled()`
before `buracle install` or `buracle update` write anything. Every path comes from `src/engine/paths.ts`, which honors
`HOME` and `BURACLE_HOME`, so tests and dev builds stay out of the real folders.

Install builds the generated files, copies the checkout to a frozen runtime under `~/.buracle/runtime/<id>` and checks
it, installs the toolchain, then applies the core plan, the skills plan and one plan per detected harness
(`src/engine/update/install-core.ts`). A failing harness rolls back alone. Hooks and the CLI run the frozen runtime, so a
checkout edit reaches them at the next install.

## The Brain

One CortexDB file, `~/.buracle/brain/brain.db`, holds every memory. The person is scope `user` (user id `person`) and
each project is scope `global` with its slug as namespace. `memory_id` is global, so `src/memory/store.ts` alone
prefixes it (`u/<id>`, `p/<slug>/<id>`). CortexDB must be 2.137.0 or newer (`CORTEXDB_MIN_VERSION` in
`src/engine/toolchain/cortexdb.ts`).

A memory has a kind, title, summary, body, tags, cited files, entities, importance, `origin` (`explicit` or `inferred`)
and `confidence`. Native fields handle `ttl_seconds` (sessions 45 days, handoffs 14), `supersedes` and `review_status`.
`src/core/memory/redact.ts` masks secrets on every write path. An inferred write never changes an explicit, pinned or
verified memory; it is stored beside it, marked as contradicting.

Capture is small. Adapters append redacted entries to a session spool file and start no process. The files a session
touched come from git. At session end one detached, bounded `buracle mem finalize` (`src/memory/finalize.ts`) writes the
session memory, files stated preferences, asks a harness CLI with usage headroom for durable findings (validated as a
whole) and settles up to three older sessions. It ends with CortexDB's `sweep_expired` and drops old records, stale
spools and dead locks. A backup is a copy of the whole file (`src/memory/backup.ts`), taken at a session end when the
newest is over a day old; the newest ten are kept.

A turn end arms one waiting finalizer per session that runs `mem finalize` after 10 quiet minutes
(`src/memory/quiet.ts`, `mem finalize --when-quiet`), so a host with no session-end event or a killed terminal is
finalized too. Nothing is armed under `BURACLE_NO_AUTOSTART=1`, with capture off or in a runner child. A capture that a
missing runner or a rate limit holds back counts its holds and is given up after `CAPTURE_HOLDS_MAX` (8), with the
session memory kept. A failed runner is sorted by `runnerFailureKind` (`src/memory/runner.ts`): login, refused or
transient, each with its own wait. A CLI whose headless mode keeps its tools (profile field `runnerKeepsTools`, AGY CLI)
runs only with `memory.runners.withTools`. Nothing else runs in the background but the dream.

A dream (`src/memory/dream.ts`, pure part in `src/core/memory/dream.ts`) links memories that state the same fact in
other words. Word overlap finds the candidates, with a small static embedding model where words are few
(`src/memory/embed.ts`, optional, read by that one process), one bounded model call names and quotes those that say the same, and
`src/core/memory/same-claim.ts` checks every pair. A link is an observation (`src/core/memory/observation.ts`): ids,
versions and claim hashes, no text, and it holds only for memories unchanged since. A plain search folds linked memories
into one row (`src/memory/observations.ts`). Only the two detached session ends start one by themselves, after their own
work, under the one model slot, at most once an hour on the machine and once a day for a brain.

## Plan runs, waits and orchestrated sessions

A plan-build, goal-build or bugfix run has no size and no limit on time, tasks, waves, checks, reviews or rounds.
Evidence ends a loop: when the same failure comes back with nothing new learned, or only the user can lift the blocker,
the agent asks with `buracle plan pause --kind decision`. `RUNAWAY_PER_PLAN` and `RUNAWAY_PER_CHAIN`
(`src/core/plan/state.ts`) only stop a stop guard that continues a turn endlessly.

`buracle plan full-check` records the tree the last full-check run proved (`src/workflow/plan-run.ts`). `buracle plan
status` says whether the code changed since, and `verify` and `approve-result` warn when it did. `buracle plan review
start` and `done` keep the reviews, so a reviewer that runs across a compaction is collected and not launched again.

The stop guard (H08) holds the turn of an approved plan until it is `VERIFIED`, paused or waiting. A wait is declared
with `buracle plan pause --for workers` or `--for background --reason "<what>"` (CI, a deploy, a long build, a download).
It asks nothing, approves nothing and never replaces a pause that waits for the user, and a valid one does not count
toward the runaway limits. When the session wakes, the plan runs again and the agent checks the result first. Where the
harness reports its live work (`liveWork` in `src/core/plan/background.ts`), the list is empty and no orchestrator runs
the session, the guard says so once. The profile field `wakesOnWork` says whether finished work wakes an idle session.
Where it does not (Codex, Pi) `--for background` is refused without an orchestrator, and the agent waits in the
foreground. Background work the guard sees by itself stays a shortcut.

`src/core/policy/orchestrator.ts` reads how a session is orchestrated: the markers Orca, herdr and t3code
set, or `BURACLE_ORCHESTRATED` (`worker`, `lead`, another value for an unknown role, `0`/`false`/`no`/`off` for none). A
prompt that holds a lane brief makes the session a worker too, under any orchestrator or none (`isLaneBrief`;
`src/adapters/shared/lane-session.ts` keeps it in the session state). A role the variable names wins, and a workflow the
user starts in the session ends the role. A worker is never held at Stop, the lane guard (H01) denies it plan, flow and worktree-cleanup state commands, and H20 denies
its consent requests with a line that sends them to its coordinator. A lead keeps every hold; its turn may end when
the last message reports a wait for its workers (`waitsOnWorkers`) or a wait is declared. `buracle lanes brief` (`src/workflow/lane-brief.ts`,
`src/cli/commands/lanes.ts`) groups the open tasks into lanes by shared files and `Depends on:` lines and writes one
brief per lane under the git common dir. `src/workflow/worktree.ts` reads the base of a worktree Buracle Stack did not
create from its branch's reflog.

## Generation and drift

`buracle build` runs every adapter's generator over `canonical/` and `src/core/` and writes `harness/<harness>/`,
`harness/agents-skills/` and `harness/hook-data.json`, plus the committed command reference and the local
`docs/reference/`. Output is deterministic and every file is listed in `harness/.manifest.json`; only listed files are
deleted as stale. `harness/` is committed on no branch, and `buracle install` and `buracle update`
build it first in a checkout that has none.

`buracle build --check` writes nothing. It builds twice into temporary roots and fails unless the trees are identical and
the manifest is exact; it also compares a local `harness/` and the committed command reference. Every CLI run refreshes
`$BURACLE_HOME/state/runtime-config.json`, so point `HOME` and `BURACLE_HOME` at a temp folder in development. CI runs
the three release checks on macOS arm64 and Linux x64; `AGENTS.md` has the commands and the branch model.

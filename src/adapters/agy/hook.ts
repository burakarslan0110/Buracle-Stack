import { closeSync, openSync, readSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { ToolCall } from '../../core/events'
import { classifyTool } from '../../core/events'
import { skillOf } from '../../core/policy/usage'
import { atomicWriteSync, ensureDirSync, readJsonSafeSync } from '../../engine/fsx'
import type { AdapterContext } from '../registry'
import {
  afterTool, commandDeps, guardTool, knownServers, promptContext, runFrame, sharedSkillsDir, startContext, stopReason, trackSkillLoad, trackSlashWorkflow, type FrameSpec,
} from '../shared/command-host/index'
import { isObj, str, out, type HookOutcome } from '../shared/claude-dialect'
import { claudeChanges, type FileChange } from '../shared/write-content'
import { clipBytes, CONTEXT_BUDGET_BYTES, fitParts, spool, workspaceStart, type PipelineDeps } from '../shared/pipeline/index'

const H = 'agy' as const
/** What a PostToolUse or PreToolUse note may keep waiting for the next model call. */
const PENDING_MAX = 6

// ---- The AGY dialect: camelCase payloads, and answers that are not Claude Code's -------------------------------------

/** Context for the model: AGY takes it as a system message step (SessionStart and PreInvocation only). */
function injectOut(parts: readonly string[]): HookOutcome {
  const text = fitParts(parts, CONTEXT_BUDGET_BYTES).join('\n\n')
  return text === '' ? out({}) : out({ injectSteps: [{ systemMessage: { systemMessage: clipBytes(text, CONTEXT_BUDGET_BYTES) } }] })
}

/**
 * The answers of PreToolUse and Stop. AGY's hook contract makes `decision` required on both: AGY CLI 1.5.21 denies a
 * tool call whose PreToolUse hook answers `{}` ("tool call denied by pre-tool hook: " with no reason). A shell command
 * the guards let through is answered `ask`, so AGY's own command approval (request-review) still decides, and a
 * hook's `allow` never grants what the user did not; `-p` runs and `--dangerously-skip-permissions` (how Orca starts
 * AGY) approve it without a prompt. Every other call is answered `allow`, the no-objection AGY gives a hook: it does
 * not lift AGY's admin review, the terminal sandbox or an "always ask" file-access policy (AGY changelog).
 */
const allowOut = (): HookOutcome => out({ decision: 'allow' })
const askOut = (): HookOutcome => out({ decision: 'ask' })
const denyOut = (reason: string): HookOutcome => out({ decision: 'deny', reason })
const blockOut = (reason: string): HookOutcome => out({ decision: 'continue', reason })
const stopOut = (): HookOutcome => out({ decision: 'stop' })
/** The answer that changes nothing, as AGY's contract words it for each event. */
const quietOut = (event: string): HookOutcome => (event === 'PreToolUse' ? allowOut() : event === 'Stop' ? stopOut() : out({}))

/** A tool argument may arrive JSON-quoted (`"\"npm test\""`). */
function unquote(v: unknown): unknown {
  if (typeof v !== 'string' || v.length < 2 || !v.startsWith('"') || !v.endsWith('"')) return v
  try { return JSON.parse(v) as unknown } catch { return v }
}

function jsonObject(v: unknown): Record<string, unknown> {
  if (isObj(v)) return v
  if (typeof v !== 'string') return {}
  try { const o: unknown = JSON.parse(v); return isObj(o) ? o : {} } catch { return {} }
}

/** AGY gives a subagent a conversation of its own and names the user's in `rootConversationId` (1.5.22 and later). */
function isSubagent(p: Record<string, unknown>): boolean {
  const root = str(p['rootConversationId'])
  return root !== undefined && root !== '' && root !== p['conversationId']
}

/**
 * The call as the shared classifier reads it: AGY's argument names (`CommandLine`, `TargetFile`, ...) renamed to the
 * names it knows. An edit tool the profile does not list but that names a `TargetFile` counts as an edit, and an
 * unclassifiable `mcp…` name is an MCP call of an unknown server, so the MCP write guard looks at its arguments.
 */
function decodeCall(p: Record<string, unknown>, sid: string, ctx: AdapterContext): ToolCall {
  // An MCP tool is called through one tool, with its arguments as an object or as JSON text.
  const outer = isObj(p['toolCall']) ? p['toolCall'] : {}
  if (outer['name'] === 'call_mcp_tool' && isObj(outer['args'])) {
    const a = outer['args']
    const server = str(unquote(a['ServerName'])) ?? 'unclassified'
    const tool = str(unquote(a['ToolName'])) ?? 'unclassified'
    const cwd = str(p['cwd']) ?? str((p['workspacePaths'] as unknown[] | undefined)?.[0]) ?? ''
    return { harness: H, sessionId: sid, cwd, tool: `mcp_${server}_${tool}`, input: jsonObject(a['Arguments']), kind: 'mcp', paths: [], mcp: { server, tool } }
  }
  const tc = isObj(p['toolCall']) ? p['toolCall'] : {}
  const tool = str(tc['name']) ?? ''
  const args = isObj(tc['args']) ? tc['args'] : {}
  const arg = (k: string): string | undefined => str(unquote(args[k]))
  const target = arg('TargetFile') ?? arg('AbsolutePath') ?? arg('Path')
  const input: Record<string, unknown> = { ...args }
  // `manage_task` types its `Input` into a running command, which the guards read as a command.
  const command = arg('CommandLine') ?? (tool === 'manage_task' ? arg('Input') : undefined)
  if (command !== undefined) input['command'] = command
  if (target !== undefined) input['file_path'] = target
  const cwd = (tool === 'run_command' ? arg('Cwd') : undefined) ?? str(p['cwd']) ?? str((p['workspacePaths'] as unknown[] | undefined)?.[0]) ?? ''
  const servers = knownServers(ctx, H)
  let cls = classifyTool(H, tool, input, cwd, servers)
  if (cls.kind === 'other' && target !== undefined && arg('CodeContent') !== undefined) cls = classifyTool(H, 'write_to_file', input, cwd, servers)
  else if (cls.kind === 'other' && target !== undefined && (arg('TargetContent') !== undefined || args['ReplacementChunks'] !== undefined)) cls = classifyTool(H, 'replace_file_content', input, cwd, servers)
  else if (cls.kind === 'other' && /^mcp/i.test(tool)) cls = { kind: 'mcp', paths: [], mcp: { server: arg('ServerName') ?? arg('serverName') ?? 'unclassified', tool: arg('ToolName') ?? tool } }
  return { harness: H, sessionId: sid, cwd, tool, input, ...cls }
}

function jsonList(v: unknown): unknown[] {
  if (typeof v !== 'string') return []
  try { const o: unknown = JSON.parse(v); return Array.isArray(o) ? o : [] } catch { return [] }
}

/** The text each file gets, as far as the call shows it, in the shape the write guard reads. */
function changesOf(c: ToolCall): FileChange[] {
  const a = (k: string): unknown => unquote(c.input[k])
  if (c.tool === 'write_to_file') return claudeChanges('Write', { content: a('CodeContent') }, c.paths)
  // An append leaves the old text in place, which `Content` alone does not show: the guard then says it cannot see the result.
  if (c.tool === 'write_file') return a('Append') === true || a('Append') === 'true' ? [] : claudeChanges('Write', { content: a('Content') }, c.paths)
  if (c.tool === 'edit_file') {
    const list = Array.isArray(c.input['Edits']) ? c.input['Edits'] : jsonList(c.input['Edits'])
    const edits = list.length > 0 ? list : [{ Target: a('Target'), Replacement: a('Replacement') }]
    return claudeChanges('MultiEdit', { edits: edits.map(e => { const o = isObj(e) ? e : {}; return { old_string: o['Target'], new_string: o['Replacement'] } }) }, c.paths)
  }
  if (c.tool === 'multi_replace_file_content' && Array.isArray(a('ReplacementChunks'))) {
    const edits = (a('ReplacementChunks') as unknown[]).map(e => { const o = isObj(e) ? e : {}; return { old_string: o['TargetContent'], new_string: o['ReplacementContent'] } })
    return claudeChanges('MultiEdit', { edits }, c.paths)
  }
  if (c.tool === 'replace_file_content') return claudeChanges('Edit', { old_string: a('TargetContent'), new_string: a('ReplacementContent') }, c.paths)
  return []
}

// ---- State that outlives one hook call: the last user message, and notes that wait for the next model call ------------

interface TurnState { prompt?: string, pending: string[] }

const stateFile = (ctx: AdapterContext, sid: string): string => join(ctx.paths.sessionDir(H, sid), 'agy-turn.json')

function readTurn(ctx: AdapterContext, sid: string): TurnState {
  const r = readJsonSafeSync<unknown>(stateFile(ctx, sid))
  const v = r.ok && isObj(r.value) ? r.value : {}
  return { ...(typeof v['prompt'] === 'string' ? { prompt: v['prompt'] } : {}), pending: Array.isArray(v['pending']) ? v['pending'].filter((x): x is string => typeof x === 'string') : [] }
}

function writeTurn(ctx: AdapterContext, sid: string, s: TurnState): void {
  ensureDirSync(ctx.paths.sessionDir(H, sid))
  atomicWriteSync(stateFile(ctx, sid), JSON.stringify(s) + '\n')
}

/** AGY cannot add context at PreToolUse or PostToolUse: the notes wait, once, for the next PreInvocation (which follows every tool result). */
function later(ctx: AdapterContext, sid: string, notes: readonly string[]): void {
  const keep = notes.map(n => n.trim()).filter(n => n !== '')
  if (keep.length === 0) return
  const s = readTurn(ctx, sid)
  writeTurn(ctx, sid, { ...s, pending: [...s.pending, ...keep].slice(-PENDING_MAX) })
}

// ---- The events -------------------------------------------------------------------------------------------------------

const wsPath = (p: Record<string, unknown>): string | undefined => str((p['workspacePaths'] as unknown[] | undefined)?.[0])

export async function handleAgyHook(event: string, stdin: string, ctx: AdapterContext): Promise<HookOutcome> {
  const d = commandDeps(H, H, ctx)
  const spec: FrameSpec = {
    harness: H, label: H, quiet: quietOut, sessionIdOf: p => p['conversationId'], cwdOf: p => str(p['cwd']) ?? wsPath(p) ?? process.cwd(),
    // The memory runner's own child gets an empty answer at the two events that load context.
    runnerSkips: ['SessionStart', 'PreInvocation'],
    guards: (p, sid) => preToolUse(d, p, sid, true),
    event: (ev, p, sid, cwd, now) => run(d, ev, p, sid, cwd, now),
  }
  return runFrame(spec, event, stdin)
}

async function run(d: PipelineDeps, event: string, p: Record<string, unknown>, sid: string, cwd: string, now: number): Promise<HookOutcome> {
  switch (event) {
    case 'SessionStart': {
      if (isSubagent(p)) return injectOut([await d.step('H21 workspace (subagent)', '', () => workspaceStart({ sessionId: sid, cwd, subagent: true, now }, d))])
      const model = str(p['modelName'])
      return injectOut(await startContext(d, { sid, cwd, source: 'startup', now, ...(model !== undefined ? { model } : {}) }))
    }
    case 'PreInvocation': return preInvocation(d, p, sid, cwd, now)
    case 'PreToolUse': return preToolUse(d, p, sid, false)
    case 'PostToolUse': return postToolUse(d, p, sid, cwd, now)
    case 'Stop': return stopHook(d, p, sid, cwd, now)
    default: return quietOut(event)
  }
}

/**
 * PreInvocation fires before every model call, and AGY's payload does not say whether the call answers the user or a
 * tool result: `lastUserInput` is the user's latest message in both. The prompt step runs when that message differs
 * from the one this conversation last saw, so a message sent twice in a row is the one case it misses. Notes left by
 * the tool events go out once, with the first model call after them.
 */
async function preInvocation(d: PipelineDeps, p: Record<string, unknown>, sid: string, cwd: string, now: number): Promise<HookOutcome> {
  const text = str(p['lastUserInput']) ?? ''
  const state = readTurn(d.ctx, sid)
  const parts: string[] = []
  // A subagent's first message is the brief of the agent that started it: it carries no word of the user.
  if (text !== '' && text !== state.prompt && !isSubagent(p)) {
    await trackSlashWorkflow(d, { sid, text, now })
    parts.push(...await promptContext(d, { sid, cwd, text, userText: true, now, skillsDir: sharedSkillsDir(d.ctx), readOnly: false }))
  }
  parts.push(...state.pending)
  if (text !== state.prompt || state.pending.length > 0) writeTurn(d.ctx, sid, { ...(text !== '' ? { prompt: text } : {}), pending: [] })
  return injectOut(parts)
}

async function preToolUse(d: PipelineDeps, p: Record<string, unknown>, sid: string, guardsOnly: boolean): Promise<HookOutcome> {
  const call = decodeCall(p, sid, d.ctx)
  if (guardsOnly && call.kind === 'other') return allowOut()
  if (call.kind === 'bash' && call.command === undefined) return askOut()
  const r = await guardTool(d, { call, now: Date.now(), subagent: isSubagent(p), guardsOnly, changes: changesOf })
  if (r.action === 'deny') return denyOut(r.reason)
  later(d.ctx, sid, r.context)
  return call.kind === 'bash' ? askOut() : allowOut()
}

async function postToolUse(d: PipelineDeps, p: Record<string, unknown>, sid: string, cwd: string, now: number): Promise<HookOutcome> {
  const call = decodeCall(p, sid, d.ctx)
  const server = call.kind === 'mcp' ? call.mcp?.server : undefined
  // AGY loads a skill by reading its SKILL.md: a workflow's run starts with that read.
  if (call.kind === 'read' && str(p['error']) === undefined) await trackSkillLoad(d, { sid, skillId: skillOf(call, H), now })
  const context = await afterTool(d, { sid, cwd, now, subagent: isSubagent(p), call, ok: str(p['error']) === undefined, ...(server !== undefined && server !== 'unclassified' ? { mcpServer: server } : {}) })
  later(d.ctx, sid, context)
  return out({})
}

/** How much of the end of AGY's transcript is read for the last answer. */
const TRANSCRIPT_TAIL_BYTES = 512 * 1024

/**
 * The model's last answer, from the transcript the payload names (`transcriptPath`): JSONL steps, where an answer is a
 * `PLANNER_RESPONSE` step of source `MODEL` with text `content`. Only the file's tail is read; no answer, no text.
 */
export function lastModelAnswer(path: string | undefined): string | undefined {
  if (path === undefined || path === '') return undefined
  let fd: number | undefined
  try {
    const st = statSync(path)
    if (!st.isFile() || st.size === 0) return undefined
    const n = Math.min(st.size, TRANSCRIPT_TAIL_BYTES)
    const buf = Buffer.alloc(n)
    fd = openSync(path, 'r')
    readSync(fd, buf, 0, n, st.size - n)
    const lines = buf.toString('utf8').split('\n')
    for (let i = lines.length - 1; i >= 0; i--) {
      let step: unknown
      try { step = JSON.parse(lines[i] as string) } catch { continue }
      if (isObj(step) && step['source'] === 'MODEL' && step['type'] === 'PLANNER_RESPONSE') {
        const text = str(step['content'])
        if (text !== undefined && text.trim() !== '') return text
      }
    }
    return undefined
  } catch { return undefined } finally { if (fd !== undefined) closeSync(fd) }
}

/**
 * Stop fires at the end of every turn. The guard runs for a normal end (`NO_TOOL_CALL`) only: a cancelled or failed
 * turn is not one the model may be pushed to continue. Every turn is spooled (it arms the quiet finalizer), with the
 * model's last answer from the transcript, since AGY's payload carries no assistant text.
 */
async function stopHook(d: PipelineDeps, p: Record<string, unknown>, sid: string, cwd: string, now: number): Promise<HookOutcome> {
  if (isSubagent(p)) return stopOut()
  const reason = str(p['terminationReason'])
  const last = lastModelAnswer(str(p['transcriptPath']))
  if (reason !== undefined && reason !== 'NO_TOOL_CALL') {
    await spool(d, sid, [{ ts: now, ev: 'turn', ...(last !== undefined ? { excerpt: last } : {}) }])
    return stopOut()
  }
  const why = await stopReason(d, { sid, cwd, now, hookActive: p['continuationActive'] === true, backgroundWait: p['fullyIdle'] === false, liveWork: typeof p['fullyIdle'] === 'boolean' ? !p['fullyIdle'] : undefined, readOnly: false, spoolTurn: true, ...(last !== undefined ? { lastMessage: last } : {}) })
  return why !== undefined ? blockOut(why) : stopOut()
}

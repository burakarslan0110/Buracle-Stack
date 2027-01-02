import { AGY_EVENTS } from './native-events'
import { lowerWordToken, type HarnessProfile } from './profile'

// AGY CLI (the `agy` program, Antigravity): command hooks read from `hooks.json` in its customization root. The shapes
// are those of the hooks reference embedded in the program (v1.6.2) and published at https://antigravity.google/docs/hooks.
export const agyProfile: HarnessProfile = {
  id: 'agy',
  label: 'AGY CLI',
  shortLabel: 'AGY',
  noteName: 'agy',
  bin: 'agy',
  proc: { base: /^agy$/ },
  runtime: 'command',
  noStdinPrint: true,
  runnerKeepsTools: true,
  statusLineCommand: true,
  editBudgetMs: 28_000,
  // The global customization root, found under HOME: `ANTIGRAVITY_CONFIG_REL_DIR` is named in the program, but with it set
  // `agy mcp add` still wrote `<HOME>/.gemini/config/mcp_config.json` (1.5.9), so it counts as a relocation variable to
  // guard and nothing more; tests and probes relocate the folder with HOME.
  configDir: { key: 'agyDir', under: '.gemini/config' },
  relocationEnv: ['ANTIGRAVITY_CONFIG_REL_DIR'],
  sessionEnv: ['ANTIGRAVITY_CONVERSATION_ID'],
  // The second entry is the CLI's own settings file (status line), which sits beside the customization root.
  protectedDirs: [
    { key: 'agyDir', under: '.gemini/config', entries: ['hooks.json', 'mcp_config.json', 'config.json', 'plugins/'] },
    { key: 'agyDir', under: '.gemini', entries: ['antigravity-cli/settings.json'] },
  ],
  selfText: { what: "AGY CLI's own configuration, which registers Buracle Stack's guard hooks", remedy: "ask the user to make this change themselves, or use AGY's own commands (`agy mcp …`, `agy plugin …`, `/hooks`)" },
  skills: {
    // AGY reads the user's ~/.agents/skills since 1.5.16. Before that the install linked every skill into <config>/skills,
    // which AGY still reads for the skills the user puts there.
    readsAgentsDir: true,
    linkDir: 'skills',
    readsClaudeUserDir: false,
    readsClaudeProjectDir: false,
    invoke: { slash: true, dollar: false, at: false, commandTag: false },
    mention: id => `/${id}`,
    agentPrefix: '',
    howto: 'the user starts a workflow with /<id>; you load one by reading its SKILL.md',
    load: (id, _explicit, file) => `read ${file ?? `~/.agents/skills/${id}/SKILL.md`}`,
    candidateHow: 'read ~/.agents/skills/<id>/SKILL.md',
  },
  plan: {
    enter: 'ask the user to switch to plan mode (`--mode plan`), then to say "continue", and end the turn',
    readOnly: { name: "AGY's plan mode", leave: 'leave plan mode' },
    approval: false,
  },
  // An MCP tool reaches the model through `call_mcp_tool` (ServerName, ToolName, Arguments), or under this name when its
  // server is loaded eagerly. The adapter treats any `mcp…` name it cannot place as an MCP call, so the MCP write guard
  // still reads its arguments.
  wakesOnWork: true,
  mcp: {
    prefix: 'mcp_',
    separator: '_',
    token: lowerWordToken,
    ambiguous: true,
    syntax: 'mcp_<server>_<tool>, or call_mcp_tool with ServerName <server> and ToolName <tool>',
    hiddenNote: '* = not on your tool list: call its tools through call_mcp_tool',
  },
  mcpClient: { includes: ['antigravity', 'agy'] },
  events: {
    map: {
      sessionStart: ['SessionStart'],
      prompt: ['PreInvocation'],
      preTool: ['PreToolUse'],
      postTool: ['PostToolUse'],
      stop: ['Stop'],
      preCompact: null,
      sessionEnd: null,
    },
    native: AGY_EVENTS,
  },
  tools: {
    kinds: {
      // The names AGY uses today, then the ones it used before (its matchers do not translate them).
      write_file: 'write',
      edit_file: 'edit',
      read_file: 'read',
      ask_question: 'ask_user',
      update_steps: 'todo',
      run_command: 'bash', send_command_input: 'bash',
      replace_file_content: 'edit', multi_replace_file_content: 'edit', notebook_edit: 'edit',
      write_to_file: 'write',
      view_file: 'read', view_file_outline: 'read',
      list_dir: 'search', grep_search: 'search', find_by_name: 'search', codebase_search: 'search',
      search_web: 'web_search',
      read_url_content: 'web_fetch',
      ask_user: 'ask_user',
      invoke_subagent: 'agent',
    },
    names: { ask_user: 'ask_question', todo: 'update_steps', spawn_agent: 'invoke_subagent' },
  },
}

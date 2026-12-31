const os = require('os');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const db = require('../db');
const { TerminalSnapshot, createHistoryArchive } = require('../lib/terminal-snapshot');
const { RESET_INPUT_MODES, watchShellReturn } = require('../lib/terminal-input-modes');
const { createActivityTracker, foregroundCommand, isShellForeground, baseName } = require('../lib/terminal-activity');
const { noteTerminalInput } = require('../lib/terminal-recent-input');
const { createActivityStream } = require('../lib/terminal-activity-stream');
const { repairSpawnHelperPermissions } = require('../lib/node-pty-runtime');
const { utf8LocaleEnv } = require('../lib/terminal-locale');
const { clipboardShimEnv } = require('../lib/clipboard-shims');
const { listSessions, startupCommand, newClaudeCommand, forkClaudeCommand, runningBackground, SESSION_ID, officialModelFlag, sessionFile, customTitleOf } = require('../lib/agent-sessions');
const { resolveTerminalUser, userCanEnter, terminalEnvFor } = require('../lib/terminal-user');
const claudeManaged = require('../lib/claude-managed');
const { claudeHome, legacyClaudeHome, withoutClaudeEnv, prepareClaudeHome, seedClaudeHome, seedClaudeMd, legacyInstructionExcludes, approveExternalIncludes } = require('../lib/claude-home');
const { terminalColorEnv } = require('../lib/terminal-color-env');
const { processCwd, cwdInRoot } = require('../lib/terminal-cwd');
const { peerFsSettings } = require('../services/peer-fs-settings');
const { createPresence } = require('../lib/terminal-presence');
const { createChatSeen } = require('../lib/chat-seen');
const { reap, reapSync, hangUpSync } = require('../services/terminal-reaper');
const { sharedClock } = require('../lib/terminal-poll');
const { createAgentRenamer, sanitizeAgentName } = require('../lib/agent-rename');
const { createTurnEndWatch } = require('../lib/agent-turn-end');
const notebookFormat = require('../lib/notebook-format');
const { createRunLog } = require('../lib/attention-run-log');
const { bootId } = require('../lib/boot-id');
const terminalRestore = require('../lib/terminal-restore');
const { settingsAtSwitch, startedWithOwnOptions } = require('../lib/terminal-session-settings');
const { readClaudeScreen, createBoxWatch, BOX_STABLE_MS, UNKNOWN_SCREEN_MS } = require('../lib/claude-screen');
const agentBackends = require('../lib/agent-backends');
const claudeBackground = require('../lib/claude-background');

// Shell notebooks (docs/design/shell-notebook.md): a task_terminals row with agent 'notebook' is a notebook, not a terminal. Its shell (the kernel) is
// run by services/notebook-kernels.js, which registers itself here when it is first used; the feeds below then include running cells. Nothing in
// this file binds an agent session, types a command or opens a WebSocket shell for such a row.
let notebookKernels = null;
function setNotebookKernels(service) { notebookKernels = service || null; }
const kernels = () => notebookKernels || require('../services/notebook-kernels').getNotebookKernels();
function isNotebookRow(taskId, id) {
  if (id === 'default') return false;
  const row = prepared('SELECT agent FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(Number(taskId), id);
  return Boolean(row && row.agent === 'notebook');
}

// The home whose agent files list an agent's sessions: Claude's config home is in the home of the user the shells run as
// (a root service drops to TERMINAL_USER, whose CLI writes it).
function sessionHome(agent) {
  if (agent !== 'claude') return undefined;
  const dropped = resolveTerminalUser().user;
  return dropped ? dropped.home : undefined;
}

// The statements of the hot paths (the terminal list, the activity helpers, the desktop window's lookups, the socket's access check) are
// prepared once, at their first use, and reused: db.prepare compiles the SQL again on every call. Cold paths keep their inline db.prepare.
const statements = new Map();
function prepared(sql) {
  let statement = statements.get(sql);
  if (!statement) statements.set(sql, statement = db.prepare(sql));
  return statement;
}

// Who hears that a Claude turn ended in a terminal (server.js: the plan usage bars, services/agent-usage.js `turnEnded`, and the browser
// tab care, services/browser-tab-care.js). Each listener gets (agent, { task_id, terminal_id }); the function returns one that removes it.
const agentTurnEndListeners = new Set();
function onAgentTurnEnd(listener) {
  if (typeof listener !== 'function') return () => {};
  agentTurnEndListeners.add(listener);
  return () => agentTurnEndListeners.delete(listener);
}
function agentTurnEnded(agent, where) {
  for (const listener of agentTurnEndListeners) { try { listener(agent, where); } catch { /* a listener's own problem */ } }
}
// Who hears that a terminal's shell ended: closed, deleted or restarted from the page, its task closed, or the shell exited by itself (the browser
// tab care closes that terminal's tabs). Each listener gets { task_id, terminal_id }.
const terminalEndListeners = new Set();
function onTerminalEnded(listener) {
  if (typeof listener !== 'function') return () => {};
  terminalEndListeners.add(listener);
  return () => terminalEndListeners.delete(listener);
}
function terminalEnded(taskId, terminalId) {
  for (const listener of terminalEndListeners) { try { listener({ task_id: Number(taskId), terminal_id: terminalId }); } catch { /* a listener's own problem */ } }
}
// Claude chat sessions (docs/design/claude-chat.md): a task_terminals row with agent 'claude' and ui 'chat' is a conversation run through the Agent SDK by
// services/claude-chat.js and never gets a PTY. The host registers itself here when it is first used; the feeds below then include its sessions.
let chatHost = null;
function setChatHost(host) { chatHost = host || null; }
// `tcli progress` of a session (routes/tcli-progress.js): only a chat shows it; a terminal session takes no notice.
function chatProgress(taskId, terminalId, id, body) {
  return Boolean(chatHost && chatHost.taskProgress(taskId, terminalId, id, body));
}
function chats() {
  if (!chatHost) {
    const { createClaudeChatHost } = require('../services/claude-chat');
    const settings = require('../services/claude-chat-settings').createClaudeChatSettings({ db });
    chatHost = createClaudeChatHost({ adapter: chatAdapter, maxLive: () => settings.get().max_live });
    // A browser question that opens or ends reaches the open chats (their step rows).
    try { require('../services/browser-approvals').getBrowserApprovals().onChange(() => { try { chatHost?.browserAnswersChanged?.(); } catch { /* a chat's own problem */ } }); } catch { /* no approvals service */ }
  }
  return chatHost;
}
// What a chat keeps besides its row (services/claude-chat-store.js), and "Open as terminal / chat" (services/claude-chat-switch.js).
let chatStoreService = null;
let chatDecisionStore = null;
const decisionStore = () => chatDecisionStore || (chatDecisionStore = require('../services/claude-chat-decisions').createClaudeChatDecisions({ db }));
const chatStore = () => chatStoreService || (chatStoreService = require('../services/claude-chat-store').createClaudeChatStore({ db }));
let chatSwitchService = null;
const chatSwitching = (taskId, id) => Boolean(chatSwitchService && chatSwitchService.switching(taskId, id));
let switchStarting = null; // the one terminal a switch starts itself, while everything else waits
function isChatRow(taskId, id) {
  if (typeof id !== 'string' || id === 'default') return false;
  const row = prepared('SELECT ui FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(Number(taskId), id);
  return Boolean(row && row.ui === 'chat');
}
// The sessions the host has seen that are still listed, with their activity.
const chatSessions = wanted => (chatHost ? chatHost.sessions().filter(item => (!wanted || wanted.has(item.taskId)) && isListedTerminal(item.taskId, item.terminalId)) : []);
const CHAT_NOT_TERMINAL_TEXT = 'This session is a chat session, not a terminal session.';
// One conversation is written by one process: a Claude terminal does not continue one while its chat session works.
const CHAT_BUSY_TEXT = 'This conversation is working in a chat session. Wait until it has finished, or stop it there, then open it in a terminal.';
const chatHolds = sessionId => Boolean(sessionId && chatHost && chatHost.holds(sessionId));
// A chat session that was deleted, or is marked to be (delete with Undo): it takes no message, and no terminal takes its place.
function chatClosed(taskId, id) {
  if (typeof id !== 'string' || id === 'default') return false;
  if (isChatRow(taskId, id)) return !isListedTerminal(Number(taskId), id);
  return Boolean(prepared('SELECT 1 FROM claude_chats_gone WHERE task_id = ? AND terminal_id = ?').get(Number(taskId), id))
    && !prepared('SELECT 1 FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(Number(taskId), id);
}
const chatNotTerminal = () => Object.assign(new Error('CHAT_NOT_TERMINAL'), { detail: CHAT_NOT_TERMINAL_TEXT, statusCode: 409 });

// The agents a terminal row can name (besides 'notebook'). A row of any other agent (an old 'codex' row) is a plain terminal.
const KNOWN_AGENTS = new Set(['claude']);
// Agents that were removed from T-Agent: a request for one makes a plain terminal, and listing their sessions answers an empty list.
const REMOVED_AGENTS = ['codex', 'opencode'];
// The agent a terminal runs: its row's agent, else claude when it holds the foreground (started by hand in a plain shell).
function terminalAgent(s) {
  const row = s.terminalId === 'default' ? null : prepared('SELECT agent FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(s.taskId, s.terminalId);
  if (row && (KNOWN_AGENTS.has(row.agent) || row.agent === 'notebook')) return row.agent;
  const names = foregroundCommand(s.pty);
  return names.includes('claude') ? 'claude' : null;
}

// The kind of program in a terminal of a task, also one started by hand in a plain shell (`added_by` of a task link); null when none is known.
function terminalProgram(taskId, terminalId) {
  const s = liveSession(taskId, terminalId);
  return s ? terminalAgent(s) : terminalInfo(taskId, terminalId).agent;
}

// The agents (claude, ...) of the terminals whose activity is 'running' now, for the plan usage bars (services/agent-usage.js).
function runningAgents() {
  const agents = new Set();
  for (const s of sessions.values()) {
    if (s.exiting || !s.activity || s.activity.state() !== 'running') continue;
    try { const agent = terminalAgent(s); if (agent) agents.add(agent); } catch { /* the next tick asks again */ }
  }
  if (chatHost && chatHost.sessions().some(item => item.activity.state() === 'running')) agents.add('claude');
  return [...agents];
}

// Sessions are keyed by task ID and terminal ID; omitted IDs name the implicit `default` terminal, which only older tasks have (lib/task-default-terminal.js).
const sessions = new Map();
// Shells taken out of `sessions` that wait for the reaper's look at the process table before they are killed (endShells).
const ending = new Set();
// Shells that were sent SIGHUP and have not ended yet (hangUp): asked again, then killed; the exit handler includes them.
const dying = new Set();
const HANG_UP_AGAIN_MS = 1000;
const HANG_UP_KILL_MS = 3000;
// Close codes the browser uses to tell "someone else is using this terminal" from a lost connection.
const TERMINAL_IN_USE_CLOSE = 4009;
const TERMINAL_TAKEN_CLOSE = 4010;

const MAX_BUFFER = 5 * 1024 * 1024;   // 5MB
// Flow control: pause the PTY while this much output is unsent (socket buffer) or unparsed (headless xterm queue).
const FLOW_HIGH = 1024 * 1024;
const FLOW_LOW = 256 * 1024;
const FLOW_POLL_MS = 20;
const AUTH_CACHE_MS = 1000;            // how long a successful access check is trusted
// Which terminals are on screen: the page reports { type: 'presence', foreground } per socket (lib/terminal-presence.js); the
// T-Attention notifiers send nothing for a session that is in the foreground (services/attention-notify.js, wired in server.js).
const presence = createPresence();

// Agent hooks (Claude Code) report activity back through this endpoint.
// The token is an HMAC of task + terminal, so it needs no storage and is only
// ever present in the environment of that terminal's PTY.
// The secret is kept in engine_identity (key `terminal_hook_secret_v1`, this machine only) so a token stays valid after a service restart:
// a process that outlives the shell's session (a script run, a background job, a `tcli browser` call in flight) keeps working, and a token
// is never valid on another engine. "Terminal hook token" in docs/design/tcli.md.
function loadHookSecret() {
  try {
    const row = db.prepare("SELECT value FROM engine_identity WHERE key = 'terminal_hook_secret_v1'").get();
    if (row && /^[0-9a-f]{64}$/.test(row.value)) return Buffer.from(row.value, 'hex');
    const made = crypto.randomBytes(32);
    db.prepare("INSERT OR REPLACE INTO engine_identity (key, value) VALUES ('terminal_hook_secret_v1', ?)").run(made.toString('hex'));
    return made;
  } catch {
    return crypto.randomBytes(32); // no database: a secret for this process only
  }
}
const hookSecret = loadHookSecret();
let hookEndpoint = null;

function setHookEndpoint(url) { hookEndpoint = url; }

function hookToken(taskId, id) {
  return crypto.createHmac('sha256', hookSecret).update(`${Number(taskId)}:${id}`).digest('hex');
}

// Whether `token` is the hook token of this task's terminal (the X-T-Agent-* headers of the peer file relay, routes/peer-fs.js).
function verifyHookToken(taskId, id, token) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(id) || typeof token !== 'string') return false;
  const expected = Buffer.from(hookToken(taskId, id));
  const given = Buffer.from(token);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

// Claude terminals follow the session Claude really runs (after /clear, /resume, a fork): Claude is started with
// `--settings "$TA_CLAUDE_SETTINGS"`, a JSON string in the PTY environment that adds one SessionStart hook for that
// process only (the person's own Claude settings and hooks are not touched and still apply). The hook
// (scripts/claude-session-hook.js) posts { session_id, source, cwd } to the hook endpoint with event=session.
const SESSION_HOOK_SCRIPT = path.resolve(__dirname, '..', 'scripts', 'claude-session-hook.js');
const shellQuote = value => `'${String(value).replace(/'/g, `'\\''`)}'`;
// With peer file access on, the same settings also allow the read-only tools of the `t-agent-peers` MCP server (by name), so reading
// a linked engine's file does not ask each time. Its `run_command` and `write_file` are not on the list: Claude Code's own permission
// prompt gates them like any command the agent types ("Running commands on linked engines" in docs/design/engine-exec.md).
// The same settings carry the terminal activity hooks of rules/claude/settings.json (the groups whose every command posts to $TA_HOOK_URL:
// start, stop, the questions with their waiting kind, end), so the state of a T-Agent terminal does not depend on what ~/.claude/settings.json
// holds ("Activity hooks come with the terminal" in docs/design/terminals.md). The run state of a terminal, on this machine or on a linked Engine, therefore needs
// nothing installed by hand. Claude Code runs the hooks of every settings source; an identical command in the person's file
// runs once, and an older copy there (another command) only reports the same event again.
const RULES_SETTINGS = path.resolve(__dirname, '..', 'rules', 'claude', 'settings.json');
let activityHooks = null;
function claudeActivityHooks() {
  if (activityHooks) return activityHooks;
  const out = {};
  try {
    const rules = JSON.parse(fs.readFileSync(RULES_SETTINGS, 'utf8'));
    for (const [event, groups] of Object.entries((rules && rules.hooks) || {})) {
      const mine = (Array.isArray(groups) ? groups : []).filter(group => group && Array.isArray(group.hooks) && group.hooks.length
        && group.hooks.every(hook => hook && typeof hook.command === 'string' && hook.command.includes('$TA_HOOK_URL')));
      if (mine.length) out[event] = mine;
    }
  } catch (error) {
    console.warn(`[terminal] could not read the activity hooks of rules/claude/settings.json: ${error.message}`);
  }
  activityHooks = out;
  return out;
}
function claudeSettings(peer = false, backendEnv = null, mdExcludes = []) {
  const command = `${shellQuote(process.execPath)} ${shellQuote(SESSION_HOOK_SCRIPT)} >/dev/null 2>&1 || true`;
  const activity = claudeActivityHooks();
  const settings = { hooks: { ...activity, SessionStart: [...(activity.SessionStart || []), { hooks: [{ type: 'command', command, timeout: 10 }] }] } };
  if (peer) settings.permissions = { allow: PEER_READ_TOOLS.map(tool => `mcp__${PEER_MCP_NAME}__${tool}`) };
  // The person's own ~/.claude/CLAUDE.md is not read by a session of the managed home ("Instruction files of the person" in docs/design/agent-homes.md).
  if (mdExcludes.length) settings.claudeMdExcludes = [...new Set(mdExcludes)];
  // A terminal on another backend repeats the variables that are no secret (never the key), so an `env` of the person's own Claude settings cannot send it back.
  if (backendEnv) settings.env = { ...backendEnv };
  return JSON.stringify(settings);
}

// Peer file access ("Peer file access" in docs/design/peer-file-access.md, MCP part): when the switch of services/peer-fs-settings.js is on and the hook endpoint
// is known, every Claude session started here gets the `t-agent-peers` MCP server (read tools, and run_command / write_file for the main engine) (scripts/peer-mcp.js), added for
// that process only on its command line (the person's own MCP servers and config files are not touched and still apply). The server
// calls this Engine's relay at TA_PEER_URL with TA_PEER_TASK, TA_PEER_TERMINAL and the terminal's TA_HOOK_TOKEN. The token is only
// ever in the environment: the command lines reference variables, so `ps` shows no secret.
//  - Claude: `--mcp-config "$TA_MCP_CONFIG"` (a JSON string). Claude starts stdio MCP servers with its whole environment, so the
//    TA_* variables reach the server as they are. `--mcp-config` takes several values, so it stays the last option of the line.
const PEER_MCP_NAME = 't-agent-peers';
const PEER_READ_TOOLS = ['list_engines', 'list_dir', 'read_file', 'search'];
const PEER_MCP_SCRIPT = path.resolve(__dirname, '..', 'scripts', 'peer-mcp.js');
const CLAUDE_PEER_FLAGS = '--mcp-config "$TA_MCP_CONFIG"';

// Whether new sessions get the peer tools: only with a known hook endpoint (the relay is on the same server) and the switch on.
function peerFsOn() {
  if (!hookEndpoint) return false;
  try { return peerFsSettings().enabled(); } catch (error) {
    console.warn(`[terminal] could not read the peer file access switch: ${error.message}`);
    return false;
  }
}

function peerEnv(taskId, id) {
  return {
    TA_PEER_URL: `${hookEndpoint.replace(/^([a-z]+:\/\/[^/]+).*$/i, '$1')}/api/peer-fs`, // the hook endpoint's origin
    TA_PEER_TASK: String(Number(taskId)),
    TA_PEER_TERMINAL: String(id),
    TA_MCP_CONFIG: JSON.stringify({ mcpServers: { [PEER_MCP_NAME]: { type: 'stdio', command: process.execPath, args: [PEER_MCP_SCRIPT] } } }),
  };
}

// The command typed for an agent terminal. Claude gets the session hook when the hook endpoint is known (the same condition that
// puts TA_CLAUDE_SETTINGS into the PTY environment); with `peer` (the same value hookEnv got for this shell) Claude also
// gets the `t-agent-peers` MCP server.
// The `claude` that starts a session of T-Agent is the copy T-Agent keeps itself when there is one ("Claude Code of T-Agent" in docs/design/agent-homes.md): the
// shell of the terminal has its path in TA_CLAUDE_BIN, and the command falls back to the `claude` of the PATH when the variable is not there. Nothing changes
// while there is no such copy (or the person chose the system's), so the typed command stays `claude ...`.
function ownClaude(command) {
  if (!claudeManaged.preferredPath()) return command;
  return command.replace(/^claude(?=\s|$)/, '"${TA_CLAUDE_BIN:-claude}"');
}
function withSessionHook(agent, command, peer = peerFsOn()) {
  if (!command || !hookEndpoint) return command;
  const on = Boolean(peer);
  if (agent === 'claude') return `${ownClaude(command)} --settings "$TA_CLAUDE_SETTINGS"${on ? ` ${CLAUDE_PEER_FLAGS}` : ''}`;
  return command;
}

// A Claude terminal the person named (at creation or by a rename: title_custom) starts Claude with that name as the session's display name
// ("Agent terminals" in docs/design/terminals.md): `--name "$TA_SESSION_NAME"`, the name itself only in the PTY environment, so quotes, `$` or backticks in it are
// never parsed by the shell. Claude writes it to the session file as its custom-title (a resume with a new name appends one), so the name shows in
// Claude's prompt box, its /resume picker and the terminal title. It goes right after the base command: --settings and --mcp-config follow
// (--mcp-config takes several values, so it stays last).
const CLAUDE_NAME_FLAG = '--name "$TA_SESSION_NAME"';
const NAMED_AGENTS = new Set(['claude']);
function sessionName(taskId, id) {
  if (id === 'default') return null;
  const row = db.prepare('SELECT agent, title, title_custom FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(taskId, id);
  return row && NAMED_AGENTS.has(row.agent) && row.title_custom && row.title ? row.title : null;
}
function withSessionName(agent, command, name) {
  return command && name && agent === 'claude' ? `${command} ${CLAUDE_NAME_FLAG}` : command;
}

const HOOK_ENV_KEYS = ['TA_HOOK_URL', 'TA_HOOK_TOKEN', 'TA_CLAUDE_SETTINGS', 'TA_ATTENTION_URL', 'TA_ATTENTION_TOKEN', 'TA_ATTENTION_HOOK', 'TA_ATTENTION_CLI',
  'TA_PEER_URL', 'TA_PEER_TASK', 'TA_PEER_TERMINAL', 'TA_MCP_CONFIG', 'TA_PEER_MCP_COMMAND', 'TA_PEER_MCP_ARGS', 'TA_TCLI', 'TA_SESSION_NAME',
  // A scheduled script's own authorization (scheduleEnv below): only a script run gets it, never a terminal that inherits it from the server's environment.
  'TA_SCHEDULE_TOKEN', 'TA_SCHEDULE_URL', agentBackends.MARKER, agentBackends.CLAUDE_MARKER];
// The server's own environment may already hold these (a server started from inside a t-agent terminal): they belong to
// that outer terminal and are never passed on. TA_PEER_MCP_COMMAND and TA_PEER_MCP_ARGS are no longer set by this version, but a terminal of an older one has them.
function withoutInheritedHookEnv(env) {
  const next = { ...agentBackends.withoutBackendEnv(env) }; // a server started inside a backend terminal passes neither its provider nor its key on
  for (const key of HOOK_ENV_KEYS) delete next[key];
  return next;
}

// tcli (scripts/tcli.js, "tcli (agent command line)" in docs/design/tcli.md): the agent command line of this install. It reads TA_HOOK_URL and TA_HOOK_TOKEN
// and calls the relay /api/tcli on the hook endpoint's origin, so it is set in every shell that has them.
const TCLI = path.resolve(__dirname, '..', 'scripts', 'tcli.js');

function hookEnv(taskId, id, peer = peerFsOn(), backendEnv = null, mdExcludes = []) {
  if (!hookEndpoint) return {};
  return {
    TA_HOOK_URL: `${hookEndpoint}?task=${Number(taskId)}&terminal=${encodeURIComponent(id)}`,
    TA_HOOK_TOKEN: hookToken(taskId, id),
    TA_TCLI: TCLI,
    TA_CLAUDE_SETTINGS: claudeSettings(peer, backendEnv, mdExcludes),
    ...(peer ? peerEnv(taskId, id) : {}),
  };
}

// The environment of the run of a scheduled script ("Schedule grants" in docs/design/attention-schedule-runs.md): the grant's token (TA_SCHEDULE_TOKEN, which tcli sends
// instead of the terminal's headers), the origin to call and tcli itself. One function for every kind of run: a terminal (runScript below) and, later, a
// background process. The token is the credential of the schedule's grant, valid as long as the grant is (a revoked one still gives a token, which the relays
// refuse with the reason). It goes into the process environment only: never into a typed line, a file, a log, an event or a record.
function scheduleEnv(grantId) {
  if (!hookEndpoint) return {};
  return {
    TA_SCHEDULE_TOKEN: require('../services/schedule-grants').getScheduleGrants().tokenFor(grantId),
    TA_SCHEDULE_URL: new URL(hookEndpoint).origin,
    TA_TCLI: TCLI,
  };
}

// T-Attention in T-Agent terminals (B in "T-Attention: easy listener install"): every shell this server starts, where TA_HOOK_URL is set,
// also gets TA_ATTENTION_URL (this Client's loopback address), TA_ATTENTION_TOKEN (a token for this terminal only, held in memory by
// services/attention.js and ended when the shell ends) and TA_ATTENTION_HOOK (this install's Claude listener hook, which the hook command
// in rules/claude/settings.json uses when <data folder>/listeners/claude-hook.path is missing), plus TA_ATTENTION_CLI (this install's
// scripts/t-attention.js, the command the t-attention agent skill runs, see "T-Attention agent skill"). So Claude started in such a terminal reports
// with no setup once ~/.claude/settings.json has the hooks. When the terminal user's attention-client.json points to another server
// (`t-attention pair` / `login` to a central Client), the URL and token are left out, so that choice wins; the hook path is still set.
// Set by server.js when it listens: { url, issue(taskId, terminalId) -> token, revoke(taskId, terminalId) }.
const ATTENTION_HOOK = path.resolve(__dirname, '..', 'plugins', 'listeners', 'claude', 'hook.js');
const ATTENTION_CLI = path.resolve(__dirname, '..', 'scripts', 't-attention.js');
let attentionTerminals = null;
function setAttentionTerminals(provider) { attentionTerminals = provider || null; }

function pairedElsewhere(env) {
  try {
    const client = require('../lib/attention-client');
    const stored = client.readConfigFile(client.configPath({ env, homedir: () => env.HOME || os.homedir() }));
    const url = stored && typeof stored.url === 'string' ? client.normalizeUrl(stored.url) : null;
    return Boolean(url && stored.token && url !== client.normalizeUrl(attentionTerminals.url));
  } catch {
    return false;
  }
}

// The T-Attention variables of a new shell; env is the shell's environment without them (its HOME and data folder variables).
function attentionEnv(taskId, id, env) {
  if (!hookEndpoint || !attentionTerminals) return {};
  const out = { TA_ATTENTION_HOOK: ATTENTION_HOOK, TA_ATTENTION_CLI: ATTENTION_CLI };
  if (pairedElsewhere(env)) return out;
  try {
    out.TA_ATTENTION_TOKEN = attentionTerminals.issue(taskId, id);
    out.TA_ATTENTION_URL = attentionTerminals.url;
  } catch (error) {
    console.warn(`[terminal] could not make a T-Attention token for terminal ${id} of task ${taskId}: ${error.message}`);
  }
  return out;
}

function endAttentionToken(taskId, id) {
  if (!attentionTerminals) return;
  try { attentionTerminals.revoke(taskId, id); } catch { /* the service is gone */ }
}

function realDir(dir) {
  try { return fs.realpathSync(dir); } catch { return path.resolve(dir); }
}

// Each terminal keeps the directory it was started in (option A of the start-directory change, schema 8): a change of the task's working
// directory only affects terminals created afterwards. task_terminals.work_dir is set when the terminal is created (NULL on a row that has
// none: it follows the task); the default terminal (only tasks made before tasks stopped getting one have it), which has no row, records its directory in task_default_terminal_dirs the first time its
// shell starts (before that it follows the task). Answers the configured directory (null when neither the terminal nor the task has one).
function terminalWorkDir(task, id) {
  const row = id === 'default'
    ? prepared('SELECT work_dir FROM task_default_terminal_dirs WHERE task_id = ?').get(task.id)
    : prepared('SELECT work_dir FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(task.id, id);
  return (row && row.work_dir) || task.work_dir || null;
}

// event=session: the Claude session the terminal now runs (Claude's SessionStart hook). Only a Claude
// terminal of this task takes it, only a well-formed id, and only one that the agent started in the directory the terminal's shell starts
// in (its own directory, or the directory its live shell really started in when that one was missing and the shell fell back to the task's).
// Claude's `/clear` (source `clear`) does not move the binding at once: an empty cleared session must never replace a real conversation.
// The live shell remembers the cleared id as `pendingClearId`, and the terminal moves to it when that session has its first message
// (`followClearedSession`, run on the prompt events start and stop: the transcript file of the new id exists then). Until that, the
// terminal stays on its original conversation, so a new shell resumes it; a terminal that is not bound yet takes the cleared id at once.
// The id Claude really runs is kept on the live shell (`currentAgentSessionId`) for the per-process facts (the sub-agent count) and is
// dropped with that shell. Every other source (`startup`, `resume`, `compact`, a fork) rebinds at once.
const REPORTING_AGENTS = new Set(['claude']);
const DEFERRED_SOURCES = new Set(['clear']);
function bindReportedSession(taskId, id, report) {
  if (!report || typeof report !== 'object') return 400;
  const sessionId = report.session_id;
  if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) return 400;
  const row = db.prepare('SELECT t.agent, t.agent_session_id, COALESCE(t.work_dir, k.work_dir) AS work_dir FROM task_terminals t JOIN tasks k ON k.id = t.task_id WHERE t.task_id = ? AND t.terminal_id = ?').get(taskId, id);
  if (!row || !REPORTING_AGENTS.has(row.agent)) return 404;
  if (typeof report.cwd !== 'string' || !path.isAbsolute(report.cwd)) return 400;
  const live = sessions.get(sessionKey(taskId, id));
  const allowed = [row.work_dir || os.homedir(), live && live.startDir].filter(Boolean).map(realDir);
  if (!allowed.includes(realDir(report.cwd))) return 400;
  // A cleared session waits for its first message when a live shell can tell (then `pendingClearId` is its id).
  const deferred = Boolean(live) && DEFERRED_SOURCES.has(report.source) && Boolean(row.agent_session_id);
  const rebind = !deferred && row.agent_session_id !== sessionId;
  const running = live ? liveAgentSessionId(live, row.agent_session_id) : row.agent_session_id;
  let naming = false; // the naming request of the live shell changed
  if (live) {
    live.currentAgentSessionId = sessionId;
    // The session a `/clear` of this shell made, until another one runs: only there does a different custom title count as a rename (followCustomName).
    if (report.source === 'clear') live.clearedSessionId = sessionId;
    else if (live.clearedSessionId !== sessionId) live.clearedSessionId = null;
    live.pendingClearId = deferred && row.agent_session_id !== sessionId ? sessionId : null;
    // "Asking for a name after /clear" in docs/design/terminals.md: a /clear that moved the live id asks the person to name the new session
    // (once per session id: a repeated report of the same id does not ask again after an answer). Another session id from any other source ends the request.
    if (report.source === 'clear' && row.agent_session_id && row.agent_session_id !== sessionId) {
      if (live.namingAskedFor !== sessionId) {
        live.namingAskedFor = sessionId;
        live.namingRequest = { session_id: sessionId, at: Date.now() };
        naming = true;
      }
    } else if (live.namingRequest && live.namingRequest.session_id !== sessionId) {
      live.namingRequest = null;
      naming = true;
    }
  }
  if (rebind) db.prepare('UPDATE task_terminals SET agent_session_id = ? WHERE task_id = ? AND terminal_id = ?').run(sessionId, taskId, id);
  if (rebind || naming || running !== sessionId) activityStream.notify(); // the sub-agent count now follows the new session
  if (rebind) sessionNames.delete(Number(taskId)); // the terminal's name now follows the new session
  return 204;
}

// After `/clear` the terminal moves to the new session once it has a message: its transcript exists in the directory the shell started in.
// Called on the prompt events (start, stop) of a live shell; the transcript may appear a little after `start`, so `stop` (and the next
// prompt) checks again. Returns whether the binding moved.
function followClearedSession(taskId, id, live) {
  const pending = live && live.pendingClearId;
  if (!pending) return false;
  const row = db.prepare('SELECT t.agent, t.agent_session_id, COALESCE(t.work_dir, k.work_dir) AS work_dir FROM task_terminals t JOIN tasks k ON k.id = t.task_id WHERE t.task_id = ? AND t.terminal_id = ?').get(taskId, id);
  if (!row || !REPORTING_AGENTS.has(row.agent)) return false;
  if (pending !== live.currentAgentSessionId) { live.pendingClearId = null; return false; }
  const dir = live.startDir || row.work_dir || os.homedir();
  if (!agentSessionExists('claude', dir, sessionHome('claude'), pending)) return false;
  live.pendingClearId = null;
  if (row.agent_session_id === pending) return false;
  db.prepare('UPDATE task_terminals SET agent_session_id = ? WHERE task_id = ? AND terminal_id = ?').run(pending, taskId, id);
  sessionNames.delete(Number(taskId)); // the terminal's name now follows the new session
  activityStream.notify();
  return true;
}

// The Claude session a live shell really runs: the one its SessionStart hook reported last (after /clear it differs from the binding),
// else the bound one.
const liveAgentSessionId = (live, bound) => (live && live.currentAgentSessionId) || bound;

/** Handles one hook report; returns an HTTP status code. `body` is the parsed JSON body (event=session only). `options` (event=attention):
 *  { kind: 'select' | 'accept', via: 'tool' } from the hook's query ("Two waiting kinds" in docs/design/terminals.md). */
function reportHook(taskId, requestedTerminalId, token, event, body, options = {}) {
  let id;
  try { id = terminalId(requestedTerminalId); } catch { return 400; }
  const expected = Buffer.from(hookToken(taskId, id));
  const given = Buffer.from(String(token || ''));
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return 403;
  // A chat session's conversation id is kept by its host, which hears of a new one from the SDK itself.
  if (event === 'session') return isChatRow(taskId, id) ? 204 : bindReportedSession(Number(taskId), id, body);
  const session = sessions.get(sessionKey(taskId, id));
  if (session && (event === 'start' || event === 'stop')) {
    followClearedSession(Number(taskId), id, session);
    followCustomNameOnHook(Number(taskId), id, session);
  }
  const chat = !session && chatHost ? chatHost.get(Number(taskId), id) : null; // the hooks of a Claude chat process
  const activity = session ? session.activity : chat && chat.activity;
  if (!activity) return 404;
  const report = event === 'attention' ? { kind: options.kind || null, tool: options.via === 'tool' } : undefined;
  return activity.report(event, report) ? 204 : 400;
}

function terminalId(value) {
  const id = value == null ? 'default' : value;
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) {
    throw Object.assign(new Error('INVALID_TERMINAL_ID'), { statusCode: 400 });
  }
  return id;
}

function sessionKey(taskId, id = 'default') { return `${Number(taskId)}:${id}`; }

function defaultRemoved(taskId) {
  return Boolean(prepared('SELECT 1 FROM task_default_terminal_removed WHERE task_id = ?').get(taskId));
}

function assertTerminal(taskId, value) {
  const id = terminalId(value);
  const exists = id === 'default'
    ? !defaultRemoved(taskId)
    : prepared('SELECT 1 FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(taskId, id);
  if (!exists) {
    throw Object.assign(new Error('TERMINAL_NOT_FOUND'), { statusCode: 404 });
  }
  return id;
}

const MAX_TERMINAL_TITLE = 40;

// Every open page (computer or phone) and other Clients share the same terminals; only one client at a time may be attached to each (see handleWs).
// Terminals whose ids start with "h5-" were phone-only shells from earlier versions: they are no longer listed.

// A `/rename` done inside Claude also reaches a terminal the person named ("Rename reaches the agent" in docs/design/terminals.md). Claude fires no hook for
// it, so the session's custom title is compared with the one seen last (runtime only: the first look after a restart of the server only records). Names
// T-Agent itself set are never adopted back, so a rename made here is not reverted by an older one that was still being typed.
// session key -> { session: the Claude session looked at last, custom: the custom title seen last (null: not looked yet), own: names set here since }
const customNames = new Map();
function customNameEntry(key) {
  if (!customNames.has(key)) customNames.set(key, { session: null, custom: null, own: new Set() });
  return customNames.get(key);
}
function rememberOwnName(taskId, id, title) {
  const { own } = customNameEntry(sessionKey(taskId, id));
  own.add(title);
  try { own.add(cleanTitle(sanitizeAgentName(title))); } catch { /* nothing typeable */ }
}
// `session`: the one the terminal runs now; `custom`: its custom title ('' for none). Another session than last time brings its own title (`/resume`), which is
// no rename and is only recorded, unless this shell's `/clear` made it. -> the name the row took, else null.
function followCustomName(taskId, id, row, session, custom) {
  const key = sessionKey(taskId, id);
  if (agentRenames.pending(key)) return null;
  const seen = customNameEntry(key);
  const moved = seen.session !== session;
  seen.session = session;
  if (seen.custom === null || (moved && sessions.get(key)?.clearedSessionId !== session)) { seen.custom = custom; return null; }
  if (!custom || custom === seen.custom) return null; // none, or carried over (after /clear too)
  seen.custom = custom;
  const name = cleanTitle(custom);
  if (name === row.title) { seen.own.clear(); return null; }
  if (seen.own.has(name)) return null;
  seen.own.clear();
  if (!row.title_custom || !name) return null;
  db.prepare('UPDATE task_terminals SET title = ? WHERE task_id = ? AND terminal_id = ?').run(name, Number(taskId), id);
  sessionNames.delete(Number(taskId));
  activityStream.notify();
  return name;
}
// The same on a turn's start and end: one session file is read.
function followCustomNameOnHook(taskId, id, live) {
  const row = prepared("SELECT t.title, t.title_custom, t.agent_session_id, COALESCE(t.work_dir, k.work_dir) AS work_dir FROM task_terminals t JOIN tasks k ON k.id = t.task_id WHERE t.task_id = ? AND t.terminal_id = ? AND t.agent = 'claude' AND COALESCE(t.ui, '') != 'chat'").get(Number(taskId), id);
  const sessionId = row && liveAgentSessionId(live, row.agent_session_id);
  if (!sessionId) return;
  const file = sessionFile('claude', row.work_dir || os.homedir(), sessionHome('claude'), sessionId);
  if (file) followCustomName(taskId, id, row, sessionId, customTitleOf(file));
}

// Agent terminals show the name of their session (unless the person named the terminal: title_custom), read from the agent's own files on every listing so a rename done inside Claude follows.
// Sessions are read per directory: each terminal keeps the directory it was started in (terminalWorkDir), which may differ from the task's current one.
// `names` (a Map, optional) gets terminal id -> session name for every terminal that shows its session's name.
// A row of an agent this server does not know (an old 'codex' or 'opencode' row) is listed as a plain terminal.
function withAgentSessions(taskId, rows, names) {
  const meta = prepared("SELECT t.terminal_id, t.title, t.agent, t.backend, t.agent_session_id, t.agent_started_at, t.title_custom, t.ui, t.view_chosen, t.start_command, COALESCE(t.work_dir, k.work_dir) AS work_dir FROM task_terminals t JOIN tasks k ON k.id = t.task_id WHERE t.task_id = ? AND t.agent = 'claude' ORDER BY t.rowid").all(taskId);
  if (!meta.length) return rows;
  const lists = new Map();
  const sessionsOf = (agent, dir) => {
    const key = `${agent}\0${dir || ''}`;
    if (!lists.has(key)) lists.set(key, listSessions(agent, dir, sessionHome(agent), 200));
    return lists.get(key);
  };
  const info = new Map(meta.map(item => [item.terminal_id, item]));
  return rows.map(row => {
    const item = info.get(row.terminal_id);
    if (!item) return row;
    const backend = agentBackends.isBackend(item.backend) ? { backend: item.backend } : {}; // the backend a Claude terminal runs on, for the page's badge
    if (item.ui === 'chat') backend.ui = 'chat';
    else if (maySwitchByItself(taskId, row.terminal_id, item)) backend.chat_auto = true; // the page moves it to the chat when the person opens it
    if (item.ui !== 'chat') {
      // The session the live shell really runs (after /clear, the cleared one).
      const running = liveAgentSessionId(sessions.get(sessionKey(taskId, row.terminal_id)), item.agent_session_id);
      const found = running && sessionsOf(item.agent, item.work_dir).find(entry => entry.id === running);
      const taken = running && followCustomName(taskId, row.terminal_id, item, running, found?.custom_title || '');
      if (taken) return { ...row, agent: item.agent, ...backend, title: taken };
    }
    if (item.title_custom) return { ...row, agent: item.agent, ...backend }; // a name the person gave (at creation or by a rename) wins over the session's name
    const session = item.agent_session_id && sessionsOf(item.agent, item.work_dir).find(entry => entry.id === item.agent_session_id);
    if (session && names) names.set(row.terminal_id, session.title);
    return { ...row, agent: item.agent, ...backend, title: session ? session.title : row.title };
  });
}

// Whether opening a terminal session may move it to the chat: never one whose view was switched before (`terminal_at`: a switch of an earlier version), nor
// one with a start command of its own.
function maySwitchByItself(taskId, id, row) {
  return Boolean(row.agent_session_id) && !row.view_chosen && !row.start_command && !readChatState(taskId, id).terminal_at;
}

// The session names of a task's agent terminals as its last terminal listing found them: task id -> { at, names: Map(terminal id -> name) }.
// The desktop window's activity list (liveTerminalActivity, read every 5 s) takes the names from here instead of the agents' session files,
// and asks for a new listing only when they are older than SESSION_NAMES_MS; the page's own listings (every 8 s while its task list is open)
// keep them fresh for free. At most SESSION_NAMES_MAX tasks, the oldest listing dropped first.
const SESSION_NAMES_MS = 15000;
const SESSION_NAMES_MAX = 200;
const sessionNames = new Map();
function rememberSessionNames(taskId, names) {
  const key = Number(taskId);
  sessionNames.delete(key);
  sessionNames.set(key, { at: Date.now(), names });
  if (sessionNames.size > SESSION_NAMES_MAX) sessionNames.delete(sessionNames.keys().next().value);
}

// Each row also has work_dir: the terminal's own directory (terminalWorkDir), so the page can resolve file links against it and show it
// when it is not the task's current one.
// The rows are in the order the person put them in (setTerminalOrder); terminals that order does not name (new ones) come after, oldest first.
function listTerminals(taskId) {
  return withoutPending(taskId, allTerminals(taskId));
}
// A session the person deleted with Undo still open is hidden from every list, its shell runs on (services/terminal-delete-later.js).
const deleteLater = () => require('../services/terminal-delete-later').getDeleteLater();
const withoutPending = (taskId, rows) => { const later = deleteLater(); return later.size ? rows.filter(row => !later.has(taskId, row.terminal_id)) : rows; };
function allTerminals(taskId) {
  const stored = prepared('SELECT title FROM task_default_terminal_titles WHERE task_id = ?').get(taskId);
  const task = prepared('SELECT id, work_dir FROM tasks WHERE id = ?').get(taskId) || { id: taskId, work_dir: null };
  const removed = defaultRemoved(taskId);
  const defaultDir = removed ? null : terminalWorkDir(task, 'default');
  const hasDefaultCommand = !removed && Boolean(prepared('SELECT 1 FROM task_default_terminal_commands WHERE task_id = ?').get(taskId));
  const names = new Map();
  const rows = withAgentSessions(taskId, inStoredOrder(taskId, [...(removed ? [] : [{ terminal_id: 'default', title: stored ? stored.title : 'Terminal 1', work_dir: defaultDir, has_start_command: hasDefaultCommand }]), ...prepared(
    "SELECT terminal_id, title, work_dir, agent IS NULL AND start_command != '' AS has_start_command FROM task_terminals WHERE task_id = ? AND substr(terminal_id, 1, 3) != 'h5-' ORDER BY rowid"
  ).all(taskId).map(row => ({ ...row, work_dir: row.work_dir || task.work_dir || null, has_start_command: Boolean(row.has_start_command) }))]), names);
  rememberSessionNames(taskId, names);
  return withNotebooks(taskId, rows);
}

// Notebook rows carry agent 'notebook' and `notebook`, the path of their file relative to their folder ("Identity and storage" in docs/design/shell-notebook.md).
function withNotebooks(taskId, rows) {
  const notebooks = new Map(prepared("SELECT terminal_id, agent_session_id FROM task_terminals WHERE task_id = ? AND agent = 'notebook'").all(taskId).map(row => [row.terminal_id, row.agent_session_id]));
  if (!notebooks.size) return rows;
  return rows.map(row => (notebooks.has(row.terminal_id) ? { ...row, agent: 'notebook', notebook: notebooks.get(row.terminal_id) } : row));
}

// The order of a task's terminals, as the person dragged them (PUT …/tasks/:id/terminals/order, see "Terminal order" in docs/design/terminals.md). One system_state
// row per task, `terminal_order_v1:<task id>`, holding a JSON list of terminal ids; no schema change. Every device and linked service lists the
// terminals in this order. A write keeps only terminals that exist, a deleted terminal is taken out and a deleted task's row is removed, so the list
// never holds more than the task's terminals.
const MAX_TERMINAL_ORDER = 500;
const MAX_TERMINAL_ID = 128;
const orderKey = taskId => `terminal_order_v1:${Number(taskId)}`;

function storedOrder(taskId) {
  const row = prepared('SELECT value FROM system_state WHERE key = ?').get(orderKey(taskId));
  if (!row) return [];
  try {
    const value = JSON.parse(row.value);
    return Array.isArray(value) ? value.filter(id => typeof id === 'string') : [];
  } catch { return []; }
}

function writeOrder(taskId, ids) {
  if (!ids.length) { forgetTerminalOrder(taskId); return; }
  db.prepare(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(orderKey(taskId), JSON.stringify(ids));
}

function forgetTerminalOrder(taskId) {
  db.prepare('DELETE FROM system_state WHERE key = ?').run(orderKey(taskId));
}

// `rows` (with terminal_id) sorted by the stored order; rows it does not name keep their relative order after the named ones.
function inStoredOrder(taskId, rows) {
  const order = storedOrder(taskId);
  if (!order.length) return rows;
  const rank = new Map();
  order.forEach((id, index) => { if (!rank.has(id)) rank.set(id, index); });
  const position = (row, index) => (rank.has(row.terminal_id) ? rank.get(row.terminal_id) : order.length + index);
  return rows.map((row, index) => ({ row, at: position(row, index) })).sort((a, b) => a.at - b.at).map(entry => entry.row);
}

// `value`: terminal ids in the wanted order. Ids that are not terminals of the task are ignored; terminals it leaves out keep their relative order after
// the listed ones. Answers { order }, the whole stored order after the change. 400 INVALID_TERMINAL_ORDER when `value` is not a list of strings (at most
// MAX_TERMINAL_ORDER, each at most MAX_TERMINAL_ID long); 409 TASK_ARCHIVED like a new terminal.
function setTerminalOrder(taskId, value) {
  if (!Array.isArray(value) || value.length > MAX_TERMINAL_ORDER || !value.every(id => typeof id === 'string' && id.length <= MAX_TERMINAL_ID)) {
    throw Object.assign(new Error('INVALID_TERMINAL_ORDER'), { statusCode: 400 });
  }
  assertTaskNotArchived(taskId);
  const current = listedTerminalIds(taskId);
  const present = new Set(current);
  const listed = [...new Set(value)].filter(id => present.has(id));
  const named = new Set(listed);
  const order = [...listed, ...current.filter(id => !named.has(id))];
  writeOrder(taskId, order);
  return { order };
}

// The ids listTerminals answers, in the same order, without reading the agents' session files.
function listedTerminalIds(taskId) {
  const rows = db.prepare("SELECT terminal_id FROM task_terminals WHERE task_id = ? AND substr(terminal_id, 1, 3) != 'h5-' ORDER BY rowid").all(taskId);
  return withoutPending(taskId, inStoredOrder(taskId, [...(defaultRemoved(taskId) ? [] : [{ terminal_id: 'default' }]), ...rows])).map(row => row.terminal_id);
}

function dropFromOrder(taskId, id) {
  const order = storedOrder(taskId);
  if (order.includes(id)) writeOrder(taskId, order.filter(item => item !== id));
}

// A terminal created for an agent session types its command once, when its shell is first spawned.
const pendingStartup = new Map();
const AGENT_LABELS = { claude: 'Claude' };

// A terminal name as the person typed it: control characters and runs of whitespace become one space, the ends are trimmed. Any script is kept.
function cleanTitle(value) {
  const title = String(value ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (title.length > MAX_TERMINAL_TITLE) throw Object.assign(new Error('TERMINAL_TITLE_TOO_LONG'), { statusCode: 400 });
  return title;
}

// An archived task is inert until it is restored (services/task-archive.js): no terminal is made for it.
// A task being moved to another engine (services/task-move.js) gets no new terminal either: its terminals were closed for the move.
function assertTaskNotArchived(taskId) {
  const task = db.prepare('SELECT archived_at FROM tasks WHERE id = ?').get(taskId);
  if (task && task.archived_at) throw Object.assign(new Error('TASK_ARCHIVED'), { statusCode: 409 });
  if (require('../services/task-move').isMoving(taskId)) throw Object.assign(new Error('TASK_MOVING'), { statusCode: 409 });
}

// The saved start command of a plain terminal ("Initial command" in docs/design/terminal-initial-command.md): `command` of POST …/terminals, typed into the shell as
// if the person typed it, line by line, each line followed by Enter, so the shell stays interactive. CR LF and CR become LF, other control characters
// (tab and LF kept) are dropped, the ends are trimmed; at most INITIAL_COMMAND_MAX characters. The cleaned text is stored and never logged.
const INITIAL_COMMAND_MAX = 4000;
const INITIAL_QUIET_MS = 250; // after the shell's first output, this long without output: its prompt is drawn
const INITIAL_WAIT_MS = 3000; // a shell that prints nothing (or keeps printing) gets the command after this long anyway
function cleanInitialCommand(value) {
  if (typeof value !== 'string') throw Object.assign(new Error('INVALID_INITIAL_COMMAND'), { statusCode: 400 });
  const text = value.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trim();
  if (text.length > INITIAL_COMMAND_MAX) throw Object.assign(new Error('INITIAL_COMMAND_TOO_LONG'), { statusCode: 400 });
  return text;
}

// Types the initial command into a new shell once it is ready: its first output, then INITIAL_QUIET_MS of quiet (the prompt is drawn), with
// INITIAL_WAIT_MS as the fallback for a shell that never goes quiet or prints nothing. Nothing is typed into a shell that ended or was replaced.
function typeWhenReady(key, s, lines) {
  let quiet = null;
  let done = false;
  const cancel = () => {
    done = true;
    clearTimeout(quiet);
    clearTimeout(fallback);
    s.initialOutput = null;
    s.cancelStartCommand = null;
  };
  const fire = () => {
    if (done) return;
    cancel();
    if (sessions.get(key) !== s || s.exiting || !s.pty) return;
    for (const line of lines) s.pty.write(`${line}\r`);
  };
  const unref = timer => { if (timer && timer.unref) timer.unref(); return timer; };
  const fallback = unref(setTimeout(fire, INITIAL_WAIT_MS));
  s.cancelStartCommand = cancel;
  s.initialOutput = () => { clearTimeout(quiet); quiet = unref(setTimeout(fire, INITIAL_QUIET_MS)); };
}

// The backend recorded for a session of `agent` (Claude) some terminal ran it on (null: Official), or undefined when no terminal of this server knows
// the session. A session may start on any backend ("Resuming an earlier session" in docs/design/agent-backends.md): this only names where it last ran, for the
// listing's tag.
function recordedBackend(agent, sessionId) {
  const rows = db.prepare('SELECT backend FROM task_terminals WHERE agent = ? AND agent_session_id = ?').all(agent, String(sessionId));
  if (!rows.length) return undefined;
  const found = rows.find(row => agentBackends.isBackend(row.backend));
  return found ? found.backend : null;
}

// options.title: an optional name, validated like a rename and kept like one (title_custom); empty keeps the default "Terminal N" / "Claude N".
// options.command: the initial command of a plain terminal (cleanInitialCommand); refused (400 INITIAL_COMMAND_NOT_A_TERMINAL) for any other kind.
function createTerminal(taskId, options = {}) {
  assertTaskNotArchived(taskId);
  const id = require('crypto').randomUUID();
  const agent = options && options.agent;
  const named = cleanTitle(options && typeof options.title === 'string' ? options.title : '');
  const initial = cleanInitialCommand(options?.command ?? '');
  if (initial && (agent === 'notebook' || Object.hasOwn(AGENT_LABELS, agent))) throw Object.assign(new Error('INITIAL_COMMAND_NOT_A_TERMINAL'), { statusCode: 400 });
  const ui = (options && options.ui) || null;
  if (ui !== null && (ui !== 'chat' || agent !== 'claude' || options.fork_from || initial)) throw Object.assign(new Error('INVALID_SESSION_UI'), { statusCode: 400 });
  const backend = agentBackends.cleanBackend(agent, options && options.backend); // INVALID_BACKEND for an agent without backends (a notebook, a plain terminal)
  if (ui === 'chat') return createChat(taskId, id, { backend, named, options });
  if (agent === 'claude' && chatHolds(options && options.session_id)) throw Object.assign(new Error('CHAT_SESSION_BUSY'), { statusCode: 409, detail: CHAT_BUSY_TEXT });
  if (agent === 'notebook') return createNotebook(taskId, id, named, options);
  if (options && options.fork_from !== undefined && options.fork_from !== null) return createFork(taskId, id, { agent, backend, named, options });
  let sessionId = options && options.session_id ? String(options.session_id) : null;
  const resumeId = sessionId; // an earlier session to continue (a new Claude session gets its id below)
  let command = startupCommand(agent, sessionId);
  if (backend) {
    // The key and the pair are checked now, so a terminal that could not start is not made. A resumed session may start on any backend: moving it is allowed.
    backendConfig(taskId, backend);
  }
  if (command && !sessionId && agent === 'claude') {
    sessionId = crypto.randomUUID();
    command = `${newClaudeCommand(sessionId)}${newSessionFlags(taskId, backend)}`;
  }
  const count = listTerminals(taskId).length + 1;
  const title = named || (command ? `${AGENT_LABELS[agent]} ${count}` : `Terminal ${count}`);
  // The agent's options are added when the shell starts (getOrCreateSession), from the same switch reading as its environment.
  if (command) pendingStartup.set(sessionKey(taskId, id), { agent, command, resumeId });
  // The terminal keeps the task's working directory of this moment, whatever the task's directory becomes later.
  const task = db.prepare('SELECT work_dir FROM tasks WHERE id = ?').get(taskId);
  const workDir = (task && task.work_dir) || null;
  db.prepare('INSERT INTO task_terminals (task_id, terminal_id, title, agent, agent_session_id, agent_started_at, title_custom, work_dir, start_command, backend) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(taskId, id, title, command ? agent : null, command ? sessionId : null, command ? Date.now() : null, named ? 1 : null, workDir, initial, command ? backend : null);
  return { terminal_id: id, title, agent: command ? agent : null, ...(command && backend ? { backend } : {}), work_dir: workDir, has_start_command: Boolean(initial) };
}

// A Claude chat session ("Data model" in docs/design/claude-chat.md): the row holds the conversation's id from the start (a new one, or `session_id` to
// open an existing conversation as a chat), and no shell is made. A chat row of the task that already has that conversation is answered instead: two of
// them would write one transcript.
function createChat(taskId, id, { backend, named, options }) {
  const given = options.session_id ? String(options.session_id) : null;
  if (given && !SESSION_ID.test(given)) throw Object.assign(new Error('INVALID_SESSION_ID'), { statusCode: 400 });
  if (given) {
    const existing = db.prepare("SELECT terminal_id, title, work_dir, backend FROM task_terminals WHERE task_id = ? AND ui = 'chat' AND agent_session_id = ?").get(taskId, given);
    if (existing) return { terminal_id: existing.terminal_id, title: existing.title, agent: 'claude', ui: 'chat', ...(existing.backend ? { backend: existing.backend } : {}), work_dir: existing.work_dir, has_start_command: false, existing: true };
  }
  if (backend) backendConfig(taskId, backend); // 409 <ID>_KEY_MISSING, before anything is made
  const task = db.prepare('SELECT work_dir, user_id FROM tasks WHERE id = ?').get(taskId);
  const workDir = (task && task.work_dir) || null;
  const title = named || `${AGENT_LABELS.claude} ${listTerminals(taskId).length + 1}`;
  db.prepare("INSERT INTO task_terminals (task_id, terminal_id, title, agent, agent_session_id, agent_started_at, title_custom, work_dir, start_command, backend, ui) VALUES (?, ?, ?, 'claude', ?, ?, ?, ?, '', ?, 'chat')")
    .run(taskId, id, title, given || crypto.randomUUID(), Date.now(), named ? 1 : null, workDir, backend);
  if (given) writeChatState(taskId, id, { resume: true });
  else {
    // A new conversation starts with the saved defaults of new Claude sessions, as a new terminal does.
    const defaults = chatDefaults(taskId, backend);
    writeChatState(taskId, id, { ...(defaults.model ? { model: defaults.model } : {}), ...(defaults.permissionMode ? { permission_mode: defaults.permissionMode } : {}), ...(defaults.effort ? { effort: defaults.effort } : {}) });
  }
  return { terminal_id: id, title, agent: 'claude', ui: 'chat', ...(backend ? { backend } : {}), work_dir: workDir, has_start_command: false };
}

// What is kept of one chat session: { model?, permission_mode?, effort?, resume?, usage?, seen?, terminal_at? (when its terminal was started),
// cut? (a rewind no message followed yet), fork? ({ from: the conversation it was copied from, at: up to which entry, source: that row, title }) }.
const chatStateKey = (taskId, id) => `claude_chat_v1:${Number(taskId)}:${id}`;
function readChatState(taskId, id) {
  const row = prepared('SELECT value FROM system_state WHERE key = ?').get(chatStateKey(taskId, id));
  try { return (row && JSON.parse(row.value)) || {}; } catch { return {}; }
}
function writeChatState(taskId, id, value) {
  prepared(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(chatStateKey(taskId, id), JSON.stringify(value));
}
const forgetChatState = (taskId, id) => {
  prepared('DELETE FROM system_state WHERE key = ?').run(chatStateKey(taskId, id));
  chatSeen.forget(taskId, id);
};
// Until when a page showed each chat session ("The snapshot" in docs/design/claude-chat.md), kept in the session's state.
const chatSeen = createChatSeen({
  read: (taskId, id) => readChatState(taskId, id).seen || null,
  write: (taskId, id, seen) => writeChatState(taskId, id, { ...readChatState(taskId, id), seen }),
});
function chatDefaults(taskId, backend) {
  try {
    const task = db.prepare('SELECT user_id FROM tasks WHERE id = ?').get(Number(taskId));
    return task && task.user_id ? require('../services/agent-config').newSessionOptions(db, task.user_id, { backend }) : {};
  } catch (error) {
    console.warn(`[terminal] could not read the defaults for new Claude sessions: ${error.message}`);
    return {};
  }
}
// `permissions.defaultMode` of the settings files a session loads (local over project over user), which a terminal follows when no flag is given.
function settingsFileMode(home, cwd) {
  for (const file of [path.join(cwd, '.claude', 'settings.local.json'), path.join(cwd, '.claude', 'settings.json'), ...(home ? [path.join(home, 'settings.json')] : [])]) {
    try {
      const mode = JSON.parse(fs.readFileSync(file, 'utf8')).permissions.defaultMode;
      if (['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'].includes(mode)) return mode;
    } catch { /* absent, unreadable or without it */ }
  }
  return null;
}

// The models a chat on `backend` offers: the provider's own, with what the owner of the task configured.
function providerList(taskId, backend) {
  let config = null;
  try {
    const task = db.prepare('SELECT user_id FROM tasks WHERE id = ?').get(Number(taskId));
    config = task ? agentBackendSettings().resolve(task.user_id, backend) : null;
  } catch (error) {
    console.warn(`[terminal] could not read the models of ${backend}: ${error.message}`);
  }
  return agentBackends.providerModels(backend, config);
}
// The saved choice of a chat as it applies on the row's backend (a row may have moved since): a provider's own model and level, else its default;
// on Official no provider's model.
function chatChoice(taskId, backend, saved) {
  if (backend) return { ...saved, ...agentBackends.providerChoice(providerList(taskId, backend), saved) };
  if (!agentBackends.backendOfModel(saved.model)) return saved;
  const { model, ...rest } = saved;
  return rest;
}
const chatRow = (taskId, id) => (id === 'default' ? null : prepared('SELECT t.ui, t.agent, t.agent_session_id, t.title, t.backend, COALESCE(t.work_dir, k.work_dir) AS work_dir, k.archived_at FROM task_terminals t JOIN tasks k ON k.id = t.task_id WHERE t.task_id = ? AND t.terminal_id = ?').get(Number(taskId), id) || null);

// How long after its start a Claude terminal's shell is taken to be starting Claude.
const CHAT_SHELL_START_MS = 10_000;

// What the chat host needs of this server (services/claude-chat.js says what each does).
let chatAttention = null;
const chatNaming = new Map(); // the open requests to name a chat session after /clear, by session key; runtime only
const chatAdapter = {
  row(taskId, id) {
    const row = chatRow(taskId, id);
    if (!row || row.ui !== 'chat' || row.agent !== 'claude') return null;
    const { resume, usage, seen, terminal_at: terminalAt, cut, fork, ...settings } = readChatState(taskId, id);
    const backend = agentBackends.isBackend(row.backend) ? row.backend : null;
    return { sessionId: row.agent_session_id, title: row.title, workDir: row.work_dir, backend, archived: Boolean(row.archived_at), settings: chatChoice(taskId, backend, settings) };
  },
  // The same environment, settings and tools as a terminal session of this row starts with (terminalLaunch), taken at every start of a process.
  prepare(taskId, id) {
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(Number(taskId));
    const row = chatRow(taskId, id);
    const backend = agentBackends.isBackend(row.backend) ? row.backend : null;
    const { actualDir } = resolveStartDir(task, id, sessionKey(taskId, id));
    const name = sessionName(Number(taskId), id);
    let launch;
    try {
      launch = terminalLaunch(Number(taskId), id, actualDir, { name, backend, agent: 'claude' });
    } catch (error) {
      endAttentionToken(Number(taskId), id);
      throw error;
    }
    const { env, cwd, runAs } = launch;
    const home = sessionHome('claude');
    const saved = chatChoice(taskId, backend, readChatState(taskId, id));
    const exists = agentSessionExists('claude', cwd, home, row.agent_session_id);
    const resume = exists || Boolean(saved.resume);
    // A fork that has no file yet copies its source when its first process starts.
    const fork = !exists && saved.fork?.from ? { from: saved.fork.from, at: saved.fork.at } : null;
    const permissionMode = saved.permission_mode || settingsFileMode(env.CLAUDE_CONFIG_DIR, cwd) || 'default';
    let model = saved.model || null;
    if (!model && exists && !backend) model = (/--model (\S+)/.exec(resumeModelFlag('claude', row.agent_session_id, cwd, null)) || [])[1] || null;
    let settings = null;
    let mcpServers = null;
    try { settings = env.TA_CLAUDE_SETTINGS ? JSON.parse(env.TA_CLAUDE_SETTINGS) : null; } catch { settings = null; }
    try { mcpServers = env.TA_MCP_CONFIG ? JSON.parse(env.TA_MCP_CONFIG).mcpServers : null; } catch { mcpServers = null; }
    // The T-Attention steward's own commands run unasked, whether its folder is trusted or not (services/attention-steward.js).
    const allow = require('../services/attention-steward').getAttentionSteward().allowRules(Number(taskId), id);
    if (allow.length) settings = { ...settings, permissions: { ...settings?.permissions, allow: [...(settings?.permissions?.allow || []), ...allow] } };
    // The level of a provider's chat is the person's choice: this variable would override it (terminals keep it).
    if (backend) {
      delete env.CLAUDE_CODE_EFFORT_LEVEL;
      if (settings?.env) delete settings.env.CLAUDE_CODE_EFFORT_LEVEL;
    }
    return {
      sessionId: row.agent_session_id, resume, ...(fork ? { fork } : {}), cwd, env, runAs, settings, mcpServers, name, backend,
      executable: env.TA_CLAUDE_BIN || require('../lib/claude-sdk').executablePath(env),
      permissionMode, model, effort: saved.effort || null,
      allowDangerouslySkipPermissions: permissionMode === 'bypassPermissions' || chatDefaults(taskId, backend).permissionMode === 'bypassPermissions',
    };
  },
  release(taskId, id) { endAttentionToken(taskId, id); },
  // A mode changed inside a conversation: the T-Attention steward keeps its own choice in step with it.
  modeChanged(taskId, id, mode) { require('../services/attention-steward').getAttentionSteward().sessionMode(taskId, id, mode); },
  bypassAllowed(taskId, id) {
    return readChatState(taskId, id).permission_mode === 'bypassPermissions' || chatDefaults(taskId, terminalBackend(taskId, id)).permissionMode === 'bypassPermissions';
  },
  setSessionId(taskId, id, sessionId) {
    db.prepare("UPDATE task_terminals SET agent_session_id = ? WHERE task_id = ? AND terminal_id = ? AND ui = 'chat'").run(sessionId, Number(taskId), id);
    sessionNames.delete(Number(taskId));
  },
  renameRow(taskId, id, name) {
    const { title } = renameTerminal(Number(taskId), id, name);
    sessionNames.delete(Number(taskId));
    notifyActivity();
    return title;
  },
  // `/clear` in the chat: the person is asked to name the new session ("Asking for a name after /clear" in docs/design/terminals.md).
  conversationCleared(taskId, id, sessionId) {
    if (!isChatRow(taskId, id)) return;
    chatNaming.set(sessionKey(Number(taskId), id), { taskId: Number(taskId), terminalId: id, session_id: sessionId, at: Date.now() });
    activityStream.notify();
  },
  saveSettings(taskId, id, settings) {
    if (!isChatRow(taskId, id)) return;
    const kept = Object.fromEntries(Object.entries(settings).filter(([, value]) => value));
    const { resume, usage, seen, cut, fork } = readChatState(taskId, id);
    writeChatState(taskId, id, { ...(resume ? { resume: true } : {}), ...(usage ? { usage } : {}), ...(seen ? { seen } : {}), ...(cut ? { cut } : {}), ...(fork ? { fork } : {}), ...kept });
  },
  // Rewind and fork ("Rewind" in docs/design/claude-chat-history.md).
  cutOf: (taskId, id) => readChatState(taskId, id).cut || null,
  saveCut(taskId, id, cut) {
    if (!isChatRow(taskId, id)) return;
    const { cut: before, ...state } = readChatState(taskId, id);
    // A rewind to before the first message leaves nothing to resume.
    if (cut && !cut.at) delete state.resume;
    writeChatState(taskId, id, cut ? { ...state, cut } : state);
  },
  // What the conversation is read from, and up to where.
  view(taskId, id) {
    const row = chatRow(taskId, id);
    const { cut, fork } = readChatState(taskId, id);
    const own = chatAdapter.historyFile(taskId, id);
    if (!own && fork) {
      const file = fork.from ? sessionFile('claude', row?.work_dir || os.homedir(), sessionHome('claude'), fork.from) : null;
      return { file, sessionId: fork.from, cut: { at: fork.at } };
    }
    return { file: own, sessionId: row?.agent_session_id || null, cut: cut ? { at: cut.at, removed: cut.removed } : null };
  },
  forkedFrom(taskId, id) {
    const { fork } = readChatState(taskId, id);
    if (!fork) return null;
    const source = chatRow(taskId, fork.source);
    return { terminal_id: source ? fork.source : null, title: source?.title || fork.title };
  },
  createFork(taskId, sourceId, { from, at, title }) {
    const source = db.prepare('SELECT title, work_dir, backend FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(Number(taskId), sourceId);
    const id = require('crypto').randomUUID();
    const backend = agentBackends.isBackend(source.backend) ? source.backend : null;
    const name = cleanTitle(title);
    db.prepare("INSERT INTO task_terminals (task_id, terminal_id, title, agent, agent_session_id, agent_started_at, title_custom, work_dir, start_command, backend, ui) VALUES (?, ?, ?, 'claude', ?, ?, 1, ?, '', ?, 'chat')")
      .run(Number(taskId), id, name, crypto.randomUUID(), Date.now(), source.work_dir, backend);
    const { model, permission_mode: mode, effort } = readChatState(taskId, sourceId);
    writeChatState(taskId, id, { ...(model ? { model } : {}), ...(mode ? { permission_mode: mode } : {}), ...(effort ? { effort } : {}), fork: { from, at, source: sourceId, title: source.title } });
    notifyActivity();
    return { terminal_id: id, title: name, agent: 'claude', ui: 'chat', ...(backend ? { backend } : {}), work_dir: source.work_dir, has_start_command: false };
  },
  saveUsage(taskId, id, usage) { if (isChatRow(taskId, id)) writeChatState(taskId, id, { ...readChatState(taskId, id), usage }); },
  savedUsage: (taskId, id) => readChatState(taskId, id).usage || null,
  seenAt: (taskId, id) => chatSeen.seenAt(Number(taskId), String(id)),
  decisions: () => decisionStore(),
  browserAnswers: (taskId, id) => require('../services/browser-approvals').getBrowserApprovals().sessionAnswers(taskId, id),
  saveQueue: (taskId, id, items) => chatStore().saveQueue(taskId, id, items),
  loadQueue: (taskId, id) => chatStore().loadQueue(taskId, id),
  // The models Claude Code last listed here for Official: what a chat offers before its process runs (they follow the login at its next start). A
  // provider session lists the provider's models instead (providerList).
  saveModels(backend, models) {
    prepared(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(`claude_chat_models_v1:${backend || 'official'}`, JSON.stringify(models));
  },
  modelsFor(backend, taskId) {
    if (backend) return providerList(taskId, backend);
    const row = prepared('SELECT value FROM system_state WHERE key = ?').get('claude_chat_models_v1:official');
    try { const list = row && JSON.parse(row.value); return Array.isArray(list) && list.length ? list : null; } catch { return null; }
  },
  saveCommands: (workDir, commands) => chatStore().saveCommands(workDir, commands),
  commandsFor: workDir => chatStore().commandsFor(workDir),
  claudeHome: () => claudeHome({ env: process.env, home: sessionHome('claude') }),
  switching: (taskId, id) => chatSwitching(taskId, id),
  historyFile(taskId, id) {
    const row = chatRow(taskId, id);
    if (!row || !row.agent_session_id) return null;
    return sessionFile('claude', row.work_dir || os.homedir(), sessionHome('claude'), row.agent_session_id);
  },
  // A terminal of this server whose Claude runs this conversation now.
  busyElsewhere(taskId, id, sessionId) {
    for (const s of sessions.values()) {
      if (s.exiting || s.terminalId === 'default') continue;
      const row = prepared('SELECT agent, agent_session_id FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(s.taskId, s.terminalId);
      if (row && row.agent === 'claude' && liveAgentSessionId(s, row.agent_session_id) === sessionId
        && (Date.now() - (s.startedAt || 0) < CHAT_SHELL_START_MS || foregroundCommand(s.pty).includes('claude'))) return true;
    }
    return false;
  },
  changed() { notifyActivity(); },
  // What a chat turn does is remembered like a terminal's (live_turns_v1), so a restart can continue it. Its end is noted a moment later: a stop of the
  // service can end the process before the server's handler runs, and that turn must stay remembered.
  turn(taskId, id, state, { final = false } = {}) {
    const key = sessionKey(taskId, id);
    if (stopping) return;
    if (state) {
      if (state === 'running') clearRestartMark(key, { turn: true });
      setTurn(key, state);
      return;
    }
    if (!turnMap().has(key)) return;
    if (final) { dropTurn(key); return; }
    const timer = forgetTimer.setTimer(() => {
      if (!stopping && !(chatHost && chatHost.get(taskId, id)?.turn)) dropTurn(key);
    }, forgetTimer.delayMs);
    if (timer && timer.unref) timer.unref();
  },
  input(taskId, id) { terminalInputHeard(taskId, id); },
  turnEnded(taskId, id) { agentTurnEnded('claude', { task_id: Number(taskId), terminal_id: id }); },
  attention(event) {
    if (!chatAttention) chatAttention = require('../services/claude-chat').createAttentionReporter();
    chatAttention(event);
  },
};

// A Shell notebook ("Identity and storage" in docs/design/shell-notebook.md): a row with agent 'notebook', its file path relative to its folder in
// agent_session_id and that folder in work_dir. Without session_id a new notebooks/<slug>.ipynb is made (title "Notebook N" unless named); with one,
// that existing .ipynb file of the folder is opened (titled after the file), and a notebook row of the task that already has it is answered instead
// of a second one, so two shells never write the same file. No folder: 409 TASK_HAS_NO_FOLDER; a path outside it, not .ipynb or missing: 400
// INVALID_NOTEBOOK_PATH. No shell starts here: the kernel starts on the first run.
function createNotebook(taskId, id, named, options) {
  const task = db.prepare('SELECT id, work_dir, md_path FROM tasks WHERE id = ?').get(taskId);
  const folder = notebookFormat.notebookFolder(task, null);
  if (!folder) throw Object.assign(new Error('TASK_HAS_NO_FOLDER'), { statusCode: 409 });
  const requested = options && options.session_id != null ? String(options.session_id) : null;
  let relative;
  if (requested) {
    relative = notebookFormat.resolveNotebookPath(folder, requested).relative;
    const existing = db.prepare("SELECT terminal_id, title, work_dir, agent_session_id FROM task_terminals WHERE task_id = ? AND agent = 'notebook'").all(taskId)
      .find(row => row.agent_session_id === relative && (row.work_dir || folder) === folder);
    if (existing) return { terminal_id: existing.terminal_id, title: existing.title, agent: 'notebook', work_dir: existing.work_dir || folder, notebook: relative, existing: true };
  } else {
    const user = resolveTerminalUser().user;
    const owner = user && process.getuid && process.getuid() === 0 ? { uid: user.uid, gid: user.gid } : null;
    relative = notebookFormat.createNotebookFile(folder, named, { owner }).relative;
  }
  // The file's base name, cut (by whole characters) to the longest terminal title.
  let fromFile = '';
  if (requested) {
    const chars = Array.from(path.basename(relative).replace(/\.ipynb$/i, '').replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim());
    while (chars.join('').length > MAX_TERMINAL_TITLE) chars.pop();
    fromFile = cleanTitle(chars.join(''));
  }
  const title = named || fromFile || `Notebook ${listTerminals(taskId).length + 1}`;
  db.prepare('INSERT INTO task_terminals (task_id, terminal_id, title, agent, agent_session_id, agent_started_at, title_custom, work_dir) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(taskId, id, title, 'notebook', relative, Date.now(), named ? 1 : null, folder);
  return { terminal_id: id, title, agent: 'notebook', work_dir: folder, notebook: relative };
}

// A new shell for an agent terminal that was closed or restarted resumes the session it is bound to.
// A copy of a Claude session in a new terminal ("Fork" in docs/design/agent-backends.md): `options.fork_from` is the id of a terminal of this task. The new terminal
// runs the copy on `backend` (null: Official) in the directory of the source, where Claude looks for the session. The source is not touched: it keeps running.
function createFork(taskId, id, { agent, backend, named, options }) {
  const refuse = (code, statusCode, detail) => Object.assign(new Error(code), { statusCode, ...(detail ? { detail } : {}) });
  if (agent !== 'claude') throw refuse('INVALID_FORK', 400);
  if (typeof options.fork_from !== 'string' || !options.fork_from || options.session_id || options.command) throw refuse('INVALID_FORK', 400);
  const source = options.fork_from === 'default' ? null : db.prepare('SELECT t.agent, t.agent_session_id, COALESCE(t.work_dir, k.work_dir) AS work_dir FROM task_terminals t JOIN tasks k ON k.id = t.task_id WHERE t.task_id = ? AND t.terminal_id = ?').get(taskId, options.fork_from);
  if (!source) throw refuse('TERMINAL_NOT_FOUND', 404);
  if (source.agent !== 'claude') throw refuse('INVALID_FORK', 400);
  // The session the source runs now (after /resume or a fork it is not always the one bound at creation), and whether it has a transcript: a session that never got a message has nothing to copy.
  const live = sessions.get(sessionKey(taskId, options.fork_from));
  const from = liveAgentSessionId(live, source.agent_session_id);
  const dir = (live && live.startDir) || source.work_dir;
  if (!from || !SESSION_ID.test(String(from)) || !dir || !agentSessionExists('claude', dir, sessionHome('claude'), from)) {
    throw refuse('NOTHING_TO_FORK', 409, 'No message has been sent in this session yet, so there is nothing to copy. Start a new session instead.');
  }
  if (backend) backendConfig(taskId, backend); // 409 <ID>_KEY_MISSING, before anything is made
  const sessionId = crypto.randomUUID();
  const count = listTerminals(taskId).length + 1;
  const title = named || `${AGENT_LABELS.claude} ${count}`;
  pendingStartup.set(sessionKey(taskId, id), { agent, command: forkClaudeCommand(from, sessionId), resumeId: from });
  db.prepare('INSERT INTO task_terminals (task_id, terminal_id, title, agent, agent_session_id, agent_started_at, title_custom, work_dir, start_command, backend, fork_from) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(taskId, id, title, agent, sessionId, Date.now(), named ? 1 : null, dir, '', backend, from);
  return { terminal_id: id, title, agent, ...(backend ? { backend } : {}), work_dir: dir, has_start_command: false, fork_from: options.fork_from };
}

// A Claude session that never got a message has no file to resume.
// `workDir` is the directory the new shell starts in (the terminal's own directory), where the agent looks for the session.
// A Claude terminal the person named passes that name again (so a rename done in T-Agent reaches Claude at the next start; the shell's
// TA_SESSION_NAME holds the same sessionName() value).
// A resume on Official after a provider names the model of the session's own transcript ("Resume on Official" in docs/design/agent-backends.md): the flag, or ''.
// Only a resume on Official needs it; a provider terminal gets its model from its environment. The transcript is looked up
// on every resume, also on a provider, because a Claude session from before the change is imported there ("A session from before the change is
// imported on resume" in docs/design/agent-homes.md).
function resumeModelFlag(agent, sessionId, workDir, backend) {
  if (!sessionId) return '';
  const file = sessionFile(agent, workDir, sessionHome(agent), sessionId);
  return backend ? '' : officialModelFlag(agent, file);
}

// Whether a new shell would find the session `sessionId` of `agent` in `dir`. Claude: its transcript in the managed home, where sessionFile brings
// one over from the legacy home when a resume names it ("A session from before the change is imported on resume" in docs/design/agent-homes.md).
function agentSessionExists(agent, dir, home, sessionId) {
  if (agent === 'claude') return Boolean(sessionFile('claude', dir, home, sessionId));
  return listSessions(agent, dir, home, 200).some(entry => entry.id === sessionId);
}

// The flags of the saved defaults for a NEW Claude session of this task's owner ("Defaults for new Claude sessions" in docs/design/agent-backends.md), or ''.
// Only the commands that start a new session use it: never a resume, a fork or a backend switch. A failure to read them starts the session without.
function newSessionFlags(taskId, backend) {
  try {
    const task = db.prepare('SELECT user_id FROM tasks WHERE id = ?').get(Number(taskId));
    return task && task.user_id ? require('../services/agent-config').newSessionFlags(db, task.user_id, { backend }) : '';
  } catch (error) {
    console.warn(`[terminal] could not read the defaults for new Claude sessions: ${error.message}`);
    return '';
  }
}

// A Claude session that runs in the background (`claude --bg`) is refused by `--resume`: the terminal types `claude attach <id>` for it ("Sessions that run in
// the background" in docs/design/terminals.md). The command, or null (not a background session, or not known: the resume command is typed as before).
function backgroundAttach(agent, sessionId) {
  if (agent !== 'claude' || !sessionId) return null;
  const command = claudeBackground.attachCommand(sessionId, { user: resolveTerminalUser().user });
  return command ? ownClaude(command) : null;
}

function reopenCommand(taskId, id, workDir, peer = peerFsOn()) {
  const row = id === 'default' ? null : db.prepare('SELECT agent, agent_session_id, backend, fork_from FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(taskId, id);
  if (!row || !KNOWN_AGENTS.has(row.agent)) return null;
  const name = sessionName(taskId, id);
  const backend = agentBackends.isBackend(row.backend) ? row.backend : null;
  const typed = command => withSessionHook(row.agent, withSessionName(row.agent, command, name), peer);
  // A session that has not started yet is a new one: it gets the saved defaults. A resume (below) never does.
  if (!row.agent_session_id) return typed(`${startupCommand(row.agent)}${row.agent === 'claude' ? newSessionFlags(taskId, backend) : ''}`);
  const attach = backgroundAttach(row.agent, row.agent_session_id);
  if (attach) return attach;
  const exists = agentSessionExists(row.agent, workDir, sessionHome(row.agent), row.agent_session_id);
  if (exists) return typed(`${startupCommand(row.agent, row.agent_session_id)}${resumeModelFlag(row.agent, row.agent_session_id, workDir, backend)}`);
  // A fork that never got to write its own transcript (the server restarted before its first start) is copied again from its source; without the source it starts new.
  if (row.agent === 'claude' && row.fork_from && agentSessionExists('claude', workDir, sessionHome('claude'), row.fork_from)) {
    return typed(`${forkClaudeCommand(row.fork_from, row.agent_session_id)}${resumeModelFlag(row.agent, row.fork_from, workDir, backend)}`);
  }
  return typed(row.agent === 'claude' ? `${newClaudeCommand(row.agent_session_id)}${newSessionFlags(taskId, backend)}` : startupCommand(row.agent));
}

// Sessions of an agent CLI that were run in the task's working directory (newest first). A new terminal starts there, so the list of
// sessions to resume is read from the task's current directory.
// agent 'notebook': the .ipynb files of the task's folder that a new notebook can open (lib/notebook-format.js listNotebookFiles).
// agent 'codex' or 'opencode' (both were removed; an older client may still ask): an empty list.
function listAgentSessions(task, agent) {
  if (agent === 'notebook') {
    const folder = notebookFormat.notebookFolder(task, null);
    return folder ? notebookFormat.listNotebookFiles(folder) : [];
  }
  if (REMOVED_AGENTS.includes(agent)) return []; // an older client may still ask for the sessions of a removed agent: there are none (it is a plain terminal now)
  const found = listSessions(agent, task && task.work_dir, sessionHome(agent));
  if (!agentBackends.AGENTS_WITH_BACKENDS.includes(agent)) return found;
  // A Claude session that ran on a backend says so (`backend`), so a resume starts on the same one ("Agent backends" in docs/design/agent-backends.md).
  // A terminal row decides (null: it ran on Official); a session no row knows keeps the backend its transcript names (lib/agent-sessions.js), when it names one.
  return found.map(({ backend: hinted, ...entry }) => { const recorded = recordedBackend(agent, entry.id); const backend = recorded === undefined ? hinted : recorded; return backend ? { ...entry, backend } : entry; });
}

// The live current directory of a terminal's shell, for file links (read-only). `task` has work_dir / md_path. Answers
// { cwd, relative }: cwd null when no shell runs (or it cannot be read), relative null when the directory is outside the terminal's root (real
// paths, so a symbolic link out of the root is outside). The root is the terminal's own directory (terminalWorkDir; the task's when it has none).
// The browser then resolves relative paths against that directory, or opens nothing when outside.
async function terminalCwd(task, value) {
  const id = assertTerminal(task.id, value);
  const s = sessions.get(sessionKey(task.id, id));
  // A Claude chat has no shell to move around: its folder is the session's own.
  const chatDir = isChatRow(task.id, id) ? terminalWorkDir(task, id) : null;
  const cwd = s && s.pty && !s.startupError ? await processCwd(s.pty.pid) : (chatDir && fs.existsSync(chatDir) ? chatDir : null);
  if (!cwd) return { cwd: null, relative: null };
  const configured = terminalWorkDir(task, id) || (task.md_path && path.dirname(task.md_path));
  return { cwd, relative: configured && path.isAbsolute(configured) ? cwdInRoot(cwd, configured) : null };
}

function storedStartCommand(taskId, id) {
  const row = id === 'default'
    ? prepared('SELECT start_command FROM task_default_terminal_commands WHERE task_id = ?').get(taskId)
    : prepared('SELECT start_command FROM task_terminals WHERE task_id = ? AND terminal_id = ? AND agent IS NULL').get(taskId, id);
  return row?.start_command || '';
}

function assertPlainTerminal(taskId, id) {
  if (id !== 'default' && prepared('SELECT agent FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(taskId, id)?.agent) {
    throw Object.assign(new Error('INITIAL_COMMAND_NOT_A_TERMINAL'), { statusCode: 400 });
  }
}

function terminalStartCommand(taskId, value) {
  const id = assertTerminal(taskId, value);
  assertPlainTerminal(taskId, id);
  return { command: storedStartCommand(taskId, id) };
}

function patchTerminal(taskId, value, body) {
  // Skip of the naming request after /clear: no name is saved, the request just ends (on every device).
  if (body && body.dismiss_naming === true && !Object.hasOwn(body, 'title') && !Object.hasOwn(body, 'start_command')) {
    const id = assertTerminal(taskId, value);
    return { terminal_id: id, dismissed: endNamingRequest(taskId, id) };
  }
  if (!Object.hasOwn(body ?? {}, 'start_command')) return renameTerminal(taskId, value, body?.title);
  const id = assertTerminal(taskId, value);
  assertPlainTerminal(taskId, id);
  const command = cleanInitialCommand(body.start_command);
  return db.transaction(() => {
    const result = Object.hasOwn(body, 'title') ? renameTerminal(taskId, id, body.title) : { terminal_id: id };
    if (id !== 'default') {
      prepared('UPDATE task_terminals SET start_command = ? WHERE task_id = ? AND terminal_id = ?').run(command, taskId, id);
    } else if (command) {
      prepared(`INSERT INTO task_default_terminal_commands (task_id, start_command) VALUES (?, ?)
        ON CONFLICT(task_id) DO UPDATE SET start_command = excluded.start_command`).run(taskId, command);
    } else {
      prepared('DELETE FROM task_default_terminal_commands WHERE task_id = ?').run(taskId);
    }
    return { ...result, has_start_command: Boolean(command) };
  })();
}

const RENAME_FOLLOW_MS = [1500, 4000];
function renameTerminal(taskId, value, requestedTitle) {
  const id = assertTerminal(taskId, value);
  const title = cleanTitle(requestedTitle);
  if (!title) throw Object.assign(new Error('TERMINAL_TITLE_REQUIRED'), { statusCode: 400 });
  if (id === 'default') {
    db.prepare(`
      INSERT INTO task_default_terminal_titles (task_id, title) VALUES (?, ?)
      ON CONFLICT(task_id) DO UPDATE SET title = excluded.title
    `).run(taskId, title);
  } else {
    db.prepare('UPDATE task_terminals SET title = ?, title_custom = 1 WHERE task_id = ? AND terminal_id = ?').run(title, taskId, id);
    const row = db.prepare('SELECT agent FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(taskId, id);
    // The agent in a running Claude terminal is renamed too (typed at once, or after a permission question is answered).
    if (isChatRow(taskId, id)) chats().rename(Number(taskId), id, title).catch(error => console.warn(`[terminal] a Claude chat was renamed here, but not in its conversation: ${error.message}`));
    else if (row && KNOWN_AGENTS.has(row.agent)) {
      rememberOwnName(taskId, id, title);
      agentRenames.request(sessionKey(taskId, id), row.agent, title);
    }
    // A name ends the request to name the session after /clear (a chat row has no shell). The rename makes Claude write the new session's `custom-title` into its transcript, so the
    // terminal may move to that session now, or a moment later (the file is written after the typed command): checked again twice.
    endNamingRequest(taskId, id);
    const live = sessions.get(sessionKey(taskId, id));
    if (live) {
      followClearedSession(Number(taskId), id, live);
      for (const delay of RENAME_FOLLOW_MS) {
        const timer = nodeTimers.setTimeout(() => { if (sessions.get(sessionKey(taskId, id)) === live) followClearedSession(Number(taskId), id, live); }, delay);
        if (timer.unref) timer.unref();
      }
    }
  }
  return { terminal_id: id, title };
}

// "Rename reaches the agent" in docs/design/terminals.md: the live shell of a terminal as lib/agent-rename.js sees it. The shell object itself
// is the token, so a rename that waits is dropped when the terminal gets another shell (it then starts Claude with --name anyway).
const agentRenames = createAgentRenamer({
  probe(key) {
    const s = sessions.get(key);
    if (!s || !s.pty || s.startupError || s.exiting) return null;
    return {
      token: s,
      state: s.activity ? s.activity.state() : 'idle',
      awaiting: Boolean(s.activity && s.activity.awaitingAnswer()),
      foreground: foregroundCommand(s.pty),
      ready: inputState(s).rests, // a rename clears the box itself, so text in it does not hold it back
    };
  },
  write(key, token, data) {
    const s = sessions.get(key);
    if (s !== token || s.exiting) return false;
    s.activity?.noteInput();
    s.pty.write(data);
    return true;
  },
  log: message => console.warn(`[terminal] ${message}`),
});

// The history is a list of chunks, so a PTY chunk is an O(1) push. Whole chunks
// are dropped from the front once the total is well above the limit; the exact
// MAX_BUFFER cut is made only when the text is read (snapshot archive). The history lives in memory only; it is never written to the database.
function bufferText(s) {
  if (s.chunks.length !== 1) s.chunks = [s.chunks.join('')];
  if (s.chunks[0].length > MAX_BUFFER) s.chunks[0] = s.chunks[0].slice(s.chunks[0].length - MAX_BUFFER);
  s.size = s.chunks[0].length;
  return s.chunks[0];
}

function appendBuffer(taskId, data) {
  const s = sessions.get(taskId);
  if (!s) return;
  s.chunks.push(data);
  s.size += data.length;
  if (s.size > MAX_BUFFER * 1.25) {
    let drop = 0;
    while (drop < s.chunks.length - 1 && s.size - s.chunks[drop].length >= MAX_BUFFER) s.size -= s.chunks[drop++].length;
    s.chunks.splice(0, drop);
  }
}

// The shell a terminal of this server runs: zsh on macOS, bash or sh where zsh is missing (many Linux servers), so node-pty does not fail on a fixed
// /bin/zsh path. Throws when none of them exists.
function terminalShell() {
  const shell = ['/bin/zsh', '/bin/bash', '/bin/sh'].find(candidate => fs.existsSync(candidate));
  if (!shell) throw new Error('No usable shell found (/bin/zsh, /bin/bash, /bin/sh)');
  return shell;
}

// Agent backends ("Agent backends" in docs/design/agent-backends.md): the saved settings of the person who owns the task. The key is read here, at the start of
// the shell, and only handed to terminalLaunch; a backend without a key refuses with 409 <BACKEND>_KEY_MISSING (DEEPSEEK_KEY_MISSING, GLM_KEY_MISSING).
// `claudeBackendSettings` is the older store of the DeepSeek key (services/claude-backends.js); `agentBackendSettings` below is the view over both stores.
let backendSettings = null;
function claudeBackendSettings() {
  if (!backendSettings) backendSettings = require('../services/claude-backends').createClaudeBackends({ db, sessionSecret: require('../config').sessionSecret });
  return backendSettings;
}
// Where the person sets the key: DeepSeek's key is also the one of the Chinese-to-English input, so its message says so (the text the older pages translate).
const KEY_HELP = { deepseek: 'Settings → DeepSeek', glm: 'Settings → GLM' };
const keyMissing = backend => Object.assign(new Error(`${String(backend).toUpperCase()}_KEY_MISSING`), {
  statusCode: 409,
  detail: `No ${agentBackends.BACKENDS[backend].label} API key${backend === 'glm' ? ' or Coding Plan key' : ''} is saved. Set it in ${KEY_HELP[backend] || 'Settings → GLM'}, then try again.`,
});
function backendConfig(taskId, backend) {
  const task = db.prepare('SELECT user_id FROM tasks WHERE id = ?').get(Number(taskId));
  const config = task ? agentBackendSettings().resolve(task.user_id, backend) : null;
  if (!config) throw keyMissing(backend);
  return config;
}
// The backend a terminal's row names (null: Official, and for every terminal that is no Claude terminal).
function terminalBackend(taskId, id) {
  if (id === 'default') return null;
  const row = db.prepare("SELECT backend FROM task_terminals WHERE task_id = ? AND terminal_id = ? AND agent = 'claude'").get(Number(taskId), id);
  return row && agentBackends.isBackend(row.backend) ? row.backend : null;
}

// Agent backends ("Agent backends" in docs/design/agent-backends.md). STUBS of the base branch: package B (bk-b-terminal) fills `agentBackendSettings`, package C
// (bk-c-switch) the two switch functions (they call lib/backend-switch.js). The contracts are "Settings" and "Terminal routes" in that document.
let agentSettings = null;
// The saved settings of the agent backends (services/agent-backends.js; `resolve(owner, backend)` -> config | null). `claudeBackendSettings` above stays.
function agentBackendSettings() {
  if (!agentSettings) agentSettings = require('../services/agent-backends').createAgentBackends({ db, sessionSecret: require('../config').sessionSecret });
  return agentSettings;
}
let backendSwitchService = null;
// The switch ("Switch" in docs/design/agent-backends.md, lib/backend-switch.js): the logic is plain, this builds its dependencies from the internals of this file.
function backendSwitch() {
  if (backendSwitchService) return backendSwitchService;
  const rowOf = (taskId, id) => (id === 'default' ? { agent: null, backend: null, agent_session_id: null } : db.prepare('SELECT agent, backend, agent_session_id FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(Number(taskId), id) || null);
  const taskOf = taskId => {
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(Number(taskId));
    if (!task) throw Object.assign(new Error('TASK_NOT_FOUND'), { statusCode: 404 });
    return task;
  };
  backendSwitchService = require('../lib/backend-switch').createBackendSwitch({
    row: rowOf,
    backendConfig: (taskId, backend) => backendConfig(taskId, backend),
    live: (taskId, id) => {
      const s = liveSession(taskId, id);
      return s ? { state: s.activity ? s.activity.state() : 'idle', awaiting: Boolean(s.activity && s.activity.awaitingAnswer()) } : null;
    },
    // The row names a session whose file exists.
    resumable: (taskId, id) => {
      const row = rowOf(taskId, id);
      if (!row || !row.agent_session_id) return false;
      const dir = terminalWorkDir(taskOf(taskId), id) || os.homedir();
      return agentSessionExists(row.agent, dir, sessionHome(row.agent), row.agent_session_id);
    },
    startDir: taskId => ({ task: taskOf(taskId) }),
    setBackend: (taskId, id, backend) => {
      db.prepare('UPDATE task_terminals SET backend = ? WHERE task_id = ? AND terminal_id = ?').run(backend, Number(taskId), id);
      // What a chat chose belongs to the backend it ran on: it starts on the new one's defaults.
      const { model, effort, ...state } = readChatState(taskId, id);
      if (model || effort) writeChatState(taskId, id, state);
    },
    dropPending: (taskId, id) => { pendingStartup.delete(sessionKey(taskId, id)); },
    detach: (taskId, id, reason) => detachSession(Number(taskId), id, reason),
    endShells,
    // Until the old shell has gone (an agent that is still ending keeps its session), at most 3 s.
    ended: session => new Promise(resolve => {
      const timer = setTimeout(resolve, 3000);
      if (timer.unref) timer.unref();
      try { session.pty.onExit(() => { clearTimeout(timer); resolve(); }); } catch { clearTimeout(timer); resolve(); }
    }),
    // The directory is read after the old shell left the map, so a missing directory falls back and warns as a restart does.
    start: (taskId, id, { task }) => {
      const { actualDir, dirWarning } = resolveStartDir(task, id, sessionKey(taskId, id));
      return getOrCreateSession(Number(taskId), actualDir, dirWarning, id);
    },
  });
  return backendSwitchService;
}
// GET …/terminals/:terminalId/backends: { agent, current, state, session, options } (async).
function terminalBackends(taskId, terminalId) { return isChatRow(taskId, terminalId) ? Promise.reject(chatNotTerminal()) : backendSwitch().options(taskId, terminalId); }
// POST …/terminals/:terminalId/backend { backend, force? }: { terminal_id, agent, backend, changed, resumed } (async: it waits for the old shell to end).
function switchBackend(taskId, terminalId, body) { return isChatRow(taskId, terminalId) ? Promise.reject(chatNotTerminal()) : backendSwitch().run(taskId, terminalId, body); }

// ---- "Open as terminal" and "Open as chat" ("Switching between terminal and chat" in docs/design/claude-chat.md) ----
const SWITCH_CLOSE_CODE = 4011; // a page whose terminal is closed with it shows the chat instead and does not reconnect
const SWITCH_KILL_MS = 6000;
const SWITCH_GIVE_UP_MS = 10000;
// The processes below a shell, read before it is ended.
function processesBelow(pid) {
  if (!Number.isInteger(pid) || process.platform === 'win32') return [];
  let rows = [];
  try { rows = require('node:child_process').execFileSync('ps', ['-Ao', 'pid=,ppid='], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).trim().split('\n').map(line => line.trim().split(/\s+/).map(Number)); } catch { return []; }
  const tree = new Set([pid]);
  for (let grew = true; grew;) {
    grew = false;
    for (const [id, parent] of rows) if (tree.has(parent) && !tree.has(id)) { tree.add(id); grew = true; }
  }
  tree.delete(pid);
  return [...tree];
}
const commandLineOf = pid => {
  try { return require('node:child_process').execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8', maxBuffer: 1024 * 1024 }); } catch { return ''; }
};
const processAlive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
// Ends a terminal's shell as closing it does, and waits until it and what ran in it are gone: only then may another program write its conversation.
async function endTerminalForChat(taskId, id) {
  const key = sessionKey(taskId, id);
  pendingStartup.delete(key);
  const current = sessions.get(key);
  if (!current) { forgetLive(key); return; }
  const pid = current.pty && current.pty.pid;
  const below = processesBelow(pid);
  const ws = current.ws;
  current.ws = null;
  if (ws && ws.readyState === 1) ws.close(SWITCH_CLOSE_CODE, 'SWITCHED_TO_CHAT');
  const exited = new Promise(resolve => { if (current.exited) return resolve(); current.pty.onExit(() => resolve()); });
  let gone = false;
  exited.then(() => { gone = true; });
  const session = detachSession(Number(taskId), id, 'switched to chat');
  endShells([session]);
  forgetLive(key);
  const started = Date.now();
  while (!gone || below.some(processAlive)) {
    const waited = Date.now() - started;
    if (waited > SWITCH_GIVE_UP_MS) throw Object.assign(new Error('CHAT_SWITCH_FAILED'), { statusCode: 500, detail: 'The terminal did not end. Try again.' });
    if (waited > SWITCH_KILL_MS) for (const child of below) { try { process.kill(child, 'SIGKILL'); } catch { /* gone */ } }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}
// The terminal of a session that was a chat until now: the same resume as a restored terminal, with what the chat was set to.
function startTerminalFromChat(taskId, id, row, saved) {
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(Number(taskId));
  const key = sessionKey(taskId, id);
  const { actualDir, dirWarning } = resolveStartDir(task, id, key);
  const sessionId = row.agent_session_id;
  const backend = agentBackends.isBackend(row.backend) ? row.backend : null;
  const exists = agentSessionExists('claude', actualDir, sessionHome('claude'), sessionId);
  const flags = [
    !backend && saved.model && !agentBackends.backendOfModel(saved.model) ? ` --model ${shellQuote(saved.model)}` : (exists ? resumeModelFlag('claude', sessionId, actualDir, backend) : ''),
    saved.effort ? ` --effort ${shellQuote(saved.effort)}` : '',
    saved.permission_mode && saved.permission_mode !== 'default' ? ` --permission-mode ${shellQuote(saved.permission_mode)}` : '',
  ].join('');
  dropTurn(key);
  // What the terminal is started with, and when: what a switch back to the chat starts from (lib/terminal-session-settings.js).
  const given = Object.fromEntries(['model', 'effort', 'permission_mode'].filter(name => saved[name]).map(name => [name, saved[name]]));
  writeChatState(taskId, id, { ...readChatState(taskId, id), ...given, terminal_at: Date.now() });
  pendingStartup.set(key, { agent: 'claude', command: `${exists ? startupCommand('claude', sessionId) : newClaudeCommand(sessionId)}${flags}`, resumeId: null });
  switchStarting = key;
  let started;
  try { started = getOrCreateSession(Number(taskId), actualDir, dirWarning, id); } finally { switchStarting = null; }
  if (started.startupError) {
    pendingStartup.delete(key);
    db.prepare("UPDATE task_terminals SET ui = 'chat' WHERE task_id = ? AND terminal_id = ?").run(Number(taskId), id);
    throw Object.assign(new Error('CHAT_SWITCH_FAILED'), { statusCode: 500, detail: 'The terminal did not start. The session is still a chat.' });
  }
}
function chatSwitch() {
  if (chatSwitchService) return chatSwitchService;
  chatSwitchService = require('../services/claude-chat-switch').createClaudeChatSwitch({
    row(taskId, id) {
      if (id === 'default') return null;
      const row = db.prepare('SELECT t.ui, t.agent, t.agent_session_id, t.fork_from, t.backend, t.view_chosen, t.start_command, k.archived_at FROM task_terminals t JOIN tasks k ON k.id = t.task_id WHERE t.task_id = ? AND t.terminal_id = ?').get(Number(taskId), id);
      return row ? { ...row, archived: Boolean(row.archived_at) } : null;
    },
    chatState: (taskId, id) => (chatHost ? chatHost.get(taskId, id) : null),
    // Why the chat cannot go to a terminal yet, whatever `force` says: a terminal would not know of it.
    rewound: (taskId, id) => Boolean(readChatState(taskId, id).cut && !readChatState(taskId, id).cut.sent),
    unstartedFork: (taskId, id) => Boolean(readChatState(taskId, id).fork?.from && !chatAdapter.historyFile(taskId, id)),
    releaseChat: (taskId, id) => chats().handOver(Number(taskId), id),
    setUi: (taskId, id, ui) => { db.prepare('UPDATE task_terminals SET ui = ? WHERE task_id = ? AND terminal_id = ?').run(ui, Number(taskId), id); },
    startTerminal: startTerminalFromChat,
    // The view of this session was switched: from now on only a switch changes it.
    chose: (taskId, id) => { db.prepare('UPDATE task_terminals SET view_chosen = 1 WHERE task_id = ? AND terminal_id = ?').run(Number(taskId), id); },
    // Whether a switch that nobody asked for may go ahead: it must lose nothing. Busy is the switch's own check.
    autoAllowed(taskId, id, row) {
      const key = sessionKey(taskId, id);
      if (!maySwitchByItself(taskId, id, row) || continues.has(key)) return false; // continues: a prompt still waits to be typed into its shell
      const s = liveSession(taskId, id);
      if (!s) return true;
      const { kind } = claudeScreen(s);
      if (!s.inputs) return kind !== 'trust' && kind !== 'question'; // nothing was ever typed into this shell
      // Claude at its empty input box: no text that was not sent, no shell prompt of the person's, no option given by hand that the chat would drop.
      return kind === 'input' && foregroundCommand(s.pty).includes('claude') && !processesBelow(s.pty.pid).some(pid => startedWithOwnOptions(commandLineOf(pid)));
    },
    terminalState(taskId, id) {
      const s = liveSession(taskId, id);
      if (!s) return null;
      const row = db.prepare('SELECT agent_session_id, work_dir FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(Number(taskId), id);
      const sessionId = liveAgentSessionId(s, row.agent_session_id);
      return { ...terminalSwitchState(s, sessionId, row.work_dir), sessionId };
    },
    isBackground: row => Boolean(backgroundAttach('claude', row.agent_session_id)),
    hasTranscript: (taskId, id, sessionId) => agentSessionExists('claude', terminalWorkDir(db.prepare('SELECT * FROM tasks WHERE id = ?').get(Number(taskId)), id) || os.homedir(), sessionHome('claude'), sessionId),
    endTerminal: endTerminalForChat,
    // What the terminal runs with now, for the chat; {} when it cannot be read.
    terminalSettings(taskId, id, sessionId) {
      try {
        const s = liveSession(taskId, id);
        const row = chatRow(taskId, id);
        const backend = agentBackends.isBackend(row.backend) ? row.backend : null;
        const state = readChatState(taskId, id);
        const names = s ? foregroundCommand(s.pty) : [];
        return settingsAtSwitch({
          file: sessionFile('claude', (s && s.startDir) || row.work_dir || os.homedir(), sessionHome('claude'), sessionId),
          screen: names.length && !isShellForeground(names, s.shellName) ? s.snapshot.screenLines().rows : null,
          since: state.terminal_at || 0, saved: state, backend, defaults: chatDefaults(taskId, backend), models: chatAdapter.modelsFor(backend, taskId),
        });
      } catch (error) {
        console.warn(`[terminal] the settings of the terminal could not be carried to the chat: ${error.message}`);
        return {};
      }
    },
    openChat(taskId, id, sessionId, carried = {}) {
      const key = sessionKey(taskId, id);
      db.prepare("UPDATE task_terminals SET ui = 'chat', agent_session_id = ?, start_command = '' WHERE task_id = ? AND terminal_id = ?").run(sessionId, Number(taskId), id);
      const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(Number(taskId));
      const exists = agentSessionExists('claude', terminalWorkDir(task, id) || os.homedir(), sessionHome('claude'), sessionId);
      const { resume, terminal_at: terminalAt, ...saved } = readChatState(taskId, id);
      const state = { ...saved, ...carried, ...(exists ? { resume: true } : {}) };
      if (state.effort === null) delete state.effort;
      writeChatState(taskId, id, state);
      dropTurn(key);
    },
    changed: () => notifyActivity(),
    // A continue prompt that still waits for the old shell (after a restart or an earlier switch) is not typed any more.
    cancelContinue(taskId, id) { const pending = continues.get(sessionKey(taskId, id)); if (pending) { pending.used = 'switched'; pending.handle?.cancel(); } },
    continueTurn: continueAfterSwitch,
    typeCommand: typeIntoInputBox,
  });
  return chatSwitchService;
}
// What a switch to the chat would end in a live terminal ("What counts as busy" in docs/design/claude-chat.md). `state`: 'waiting' | 'running' |
// 'background' (the turn is over, its sub-agents, commands or monitors still run) | 'unknown' (it cannot be read) | null (idle); `busy` is any of the
// first four. `inTurn`: something a switch would cut off, by a hook or Claude's own words, not by output that only looks busy.
function terminalSwitchState(s, sessionId, rowWorkDir) {
  const waiting = Boolean(s.activity && s.activity.awaitingAnswer());
  const running = Boolean(s.activity && s.activity.state() === 'running');
  let unknown = !s.activity;
  let turn = false;
  let inTurn = waiting || (running && s.activity.hooked());
  let counts = null;
  try {
    const names = foregroundCommand(s.pty);
    const atShell = names.length > 0 && isShellForeground(names, s.shellName);
    const shows = showsTurn(s);
    inTurn = inTurn || shows;
    // At the shell prompt Claude is gone and took its turn and its background work with it; words left on the screen say nothing.
    if (!atShell) {
      turn = shows;
      counts = runningBackground(s.startDir || rowWorkDir, sessionId, undefined, Date.now(), { claudeAlive: true });
    }
  } catch (error) {
    console.warn(`[terminal] ${s.taskId}:${s.terminalId} could not be read before a switch: ${error.message}`);
    unknown = true;
  }
  const state = waiting ? 'waiting' : running || turn ? 'running' : counts && counts.total ? 'background' : unknown ? 'unknown' : null;
  return { busy: state !== null, state, inTurn, waiting, ...(counts && counts.total ? { subagents: counts.subagents, shells: counts.shells, background: counts.total } : {}) };
}
// POST …/terminals/:terminalId/chat/switch { ui, force? } (async: it waits for the old way's processes to end).
const switchSessionUi = (taskId, id, body) => chatSwitch().run(taskId, id, body);

// The part of a shell's start that every kind of run shares ({ shell, cwd, runAs, baseEnv, fullPath }): the PATH additions, the user's shell, the terminal user
// drop of a root service (with the folder fallback when that user cannot enter it) and the service's environment without the hook variables of another terminal
// and without its own colour variables. A terminal adds its credentials to it (terminalLaunch below); a background script run adds its schedule grant
// (backgroundLaunch).
function launchBase(workDir) {
  // A LaunchAgent starts with a slim PATH, so add the common paths by hand to make sure node/brew/tools are available
  const fullPath = [
    '/usr/local/bin',
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
    process.env.PATH,
  ].filter(Boolean).join(':');
  const shell = terminalShell();

  // When the service runs as root, drop to TERMINAL_USER (default dev), otherwise Claude Code refuses the mode that skips permission prompts.
  const dropped = resolveTerminalUser();
  if (!dropped.user && (dropped.reason === 'missing-explicit' || dropped.reason === 'missing-default')) {
    console.warn(`[terminal] terminal user ${dropped.name} does not exist; the terminal still runs as the service user (root). Create that user or set TERMINAL_USER= in .env to silence this message`);
  }
  const runAs = dropped.user;
  let cwd = workDir || os.homedir();
  if (runAs && !userCanEnter(cwd, runAs)) {
    console.warn(`[terminal] user ${runAs.name} cannot enter ${cwd}; the terminal starts from its home directory ${runAs.home} instead. Adjust the owner or permissions of that directory`);
    cwd = runAs.home;
  }
  const baseEnv = terminalColorEnv(withoutInheritedHookEnv(runAs ? { ...terminalEnvFor(runAs, process.env), SHELL: shell } : process.env));
  return { shell, cwd, runAs, baseEnv, fullPath };
}

// How a shell of terminal `id` of a task is started: { shell, cwd, runAs, env }. Shared by the terminals (getOrCreateSession) and the kernels of Shell
// notebooks (services/notebook-kernels.js), so both get the same environment: the PATH additions, the terminal user drop of a root service, the clipboard
// shims, a UTF-8 locale, the hook / tcli variables and a T-Attention token for this task and terminal (attentionEnv issues it: whoever starts the
// shell ends it with endAttentionToken). `peer`: the peer file access reading (peerFsOn); `name`: TA_SESSION_NAME, or null.
function terminalLaunch(ownerTaskId, id, workDir, { peer = peerFsOn(), name = null, backend = null, agent = null, extraEnv = null } = {}) {
  const base = launchBase(workDir);
  const { shell, runAs, cwd, fullPath } = base;
  let baseEnv = base.baseEnv;
  // "The environment of a Claude terminal" in docs/design/agent-homes.md: a Claude session (every backend, Official included) starts without the
  // service's inherited ANTHROPIC_* and CLAUDE_* variables, on T-Agent's own Claude home, which is created (0700, given to the terminal user) before
  // the shell starts. A backend adds its provider variables below; a plain terminal keeps its environment and gets no CLAUDE_CONFIG_DIR.
  let mdExcludes = [];
  if (agent === 'claude') {
    const home = runAs ? runAs.home : os.homedir();
    const dir = prepareClaudeHome(claudeHome({ env: process.env, home }), { user: runAs });
    // A home the operator named (an absolute CLAUDE_CONFIG_DIR of the service) is theirs and is not seeded.
    // The real check of Claude chats (scripts/claude-chat-real-check.js) uses a login without writing anything of T-Agent into its home.
    if (dir === path.join(home, '.config', 't-agent', 'claude') && process.env.TA_CLAUDE_HOME_UNTOUCHED !== '1') {
      try { seedClaudeHome(dir, { legacy: legacyClaudeHome({ home }) }); } catch { /* the session still starts */ }
      try { seedClaudeMd(dir, { legacy: legacyClaudeHome({ home }) }); } catch { /* the session still starts */ }
      mdExcludes = legacyInstructionExcludes(dir, { legacy: legacyClaudeHome({ home }) }); // only the managed default home; an operator's own CLAUDE_CONFIG_DIR is theirs
      if (runAs) { try { for (const name of ['shared', 'settings.json', 'CLAUDE.md', '.t-agent-seeded', '.t-agent-seeded-claude-md']) fs.chownSync(path.join(dir, name), runAs.uid, runAs.gid); } catch { /* absent, or not root */ } }
      // The folder of this session is answered "yes" to Claude Code's question about external CLAUDE.md imports (the shared rules), so a new session does not ask.
      try { approveExternalIncludes(dir, cwd, { user: runAs }); } catch { /* the session still starts, and asks */ }
    }
    baseEnv = { ...withoutClaudeEnv(baseEnv), CLAUDE_CONFIG_DIR: dir };
    // T-Agent's own Claude Code, when installed and chosen: its path for the typed command (`ownClaude`), and no self-update (the version is T-Agent's to move).
    const own = claudeManaged.preferredPath({ home, env: process.env });
    if (own) baseEnv = { ...baseEnv, TA_CLAUDE_BIN: own, DISABLE_AUTOUPDATER: '1' };
  }
  // A Claude terminal on a backend ("Agent backends" in docs/design/agent-backends.md): the provider's variables and key go into this shell's environment
  // only, read again from the saved settings at every start (nothing of it is in the row, the command line or the restore record). Claude reads its provider from
  // the environment.
  let settingsEnv = null;
  if (backend) {
    const applied = agentBackends.applyClaudeEnv(baseEnv, backend, backendConfig(ownerTaskId, backend));
    baseEnv = applied.env;
    settingsEnv = applied.settingsEnv;
    if (backend === 'deepseek' && hookEndpoint) {
      const origin = new URL(hookEndpoint).origin;
      const url = `${origin}/api/deepseek-compat`;
      settingsEnv = { ...settingsEnv, ANTHROPIC_BASE_URL: url };
      baseEnv = { ...baseEnv, ANTHROPIC_BASE_URL: url, ANTHROPIC_CUSTOM_HEADERS:
        `X-T-Agent-Task: ${Number(ownerTaskId)}\nX-T-Agent-Terminal: ${id}\nX-T-Agent-Token: ${hookToken(ownerTaskId, id)}` };
    }
  }
  const env = {
    ...baseEnv,
    TERM: 'xterm-256color',
    // The clipboard shims come first, so a copy by a program in the terminal (`| pbcopy`, Neovim, Claude Code)
    // also reaches the browser clipboard as OSC 52, and a web link it opens (`open`, `xdg-open`, $BROWSER) goes to the
    // page that shows this terminal (lib/clipboard-shims.js, routes/open-link.js).
    ...clipboardShimEnv(fullPath, runAs, { env: baseEnv }),
    // Pick UTF-8 from the locales actually installed on this machine (C.UTF-8 / en_US / zh_CN ...),
    // otherwise zsh shows Chinese directory names as \M-^ garbage.
    ...utf8LocaleEnv(process.env),
    ...hookEnv(ownerTaskId, id, peer, settingsEnv, mdExcludes),
    ...attentionEnv(ownerTaskId, id, baseEnv),
    ...(name ? { TA_SESSION_NAME: name } : {}),
    ...(extraEnv || {}),
  };
  return { shell, cwd, runAs, env };
}

// The terminals whose shell is live, kept in system_state `live_terminals_v1` ({ "<task>:<terminal>": last used, ms }) so a service restart can bring them
// back ("Sessions after a service restart" in docs/design/terminals.md). Written when a shell starts and when it ends for any reason but the service
// stopping (so also after a crash, which runs no handler), and the last-used times at most once a minute.
const LIVE_KEY = 'live_terminals_v1';
const LIVE_FLUSH_MS = 60 * 1000;
let liveTerminals = null; // Map key -> last used; read from the database at first use
let liveTimer = null;
let stopping = false;     // the service is stopping: its shells end, and that is not a reason to forget them

function liveMap() {
  if (liveTerminals) return liveTerminals;
  liveTerminals = new Map();
  try {
    const row = prepared('SELECT value FROM system_state WHERE key = ?').get(LIVE_KEY);
    const value = row ? JSON.parse(row.value) : null;
    if (value && typeof value === 'object') for (const [key, at] of Object.entries(value)) if (/^\d+:[a-zA-Z0-9_-]{1,64}$/.test(key) && Number.isFinite(at)) liveTerminals.set(key, at);
  } catch { /* unreadable: nothing was remembered */ }
  return liveTerminals;
}
function saveLive() {
  if (stopping && !liveTerminals) return;
  try {
    const map = liveMap();
    if (!map.size) { prepared('DELETE FROM system_state WHERE key = ?').run(LIVE_KEY); return; }
    prepared(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(LIVE_KEY, JSON.stringify(Object.fromEntries(map)));
  } catch (error) { console.warn(`[terminal] the list of live terminals could not be saved: ${error.message}`); }
}
function flushLive() {
  let changed = false;
  for (const [key, s] of sessions) {
    if (s.lastUsed && liveMap().has(key) && s.lastUsed > liveMap().get(key)) { liveMap().set(key, s.lastUsed); changed = true; }
  }
  if (changed) saveLive();
  refreshTurnTimes();
  if (turnsDirty) saveTurns();
}
function startLiveTimer() {
  if (!liveTimer) { liveTimer = setInterval(flushLive, LIVE_FLUSH_MS); if (liveTimer.unref) liveTimer.unref(); }
}
function rememberLive(key, at) {
  liveMap().set(key, at);
  saveLive();
  startLiveTimer();
}

// What each live Claude terminal's agent was doing, kept in system_state `live_turns_v1` ({ "<task>:<terminal>": { state, at, continued? } }, see
// readTurns in lib/terminal-restore.js) so a restart can continue a turn that was cut off ("Continuing an interrupted turn" in docs/design/terminals.md).
// A sibling of live_terminals_v1, so an engine that does not know it keeps reading the older key as before. Only a change of the agent's state writes it
// (a turn starts, ends or waits), at most once a minute (the same flush as the last-used times; the first change after a quiet minute is written at once),
// and once more in shutdownTerminals. A crash runs no handler, so the entry the last change left is what the next start reads.
const TURNS_KEY = 'live_turns_v1';
let liveTurns = null; // Map key -> { state, at, continued? }; read from the database at first use
let turnsDirty = false;
let turnsSavedAt = 0;
function turnMap() {
  if (liveTurns) return liveTurns;
  try {
    const row = prepared('SELECT value FROM system_state WHERE key = ?').get(TURNS_KEY);
    liveTurns = terminalRestore.readTurns(row ? row.value : null);
  } catch { liveTurns = new Map(); }
  return liveTurns;
}
function saveTurns() {
  if (stopping && !liveTurns) return;
  turnsDirty = false;
  turnsSavedAt = Date.now();
  try {
    const map = turnMap();
    if (!map.size) { prepared('DELETE FROM system_state WHERE key = ?').run(TURNS_KEY); return; }
    prepared(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(TURNS_KEY, JSON.stringify(terminalRestore.writeTurns(map)));
  } catch (error) { console.warn(`[terminal] the turns of the live terminals could not be saved: ${error.message}`); }
}
function turnsChanged() {
  turnsDirty = true;
  startLiveTimer();
  if (Date.now() - turnsSavedAt >= LIVE_FLUSH_MS) saveTurns();
}
// state: 'running' | 'waiting'. A change of state starts a new entry (the earlier `continued` belonged to the earlier turn).
// `subagents`: the main turn is over, sub-agents or background work still ran when the service stopped.
function setTurn(key, state, at = Date.now(), { subagents = false } = {}) {
  const had = turnMap().get(key);
  if (had && had.state === state && !had.continued && Boolean(had.subagents) === subagents) { if (at > had.at) { had.at = at; turnsDirty = true; } return; }
  turnMap().set(key, { state, at, ...(subagents ? { subagents: true } : {}) });
  turnsChanged();
}
function dropTurn(key) {
  if (!turnMap().delete(key)) return false;
  turnsChanged();
  return true;
}
// A running turn keeps its `at` near the last output, so "cut off more than 30 minutes ago" means the agent's last sign of life.
function refreshTurnTimes() {
  for (const [key, entry] of turnMap()) {
    const s = sessions.get(key);
    if (!s || s.turnLocked || entry.state !== 'running' || !s.activity || s.activity.state() !== 'running') continue;
    if (s.lastUsed > entry.at) { entry.at = s.lastUsed; turnsDirty = true; }
  }
}
// Whether the terminal runs Claude (its row says so): only such a turn can be continued. Read once per shell.
function turnAgent(s) {
  if (s.turnAgentKind === undefined) {
    try { const row = s.terminalId === 'default' ? null : prepared('SELECT agent FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(s.taskId, s.terminalId); s.turnAgentKind = row && row.agent === 'claude' ? 'claude' : null; } catch { s.turnAgentKind = null; }
  }
  return s.turnAgentKind;
}
const turnStateNow = s => terminalRestore.turnStateOf({ agent: turnAgent(s), state: s.activity ? s.activity.state() : 'idle', awaiting: Boolean(s.activity && s.activity.awaitingAnswer()) });
// The tracker of a shell changed (called from its onChange). A turn that starts or waits is remembered at once; the end of one is dropped only after
// FORGET_DELAY_MS and when the service still runs then and the agent is still not in a turn: the shells can die a moment before the server's own handler
// (pm2 kills the whole process tree) and the agent's state may flip to "done" on the way, which must not forget the turn that was cut off.
function noteTurn(s) {
  if (!s.remember || !s.activity) return;
  const key = sessionKey(s.taskId, s.terminalId);
  // A turn, not output that only looks busy: a restored Claude draws its screen again after `--resume` (and again when a page connects and resizes it),
  // which is neither a new turn nor a use of the session. Its activity hooks report the real turns.
  if (s.activity.state() === 'running' && (!(s.restored || s.switched) || s.activity.hooked())) { s.newTurn = true; clearRestartMark(key, { turn: true }); if (s.continueSkipped) setContinueSkipped(s, false); }
  if (s.turnLocked || turnHold.has(key)) return;
  const next = turnStateNow(s);
  if (next) { setTurn(key, next); return; }
  if (!turnMap().has(key)) return;
  const timer = forgetTimer.setTimer(() => {
    if (stopping || s.turnLocked) return;
    if (sessions.get(key) !== s || turnStateNow(s)) return;
    dropTurn(key);
  }, forgetTimer.delayMs);
  if (timer && timer.unref) timer.unref();
}
// At the stop of the service: what is still known about each live shell is written once more. Only adds (a shell that died a moment before the server's
// handler must not clear a turn), and adds the agents whose turn is over but whose sub-agents still work (they are cut off too).
function refreshTurnsAtStop() {
  const now = Date.now();
  let subagents = {};
  try { subagents = subagentSnapshot(null); } catch { /* the sub-agent logs could not be read */ }
  for (const [key, s] of sessions) {
    if (!s.remember || s.exiting || s.turnLocked || !s.activity) continue;
    const own = turnStateNow(s);
    // Sub-agents and background work end with the service and do not come back by themselves, whether the main turn was still running or over.
    const behind = turnAgent(s) === 'claude' && Boolean(subagents[s.taskId] && subagents[s.taskId][s.terminalId] > 0);
    if (own || behind) setTurn(key, own || 'running', now, { subagents: behind });
  }
  for (const item of chatHost ? chatHost.sessions() : []) {
    if (item.turn || item.background) setTurn(sessionKey(item.taskId, item.terminalId), item.waiting ? 'waiting' : 'running', now, { subagents: Boolean(item.background) });
  }
  refreshTurnTimes();
  saveTurns();
}
// A shell that ends by itself is forgotten only if the service is still running FORGET_DELAY_MS later. A stop signal (pm2 kills the whole process tree:
// the shells get it microseconds before the server) can end the shells before the server's handler has called markStopping(); the timer then never
// fires (the process exits first) or finds `stopping` set, and the terminal stays remembered. A terminal that has a live shell again by then (a
// restart in place, a page reopening it) is not forgotten. `forgetTimer` is replaceable for tests.
const FORGET_DELAY_MS = 1500;
// The timer functions come from node:timers so a test that loads this file in a vm sandbox without timer globals still works.
const nodeTimers = require('node:timers');
let forgetTimer = { setTimer: nodeTimers.setTimeout, delayMs: FORGET_DELAY_MS };
function setForgetTimer(options) { forgetTimer = { setTimer: options.setTimer || nodeTimers.setTimeout, delayMs: options.delayMs ?? FORGET_DELAY_MS }; }
function forgetLiveLater(key, ended) {
  const timer = forgetTimer.setTimer(() => {
    if (stopping) return;
    const current = sessions.get(key);
    if (current && current !== ended) return;
    forgetLive(key);
  }, forgetTimer.delayMs);
  if (timer && timer.unref) timer.unref();
}
// The service is stopping (called first thing by the signal handlers of server.js): the shells that end from now on stay remembered.
function markStopping() { stopping = true; }
function forgetLive(key) {
  if (stopping) return;
  dropTurn(key);
  if (!liveMap().delete(key)) return;
  saveLive();
}

// `options.restored`: the shell is started by the restore after a service restart, with no page ("Sessions after a service restart" in
// docs/design/terminals.md); `options.lastUsed`: the time it was last used before the restart (kept until a page or a program uses it again);
// `options.remember: false`: a script run's shell, which is never remembered (a restart ends the run as stopped).
// `options.env`: more variables for this shell only (a script run: its schedule grant, scheduleEnv).
function getOrCreateSession(ownerTaskId, workDir, dirWarning, id = 'default', options = {}) {
  const taskId = sessionKey(ownerTaskId, id);
  // There is no asynchronous gap between this check and registering the new PTY.
  if (sessions.has(taskId)) return sessions.get(taskId);
  if (chatSwitching(ownerTaskId, id) && switchStarting !== taskId) return { startupError: Object.assign(new Error('This session is being switched.'), { code: 'CHAT_SWITCHING' }) };
  if (isChatRow(ownerTaskId, id)) return { startupError: Object.assign(new Error(CHAT_NOT_TERMINAL_TEXT), { code: 'CHAT_NOT_TERMINAL' }) };
  if (chatHost && id !== 'default') {
    const bound = prepared('SELECT agent, agent_session_id FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(Number(ownerTaskId), id);
    if (bound && bound.agent === 'claude' && chatHolds(bound.agent_session_id)) return { startupError: Object.assign(new Error(CHAT_BUSY_TEXT), { code: 'CHAT_SESSION_BUSY' }) };
  }

  // The history is not persisted: after a service restart (or a close / restart) a terminal starts empty with a new shell.
  // No old text is replayed, so the stale mouse/focus mode reset of a restored history is not needed here.
  const savedBuffer = dirWarning || '';
  const startCommand = storedStartCommand(ownerTaskId, id);

  let pty;
  let shell;
  let launch = null;
  const peer = peerFsOn(); // one reading for the shell's environment and its startup command
  const name = sessionName(ownerTaskId, id); // the same for the environment and the command (reopenCommand reads it again, in the same tick)
  try {
    repairSpawnHelperPermissions(path.resolve(__dirname, '..'));
    const nodePty = require('node-pty');
    const row = id === 'default' ? null : prepared('SELECT agent, backend FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(Number(ownerTaskId), id);
    const backend = row && agentBackends.AGENTS_WITH_BACKENDS.includes(row.agent) && agentBackends.isBackend(row.backend) ? row.backend : null;
    launch = terminalLaunch(ownerTaskId, id, workDir, { peer, name, backend, agent: row ? row.agent : null, extraEnv: options.env || null });
    shell = launch.shell;
    if (chatHost && row && row.agent === 'claude') {
      const bound = prepared('SELECT agent_session_id FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(Number(ownerTaskId), id);
      if (bound && bound.agent_session_id) chatHost.releaseSession(bound.agent_session_id); // an idle chat process of this conversation ends first
    }
    pty = nodePty.spawn(shell, [], {
      name: 'xterm-256color',
      cols: 220,
      rows: 50,
      cwd: launch.cwd,
      ...(launch.runAs ? { uid: launch.runAs.uid, gid: launch.runAs.gid } : {}),
      env: launch.env,
    });
  } catch (e) {
    endAttentionToken(ownerTaskId, id);
    console.error('[terminal] node-pty spawn error:', e.message, '\ncwd:', workDir, '\nenv.HOME:', process.env.HOME);
    return { startupError: e.detail ? Object.assign(new Error(e.detail), { code: e.message }) : e };
  }

  const pending = pendingStartup.get(taskId);
  // The first start of a new terminal types the command made at creation, with the Official model flag of a resumed session; a later
  // start (a restart, the restore) types what reopenCommand makes from the row.
  const startup = pending
    ? (pending.resumeId && pending.command === startupCommand(pending.agent, pending.resumeId) && backgroundAttach(pending.agent, pending.resumeId)) || withSessionHook(pending.agent, withSessionName(pending.agent, `${pending.command}${pending.resumeId ? resumeModelFlag(pending.agent, pending.resumeId, workDir, terminalBackend(ownerTaskId, id)) : ''}`, name), peer)
    : reopenCommand(ownerTaskId, id, workDir, peer);
  pendingStartup.delete(taskId);
  if (startup) pty.write(`${startup}\r`);

  const s = {
    taskId: ownerTaskId,
    terminalId: id,
    pty,
    chunks: [savedBuffer],
    size: savedBuffer.length,
    get buffer() { return bufferText(this); },
    ws: null,
    snapshot: new TerminalSnapshot(),
    ready: false,
    startDir: workDir, // the directory this shell was started in (the hook check also accepts it)
    shellName: baseName(shell),
    restored: Boolean(options.restored),
    // Until a page or a person touches a restored shell, its output (an agent drawing its screen after `--resume`) is no work for the activity
    // tracker and no use of the terminal: nothing is announced for the restore itself, and a restart does not renew the 7 days.
    settleUntil: options.restored ? Date.now() + terminalRestore.SETTLE_MS : 0,
    touched: !options.restored,
    lastUsed: options.restored && options.lastUsed ? options.lastUsed : Date.now(),
    remember: options.remember !== false,
    startedAt: Date.now(),  // when this shell started and when it last drew something: the continue of a restart waits until the resumed agent is quiet
    lastOutputAt: 0,
    inputs: 0,              // how many times something was typed to it (a person, a page, a program): a continue never types over that
    box: createBoxWatch(),  // how long Claude's input box has been the same
  };
  sessions.set(taskId, s);
  s.claude = terminalAgent(s) === 'claude';
  if (s.remember) rememberLive(taskId, s.lastUsed);
  activityStream.notify(); // the terminal has a process now (`live` of the feed)
  s.snapshot.write(savedBuffer);

  // Backpressure: bytes the browser socket has not sent yet plus bytes the parser has not consumed.
  const backlog = () => (s.ws && s.ws.readyState === 1 ? s.ws.bufferedAmount || 0 : 0) + s.snapshot.pendingBytes;
  const stopFlowWatch = () => { clearInterval(s.flowTimer); s.flowTimer = null; };
  s.stopFlowWatch = stopFlowWatch;
  const updateFlow = () => {
    if (s.flowTimer || sessions.get(taskId) !== s || backlog() <= FLOW_HIGH || typeof pty.pause !== 'function') return;
    try { pty.pause(); } catch { return; }
    // A closed socket reports no backlog, so a socket that dies while paused also ends the pause.
    s.flowTimer = setInterval(() => {
      const gone = sessions.get(taskId) !== s;
      if (!gone && backlog() > FLOW_LOW) return;
      stopFlowWatch();
      if (!gone) { try { pty.resume(); } catch {} }
    }, FLOW_POLL_MS);
  };
  const deliver = batch => {
    if (s.ready && s.ws && s.authorized && s.authorized()) s.ws.send(batch);
    updateFlow();
  };
  const emit = data => {
    if (sessions.get(taskId) !== s) return;
    appendBuffer(taskId, data);
    s.snapshot.write(data, deliver);
    if (s.claude) watchInputBox(s);
    updateFlow();
  };
  pty.onData(data => {
    s.lastOutputAt = Date.now();
    if (s.touched) s.lastUsed = Date.now();
    if (s.touched || Date.now() >= s.settleUntil) s.activity?.noteOutput();
    emit(data);
    if (s.initialOutput) s.initialOutput();
  });
  if (!startup && startCommand) typeWhenReady(taskId, s, startCommand.split('\n'));
  // Also goes through the history buffer so replays do not re-enable mouse reporting.
  s.stopShellWatch = watchShellReturn(pty, shell, () => emit(RESET_INPUT_MODES));
  const turnEnd = createTurnEndWatch({ agentOf: () => terminalAgent(s), onTurnEnd: agent => agentTurnEnded(agent, { task_id: Number(ownerTaskId), terminal_id: id }) });
  s.activity = createActivityTracker(pty, shell, () => {
    activityStream.notify();
    agentRenames.poke(taskId); // a rename that waits for a permission question to be answered
    if (s.activity) turnEnd(s.activity.state()); // the plan usage bars read the agent's plan after its turn (services/agent-usage.js)
    noteTurn(s); // a restart continues a turn that was cut off (live_turns_v1)
    // A Claude of T-Agent reports its turns by its hooks: before the first report, only its own words for a turn under way make drawing count as work.
  }, { drawingOnly: names => s.claude && names.includes('claude') && !showsTurn(s) });
  // Every input to this terminal is also heard by onTerminalInput (the usage time's session clocks: a wait for the person ends with it).
  const noteInput = s.activity.noteInput;
  s.activity.noteInput = () => { noteInput(); s.touched = true; s.lastUsed = Date.now(); terminalInputHeard(ownerTaskId, id); };

  pty.onExit(() => {
    // The parser queue also owns live delivery. Drain its last bytes before
    // closing a naturally exited shell; explicit control remains immediate.
    s.exiting = true;
    s.exited = true;
    dying.delete(s);
    for (const timer of s.hangUpTimers || []) clearTimeout(timer);
    s.cancelStartCommand?.();
    stopFlowWatch();
    s.stopShellWatch();
    s.activity.stop();
    s.snapshot.enqueue(() => {
      if (sessions.get(taskId) !== s) return;
      sessions.delete(taskId);
      clearRestartMark(taskId, { quiet: true });
      if (s.remember) forgetLiveLater(taskId, s); // the shell ended by itself (exit, a crash of the shell): forgotten after a short delay, unless the service stops
      endAttentionToken(ownerTaskId, id);
      terminalEnded(ownerTaskId, id);
      activityStream.notify(); // a terminal that ends is idle from now on
      s.snapshot.dispose();
      const activeWs = s.ws;
      s.ws = null;
      if (activeWs && activeWs.readyState === 1) activeWs.close(1000, 'terminal exited');
    });
  });

  return s;
}

// Takes a terminal's live session out of the map: from this moment the terminal has no shell for every caller (the activity, the page, and
// a new connection starts a new shell). Answers the session, or null when the terminal has none. Its shell still runs: endShells() ends it.
function detachSession(taskId, id, reason) {
  const key = sessionKey(taskId, id);
  const session = sessions.get(key);
  if (!session) return null;
  sessions.delete(key);
  agentRenames.cancel(key);
  clearRestartMark(key);
  endAttentionToken(taskId, id);
  terminalEnded(taskId, id);
  activityStream.notify();
  session.snapshot.dispose();
  session.cancelStartCommand?.();
  session.stopShellWatch?.();
  session.stopFlowWatch?.();
  session.activity?.stop();
  const activeWs = session.ws;
  session.ws = null;
  if (activeWs && activeWs.readyState === 1) activeWs.close(1000, reason);
  return session;
}

// SIGHUP to a shell, and the check that it ended ("Shells that miss the hang-up" in docs/design/terminals.md): a shell that is still starting can
// lose the SIGHUP and then waits at its prompt for good, holding its terminal (bash about 150 ms old on Linux, 2026-12-05: a terminal closed right
// after it was opened; in the tests it kept the test process alive). So a shell that has not ended after HANG_UP_AGAIN_MS gets SIGHUP again, and
// SIGKILL after HANG_UP_KILL_MS. The pid is only signalled while node-pty has not reported the shell's end, so it is never another process's.
function hangUp(session) {
  try { session.pty.kill(); } catch {}
  if (session.exited || !session.pty || !Number.isInteger(session.pty.pid)) return;
  dying.add(session);
  const later = (ms, signal) => {
    const timer = setTimeout(() => {
      if (session.exited) return;
      try { session.pty.kill(signal); } catch {}
      if (signal === 'SIGKILL') dying.delete(session);
    }, ms);
    if (timer.unref) timer.unref();
    return timer;
  };
  session.hangUpTimers = [later(HANG_UP_AGAIN_MS, 'SIGHUP'), later(HANG_UP_KILL_MS, 'SIGKILL')];
}

// Ends the shells of detached sessions. pty.kill() only sends SIGHUP to the shell, and an agent in the foreground may ignore it and keep its
// session lock, so the foreground jobs are ended first (services/terminal-reaper.js). The reaper must see the process table while the shells
// still run; it reads one table for all of them without blocking the server, and the shells are killed as soon as their foreground groups
// got SIGTERM (at once for shells that have no process id). Until then the sessions wait in `ending`, so a server that exits meanwhile still
// ends them (shutdownTerminals). A reaper that settles without having said so does not leave a shell behind either.
function endShells(list) {
  const live = list.filter(Boolean);
  if (!live.length) return;
  for (const session of live) ending.add(session);
  const kill = () => {
    for (const session of live) {
      if (!ending.delete(session)) continue; // killed already
      hangUp(session);
    }
  };
  try {
    const pending = reap(live.map(session => session.pty && session.pty.pid), { signalled: kill });
    if (pending && typeof pending.then === 'function') pending.then(kill, kill);
    else kill();
  } catch { kill(); }
}

// A terminal row that is really deleted (after the "delete later" time, or a direct delete by tcli or another engine) is told to the listeners (server.js: the
// scheduled prompts bound to it get the event "The bound session was deleted", "Deleting a session" in docs/design/attention-prompt-schedules.md).
const deletedListeners = new Set();
function onTerminalDeleted(listener) {
  if (typeof listener !== 'function') return () => {};
  deletedListeners.add(listener);
  return () => deletedListeners.delete(listener);
}
// `gone` ({ title, agent, agent_session }, read before the row went): what `tcli session` needs to continue the conversation of a deleted terminal
// ("tcli session" in docs/design/tcli.md); listeners that do not need it ignore it.
function tellTerminalDeleted(taskId, terminalId, gone = null) {
  for (const listener of deletedListeners) { try { listener({ task_id: Number(taskId), terminal_id: String(terminalId), ...(gone || {}) }); } catch (error) { console.warn(`[terminal] a listener of deleted sessions failed: ${error.message}`); } }
}
// The title, agent and conversation of a terminal that is about to be deleted (null for the default terminal or a row that is gone).
function describeDeleted(taskId, terminalId) {
  if (terminalId === 'default') return null;
  try {
    const row = prepared('SELECT title, agent FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(Number(taskId), terminalId);
    if (!row) return null;
    // Nothing keeps the conversation of a deleted chat: a later message to it must not open a terminal.
    if (isChatRow(taskId, terminalId)) return { title: row.title || '', agent: null, agent_session: null };
    const current = deliverySessions.agentSession(taskId, terminalId);
    return { title: row.title || '', agent: KNOWN_AGENTS.has(row.agent) ? row.agent : null, agent_session: current || null };
  } catch { return null; }
}

/**
 * Terminate the task's server-side PTY. restart-workdir: the next connection creates a brand-new shell in the
 * terminal's own directory (terminalWorkDir: the task work_dir when the terminal was created); close also ends the shell (the history lives in memory only, so every action leaves the next terminal empty); delete also removes the terminal record (the default terminal is marked removed instead).
 */
function controlSession(taskId, action, requestedTerminalId) {
  const id = Number.parseInt(taskId, 10);
  if (!id || !['close', 'restart-workdir', 'delete', 'delete-later', 'undo-delete'].includes(action)) {
    const error = new Error('INVALID_TERMINAL_ACTION');
    error.statusCode = 400;
    throw error;
  }

  const selectedId = assertTerminal(id, requestedTerminalId);
  // "Delete with Undo" (services/terminal-delete-later.js): the session is hidden now and deleted when the time is over, unless `undo-delete` comes first.
  if (action === 'delete-later') return { success: true, action, ...deleteLater().schedule(id, selectedId) };
  if (action === 'undo-delete') return { success: true, action, ...deleteLater().undo(id, selectedId) };
  if (action === 'delete') deleteLater().forget(id, selectedId); // a plain delete (another device, tcli) while the mark is set: it happens now
  // A notebook row has no terminal shell: close stops its kernel, restart-workdir starts a fresh one, delete stops it and forgets the notebook (its
  // file stays).
  if (isNotebookRow(id, selectedId)) {
    const service = kernels();
    if (action === 'restart-workdir') service.restartKernel(id, selectedId);
    else if (action === 'close') service.stopKernel(id, selectedId);
    else {
      service.forget(id, selectedId);
      db.prepare('DELETE FROM task_terminals WHERE task_id = ? AND terminal_id = ?').run(id, selectedId);
      dropFromOrder(id, selectedId);
    }
    return { success: true, action, had_session: false };
  }
  // A Claude chat row has no shell: close and restart-workdir end its process (the next message continues the conversation), delete also removes it.
  if (isChatRow(id, selectedId)) {
    const gone = action === 'delete' ? describeDeleted(id, selectedId) : null;
    let had = false;
    if (chatHost) had = action === 'delete' ? Boolean(chatHost.get(id, selectedId)?.live) : chatHost.stop(id, selectedId);
    if (action === 'delete') {
      if (chatHost) chatHost.forget(id, selectedId);
      db.prepare('DELETE FROM task_terminals WHERE task_id = ? AND terminal_id = ?').run(id, selectedId);
      forgetChatState(id, selectedId);
      dropFromOrder(id, selectedId);
      tellTerminalDeleted(id, selectedId, gone);
    }
    endNamingRequest(id, selectedId);
    endAttentionToken(id, selectedId);
    if (action !== 'restart-workdir') terminalEnded(id, selectedId);
    notifyActivity();
    return { success: true, action, had_session: had };
  }
  // Read while the shell still runs: the live conversation id (a /clear or a fork changes it) goes with the delete to the listeners.
  const gone = action === 'delete' ? describeDeleted(id, selectedId) : null;
  const session = detachSession(id, selectedId, `terminal ${action}`);
  endShells([session]);
  // A restart in place keeps the terminal remembered (its next connection starts the new shell); close and delete forget it.
  if (action !== 'restart-workdir') forgetLive(sessionKey(id, selectedId));

  if (action === 'delete' && selectedId === 'default') {
    db.prepare('INSERT OR IGNORE INTO task_default_terminal_removed (task_id) VALUES (?)').run(id);
    db.prepare('DELETE FROM task_default_terminal_titles WHERE task_id = ?').run(id);
    db.prepare('DELETE FROM task_default_terminal_dirs WHERE task_id = ?').run(id);
    prepared('DELETE FROM task_default_terminal_commands WHERE task_id = ?').run(id);
  } else if (action === 'delete') {
    db.prepare('DELETE FROM task_terminals WHERE task_id = ? AND terminal_id = ?').run(id, selectedId);
  }
  if (action === 'delete') dropFromOrder(id, selectedId);
  if (action === 'delete' && selectedId !== 'default') tellTerminalDeleted(id, selectedId, gone);
  return { success: true, action, had_session: Boolean(session) };
}

// The directory a new shell of terminal `selectedId` of `task` starts in, and the warning shown in it when that is not the terminal's own: the
// terminal's own directory; when that one is gone (and it is not the task's current one), the task's directory; when that is missing too, $HOME.
// Each fallback is logged. Shared by the first connection of a page (handleWs) and the restore after a service restart.
function resolveStartDir(task, selectedId, key) {
  const taskId = task.id;
  const ownDir = terminalWorkDir(task, selectedId) || os.homedir();
  let actualDir = ownDir;
  let dirWarning = null;
  if (!sessions.has(key) && !fs.existsSync(ownDir)) {
    const taskDir = task.work_dir || os.homedir();
    if (taskDir !== ownDir && fs.existsSync(taskDir)) {
      actualDir = taskDir;
      console.warn(`[terminal] the directory of terminal ${selectedId} of task ${taskId} does not exist (${ownDir}); its shell starts in the task's working directory ${taskDir}`);
      dirWarning = `\r\n\x1b[33m[⚠ Session directory does not exist: ${ownDir}]\x1b[0m\r\n\x1b[33m[Started in the task's working directory ${taskDir}]\x1b[0m\r\n\r\n`;
    } else {
      actualDir = os.homedir();
      dirWarning = `\r\n\x1b[33m[⚠ Working directory does not exist: ${ownDir}]\x1b[0m\r\n\x1b[33m[Fell back to ${actualDir}; edit the task to update the working path]\x1b[0m\r\n\r\n`;
    }
  }
  // The default terminal has no row: it keeps the directory its shell first started in from now on.
  if (selectedId === 'default' && !sessions.has(key) && task.work_dir && actualDir === task.work_dir) {
    db.prepare('INSERT OR IGNORE INTO task_default_terminal_dirs (task_id, work_dir) VALUES (?, ?)').run(taskId, task.work_dir);
  }
  return { actualDir, dirWarning };
}

/**
 * Handle WebSocket upgrade for /terminal/ws?taskId=:id
 * Called from server.js with (ws, req, sessionData)
 */
function handleWs(ws, req, sessionUser, requestedTaskId = null, requestedTerminalId = null) {
  const taskId = parseInt(requestedTaskId || new URL(req.url, 'http://x').searchParams.get('taskId'));
  if (!taskId) { ws.close(1008, 'missing taskId'); return; }

  const task = db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?').get(taskId, sessionUser.login);
  if (!task) {
    console.error('[terminal] task not found, taskId:', taskId, 'user:', sessionUser.login);
    ws.send('\r\n\x1b[31m[Task does not exist or access denied]\x1b[0m\r\n');
    ws.close(1008, 'task not found');
    return;
  }
  // No shell for an archived task, also not for a page's early socket. 1008 is the close the page does not reconnect after (a 4xxx would retry for ever).
  if (task.archived_at) {
    ws.close(1008, 'TASK_ARCHIVED');
    return;
  }
  if (require('../services/task-move').isMoving(task.id)) {
    ws.close(1008, 'TASK_MOVING');
    return;
  }

  let selectedId;
  try {
    selectedId = assertTerminal(taskId, requestedTerminalId ?? new URL(req.url, 'http://x').searchParams.get('terminalId'));
  } catch (error) {
    ws.close(1008, error.message);
    return;
  }
  // A notebook row is not a terminal: no shell is started for it (its kernel runs through /notebooks). 1008, so the page does not reconnect.
  if (isNotebookRow(taskId, selectedId)) {
    ws.close(1008, 'NOTEBOOK_NOT_A_TERMINAL');
    return;
  }
  // Neither is a Claude chat row (its conversation runs through …/chat).
  if (isChatRow(taskId, selectedId)) {
    ws.close(1008, 'CHAT_NOT_TERMINAL');
    return;
  }
  const key = sessionKey(taskId, selectedId);
  const { actualDir, dirWarning } = resolveStartDir(task, selectedId, key);
  const s = getOrCreateSession(taskId, actualDir, dirWarning, selectedId);
  if (s.startupError) {
    const details = String(s.startupError.message || 'unknown error')
      .replace(/[\x00-\x1f\x7f]/g, ' ')
      .slice(0, 500);
    ws.send(`\r\n\x1b[31m[Terminal failed to start]\x1b[0m\r\n${details}\r\n`);
    ws.close();
    return;
  }

  // One client owns a terminal at a time. A different client is refused until it asks to take over;
  // the same client (page refresh, reconnect after a dropped network) simply replaces its old socket.
  const query = new URL(req.url, 'http://x').searchParams;
  const clientId = (query.get('clientId') || '').slice(0, 64);
  const takeover = query.get('takeover') === '1';
  if (s.ws && s.ws.readyState === 1) {
    const sameClient = Boolean(clientId) && s.wsClientId === clientId;
    if (!sameClient && !takeover) {
      ws.close(TERMINAL_IN_USE_CLOSE, 'terminal in use');
      return;
    }
    s.ws.close(sameClient ? 1000 : TERMINAL_TAKEN_CLOSE, sameClient ? 'replaced by new connection' : 'terminal taken over');
  }
  s.ws = ws;
  s.wsClientId = clientId;
  s.touched = true; // a page has the terminal now
  s.lastUsed = Date.now();
  s.linkControl = null; // set below once this socket can take control messages (offerLink)
  sharedClock.wake(); // someone is watching: the terminals are polled at full speed again

  s.ready = false;
  // proto=2: control messages are binary frames; every text frame is terminal input (see public/js/terminal-protocol.js).
  const binaryControl = query.get('proto') === '2';
  const sendControl = message => ws.send(binaryControl ? Buffer.from(JSON.stringify(message)) : JSON.stringify(message));
  // Links from programs (offerLink) go only to a page that speaks the binary protocol: an old page would print the JSON.
  if (binaryControl) s.linkControl = { ws, send: sendControl };
  // Drop connections that vanished without a close (a phone that went to sleep), so they do not keep the terminal owned.
  let alive = true;
  ws.on('pong', () => { alive = true; });
  const aliveTimer = setInterval(() => {
    if (!alive) { ws.terminate(); return; }
    alive = false;
    try { ws.ping(); } catch { /* closing */ }
  }, 30000);
  aliveTimer.unref?.();
  ws.on('close', () => clearInterval(aliveTimer));
  const archive = createHistoryArchive(s.buffer);
  let checkedAt = 0;
  const authorized = () => {
    if (ws.readyState !== 1 || sessions.get(key) !== s || s.ws !== ws) return false;
    // The database and session checks run at most once per AUTH_CACHE_MS, not per PTY chunk.
    const now = Date.now();
    if (checkedAt && now - checkedAt < AUTH_CACHE_MS) return true;
    if (req.sessionID && !require('../services/client-auth').getClientAuth().sessionActive(req.sessionID)) {
      ws.close(1008, 'Authentication required');
      return false;
    }
    if (!prepared('SELECT 1 FROM tasks WHERE id = ? AND user_id = ?').get(taskId, sessionUser.login)) {
      ws.close(1008, 'task not found');
      return false;
    }
    checkedAt = now;
    return true;
  };
  s.authorized = authorized;
  s.snapshot.snapshot(snapshot => {
    if (!authorized()) return;
    sendControl({ type: 'history', ...snapshot, archive: archive.metadata(), boot_id: bootId, ...(binaryControl ? { resize_sync: true } : {}), ...(s.restored ? { restored: true } : {}), ...(s.continueSkipped ? { continue_skipped: true } : {}) });
    s.ready = true;
  });

  // Returns true when the message was a control message and must not reach the shell.
  const handleControl = data => {
    if (!data || typeof data.type !== 'string') return false;
    if (data.type.startsWith('history')) {
      if (data.type === 'history-page') sendControl(archive.page(data));
      return true;
    }
    if (data.type === 'ping' && binaryControl) { sendControl({ type: 'pong' }); return true; }
    if (data.type === 'presence') { presence.report(key, ws, data.foreground); return true; }
    if (data.type === 'open-link-result') { settleLinkOffer(data.id, ws, data.shown === true); return true; }
    if (data.type === 'resize') {
      if (!Number.isInteger(data.cols) || !Number.isInteger(data.rows) || data.cols < 1 || data.rows < 1 || data.cols > 2000 || data.rows > 1000) return true; // 2000: the widest Wide terminal choice
      s.activity?.noteInput();
      s.pty.resize(data.cols, data.rows);
      const done = s.snapshot.resize(data.cols, data.rows);
      // "Resizing in step with the PTY" in docs/design/terminals.md: the snapshot's queue is in output order, so this frame follows exactly the output
      // that was written for the old size, and the page resizes its xterm here. Before the history is sent it says nothing (the history has the size).
      if (binaryControl) {
        done.then(() => {
          if (s.ws === ws && s.ready && ws.readyState === 1) sendControl({ type: 'resized', cols: data.cols, rows: data.rows });
        }).catch(() => {});
      }
      return true;
    }
    return false;
  };

  ws.on('message', (msg, isBinary) => {
    if (!authorized()) return;
    presence.touch(key, ws); // the page is alive (it pings every 15 s), so its presence report still holds
    const str = msg.toString();
    if (binaryControl) {
      // Only binary frames are control messages; text is always terminal input, whatever it looks like.
      if (isBinary) {
        try { handleControl(JSON.parse(str)); } catch { /* malformed control: ignore */ }
        return;
      }
    } else if (/^\s*\{/.test(str)) {
      // Old clients: control messages are text frames. Only try messages starting with '{' (digits are valid JSON too).
      try {
        if (handleControl(JSON.parse(str))) return;
      } catch {
        // Malformed history controls must never become shell input.
        if (/\"type\"\s*:\s*\"history/.test(str)) return;
      }
    }
    if (!s.exiting) {
      s.activity?.noteInput();
      noteTerminalInput(`local:${key}`);
      if (terminalRestore.isTyped(str) && !answersStartQuestion(s, key)) s.inputs += 1; // a page's own replies (focus, cursor reports) are not typing
      s.pty.write(str);
    }
  });

  ws.on('close', () => {
    presence.drop(key, ws);
    dropLinkOffers(ws);
    if (s.ws === ws) {
      s.ws = null;
      s.linkControl = null;
    }
  });

  ws.on('error', (err) => {
    console.error('[terminal] ws error:', err.message);
  });
}

// Links opened by programs ("Links opened by programs" in docs/design/terminals.md, docs/design/open-links.md): the link shims of the
// terminal call routes/open-link.js, which calls offerLink. The link goes, as the control message { type: 'open-link', id, url, agent },
// to the page attached to this terminal (one socket at a time; a page on another device attached through a service link has its socket
// end here too). The page answers { type: 'open-link-result', id, shown }: shown is true when this terminal is the one it shows and the
// person is using the page, and then the page opens the link or shows its bar. No page, an old page, a page that says no or no answer
// within LINK_OFFER_MS: { delivered: false }, and the shim opens the link on this machine as before. A chat session gets the same offer on its
// event stream and answers it with a request of the chat's routes.
const LINK_OFFER_MS = 2000;
const linkOffers = new Map(); // id -> { ws, done(shown), timer }
let linkOfferIds = 0;
function settleLinkOffer(id, ws, shown) {
  const offer = linkOffers.get(id);
  if (!offer || offer.ws !== ws) return;
  offer.done(shown);
}
function dropLinkOffers(ws) {
  for (const offer of [...linkOffers.values()]) if (offer.ws === ws) offer.done(false, 'no-viewer');
}
// A copy by a program that has no terminal (routes/clipboard-copy.js): only a chat session has such programs whose pages can offer it.
function offerCopy(taskId, requestedTerminalId, text) {
  let id;
  try { id = terminalId(requestedTerminalId); } catch { return { delivered: false }; }
  return chatHost && isChatRow(taskId, id) ? chatHost.offerCopy(Number(taskId), id, text) : { delivered: false };
}
function offerLink(taskId, requestedTerminalId, url, { timeoutMs = LINK_OFFER_MS } = {}) {
  let id;
  try { id = terminalId(requestedTerminalId); } catch { return Promise.resolve({ delivered: false, reason: 'no-viewer' }); }
  // A chat session has no terminal socket: its pages read the chat's event stream (services/claude-chat.js offerLink).
  if (chatHost && isChatRow(taskId, id)) return chatHost.offerLink(Number(taskId), id, url, { timeoutMs });
  const s = sessions.get(sessionKey(taskId, id));
  const control = s && s.linkControl;
  if (!control || s.ws !== control.ws || control.ws.readyState !== 1 || !s.ready || !s.authorized || !s.authorized()) {
    return Promise.resolve({ delivered: false, reason: 'no-viewer' });
  }
  const row = id === 'default' ? null : prepared('SELECT agent FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(Number(taskId), id);
  const offerId = `l${++linkOfferIds}`;
  return new Promise(resolve => {
    const offer = {
      ws: control.ws,
      timer: setTimeout(() => offer.done(false, 'no-answer'), timeoutMs),
      done(shown, reason = shown ? undefined : 'not-shown') {
        if (linkOffers.get(offerId) !== offer) return;
        linkOffers.delete(offerId);
        clearTimeout(offer.timer);
        resolve(shown ? { delivered: true } : { delivered: false, reason });
      },
    };
    offer.timer.unref?.();
    linkOffers.set(offerId, offer);
    try { control.send({ type: 'open-link', id: offerId, url, agent: (row && row.agent) || null }); } catch { offer.done(false, 'no-viewer'); }
  });
}

// Whether listTerminals would list this terminal: the default terminal unless it was removed, a row that is not a legacy phone shell (h5-...).
function isListedTerminal(taskId, id) {
  if (deleteLater().has(taskId, id)) return false;
  if (id === 'default') return !defaultRemoved(taskId);
  return !id.startsWith('h5-') && Boolean(prepared('SELECT 1 FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(taskId, id));
}

/** Activity of every live terminal of the given tasks: { [taskId]: { [terminalId]: state } } (idle terminals are left out).
 *  Read from the live shells: only a shell can be busy, so no terminal list and no agent session file is read (this runs for every open
 *  activity stream on every change). A shell that is not idle counts when its terminal is still listed (one row lookup). */
function activitySnapshot(taskIds) {
  const wanted = new Set();
  for (const taskId of taskIds) wanted.add(Number(taskId));
  const result = {};
  for (const s of sessions.values()) {
    if (!wanted.has(s.taskId)) continue;
    const state = s.activity ? s.activity.state() : 'idle';
    if (state === 'idle' || !isListedTerminal(s.taskId, s.terminalId)) continue;
    (result[s.taskId] ||= {})[s.terminalId] = state;
  }
  for (const item of chatSessions(wanted)) {
    const state = item.activity.state();
    if (state !== 'idle') (result[item.taskId] ||= {})[item.terminalId] = state;
  }
  // A notebook that runs a cell is a running terminal (its kernel is no session here).
  if (notebookKernels) {
    for (const [taskId, terminals] of Object.entries(notebookKernels.activity(wanted))) Object.assign(result[taskId] ||= {}, terminals);
  }
  return result;
}

/** The kind of every open question of the given tasks' listed terminals ("Two waiting kinds" in docs/design/terminals.md):
 *  { [taskId]: { [terminalId]: 'select' | 'accept' } }. Such a terminal is 'done' in activitySnapshot (what an older page reads as "needs you"). */
function waitingKindSnapshot(taskIds) {
  const wanted = new Set();
  for (const taskId of taskIds) wanted.add(Number(taskId));
  const result = {};
  for (const s of sessions.values()) {
    if (!wanted.has(s.taskId) || !s.activity) continue;
    const kind = s.activity.waitingKind();
    if (!kind || !isListedTerminal(s.taskId, s.terminalId)) continue;
    (result[s.taskId] ||= {})[s.terminalId] = kind;
  }
  for (const item of chatSessions(wanted)) {
    const kind = item.activity.waitingKind();
    if (kind) (result[item.taskId] ||= {})[item.terminalId] = kind;
  }
  return result;
}

/** The open requests to name a session after `/clear` of the given tasks' listed terminals ("Asking for a name after /clear" in docs/design/terminals.md):
 *  { [taskId]: { [terminalId]: { session_id, at } } }. Runtime state, never stored: of the live shell for a terminal, of `chatNaming` for a chat session (with or
 *  without a process). It ends when the person names the session or skips, when a newer /clear replaces it, with the shell, and when a chat row is closed,
 *  restarted or deleted. */
function namingSnapshot(taskIds) {
  const wanted = new Set();
  for (const taskId of taskIds) wanted.add(Number(taskId));
  const result = {};
  for (const s of sessions.values()) {
    if (!wanted.has(s.taskId) || !s.namingRequest || !isListedTerminal(s.taskId, s.terminalId)) continue;
    (result[s.taskId] ||= {})[s.terminalId] = { session_id: s.namingRequest.session_id, at: s.namingRequest.at };
  }
  for (const request of chatNaming.values()) {
    if (!wanted.has(request.taskId) || !isListedTerminal(request.taskId, request.terminalId)) continue;
    (result[request.taskId] ||= {})[request.terminalId] = { session_id: request.session_id, at: request.at };
  }
  return result;
}

/** Ends the naming request of a terminal or chat session (a name was saved, or the person skipped). Returns whether there was one. */
function endNamingRequest(taskId, id) {
  const key = sessionKey(Number(taskId), id);
  let had = chatNaming.delete(key);
  const live = sessions.get(sessionKey(taskId, id));
  if (live?.namingRequest) {
    live.namingRequest = null;
    had = true;
  }
  if (had) activityStream.notify();
  return had;
}

/** Background work of the live Claude terminals of the given tasks: { [taskId]: { [terminalId]: { subagents, shells, monitors, tasks, total } } } (terminals with none
 *  are left out). A session counts as running while it has any background work: sub-agents, background commands, background tasks and monitors
 *  ("Running background work" in docs/design/attention-cli-and-listener.md, `runningBackground` in lib/agent-sessions.js).
 *  Only a terminal whose shell is alive and that is bound to a Claude session (agent_session_id) can have any. The count reads the session the live shell
 *  really runs (after /clear, the cleared one), not only the binding. Commands, tasks and monitors die with the Claude process, so they do not count once the
 *  terminal is back at the shell prompt. */
function backgroundSnapshot(taskIds, home, { chats = true } = {}) {
  const result = {};
  const wanted = taskIds ? new Set(taskIds.map(String)) : null; // null: every task (the push stream's shared refresh)
  // The logs live under the directory the terminal's Claude runs in (its own directory, not the task's current one).
  const rows = prepared("SELECT t.task_id, t.terminal_id, t.agent_session_id, COALESCE(t.work_dir, k.work_dir) AS work_dir FROM task_terminals t JOIN tasks k ON k.id = t.task_id WHERE t.agent = 'claude' AND t.agent_session_id IS NOT NULL").all();
  for (const row of rows) {
    const live = sessions.get(sessionKey(row.task_id, row.terminal_id));
    if ((wanted && !wanted.has(String(row.task_id))) || !live) continue;
    let claudeAlive = true;
    try {
      const names = foregroundCommand(live.pty);
      if (names.length && isShellForeground(names, live.shellName)) claudeAlive = false;
    } catch { /* no process information: Claude is taken to run */ }
    const counts = runningBackground(live.startDir || row.work_dir, liveAgentSessionId(live, row.agent_session_id), home, Date.now(), { claudeAlive });
    if (counts.total) (result[row.task_id] ||= {})[row.terminal_id] = counts;
  }
  // A Claude chat says itself what still runs in the background.
  for (const item of chats && chatHost ? chatHost.sessions() : []) {
    if (!item.background || (wanted && !wanted.has(String(item.taskId)))) continue;
    (result[item.taskId] ||= {})[item.terminalId] = { subagents: item.subagents, shells: item.shells, monitors: 0, tasks: item.background - item.subagents - item.shells, total: item.background };
  }
  return result;
}

/** The count of each terminal that has background work, whatever its kind: { [taskId]: { [terminalId]: count } }. The name stays `subagents` for the pages and the
 *  Android app that read `terminal-subagents` and the `subagents` of the activity stream: they only ask whether the number is above 0 ("running"). */
function subagentSnapshot(taskIds, home, options) {
  const result = {};
  const all = backgroundSnapshot(taskIds, home, options);
  for (const [taskId, terminals] of Object.entries(all)) {
    for (const [terminalId, counts] of Object.entries(terminals)) (result[taskId] ||= {})[terminalId] = counts.total;
  }
  return result;
}

// The counts of the chats alone, which the host holds in memory: the push stream reads them for every message.
function chatSubagentSnapshot(taskIds) {
  const wanted = new Set(taskIds.map(Number));
  const result = {};
  for (const item of chatHost ? chatHost.sessions() : []) if (item.background && wanted.has(item.taskId)) (result[item.taskId] ||= {})[item.terminalId] = item.background;
  return result;
}

// Whether reopenCommand() would really bring this terminal's agent back after a restart: the terminal is bound to a session and that session's file is
// where a new shell will look for it. A Claude session that never got a message has no file, and an id alone is not proof of what runs in the terminal.
function agentResumable(s, agent) {
  try {
    const row = db.prepare('SELECT agent_session_id FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(s.taskId, s.terminalId);
    if (!row || !row.agent_session_id) return false;
    const task = db.prepare('SELECT id, work_dir FROM tasks WHERE id = ?').get(s.taskId);
    const dir = task && (terminalWorkDir(task, s.terminalId) || os.homedir());
    // A session that runs in the background is brought back by `claude attach`, whatever its transcript's place.
    return Boolean(dir) && fs.existsSync(dir) && (agentSessionExists(agent, dir, sessionHome(agent), row.agent_session_id) || Boolean(backgroundAttach(agent, row.agent_session_id)));
  } catch { return false; }
}

// What every live terminal is doing, for lib/update-idle.js.
function updateIdleTerminals() {
  // Only sub-agents block an update (a watcher the person leaves running would hold it for ever); the Claude process comes back after the restart anyway.
  const background = backgroundSnapshot(null);
  const terminals = [];
  for (const s of sessions.values()) {
    if (s.exiting) continue;
    const foreground = foregroundCommand(s.pty);
    const row = s.terminalId === 'default' ? null : prepared('SELECT agent FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(s.taskId, s.terminalId);
    const agent = (row && row.agent) || null;
    terminals.push({
      state: s.activity ? s.activity.state() : 'idle',
      subagents: ((background[s.taskId] || {})[s.terminalId] || {}).subagents || 0,
      awaiting: Boolean(s.activity && s.activity.awaitingAnswer()),
      foreground,
      shell: s.shellName,
      agent,
      resumable: Boolean(agent) && foreground.includes(agent) && agentResumable(s, agent),
    });
  }
  if (notebookKernels) terminals.push(...notebookKernels.idleTerminals());
  // A chat process ends with the restart and the next message resumes it; a turn or a request that waits would be lost.
  for (const item of chatHost ? chatHost.sessions() : []) {
    if (!item.live) continue;
    terminals.push({ state: item.turn ? 'running' : item.activity.state(), subagents: item.subagents, awaiting: item.activity.awaitingAnswer(), foreground: ['claude'], shell: 'sh', agent: 'claude', resumable: true });
  }
  return terminals;
}

// Pushed activity (lib/terminal-activity-stream.js): GET /api/tasks/terminal-activity/stream and Engine /v1/terminal-activity/stream.
// The sub-agent counts of all live Claude terminals are read once per refresh, whatever the number of open streams.
const pushedActivity = createActivityStream({
  activity: activitySnapshot,
  waitingKinds: waitingKindSnapshot,
  subagents: () => subagentSnapshot(null, undefined, { chats: false }),
  liveSubagents: chatSubagentSnapshot,
  extra: activityExtra,
});
// Every change of the activity (a tracker's state, a terminal that ends, a notebook cell) is also told to the listeners of onActivityChanged (the
// session clocks of the usage time, services/usage-time-clock.js), also while no stream is open.
const activityListeners = new Set();
const activityStream = {
  ...pushedActivity,
  notify() {
    pushedActivity.notify();
    for (const listener of activityListeners) { try { listener(); } catch { /* a listener's own problem */ } }
  },
};
function onActivityChanged(listener) {
  if (typeof listener !== 'function') return () => {};
  activityListeners.add(listener);
  return () => activityListeners.delete(listener);
}
// Input to a terminal (keys, a paste, a prompt sent by T-Agent): told to the listeners of onTerminalInput with (task id, terminal id). Called on every
// key, so a listener must be cheap (the session clocks end a wait for the person with it).
const inputListeners = new Set();
function onTerminalInput(listener) {
  if (typeof listener !== 'function') return () => {};
  inputListeners.add(listener);
  return () => inputListeners.delete(listener);
}
function terminalInputHeard(taskId, terminalId) {
  for (const listener of inputListeners) { try { listener(Number(taskId), terminalId); } catch { /* a listener's own problem */ } }
}
// The terminals that run or wait for the person now, for the session clocks: [{ task_id, terminal_id, state: 'running' | 'waiting', agent }].
// Only listed terminals count (as in liveTerminalActivity); a notebook that runs a cell is a running 'notebook'.
function clockSnapshot() {
  const out = [];
  for (const s of sessions.values()) {
    if (!s.pty || s.startupError || s.exiting || !s.activity) continue;
    const state = s.activity.state();
    const waiting = state === 'done' && s.activity.awaitingAnswer();
    if (state !== 'running' && !waiting) continue;
    const row = listedTerminal(s.taskId, s.terminalId);
    if (!row) continue;
    out.push({ task_id: s.taskId, terminal_id: s.terminalId, state: waiting ? 'waiting' : 'running', agent: row.agent || null });
  }
  for (const item of notebookKernels ? notebookKernels.running() : []) {
    if (listedTerminal(item.task_id, item.terminal_id)) out.push({ task_id: Number(item.task_id), terminal_id: item.terminal_id, state: 'running', agent: 'notebook' });
  }
  for (const item of chatSessions()) {
    const state = item.activity.awaitingAnswer() ? 'waiting' : item.activity.state();
    if (state === 'running' || state === 'waiting') out.push({ task_id: item.taskId, terminal_id: item.terminalId, state, agent: 'claude' });
  }
  return out;
}
// What a session is doing with the browser now ({ after, intent }), for its browser question; only a chat says (services/claude-chat.js).
function browserCallOf(taskId, terminalId) { return chatHost?.browserCall?.(taskId, terminalId) || null; }
// What rides on the activity snapshot besides the terminals: the browser requests of the given tasks ("Approvals on the server: requests, rules,
// the page API" in docs/design/browser-permissions.md). The field is left out when there is none, so an older page reads the same snapshot as
// before. The service notifies this stream itself (notifyActivity), so a request that opens or closes reaches every stream at once.
function activityExtra(taskIds) {
  const extra = {};
  // The terminals whose process runs: { [taskId]: [terminalId] } (left out when there is none, and by an older engine). The page shows the dot of a
  // session that runs nothing green for these and grey for the others ("The state of a session" in docs/design/page-task-list.md).
  const live = liveSnapshot(taskIds);
  if (Object.keys(live).length) extra.live = live;
  try {
    const requests = require('../services/browser-approvals').getBrowserApprovals().list(taskIds);
    if (requests.length) extra.browser_requests = requests;
    // How the questions of the last minutes ended, for the line that replaces a card answered elsewhere or left to expire.
    const answers = require('../services/browser-approvals').getBrowserApprovals().recentAnswers(taskIds);
    if (answers.length) extra.browser_answers = answers;
  } catch { /* none */ }
  // The requests of agent sessions that wait for the person before a setting or a thing of T-Agent changes ("tcli settings" in
  // docs/design/agent-settings.md). A page of another engine shows them without buttons: only this engine's own page answers.
  try {
    const waiting = require('../services/agent-settings').getAgentSettings().pending(taskIds);
    if (waiting.length) extra.setting_requests = waiting;
  } catch { /* none */ }
  // The chats with decisions that wait for the person: { [taskId]: { [terminalId]: count } } (left out when there is none; an older page ignores it).
  const decisions = decisionStore().openCounts(taskIds);
  if (Object.keys(decisions).length) extra.chat_decisions = decisions;
  // The sessions a restart interrupted that still carry "Interrupted by a restart": { [task]: { [terminal]: outcome } } (left out when there is none).
  const marks = restartMarkers(taskIds);
  if (Object.keys(marks).length) extra.restart_marks = marks;
  // The requests to name a session after /clear: { [task]: { [terminal]: { session_id, at } } } (left out when there is none; an older page ignores the field).
  const naming = namingSnapshot(taskIds);
  if (Object.keys(naming).length) extra.naming_requests = naming;
  return extra;
}
// The notebook kernels tell the feeds when a cell starts or ends (services/notebook-kernels.js).
function notifyActivity() { activityStream.notify(); }
function serveActivityStream(req, res, taskIds, options) {
  activityStream.serve(req, res, taskIds, options);
  sharedClock.wake();
}

// Whether someone is looking at this server's terminals: a page has a terminal open (its WebSocket is attached), an activity stream is open,
// or the desktop window read the activity a moment ago (it reads it every 5 s). While nobody is, the clock that polls every terminal
// (lib/terminal-poll.js) runs every 2 s instead of every 500 ms; the first watcher brings the full speed back at once (sharedClock.wake()).
// Hook reports and PTY output still reach the trackers the moment they happen, so only what a poll decides comes later.
const WIDGET_WATCH_MS = 15000;
let widgetReadAt = 0;
function watched() {
  if (activityStream.size() > 0 || Date.now() - widgetReadAt < WIDGET_WATCH_MS) return true;
  for (const s of sessions.values()) if (s.ws && s.ws.readyState === 1) return true;
  return false;
}
sharedClock.watchedBy(watched);

function acknowledgeActivity(taskId, requestedTerminalId) {
  const id = assertTerminal(taskId, requestedTerminalId);
  const session = sessions.get(sessionKey(taskId, id));
  if (session && session.activity) session.activity.acknowledge();
  const chat = chatHost && chatHost.get(taskId, id);
  if (chat) chat.activity.acknowledge();
  clearRestartMark(sessionKey(taskId, id)); // the person opened the session: "Interrupted by a restart" has been seen
  activityStream.flush(); // at once, so that a result that follows right after is a change for the pages again
  return { success: true };
}

// The terminals of a task whose shell is running (a session in memory with a PTY). Such a shell, and an agent in it, has the task's folder open, so the
// folder cannot be renamed under it (services/task-rename.js).
function liveTerminalIds(taskId) {
  const prefix = `${Number(taskId)}:`;
  const ids = [];
  for (const [key, s] of sessions) if (key.startsWith(prefix) && s.pty && !s.startupError) ids.push(s.terminalId);
  if (notebookKernels) ids.push(...notebookKernels.liveIds(taskId)); // a notebook's shell has the folder open too
  if (chatHost) for (const item of chatHost.sessions()) if (item.live && item.taskId === Number(taskId)) ids.push(item.terminalId);
  return ids;
}

// The terminals of the given tasks whose process runs now (the ones of liveTerminalIds, and the chats that are open), ids sorted so an unchanged set reads the same.
function liveSnapshot(taskIds) {
  const wanted = new Set();
  for (const taskId of taskIds) wanted.add(Number(taskId));
  const result = {};
  const add = (taskId, id) => { (result[taskId] ||= []).push(id); };
  for (const s of sessions.values()) if (wanted.has(s.taskId) && s.pty && !s.startupError && !s.exiting) add(s.taskId, s.terminalId);
  if (notebookKernels) for (const taskId of wanted) for (const id of notebookKernels.liveIds(taskId)) add(taskId, id);
  // A chat also counts once it was opened and until it ends, as a terminal's shell runs whether a turn does or not.
  if (chatHost) for (const item of chatHost.sessions()) if ((item.live || item.open) && wanted.has(item.taskId)) add(item.taskId, item.terminalId);
  for (const taskId of Object.keys(result)) result[taskId] = [...new Set(result[taskId])].sort();
  return result;
}

// The T-Attention desktop window (routes/attention-widget.js; "T-Attention desktop window (macOS)" in docs/design/attention-desktop-window.md) reads and writes this machine's
// terminals through the three functions below.
const liveSession = (taskId, requestedTerminalId) => {
  if (!Number.isInteger(Number(taskId)) || Number(taskId) < 1 || typeof requestedTerminalId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(requestedTerminalId)) return null;
  const s = sessions.get(sessionKey(taskId, requestedTerminalId));
  return s && s.pty && !s.startupError && !s.exiting ? s : null;
};

// What the window shows about a terminal named by an item's context.tagent: { agent: 'claude' | null (the task_terminals row), live (its shell runs) }.
function terminalInfo(taskId, requestedTerminalId) {
  const live = Boolean(liveSession(taskId, requestedTerminalId)) || Boolean(notebookKernels && notebookKernels.isLive(taskId, requestedTerminalId));
  let agent = null;
  if (Number.isInteger(Number(taskId)) && Number(taskId) > 0 && typeof requestedTerminalId === 'string' && requestedTerminalId !== 'default') {
    try {
      const row = prepared('SELECT agent FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(Number(taskId), requestedTerminalId);
      agent = (row && (KNOWN_AGENTS.has(row.agent) || row.agent === 'notebook') && row.agent) || null;
    } catch { agent = null; }
  }
  // A Claude chat takes a message at any time: it starts its own process.
  return { agent, live: live || isChatRow(taskId, requestedTerminalId) };
}

// A reply typed in the window, sent to a live terminal as the person would paste it: a bracketed paste (ESC[200~ ... ESC[201~, line breaks as \r, other
// control characters removed so the text cannot end the paste itself), then Enter on its own after enterDelayMs (an agent takes keys that come quickly after
// each other as a paste burst, so an Enter in the same write would be part of the text). False when the terminal has no live shell.
const REPLY_ENTER_DELAY_MS = 150;
function sendToTerminal(taskId, requestedTerminalId, text, { enterDelayMs = REPLY_ENTER_DELAY_MS, source = 'widget' } = {}) {
  if (isChatRow(taskId, requestedTerminalId)) return sendToChat(taskId, requestedTerminalId, text, source);
  const s = liveSession(taskId, requestedTerminalId);
  if (!s) return false;
  const body = String(text).replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').replace(/\n/g, '\r');
  const key = sessionKey(taskId, requestedTerminalId);
  const type = data => {
    s.activity?.noteInput();
    noteTerminalInput(`local:${key}`);
    s.inputs += 1;
    s.pty.write(data);
  };
  type(`\x1b[200~${body}\x1b[201~`);
  const timer = setTimeout(() => { if (sessions.get(key) === s && !s.exiting) type('\r'); }, enterDelayMs);
  timer.unref?.();
  return true;
}

// A message of T-Agent itself to a Claude chat session (a scheduled prompt, another session, the desktop window). False when the session refused it.
function sendToChat(taskId, terminalId, text, source) {
  if (chatClosed(taskId, terminalId)) return false;
  try {
    chats().submit(Number(taskId), terminalId, { id: crypto.randomUUID(), text: String(text).replace(/\r\n?/g, '\n'), priority: 'next' }, source);
    return true;
  } catch (error) {
    console.warn(`[terminal] a message could not be given to the Claude chat ${terminalId} of task ${taskId}: ${error.message}`);
    return false;
  }
}

// T-Attention scheduled prompts ("Firing" in docs/design/attention-schedules.md): whether a session of this machine takes a prompt
// now. 'gone': no such task or terminal; 'stopped': it has no running shell; 'busy': it works, waits for an answer, or something other than its
// agent (an agent terminal) or its shell prompt (a shell terminal) has the foreground, so typed text would go elsewhere; 'idle': it takes it.
function promptState(taskId, requestedTerminalId) {
  const id = Number(taskId);
  if (!Number.isSafeInteger(id) || id < 1 || typeof requestedTerminalId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(requestedTerminalId)) return 'gone';
  if (!prepared('SELECT id FROM tasks WHERE id = ?').get(id)) return 'gone';
  let agent = null;
  if (requestedTerminalId !== 'default') {
    const row = prepared('SELECT agent FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(id, requestedTerminalId);
    if (!row) return 'gone';
    agent = row.agent || null;
  }
  if (isChatRow(id, requestedTerminalId)) {
    if (chatClosed(id, requestedTerminalId)) return 'gone';
    const chat = chatHost && chatHost.get(id, requestedTerminalId);
    return chat && ['starting', 'running', 'waiting'].includes(chat.state) ? 'busy' : 'idle';
  }
  const s = liveSession(id, requestedTerminalId);
  if (!s) return 'stopped';
  if (s.activity && (s.activity.state() === 'running' || s.activity.awaitingAnswer())) return 'busy';
  const names = foregroundCommand(s.pty);
  if (agent ? !names.includes(agent) : !isShellForeground(names, s.shellName)) return 'busy';
  // Claude takes typed text only at its input box: at a question of its start the text's Enter would answer it.
  if (agent === 'claude' && inputState(s).kind !== 'input') return 'busy';
  return 'idle';
}
// Whether Claude's screen says that a turn is under way.
const showsTurn = s => s.snapshot.screenLines().rows.some(row => /esc to interrupt/i.test(row));
// False only for a running Claude terminal whose screen is not at the input box: nothing of T-Agent types a text with Enter there.
function takesInput(taskId, requestedTerminalId) {
  const id = Number(taskId);
  if (isChatRow(id, requestedTerminalId)) return true;
  const row = requestedTerminalId === 'default' ? null : prepared('SELECT agent FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(id, requestedTerminalId);
  const s = row && row.agent === 'claude' ? liveSession(id, requestedTerminalId) : null;
  return !s || inputState(s).kind === 'input';
}
// What a Claude terminal shows instead of its input box while that is the only thing a text waits for ('trust', 'question', 'other', ...), else null.
function promptNotReady(taskId, requestedTerminalId) {
  if (takesInput(taskId, requestedTerminalId)) return null;
  const s = liveSession(Number(taskId), requestedTerminalId);
  if (s.activity && (s.activity.state() === 'running' || s.activity.awaitingAnswer())) return null;
  return foregroundCommand(s.pty).includes('claude') ? inputState(s).kind : null;
}
// Whether the session waits at a question of the agent (a permission prompt or a choice): a message would not be read until the person answers there.
function awaitingAnswer(taskId, requestedTerminalId) {
  const chat = chatHost && chatHost.get(Number(taskId), requestedTerminalId);
  const s = chat || liveSession(taskId, requestedTerminalId);
  return Boolean(s && s.activity && s.activity.awaitingAnswer());
}

// Types a scheduled prompt into an idle session: an agent gets it as a paste with Enter on its own (sendToTerminal, the window's reply path); a plain
// shell gets the text as typed keys and Enter (a shell without bracketed paste would show the paste markers). False when it has no running shell.
function sendPrompt(taskId, requestedTerminalId, text, source = 'schedule') {
  if (isChatRow(taskId, requestedTerminalId)) return sendToChat(taskId, requestedTerminalId, text, source);
  const agent = requestedTerminalId === 'default' ? null : (prepared('SELECT agent FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(Number(taskId), requestedTerminalId) || {}).agent;
  if (agent) return sendToTerminal(taskId, requestedTerminalId, text);
  const s = liveSession(taskId, requestedTerminalId);
  if (!s) return false;
  const key = sessionKey(taskId, requestedTerminalId);
  s.activity?.noteInput();
  noteTerminalInput(`local:${key}`);
  s.inputs += 1;
  s.pty.write(`${String(text).replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').replace(/\n/g, '\r')}\r`);
  return true;
}

// What the prompt delivery (services/prompt-delivery.js, "Delivering a prompt" in docs/design/attention-prompt-schedules.md) needs of the terminals of this machine.
// A deleted agent terminal is replaced by a NEW terminal of the same task, made the way the person's "new Claude session" is (createTerminal, then the shell:
// getOrCreateSession); with the saved conversation id the new terminal's command is `claude --resume <id>` (a conversation whose transcript is gone starts a new one).
function startAgentShell(taskId, terminalId) {
  const task = prepared('SELECT * FROM tasks WHERE id = ?').get(Number(taskId));
  if (!task) throw Object.assign(new Error('TASK_NOT_FOUND'), { statusCode: 404 });
  const { actualDir, dirWarning } = resolveStartDir(task, terminalId, sessionKey(taskId, terminalId));
  const s = getOrCreateSession(Number(taskId), actualDir, dirWarning, terminalId);
  if (s && s.startupError) throw Object.assign(new Error(`The session could not start: ${s.startupError.message}`), { statusCode: 500 });
  return true;
}
const deliverySessions = {
  taskState: scriptTaskState,
  // { state: 'gone' | 'stopped' | 'busy' | 'idle' (promptState), agent: 'claude' | null }.
  inspect(taskId, terminalId) {
    const state = promptState(taskId, terminalId);
    const row = terminalId === 'default' ? null : prepared('SELECT agent FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(Number(taskId), String(terminalId));
    const notReady = state === 'busy' ? promptNotReady(taskId, terminalId) : null;
    return { state, agent: row && KNOWN_AGENTS.has(row.agent) ? row.agent : null, ...(state === 'gone' && chatClosed(taskId, terminalId) ? { closed: true } : {}), ...(notReady ? { notReady } : {}) };
  },
  // Whether the transcript of the conversation is still there, in the task's folder, where a session of the task is started.
  conversationExists(taskId, conversationId) {
    if (!SESSION_ID.test(String(conversationId))) return false;
    const task = prepared('SELECT * FROM tasks WHERE id = ?').get(Number(taskId));
    return Boolean(task) && agentSessionExists('claude', terminalWorkDir(task, 'default') || os.homedir(), sessionHome('claude'), String(conversationId));
  },
  // A new Claude terminal of the task that continues the conversation (or starts a new one) and its shell.
  openSession(taskId, { title = null, resumeId = null, replaces = null } = {}) {
    const created = createTerminal(Number(taskId), { agent: 'claude', ...(title ? { title: String(title).slice(0, MAX_TERMINAL_TITLE) } : {}), ...(resumeId ? { session_id: resumeId } : {}) });
    startAgentShell(taskId, created.terminal_id);
    // The person's "Always allow" rules for the browser follow the conversation to its new session (this engine owns them).
    if (replaces) {
      try {
        const instance = require('../services/engine-identity').getEngineIdentity().engine_id;
        require('../services/browser-approvals').getBrowserApprovals().moveSession(`${instance}|${Number(taskId)}|${replaces}`, `${instance}|${Number(taskId)}|${created.terminal_id}`);
      } catch (error) { console.warn(`[terminal] the browser rules of a replaced session were not moved: ${error.message}`); }
    }
    return { terminal_id: created.terminal_id, title: created.title, resumed: Boolean(resumeId) };
  },
  startTerminal(taskId, terminalId) { return startAgentShell(taskId, terminalId); },
  send: (taskId, terminalId, text) => sendPrompt(taskId, terminalId, text, 'session'),
  // The conversation the terminal runs now (the live one after a /clear or a fork, else the bound one).
  agentSession(taskId, terminalId) {
    const row = terminalId === 'default' ? null : prepared('SELECT agent, agent_session_id FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(Number(taskId), String(terminalId));
    if (!row || !KNOWN_AGENTS.has(row.agent)) return null;
    const id = liveAgentSessionId(sessions.get(sessionKey(taskId, terminalId)), row.agent_session_id);
    return id && SESSION_ID.test(String(id)) ? { agent: row.agent, id: String(id) } : null;
  },
  onActivity: onActivityChanged,
};
// The conversation a terminal runs, for a prompt action to remember (null for a shell, a notebook or an unknown terminal).
const terminalAgentSession = (taskId, terminalId) => deliverySessions.agentSession(taskId, terminalId);
// When the running shell of a terminal last changed its activity state (ms), or null when it has no running shell (`tcli session list`).
function terminalSince(taskId, terminalId) {
  const s = liveSession(taskId, terminalId) || (chatHost && chatHost.get(taskId, terminalId));
  if (!s || !s.activity) return null;
  const since = Number(s.activity.since());
  return Number.isFinite(since) && since > 0 ? since : null;
}

// T-Attention scheduled scripts ("Run a script" in docs/design/attention-schedules.md): each run is a NEW terminal of the task, made and started the way
// a terminal the person opens is (createTerminal, getOrCreateSession: the task's folder, the user's shell, the same environment and tokens). The
// server writes two files to a private folder: the person's script, and a wrapper that prints an invisible marker with its own process id, runs the
// script with the terminal's shell and prints a second marker with the exit status (OSC 7771 with a random nonce; xterm ignores an unknown OSC). The
// wrapper is typed into the new shell as its first line, so the script runs as the foreground job of an ordinary shell and the terminal stays open at
// its prompt afterwards, with the output, until the person or the cleanup (the last 5 runs of an item are kept) closes it. The server reads the markers
// from the terminal's output. The time limit sends SIGTERM to the script's process group (the wrapper's pid: an interactive shell puts each job in a
// group of its own), SIGKILL 3 s later; a shell that ends first (closed, deleted) ends the run too. When the marker has not been read by then (a shell
// that is still starting), the script files are removed, so a wrapper that starts later has nothing to run, and the process id is read from the file the
// wrapper writes before its marker. onEnd({ outcome: 'exit' | 'timeout' | 'ended',
// exit, duration_ms, terminal_id, log }) is called once. `log` ({ log, truncated, bytes }, lib/attention-run-log.js) is the output between the start
// and the exit marker, cleaned of terminal control, with secrets masked and at most 256 KB kept ("Run records" in docs/design/attention-schedule-runs.md);
// it goes to the run record only, never to the server's own log.
const SCRIPT_MARK = /\x1b\]7771;([0-9a-f]{16});(start|exit);(\d{1,10})\x07/g;
const SCRIPT_KILL_GRACE_MS = 3000;
// The files live in the data folder (<data home>/attention-scripts, private to the service user), or, when the shells run as another user (a root
// service dropping to TERMINAL_USER, who cannot enter the data folder), in a folder of the temporary directory owned by that user.
function scriptFolder(runAs) {
  const dropping = Boolean(runAs && process.getuid && process.getuid() === 0);
  const dir = dropping ? path.join(os.tmpdir(), `t-agent-scripts-${runAs.uid}`) : path.join(require('../lib/data-home').paths().root, 'attention-scripts');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (runAs && process.getuid && process.getuid() === 0) { try { fs.chownSync(dir, runAs.uid, runAs.gid); } catch { /* the shell may not read it: the run fails */ } }
  return dir;
}
// `grantId`: the schedule grant of the script (services/schedule-grants.js): its token goes into the shell's environment (TA_SCHEDULE_TOKEN) and the tcli
// refusals of the run are collected (`refusals` of onEnd), so a run whose tcli call was refused ends as failed.
function runScript(taskId, { title, script, timeoutMs = 30 * 60 * 1000, onEnd = () => {}, grantId = null } = {}) {
  const id = Number(taskId);
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
  if (!task) throw Object.assign(new Error('TASK_NOT_FOUND'), { statusCode: 404 });
  const grants = grantId ? require('../services/schedule-grants').getScheduleGrants() : null;
  const env = grantId ? scheduleEnv(grantId) : null;
  const created = createTerminal(id, { title });
  const terminalId = created.terminal_id;
  const nonce = crypto.randomBytes(8).toString('hex');
  const runAs = resolveTerminalUser().user;
  const shell = ['/bin/zsh', '/bin/bash', '/bin/sh'].find(candidate => fs.existsSync(candidate)) || '/bin/sh';
  const dir = scriptFolder(runAs);
  const scriptFile = path.join(dir, `${nonce}-script`);
  const wrapperFile = path.join(dir, `${nonce}-run`);
  const pidFile = path.join(dir, `${nonce}-pid`);
  fs.writeFileSync(scriptFile, String(script).replace(/\r\n?/g, '\n'), { mode: 0o600 });
  fs.writeFileSync(wrapperFile, [
    `echo "$$" > ${shellQuote(pidFile)}`,
    `printf '\\033]7771;${nonce};start;%s\\007' "$$"`,
    `${shellQuote(shell)} ${shellQuote(scriptFile)}`,
    '__ta_status=$?',
    `rm -f ${shellQuote(scriptFile)} ${shellQuote(wrapperFile)} ${shellQuote(pidFile)}`,
    `printf '\\033]7771;${nonce};exit;%s\\007' "$__ta_status"`,
    '',
  ].join('\n'), { mode: 0o600 });
  if (runAs && process.getuid && process.getuid() === 0) {
    for (const file of [scriptFile, wrapperFile]) { try { fs.chownSync(file, runAs.uid, runAs.gid); } catch { /* see scriptFolder */ } }
  }
  const removeFiles = (files = [scriptFile, wrapperFile, pidFile]) => { for (const file of files) { try { fs.rmSync(file, { force: true }); } catch { /* gone */ } } };
  // The leading space keeps the line out of the shell's history (zsh HIST_IGNORE_SPACE, bash ignorespace).
  pendingStartup.set(sessionKey(id, terminalId), { agent: null, command: ` ${shellQuote(shell)} ${shellQuote(wrapperFile)}` });
  const workDir = terminalWorkDir(task, terminalId) || os.homedir();
  const s = getOrCreateSession(id, fs.existsSync(workDir) ? workDir : os.homedir(), null, terminalId, { remember: false, env });
  if (s.startupError) {
    pendingStartup.delete(sessionKey(id, terminalId));
    removeFiles();
    throw Object.assign(new Error(`The terminal could not start: ${s.startupError.message}`), { statusCode: 500 });
  }
  // The T-Attention token of this shell belongs to the script, not to an agent: it may not set or run scripts.
  if (attentionTerminals && typeof attentionTerminals.markScript === 'function') attentionTerminals.markScript(id, terminalId);
  const started = Date.now();
  if (grants) grants.beginRun(grantId);
  let pid = null;
  let tail = '';
  let done = false;
  let killTimer = null;
  // The output log: what comes after the start marker (capturing), up to the exit marker.
  const output = createRunLog();
  let capturing = false;
  const finish = (outcome, exit = null) => {
    if (done) return;
    done = true;
    clearTimeout(limit);
    try { dataListener.dispose(); } catch { /* ended */ }
    try { exitListener.dispose(); } catch { /* ended */ }
    if (outcome !== 'timeout') removeFiles();
    let log = null;
    try { log = output.finish(); } catch { log = null; }
    let refusals = [];
    if (grants) { try { refusals = grants.endRun(grantId); } catch { refusals = []; } }
    try { onEnd({ outcome, exit, duration_ms: Date.now() - started, terminal_id: terminalId, log, ...(refusals.length ? { refusals } : {}) }); } catch (error) { console.warn(`[terminal] a script run could not be recorded: ${error.message}`); }
  };
  const dataListener = s.pty.onData(chunk => {
    const text = String(chunk);
    const combined = tail + text;
    const offset = tail.length; // where this chunk starts in combined
    tail = combined.slice(-512);
    SCRIPT_MARK.lastIndex = 0;
    let match;
    let from = offset; // the part of this chunk that belongs to the log
    while ((match = SCRIPT_MARK.exec(combined))) {
      if (match[1] !== nonce) continue;
      const end = match.index + match[0].length;
      if (match[2] === 'start') {
        if (end <= offset && pid !== null) continue; // seen in an earlier chunk
        pid = Number(match[3]);
        capturing = true;
        from = Math.max(offset, end);
      } else {
        if (capturing && match.index > from) { try { output.push(combined.slice(from, match.index)); } catch { /* the log is best effort */ } }
        capturing = false;
        tail = '';
        return finish('exit', Number(match[3]));
      }
    }
    if (capturing && combined.length > from) { try { output.push(combined.slice(from)); } catch { /* the log is best effort */ } }
    return undefined;
  });
  const exitListener = s.pty.onExit(() => finish('ended'));
  const limit = setTimeout(() => {
    if (pid === null) {
      // First the files, then the id: a wrapper that writes it after this read finds no script to run.
      removeFiles([scriptFile, wrapperFile]);
      try { pid = Number(fs.readFileSync(pidFile, 'utf8').trim()) || null; } catch { /* the wrapper has not started */ }
    }
    const group = pid > 1 && pid !== s.pty.pid ? pid : null;
    const signal = name => {
      if (group) { try { process.kill(-group, name); } catch { /* already gone */ } } else if (name === 'SIGTERM') { try { s.pty.write('\x03'); } catch { /* ended */ } }
    };
    signal('SIGTERM');
    killTimer = setTimeout(() => { signal('SIGKILL'); removeFiles(); }, SCRIPT_KILL_GRACE_MS);
    killTimer.unref?.();
    finish('timeout');
  }, Math.max(1, timeoutMs));
  limit.unref?.();
  return { terminal_id: terminalId, title: created.title };
}
// T-Attention scheduled scripts that run in the background ("Run a script" in docs/design/attention-schedules.md; the user's request, 2026-12-07): the script
// is a child process of this server, not a terminal, so a script that runs every few minutes adds no session to its task. The process is the user's login
// shell (`<shell> -l <script file>`, the same shell as a terminal) in the task's folder, with its own process group, no standard input and its output piped
// into the run log (services/background-script.js). Its environment is the one of a terminal (launchBase: the PATH additions, the terminal user drop of a
// root service, a UTF-8 locale) plus the schedule grant (scheduleEnv), and none of a terminal's own credentials (no TA_HOOK_TOKEN, no T-Attention token):
// the run has no terminal, and the grant is its authorization for tcli. TERM is `dumb` (no terminal is attached; a program that looks at it does not
// draw colours or ask for a screen), the service's own colour variables are removed as for a terminal, and NO_COLOR is not forced: a program that writes
// to a pipe does not colour its output anyway, and one that is told to is the script author's choice. The script file lives in the private script folder
// (scriptFolder) and is removed when the process is gone.
// onEnd({ outcome: 'exit' | 'timeout' | 'ended', exit, signal, duration_ms, run_id, log, refusals? }); the answer is { run_id, title }.
function runBackgroundScript(taskId, { title, script, timeoutMs = 30 * 60 * 1000, onEnd = () => {}, grantId = null } = {}) {
  const id = Number(taskId);
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
  if (!task) throw Object.assign(new Error('TASK_NOT_FOUND'), { statusCode: 404 });
  assertTaskNotArchived(id);
  const grants = grantId ? require('../services/schedule-grants').getScheduleGrants() : null;
  const extra = grantId ? scheduleEnv(grantId) : {};
  const workDir = task.work_dir && fs.existsSync(task.work_dir) ? task.work_dir : os.homedir();
  const base = launchBase(workDir);
  const environment = { ...base.baseEnv, PATH: base.fullPath, ...utf8LocaleEnv(process.env), TERM: 'dumb', ...extra };
  delete environment.COLORTERM;
  const dir = scriptFolder(base.runAs);
  const scriptFile = path.join(dir, `${crypto.randomBytes(8).toString('hex')}-script`);
  fs.writeFileSync(scriptFile, String(script).replace(/\r\n?/g, '\n'), { mode: 0o600 });
  if (base.runAs && process.getuid && process.getuid() === 0) { try { fs.chownSync(scriptFile, base.runAs.uid, base.runAs.gid); } catch { /* see scriptFolder */ } }
  const removeFile = () => { try { fs.rmSync(scriptFile, { force: true }); } catch { /* gone */ } };
  if (grants) grants.beginRun(grantId);
  let started;
  try {
    started = require('../services/background-script').getBackgroundRuns().start({
      command: base.shell,
      args: ['-l', scriptFile],
      cwd: base.cwd,
      env: environment,
      ...(base.runAs ? { uid: base.runAs.uid, gid: base.runAs.gid } : {}),
      timeoutMs,
      onGone: removeFile,
      onEnd: result => {
        let refusals = [];
        if (grants) { try { refusals = grants.endRun(grantId); } catch { refusals = []; } }
        try { onEnd({ ...result, ...(refusals.length ? { refusals } : {}) }); } catch (error) { console.warn(`[terminal] a script run could not be recorded: ${error.message}`); }
      },
    });
  } catch (error) {
    if (grants) { try { grants.endRun(grantId); } catch { /* none open */ } }
    removeFile();
    throw error;
  }
  return { run_id: started.run_id, title };
}
// The log so far of a background run that is still open ({ log, truncated, bytes }), or null.
const liveScriptLog = runId => require('../services/background-script').getBackgroundRuns().liveLog(runId);
// The names a run record gives a prompt's session: { task (the task's title), terminal (the terminal's title) }, null parts when unknown.
function terminalNames(taskId, requestedTerminalId) {
  const id = Number(taskId);
  if (!Number.isSafeInteger(id)) return { task: null, terminal: null };
  let task = null;
  let terminal = null;
  try { task = (prepared('SELECT title FROM tasks WHERE id = ?').get(id) || {}).title || null; } catch { task = null; }
  try { terminal = (prepared('SELECT title FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(id, String(requestedTerminalId)) || {}).title || null; } catch { terminal = null; }
  return { task, terminal };
}
// The task a script runs in: 'ok', 'archived' or 'gone'.
function scriptTaskState(taskId) {
  const row = Number.isSafeInteger(Number(taskId)) ? prepared('SELECT archived_at FROM tasks WHERE id = ?').get(Number(taskId)) : null;
  if (!row) return 'gone';
  return row.archived_at ? 'archived' : 'ok';
}
// Removes an old script terminal (its shell ends and its row goes); nothing when it is gone already.
function removeScriptTerminal(taskId, terminalId) {
  try { controlSession(taskId, 'delete', terminalId); return true; } catch { return false; }
}

// The live terminals of every task that are not idle, for the window's activity list: [{ task_id, task_title, terminal_id, title, agent, state, since }],
// state 'running' | 'waiting' (done at a question: awaitingAnswer, with waiting_kind 'select' | 'accept') | 'done' (finished, not acknowledged yet);
// since: ms of the last state change.
// The title and agent are the ones the task's terminal list shows (listTerminals: an agent terminal is named after its session). They are read
// from the terminal's own row; only the name of an agent session comes from the last terminal listing (sessionNames), which is made again here
// when it is older than SESSION_NAMES_MS, so a call inside that time reads no session file and lists no folder.
function liveTerminalActivity() {
  widgetReadAt = Date.now();
  sharedClock.wake();
  const byTask = new Map();
  for (const s of sessions.values()) {
    if (!s.pty || s.startupError || s.exiting || !s.activity) continue;
    const state = s.activity.state();
    if (state === 'idle') continue;
    if (!byTask.has(s.taskId)) byTask.set(s.taskId, []);
    byTask.get(s.taskId).push({ s, state: state === 'done' && s.activity.awaitingAnswer() ? 'waiting' : state, kind: s.activity.waitingKind() });
  }
  const out = [];
  for (const [taskId, live] of byTask) {
    const task = prepared('SELECT title FROM tasks WHERE id = ?').get(taskId);
    if (!task) continue;
    let rows = [];
    try { rows = live.map(({ s }) => listedTerminal(taskId, s.terminalId)); } catch { rows = []; }
    const names = rows.some(row => row && row.follows) ? currentSessionNames(taskId) : null;
    live.forEach(({ s, state, kind }, index) => {
      const row = rows[index];
      if (!row) return; // a legacy phone shell (h5-...) or a terminal deleted meanwhile
      const title = (row.follows && names && names.get(s.terminalId)) || row.title;
      out.push({ task_id: String(taskId), task_title: task.title || '', terminal_id: s.terminalId, title: title || '', agent: row.agent || null, state, ...(state === 'waiting' && kind ? { waiting_kind: kind } : {}), since: s.activity.since() });
    });
  }
  for (const item of chatSessions()) {
    const state = item.activity.awaitingAnswer() ? 'waiting' : item.activity.state();
    if (state === 'idle') continue;
    const task = prepared('SELECT title FROM tasks WHERE id = ?').get(item.taskId);
    const row = task && listedTerminal(item.taskId, item.terminalId);
    if (!row) continue;
    const title = (row.follows && currentSessionNames(item.taskId).get(item.terminalId)) || row.title;
    const kind = item.activity.waitingKind();
    out.push({ task_id: String(item.taskId), task_title: task.title || '', terminal_id: item.terminalId, title: title || '', agent: 'claude', state, ...(state === 'waiting' && kind ? { waiting_kind: kind } : {}), since: item.activity.since() });
  }
  // Notebooks that run a cell are listed as running, under the notebook's own title.
  for (const item of notebookKernels ? notebookKernels.running() : []) {
    const task = prepared('SELECT title FROM tasks WHERE id = ?').get(item.task_id);
    const row = task && listedTerminal(item.task_id, item.terminal_id);
    if (!row) continue;
    out.push({ task_id: String(item.task_id), task_title: task.title || '', terminal_id: item.terminal_id, title: row.title || '', agent: 'notebook', state: 'running', since: item.since });
  }
  return out;
}

// Every live agent terminal of this machine, idle ones included, for the browser extension's side panel (services/browser-sessions.js):
// [{ task_id, task_title, terminal_id, title, agent, state, since }] with agent 'claude' and state 'running' | 'waiting' | 'done' | 'idle'
// (the same words and titles as liveTerminalActivity; no notebooks, no plain shells).
function liveAgentSessions() {
  sharedClock.wake();
  const out = [];
  const names = new Map(); // task id -> the task's current session names, read once per task
  for (const s of sessions.values()) {
    if (!s.pty || s.startupError || s.exiting) continue;
    const task = prepared('SELECT title FROM tasks WHERE id = ?').get(s.taskId);
    if (!task) continue;
    let row = null;
    try { row = listedTerminal(s.taskId, s.terminalId); } catch { row = null; }
    if (!row || row.agent !== 'claude') continue;
    const raw = s.activity ? s.activity.state() : 'idle';
    const state = raw === 'done' && s.activity.awaitingAnswer() ? 'waiting' : raw;
    if (row.follows && !names.has(s.taskId)) names.set(s.taskId, currentSessionNames(s.taskId));
    const title = (row.follows && names.get(s.taskId) && names.get(s.taskId).get(s.terminalId)) || row.title;
    out.push({ task_id: String(s.taskId), task_title: task.title || '', terminal_id: s.terminalId, title: title || '', agent: row.agent, state, since: s.activity ? s.activity.since() : 0 });
  }
  for (const item of chatSessions()) {
    if (!item.live) continue;
    const task = prepared('SELECT title FROM tasks WHERE id = ?').get(item.taskId);
    const row = task && listedTerminal(item.taskId, item.terminalId);
    if (!row) continue;
    const state = item.activity.awaitingAnswer() ? 'waiting' : item.activity.state();
    const title = (row.follows && currentSessionNames(item.taskId).get(item.terminalId)) || row.title;
    out.push({ task_id: String(item.taskId), task_title: task.title || '', terminal_id: item.terminalId, title: title || '', agent: 'claude', state, since: item.activity.since() });
  }
  return out;
}

// Writes one Esc to a live terminal's shell, which interrupts the agent's turn. False when the terminal has no live shell.
function interruptTerminal(taskId, requestedTerminalId) {
  if (isChatRow(taskId, requestedTerminalId)) {
    if (chatHost) chatHost.interrupt(Number(taskId), requestedTerminalId).catch(() => {});
    return Boolean(chatHost && chatHost.get(taskId, requestedTerminalId));
  }
  const s = liveSession(taskId, requestedTerminalId);
  if (!s) return false;
  s.activity?.noteInput();
  noteTerminalInput(`local:${sessionKey(taskId, requestedTerminalId)}`);
  s.pty.write('\x1b');
  return true;
}

// One terminal as the terminal list shows it, without its session: { title, agent, follows }, or null when the list does not have it.
// `follows`: an agent terminal the person did not name, which shows its session's name when that is known.
function listedTerminal(taskId, id) {
  if (id === 'default') {
    if (defaultRemoved(taskId)) return null;
    const stored = prepared('SELECT title FROM task_default_terminal_titles WHERE task_id = ?').get(taskId);
    return { title: stored ? stored.title : 'Terminal 1', agent: null, follows: false };
  }
  if (id.startsWith('h5-')) return null;
  const row = prepared('SELECT title, agent, title_custom FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(taskId, id);
  return row ? { title: row.title, agent: row.agent || null, follows: Boolean(row.agent) && !row.title_custom } : null;
}

// The session names of a task's agent terminals, at most SESSION_NAMES_MS old (a Map; empty when the listing fails).
function currentSessionNames(taskId) {
  const known = sessionNames.get(Number(taskId));
  if (known && Date.now() - known.at < SESSION_NAMES_MS) return known.names;
  try { listTerminals(taskId); } catch { return new Map(); }
  const fresh = sessionNames.get(Number(taskId));
  return fresh ? fresh.names : new Map();
}

// True while a page shows this terminal in the foreground (see lib/terminal-presence.js); false for an unknown terminal. With `since` (a time in
// ms): also true when it was in the foreground at some moment since then (a delayed notification asks whether the person could see it meanwhile).
function isTerminalForeground(taskId, requestedTerminalId, since) {
  if (!Number.isInteger(Number(taskId)) || Number(taskId) < 1 || typeof requestedTerminalId !== 'string') return false;
  const key = sessionKey(taskId, requestedTerminalId);
  return since === undefined ? presence.isForeground(key) : presence.seenSince(key, Number(since));
}
// The terminal belongs to this server: its shell runs here, or it is a terminal row of the task (terminal ids are UUIDs, so another machine's
// terminal never matches). The T-Attention notifiers use it instead of comparing host names (services/attention-notify.js onScreen).
function isLocalTerminal(taskId, requestedTerminalId) {
  if (!Number.isInteger(Number(taskId)) || Number(taskId) < 1 || typeof requestedTerminalId !== 'string' || !requestedTerminalId) return false;
  if (sessions.has(sessionKey(taskId, requestedTerminalId))) return true;
  if (requestedTerminalId === 'default') return false; // every task has one: the id alone says nothing
  try { return Boolean(prepared('SELECT 1 FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(Number(taskId), requestedTerminalId)); } catch { return false; }
}
const presenceSnapshot = () => presence.snapshot();

// A page that shows a Claude chat says so over HTTP (POST …/chat/presence) instead of a terminal socket: the same presence, with one stand-in per page.
// It holds while the page repeats it, as a socket's does while the page pings (lib/terminal-presence.js, 50 s).
const chatPages = new Map(); // "<task>:<terminal>:<page>" -> stand-in socket
function reportChatPresence(taskId, terminalId, client, visible) {
  const key = sessionKey(taskId, terminalId);
  const name = `${key}:${client}`;
  let page = chatPages.get(name);
  if (!page) {
    chatPages.set(name, page = { readyState: 1 });
    if (chatPages.size > 200) { const oldest = chatPages.keys().next().value; chatPages.get(oldest).readyState = 3; chatPages.delete(oldest); }
  }
  presence.report(key, page, visible);
  chatSeen.report(Number(taskId), String(terminalId), client, visible);
}

// Closes every shell of a task (legacy phone-only shells included: they are not listed any more, but one may still run). The shells are
// taken from the live sessions, so no terminal list and no session file is read, and one look at the process table serves all of them.
function closeTaskTerminals(taskId) {
  const prefix = `${Number(taskId)}:`;
  const closed = [];
  for (const [key, session] of [...sessions]) {
    if (key.startsWith(prefix)) { closed.push(detachSession(session.taskId, session.terminalId, 'terminal close')); forgetLive(key); }
  }
  for (const key of [...liveMap().keys()]) if (key.startsWith(prefix)) forgetLive(key); // remembered but not live (waiting for a restore)
  sessionNames.delete(Number(taskId));
  deleteLater().forgetTask(taskId);
  endShells(closed);
  if (notebookKernels) notebookKernels.closeTask(taskId);
  if (chatHost) chatHost.closeTask(taskId);
  for (const [key, request] of chatNaming) if (request.taskId === Number(taskId)) chatNaming.delete(key);
}

// Sessions after a service restart ("Sessions after a service restart" in docs/design/terminals.md): the terminals that were live when the service
// stopped get a shell again, with no page attached, newest use first, at most MAX_RESTORED of them, one start every START_INTERVAL_MS.
let restoring = null;       // the run in progress ({ cancel, done })
let restoreSummary = null;  // the answer of the one restore of this process

// null when the terminal may get a shell again, else why not.
function restoreCheck(taskId, id) {
  const task = prepared('SELECT id, archived_at FROM tasks WHERE id = ?').get(taskId);
  if (!task) return 'task gone';
  if (task.archived_at) return 'task archived';
  if (require('../services/task-move').isMoving(taskId)) return 'task moving';
  if (isNotebookRow(taskId, id)) return 'notebook';
  if (isChatRow(taskId, id)) return 'chat';
  try { assertTerminal(taskId, id); } catch { return 'terminal gone'; }
  return null;
}

function startRestored(entry) {
  const key = entry.key;
  const running = sessions.get(key);
  if (running) { settleRestoredTurn(key, running); return 'running'; } // a page opened it first
  const reason = restoreCheck(entry.task, entry.id);
  if (reason) { releaseTurn(key); dropTurn(key); return reason; }
  const task = prepared('SELECT * FROM tasks WHERE id = ?').get(entry.task);
  const { actualDir, dirWarning } = resolveStartDir(task, entry.id, key);
  const s = getOrCreateSession(entry.task, actualDir, dirWarning, entry.id, { restored: true, lastUsed: entry.lastUsed });
  if (s.startupError) { settleRestoredTurn(key, null, 'the shell could not start'); return `the shell could not start: ${s.startupError.message}`; }
  settleRestoredTurn(key, s);
  return 'started';
}

// Continuing an interrupted turn ("Continuing an interrupted turn" in docs/design/terminals.md). The turns remembered in live_turns_v1 are decided when
// their terminal's shell starts: continued (the prompt of CONTINUE_TEXT is typed once the resumed agent is ready), or reported as waiting for the person.
// `restartReport` is what the page tells the person ("Telling the person" there); it lives in memory for this process.
let restartReport = null;
const continues = new Map(); // key -> { handle, s }: continue prompts that wait for their agent to be ready
const turnHold = new Set();  // keys whose remembered turn is not decided yet: the tracker of their shell does not change it meanwhile
let continueTuning = { intervalMs: terminalRestore.CONTINUE_INTERVAL_MS, minAgeMs: terminalRestore.CONTINUE_MIN_AGE_MS, pollMs: 1000, waitMin: terminalRestore.CONTINUE_WAIT_MIN, setTimer: undefined, clearTimer: undefined };
let continueNextAt = 0; // the earliest time the next continue may be typed
let continueDelivery = null;
const releaseTurn = key => { turnHold.delete(key); };
const continueEnabled = () => { try { return require('../services/restart-continue').enabledNow(); } catch { return true; } };

// The unsettled sessions are kept on the server, so the next restart lists them too ("Sessions of an earlier restart" in docs/design/terminals.md).
const UNSETTLED_KEY = 'restart_unsettled_v1';
function sessionExists(taskId, terminalId) {
  const task = prepared('SELECT archived_at FROM tasks WHERE id = ?').get(taskId);
  return Boolean(task && !task.archived_at && isListedTerminal(taskId, terminalId));
}
function readStoredUnsettled(now) {
  try {
    const row = prepared('SELECT value FROM system_state WHERE key = ?').get(UNSETTLED_KEY);
    return terminalRestore.readUnsettled(row ? row.value : null, now).filter(entry => { const cut = entry.key.indexOf(':'); return sessionExists(Number(entry.key.slice(0, cut)), entry.key.slice(cut + 1)); });
  } catch { return []; }
}
function saveUnsettled() {
  if (stopping || !restartReport) return; // while the service stops its shells end: that settles nothing
  try {
    const rows = restartReport.stored().filter(row => sessionExists(Number(row.task), row.terminal));
    if (!rows.length) { prepared('DELETE FROM system_state WHERE key = ?').run(UNSETTLED_KEY); return; }
    prepared(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(UNSETTLED_KEY, JSON.stringify(terminalRestore.writeUnsettled(rows)));
  } catch (error) { console.warn(`[terminal] the unsettled sessions of the restart could not be saved: ${error.message}`); }
}
// `how.quiet`: the shell ended by itself. A stop signal can end the shells before the server's handler runs, so this is stored only after the same delay
// as forgetting the terminal, and not at all when the service stops meanwhile.
function clearRestartMark(key, how) {
  if (!restartReport || !restartReport.clear(key, how)) return;
  notifyActivity();
  if (!how || !how.quiet) { restartChanged(); return; }
  const timer = forgetTimer.setTimer(() => { if (stopping) return; saveUnsettled(); restartChanged(); }, forgetTimer.delayMs);
  if (timer && timer.unref) timer.unref();
}
const restartMarkers = taskIds => (restartReport ? restartReport.markers(taskIds) : {});
// What the person is told about the last restart of this process, or null when no session was interrupted ({ boot_id, at, enabled, done, interrupted,
// continued, waiting }). It rides on GET /api/system/version and GET /v1/info.
const restartReportView = () => (restartReport ? restartReport.view() : null);

// "The list and the reminder" in docs/design/terminals.md: the interrupted sessions of this boot with their names, for the page and the reminder task. A
// session whose task or terminal is gone or archived is settled.
function restartRows() {
  if (!restartReport) return [];
  restartReport.expire();
  return restartReport.rows().map(row => {
    const taskId = Number(row.task);
    const task = prepared('SELECT title, archived_at FROM tasks WHERE id = ?').get(taskId);
    const listed = task && !task.archived_at && isListedTerminal(taskId, row.terminal) ? listedTerminal(taskId, row.terminal) : null;
    const title = listed ? (listed.follows && currentSessionNames(taskId).get(row.terminal)) || listed.title || '' : '';
    return {
      task_id: taskId, task_title: (task && task.title) || '', terminal_id: row.terminal, title, kind: row.kind, outcome: row.outcome, reason: row.reason,
      at: row.at, subagents: row.subagents, earlier: Boolean(row.earlier), settled: row.settled || !listed,
    };
  });
}
// `taskIds`: the tasks the asking linked engine may see; null: all.
function restartDetail(taskIds = null) {
  const wanted = taskIds ? new Set([...taskIds].map(String)) : null;
  const view = restartReportView();
  return { boot_id: bootId, done: view ? view.done : true, sessions: restartRows().filter(row => !wanted || wanted.has(String(row.task_id))) };
}
let restartReminder = null; // the T-Attention task of this boot (services/restart-reminder.js)
const reminderName = row => (row.title && !/^(Claude|Terminal) \d+$/.test(row.title) ? row.title : [row.task_title, row.title].filter(Boolean).join(' \u00B7 '));
function restartChanged() {
  if (stopping || !restartReminder || !restartReport) return;
  const view = restartReport.view();
  if (!view || !view.done) return;
  try { restartReminder.update(bootId, restartRows().map(row => ({ outcome: row.outcome, settled: row.settled, name: reminderName(row) }))); }
  catch (error) { console.warn(`[terminal] the reminder of the restart could not be updated: ${error.message}`); }
}
// The person's Continue for a session that was not continued: the same prompt by the same delivery (sendPrompt), and only into an agent that is ready for it.
// Answers { ok: true } or { ok: false, code }.
function continueInterrupted(requestedTaskId, requestedTerminalId) {
  const taskId = Number(requestedTaskId);
  const refuse = code => ({ ok: false, code });
  if (!Number.isSafeInteger(taskId) || taskId < 1 || typeof requestedTerminalId !== 'string' || !restartReport) return refuse('NOT_INTERRUPTED');
  const key = sessionKey(taskId, requestedTerminalId);
  const row = restartReport.rows().find(item => item.key === key);
  if (!row || row.settled || !['not_continued', 'off'].includes(row.outcome)) return refuse('NOT_INTERRUPTED');
  const state = promptState(taskId, requestedTerminalId);
  if (state === 'gone') return refuse('GONE');
  if (state === 'stopped') return refuse('NOT_RUNNING');
  if (!isChatRow(taskId, requestedTerminalId)) {
    const s = liveSession(taskId, requestedTerminalId);
    if (!s) return refuse('NOT_RUNNING');
    if (!foregroundCommand(s.pty).includes('claude')) return refuse('SHELL_PROMPT'); // never typed into a shell prompt
    if (runsInBackground(s)) return refuse('BUSY');
  }
  if (state !== 'idle') return refuse('BUSY');
  if (!sendPrompt(taskId, requestedTerminalId, terminalRestore.CONTINUE_TEXT, 'restart')) return refuse('NOT_RUNNING');
  restartReport.set(key, 'continued');
  clearRestartMark(key);
  return { ok: true };
}

// What Claude shows on a session's screen (lib/claude-screen.js).
const claudeScreen = s => { const { rows, solid } = s.snapshot.screenLines(); return readClaudeScreen(rows, solid); };
// Claude takes a typed prompt only when its empty input box is at rest; otherwise the kind says what is there ('moving': the box is not at rest yet).
let boxStableMs = BOX_STABLE_MS;
let unknownScreenMs = UNKNOWN_SCREEN_MS;
const setInputBoxStableMs = (ms, unknown = UNKNOWN_SCREEN_MS) => { boxStableMs = ms; unknownScreenMs = unknown; };
// A screen that stays unknown ('other', or a box that never rests) for that long, with no turn under way, is typed to as before the box was read:
// `fallback`. A question, a refusal and typed text never do.
function inputState(s) {
  const now = Date.now();
  const state = claudeScreen(s);
  const held = s.box.see(state, now);
  const kind = state.kind === 'input' && held < boxStableMs ? 'moving' : state.kind;
  const rests = held >= boxStableMs;
  if (kind !== 'other' && kind !== 'moving') { s.unknownSince = 0; return { kind, rests }; }
  if (!s.unknownSince) s.unknownSince = now;
  if (now - s.unknownSince < unknownScreenMs || showsTurn(s)) return { kind, rests };
  if (!s.unknownLogged) {
    s.unknownLogged = true;
    console.debug(`[terminal] ${s.taskId}:${s.terminalId} Claude's screen has not been recognised for ${Math.round((now - s.unknownSince) / 1000)} s (${kind}); typed to as before`);
  }
  return { kind: 'input', rests: true, fallback: true };
}
// The box is looked at while the program draws, so it is known how long it has rested when a sender asks.
const BOX_SAMPLE_MS = 200;
const FALLBACK_QUIET_MS = 2000;
function watchInputBox(s) {
  if (s.boxTimer) return;
  s.boxTimer = nodeTimers.setTimeout(() => { s.boxTimer = null; if (!s.exited) inputState(s); }, BOX_SAMPLE_MS);
  s.boxTimer.unref?.();
}
// Keys typed while Claude asks its start question answer that question: they are no use of the session, so a continue keeps waiting for the input box.
const answersStartQuestion = (s, key) => continues.has(key) && claudeScreen(s).kind === 'trust';

// The prompt delivery of services/prompt-delivery.js over this machine's terminals, with two more conditions before it types: the resumed agent has drawn
// nothing for a moment (it is ready for input) and the last continue was typed CONTINUE_INTERVAL_MS ago at least. A shell the person typed to meanwhile, or whose
// agent started a turn by itself, is left alone (the delivery is cancelled and the terminal is reported as not continued).
const continueSessions = {
  ...deliverySessions,
  inspect(taskId, terminalId) {
    const info = deliverySessions.inspect(taskId, terminalId);
    const key = sessionKey(taskId, terminalId);
    const pending = continues.get(key);
    // The shell the prompt was meant for is gone (switched, closed, restarted): nothing is typed, and no other shell is started for it.
    if (pending && sessions.get(key) !== pending.s) { pending.handle?.cancel(); return { ...info, state: 'busy' }; }
    const s = pending ? pending.s : null;
    if (!s) return info;
    if (s.inputs > 0 || s.newTurn) { pending.used = s.inputs > 0 ? 'typed' : 'turn'; pending.handle.cancel(); return { ...info, state: 'busy' }; }
    // Claude Code refused to resume (a background session): the shell prompt is showing, and a prompt typed there would run as a command.
    if (terminalRestore.resumeRefused(String(s.buffer).slice(-4000))) { pending.refused = true; pending.handle.cancel(); return { ...info, state: 'busy' }; }
    if (info.state !== 'idle') return info;
    const now = Date.now();
    const ready = terminalRestore.continueReady({ now, startedAt: s.startedAt, minAgeMs: continueTuning.minAgeMs }) && now >= continueNextAt;
    // (`info` is busy above until Claude's empty input box is at rest.) With an unrecognised screen, output must have stopped too, as before.
    return ready && !(inputState(s).fallback && now - s.lastOutputAt < FALLBACK_QUIET_MS) ? info : { ...info, state: 'busy' };
  },
  send(taskId, terminalId, text) {
    // Never type into a shell prompt: the agent must hold the foreground at this very moment.
    const s = liveSession(taskId, terminalId);
    if (!s || !foregroundCommand(s.pty).includes('claude') || runsInBackground(s) || inputState(s).kind !== 'input') return false;
    continueNextAt = Date.now() + continueTuning.intervalMs;
    return sendPrompt(taskId, terminalId, text);
  },
  onActivity: undefined, // the delivery asks again every continueTuning.pollMs
};

// `how`: { text, onEnd(result, pending) }; without it the prompt of a restart and its bookkeeping.
function startContinue(s, key, how = null) {
  if (!continueDelivery) {
    continueDelivery = require('../services/prompt-delivery').createPromptDelivery({ sessions: continueSessions, pollMs: continueTuning.pollMs, ...(continueTuning.setTimer ? { setTimer: continueTuning.setTimer, clearTimer: continueTuning.clearTimer } : {}) });
  }
  const pending = { handle: null, s, used: false };
  continues.set(key, pending);
  pending.handle = continueDelivery.start(
    { task_id: s.taskId, terminal_id: s.terminalId, text: how ? how.text : terminalRestore.CONTINUE_TEXT, busy_wait_min: continueTuning.waitMin, open: false },
    { onEnd: result => (how ? how.onEnd(result, pending) : finishContinue(s, key, pending, result)) },
  );
}
// After a forced switch that cut off a turn or a request ("Switching between terminal and chat" in docs/design/claude-chat.md): the chat gets the
// text as a message of its own; the terminal gets it typed by the restart's delivery (only into Claude's prompt, never into a shell, once).
function continueAfterSwitch(taskId, id, ui, text) {
  if (ui === 'chat') { chats().submit(Number(taskId), id, { id: crypto.randomUUID(), text }, 'switch'); return true; }
  const s = liveSession(taskId, id);
  if (!s) return false;
  const key = sessionKey(taskId, id);
  s.switched = true; // Claude drawing its resumed screen is not a new turn (noteTurn)
  startContinue(s, key, { text, onEnd(result, pending) {
    if (continues.get(key) === pending) continues.delete(key);
    if (result.state === 'sent') { console.log(`[terminal] ${key} was continued after the switch`); return; }
    if (stopping) return;
    console.log(`[terminal] ${key} was not continued after the switch: ${result.reason || result.state}`);
    // The person is told on the page, unless the shell is gone or a turn has started by itself.
    if (sessions.get(key) === s && pending.used !== 'turn') setContinueSkipped(s, true);
  } });
  return true;
}
// A command for the terminal screen, chosen in the chat: typed into Claude's empty input box once it is there, without Enter, and only there. Given up
// after a minute.
function typeIntoInputBox(taskId, id, text) {
  const started = Date.now();
  const timer = setInterval(() => {
    const s = liveSession(taskId, id);
    if (!s || Date.now() - started > 60000) { clearInterval(timer); return; }
    let ready = false;
    try { ready = claudeScreen(s).kind === 'input' && foregroundCommand(s.pty).includes('claude'); } catch { /* not readable yet */ }
    if (!ready) return;
    clearInterval(timer);
    s.activity?.noteInput();
    s.inputs += 1;
    s.pty.write(text);
  }, 500);
  timer.unref?.();
}
// The cut turn of a switched session was not continued: its page shows this, also when it attaches later, until a turn starts.
function setContinueSkipped(s, skipped) {
  s.continueSkipped = skipped;
  const control = s.linkControl;
  if (control && control.ws === s.ws && s.ready && control.ws.readyState === 1) control.send({ type: 'continue_skipped', skipped });
}
function finishContinue(s, key, pending, result) {
  if (continues.get(key) === pending) continues.delete(key);
  if (stopping) return; // the service stops before the prompt was typed: the turn stays remembered for the next start
  s.turnLocked = false;
  if (result.state === 'sent') {
    const entry = turnMap().get(key);
    if (entry) { entry.continued = Date.now(); turnsChanged(); } // typed: a second restart right after does not type it again
    if (restartReport) restartReport.set(key, 'continued');
    console.log(`[terminal] ${key} was continued after the restart`);
    noteTurn(s);
  } else {
    dropTurn(key);
    const reason = pending.refused ? 'the agent did not start (the shell prompt is showing)' : pending.used === 'switched' ? 'the view was switched' : pending.used === 'typed' ? 'the session was used meanwhile' : pending.used ? 'a new turn had started already' : result.reason === 'cancelled' ? 'the service stopped' : 'the agent was not ready in time';
    if (restartReport) restartReport.set(key, 'not_continued', reason);
    if (pending.used === 'turn') clearRestartMark(key); // its next turn has started
    console.log(`[terminal] ${key} was not continued after the restart: ${reason}`);
  }
  notifyActivity();
  restartChanged();
}

// The shell of a restored terminal exists (or could not start: s is null): decide what its remembered turn does.
// Whether this terminal's Claude session runs in the background (`claude --bg`): the terminal is then at `claude attach`, and its turn belongs to Claude Code's
// own daemon, which a restart of the service does not stop ("Continuing an interrupted turn" in docs/design/terminals.md).
function runsInBackground(s) {
  try {
    const row = prepared('SELECT agent_session_id FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(s.taskId, s.terminalId);
    return Boolean(row && row.agent_session_id && backgroundAttach('claude', row.agent_session_id));
  } catch { return false; }
}

function settleRestoredTurn(key, s, failure = null) {
  releaseTurn(key);
  const entry = turnMap().get(key);
  if (!entry || !restartReport) return;
  // Not cut off by the restart, so nothing is continued and nothing is reported.
  if (s && !failure && runsInBackground(s)) { dropTurn(key); return; }
  const decision = failure ? { outcome: entry.state ? 'not_continued' : null, reason: failure } : terminalRestore.decideContinue(entry, { now: Date.now(), enabled: restartReport.enabled, resumable: agentResumable(s, 'claude') });
  if (!decision.outcome) return;
  const about = { at: entry.at, subagents: Boolean(entry.subagents) };
  if (decision.outcome === 'continue' && s) {
    restartReport.add(key, 'pending', null, about);
    s.turnLocked = true;
    startContinue(s, key);
  } else {
    restartReport.add(key, decision.outcome, decision.reason || null, about);
    dropTurn(key);
  }
  notifyActivity();
  restartChanged();
}

// The Claude chats whose turn the restart cut off, decided by the rules of the terminals: the session says "The server restarted" and, when the turn is to be
// continued, gets the continue prompt as a queued message (its start resumes the conversation), one every CONTINUE_INTERVAL_MS. A question or a
// permission request that waited is gone with the process. -> a promise that ends when the last prompt was given.
function continueChats(turns, { now, intervalMs = terminalRestore.CONTINUE_INTERVAL_MS, setTimer = nodeTimers.setTimeout }) {
  const wanted = [];
  for (const [key, entry] of [...turns].sort((a, b) => b[1].at - a[1].at)) {
    try {
      const cut = key.indexOf(':');
      const taskId = Number(key.slice(0, cut));
      const id = key.slice(cut + 1);
      const row = chatRow(taskId, id);
      if (!row || row.archived_at || !isListedTerminal(taskId, id)) { dropTurn(key); continue; }
      chats().interrupted(taskId, id, { waiting: entry.state === 'waiting' });
      const resumable = agentSessionExists('claude', row.work_dir || os.homedir(), sessionHome('claude'), row.agent_session_id);
      let decision = terminalRestore.decideContinue(entry, { now, enabled: restartReport.enabled, resumable });
      if (decision.outcome === 'continue' && wanted.length >= terminalRestore.MAX_RESTORED) decision = { outcome: 'not_continued', reason: 'too many sessions were working' };
      dropTurn(key); // never tried twice; a turn that starts is remembered anew
      if (!decision.outcome) continue;
      restartReport.add(key, decision.outcome === 'continue' ? 'pending' : decision.outcome, decision.reason || null, { kind: 'chat', at: entry.at, subagents: Boolean(entry.subagents) });
      if (decision.outcome === 'continue') wanted.push({ key, taskId, id });
    } catch (error) { console.warn(`[terminal] the Claude chat ${key} could not be continued: ${error.message}`); }
  }
  // Messages that waited when the server stopped are sent, when they are not older than what a continue would act on; older ones go with the next message.
  const queued = [];
  try {
    chatStore().sweep();
    for (const row of chatStore().waiting()) {
      const key = sessionKey(row.task_id, row.terminal_id);
      if (now - row.at <= terminalRestore.CONTINUE_MAX_AGE_MS && !wanted.some(item => item.key === key)
        && isListedTerminal(row.task_id, row.terminal_id) && isChatRow(row.task_id, row.terminal_id)) queued.push({ key, taskId: row.task_id, id: row.terminal_id, queueOnly: true });
    }
  } catch (error) { console.warn(`[terminal] the waiting messages of Claude chats could not be read: ${error.message}`); }
  const give = ({ key, taskId, id, queueOnly }) => {
    if (stopping) return;
    if (queueOnly) {
      try { chats().resumeQueue(taskId, id); } catch (error) { console.warn(`[terminal] the waiting messages of ${key} were not sent: ${error.message}`); }
      return notifyActivity();
    }
    let failure = null;
    try {
      const chat = chats().get(taskId, id);
      if (chat && (chat.live || chat.turn)) failure = 'the session was used meanwhile';
      else chats().submit(taskId, id, { id: crypto.randomUUID(), text: terminalRestore.CONTINUE_TEXT }, 'restart');
    } catch (error) { failure = String(error.message).slice(0, 200); }
    restartReport.set(key, failure ? 'not_continued' : 'continued', failure);
    notifyActivity();
    restartChanged();
  };
  return [...queued, ...wanted].reduce((previous, item, index) => previous.then(() => new Promise(resolve => {
    const timer = setTimer(() => { give(item); resolve(); }, index ? intervalMs : 0);
    if (timer && timer.unref) timer.unref();
  })), Promise.resolve());
}

// Called once by server.js when the server listens and the hook endpoint and the T-Attention terminal tokens are set. Never throws, never runs twice
// in one process, and starts nothing itself before the next turn of the event loop. Answers { remembered, restoring, waiting, skipped, done }.
// `options` are for tests: now, intervalMs, setTimer, clearTimer, log, limit, enabled (the continue switch), continues (continueTuning).
function restoreSessions(options = {}) {
  if (restoreSummary) return restoreSummary;
  const log = options.log || (line => console.log(line));
  const empty = { remembered: 0, restoring: 0, waiting: 0, skipped: {}, done: Promise.resolve({ started: 0, running: 0, failed: 0 }) };
  restoreSummary = empty;
  if (stopping) return restoreSummary;
  try {
    const now = options.now ?? Date.now();
    const entries = [...liveMap()].map(([key, lastUsed]) => {
      const cut = key.indexOf(':');
      return { key, task: Number(key.slice(0, cut)), id: key.slice(cut + 1), lastUsed };
    });
    const plan = terminalRestore.planRestore(entries, { now, check: restoreCheck, limit: options.limit });
    // What can never be restored is forgotten; what is over the limit stays remembered (it is tried again at the next restart, until it is 7 days old).
    let pruned = false;
    const pruneTurn = key => { if (turnMap().delete(key)) pruned = true; };
    if (plan.forget.length) { for (const key of plan.forget) { liveMap().delete(key); pruneTurn(key); } saveLive(); }
    // The remembered turns: only those of remembered terminals count; the terminals over the limit are reported without a shell.
    if (options.continues) continueTuning = { ...continueTuning, ...options.continues };
    restartReport = terminalRestore.createRestartReport({ bootId, now, enabled: options.enabled ?? continueEnabled(), carried: readStoredUnsettled(now), onChange: saveUnsettled });
    // The reminder task: the one of an earlier boot is closed now, this boot's is made when the restore has ended.
    restartReminder = options.reminder === undefined ? require('../services/restart-reminder').createRestartReminder() : options.reminder;
    if (restartReminder) restartReminder.replaceOlder(bootId);
    // The turns of Claude chats have no shell: they are decided on their own.
    const chatTurns = [...turnMap()].filter(([key]) => { const cut = key.indexOf(':'); return isChatRow(Number(key.slice(0, cut)), key.slice(cut + 1)); });
    const chatKeys = new Set(chatTurns.map(([key]) => key));
    for (const key of [...turnMap().keys()]) if (!liveMap().has(key) && !chatKeys.has(key)) pruneTurn(key);
    for (const entry of plan.over) {
      const decision = terminalRestore.decideContinue(turnMap().get(entry.key), { now, enabled: restartReport.enabled, resumable: false });
      if (!decision.outcome) continue;
      const left = turnMap().get(entry.key);
      restartReport.add(entry.key, decision.outcome, decision.reason || 'left for a page to open', { at: left.at, subagents: Boolean(left.subagents) });
      pruneTurn(entry.key);
    }
    for (const entry of plan.restore) if (turnMap().has(entry.key)) turnHold.add(entry.key);
    if (pruned) turnsChanged();
    restoring = terminalRestore.runRestore(plan.restore, startRestored, { intervalMs: options.intervalMs, setTimer: options.setTimer, clearTimer: options.clearTimer, log: line => console.warn(line) });
    const chatsDone = continueChats(chatTurns, { ...options, now });
    Promise.all([restoring.done, chatsDone]).then(() => { for (const key of [...turnHold]) releaseTurn(key); if (restartReport) restartReport.finish(); saveUnsettled(); notifyActivity(); restartChanged(); }, () => {});
    const skipped = Object.entries(plan.skipped).map(([reason, count]) => `${count} ${reason}`).join(', ');
    log(`[terminal] restore: ${entries.length} remembered, ${plan.restore.length} to restore (newest first, one every ${(options.intervalMs ?? terminalRestore.START_INTERVAL_MS) / 1000} s), ${plan.waiting} left for a page to open (over the limit of ${options.limit ?? terminalRestore.MAX_RESTORED})${skipped ? `, skipped: ${skipped}` : ''}`);
    restoreSummary = { remembered: entries.length, restoring: plan.restore.length, waiting: plan.waiting, skipped: plan.skipped, done: restoring.done, chats: chatsDone };
  } catch (error) {
    console.warn(`[terminal] restore failed: ${error.message}`);
  }
  return restoreSummary;
}

// On server exit (signal, update restart): end every terminal's foreground job (see endShells), then the shells; the shells of terminals
// closed a moment ago that still wait for the reaper are included. Synchronous, so it works inside process.on('exit'); idempotent and
// never throws.
function shutdownTerminals() {
  stopping = true;
  clearInterval(liveTimer);
  liveTimer = null;
  if (restoring) restoring.cancel();
  for (const pending of [...continues.values()]) { try { pending.handle.cancel(); } catch { /* ended */ } }
  try { refreshTurnsAtStop(); } catch { /* the database is closed */ }
  try { flushLive(); } catch { /* the database is closed */ }
  try {
    const live = [...sessions.values(), ...ending, ...dying];
    agentRenames.stop();
    sessions.clear();
    ending.clear();
    dying.clear();
    reapSync(live.map(session => session.pty && session.pty.pid));
    for (const session of live) { for (const timer of session.hangUpTimers || []) clearTimeout(timer); try { session.pty.kill(); } catch {} }
    // A shell that was still starting can miss that SIGHUP (hangUp): asked again, then killed, before the process goes.
    hangUpSync(live.filter(session => !session.exited).map(session => session.pty && session.pty.pid));
  } catch {}
  try { if (notebookKernels) notebookKernels.shutdown(); } catch {}
  try { if (chatHost) chatHost.dispose(); } catch {}
  // The scripts that run in the background end with the server: SIGTERM to each process group, SIGKILL for what is left a moment later.
  try { require('../services/background-script').getBackgroundRuns().killAll(); } catch {}
}

module.exports = { reportChatPresence, chatProgress, chats, setChatHost, chatAdapter, isChatRow, claudeBackendSettings, terminalBackend, restoreSessions, markStopping, setForgetTimer, INITIAL_COMMAND_MAX, terminalLaunch, terminalShell, onAgentTurnEnd, onActivityChanged, onTerminalInput, clockSnapshot, onTerminalEnded, runningAgents, endAttentionToken, setNotebookKernels, notifyActivity, activityExtra, browserCallOf, namingSnapshot, isNotebookRow, offerLink, offerCopy, terminalWorkDir, shutdownTerminals, setHookEndpoint, setAttentionTerminals, attentionEnv, reportHook, verifyHookToken, activitySnapshot, waitingKindSnapshot, subagentSnapshot, backgroundSnapshot, serveActivityStream, acknowledgeActivity, controlSession, handleWs, listTerminals, createTerminal, listAgentSessions, reopenCommand, renameTerminal, patchTerminal, terminalStartCommand, terminalCwd, assertTerminal, closeTaskTerminals, liveTerminalIds, updateIdleTerminals, setTerminalOrder, forgetTerminalOrder, isTerminalForeground, isLocalTerminal, presenceSnapshot, terminalInfo, terminalProgram, sendToTerminal, liveTerminalActivity, liveAgentSessions, interruptTerminal, promptState, awaitingAnswer, sendPrompt, takesInput, promptNotReady, setInputBoxStableMs, onTerminalDeleted, deliverySessions, terminalAgentSession, terminalSince, runScript, runBackgroundScript, liveScriptLog, scheduleEnv, scriptTaskState, removeScriptTerminal, terminalNames, agentBackendSettings, terminalBackends, switchSessionUi, switchBackend, restartReportView, restartDetail, continueInterrupted };

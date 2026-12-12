#!/usr/bin/env node
// T-Attention listener for Claude Code: one task per Claude session (external_ref 'claude:<session_id>').
// Claude Code runs this as a command hook with the hook JSON on stdin (hook_event_name, session_id, cwd, ...).
// It must never block or break Claude: it prints nothing, gives up after about 2 s, always exits 0, writes errors to
// <data folder>/listeners/claude.log, and does nothing without a config (lib/attention-client.js resolveConfig).
// Besides the status it fills the task's `context` (goal, latest prompt, last reply, what is pending, changed files,
// branch, resume command), sends one `activity` per event for the timeline, and on a transition to waiting_user or
// review an `excerpt` (the last ~8 KiB of readable transcript text; the server never stores it).
// <data folder>/listeners/claude-state/<session>.json remembers the last status this hook set, the turn count and the
// tool of a pending permission dialog, whether a Stop was held back for sub-agents in this turn, so the tool hooks (PostToolUse, PostToolUseFailure: every tool call) only
// make a request after a prompt left the task waiting_user, and PermissionRequest never makes one.
// Mapping: see "T-Attention: CLI and Claude listener" in docs/design/attention-cli-and-listener.md and plugins/README.md.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const BUDGET_MS = Number(process.env.TA_ATTENTION_HOOK_TIMEOUT_MS) > 0 ? Number(process.env.TA_ATTENTION_HOOK_TIMEOUT_MS) : 2000;
const GIT_TIMEOUT_MS = 1500;
// Tool events carry the tool output, which can be large; past this the event is skipped without a log line.
const MAX_INPUT = 16 * 1024 * 1024;
const MAX_LOG = 256 * 1024;
const TITLE_MAX = 80;
const REASON_MAX = 500;
const TEXT_MAX = 2000;
const PENDING_MAX = 1000;
const ACTIVITY_MAX = 500;
const EXCERPT_BYTES = 8 * 1024;
const TRANSCRIPT_TAIL_BYTES = 256 * 1024;
const FILES_MAX = 50;
const PENDING_TOOL_FRESH_MS = 2 * 60 * 1000;
const STATE_MAX_AGE_MS = 2 * 24 * 60 * 60 * 1000;
const TOOL_EVENTS = new Set(['PostToolUse', 'PostToolUseFailure']);
// Notification types that mean Claude waits for the user (Claude Code 2.1.x). idle_prompt is left out on purpose:
// it fires after a finished turn has waited, and the task is already in review then.
const WAITING_TYPES = new Set(['permission_prompt', 'elicitation_dialog', 'elicitation_url_dialog', 'agent_needs_input', 'worker_permission_prompt']);
const PERMISSION_TYPES = new Set(['permission_prompt', 'worker_permission_prompt']);
// Tools that stop for the person without a Notification (Claude Code 2.1.x): a question to answer and the plan to approve. Their PreToolUse
// makes the task waiting_user, their PostToolUse (the answer) brings it back to working. "Two waiting kinds" in docs/design/terminals.md.
const WAITING_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);
// Claude Code 2.1.x runs UserPromptSubmit for the message that wakes a session when a background task ends. It is not the user's prompt.
const WAKE_UP_PROMPT = /^\s*(?:<system-reminder>[\s\S]*?)?<task-notification>/;

const exit = () => process.exit(0);

let client = null;
try { client = require('../../../lib/attention-client'); } catch { client = null; }
// Node built-ins only, and installed with this file like lib/attention-client.js.
let agentSessions = null;
try { agentSessions = require('../../../lib/agent-sessions'); } catch { agentSessions = null; }

function log(message) {
  try {
    if (!client) return;
    const dir = path.join(client.dataHome(), 'listeners');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, 'claude.log');
    try { if (fs.statSync(file).size > MAX_LOG) fs.renameSync(file, `${file}.1`); } catch { /* no log yet */ }
    fs.appendFileSync(file, `${new Date().toISOString()} ${message}\n`, { mode: 0o600 });
  } catch { /* logging must never fail the hook */ }
}

// ---------- older hook entry ----------
// The current listener entry of rules/claude/settings.json runs `TA_ATTENTION_ENTRY=2 node <hook>` (it also accepts $TA_ATTENTION_HOOK).
// The install (`t-attention login`, pair, `ta`) merges it into the Claude settings file (`$CLAUDE_CONFIG_DIR/settings.json`, the
// managed home of a T-Agent session, else ~/.claude) next to an older entry synced before, and Claude Code then runs both for one event. A run
// without the mark is the older entry: it does nothing when the same event in the user's Claude settings also has the current entry.
function supersededEntry(eventName) {
  if (process.env.TA_ATTENTION_ENTRY === '2') return false;
  try {
    const dir = String(process.env.CLAUDE_CONFIG_DIR || '').trim() || path.join(os.homedir(), '.claude');
    const settings = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
    const groups = settings && settings.hooks && Array.isArray(settings.hooks[eventName]) ? settings.hooks[eventName] : [];
    return groups.some(group => group && Array.isArray(group.hooks) && group.hooks.some(hook => hook && typeof hook.command === 'string' && hook.command.includes('TA_ATTENTION_ENTRY=2')));
  } catch {
    return false;
  }
}

// ---------- session state ----------
function stateDir() {
  return path.join(client.dataHome(), 'listeners', 'claude-state');
}

function stateFile(sessionId) {
  const id = String(sessionId);
  const name = /^[A-Za-z0-9._-]{1,128}$/.test(id) && !id.startsWith('.') ? id : crypto.createHash('sha256').update(id).digest('hex');
  return path.join(stateDir(), `${name}.json`);
}

function readState(sessionId) {
  try {
    const state = JSON.parse(fs.readFileSync(stateFile(sessionId), 'utf8'));
    return state && typeof state === 'object' ? state : null;
  } catch {
    return null;
  }
}

function writeState(sessionId, patch) {
  try {
    fs.mkdirSync(stateDir(), { recursive: true, mode: 0o700 });
    const file = stateFile(sessionId);
    const next = { ...(readState(sessionId) || {}), ...patch, at: new Date().toISOString() };
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(next), { mode: 0o600 });
    fs.renameSync(temp, file);
    pruneStates();
  } catch (error) {
    log(`state ${sessionId}: ${error && error.message}`);
  }
}

function dropState(sessionId) {
  try { fs.unlinkSync(stateFile(sessionId)); } catch { /* already gone */ }
}

// Sessions that ended without SessionEnd (a crash, a closed terminal) leave a file behind; drop those older than 2 days.
function pruneStates(now = Date.now()) {
  let names;
  try { names = fs.readdirSync(stateDir()); } catch { return; }
  for (const name of names) {
    const file = path.join(stateDir(), name);
    try { if (now - fs.statSync(file).mtimeMs > STATE_MAX_AGE_MS) fs.unlinkSync(file); } catch { /* raced with another hook */ }
  }
}

// ---------- text helpers ----------
function clip(text, max) {
  const chars = Array.from(String(text || ''));
  return chars.length > max ? `${chars.slice(0, max - 3).join('')}...` : chars.join('');
}

function oneLine(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

function fallbackTitle(event) {
  const folder = event.cwd ? path.basename(String(event.cwd)) : '';
  return folder ? `Claude session in ${folder}` : 'Claude session';
}

// The first prompt names the task; prompts that are only a slash command or empty use the fallback.
function titleFrom(event) {
  const prompt = oneLine(event.prompt);
  return prompt ? clip(prompt, TITLE_MAX) : fallbackTitle(event);
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

// What a tool is about to do, in one string: the Bash command, else the path or URL, else its input as JSON.
function commandOf(input) {
  if (!input || typeof input !== 'object') return '';
  for (const key of ['command', 'file_path', 'notebook_path', 'url', 'path', 'pattern', 'query']) {
    if (typeof input[key] === 'string' && input[key].trim()) return clip(input[key].trim(), PENDING_MAX);
  }
  try { return clip(JSON.stringify(input), PENDING_MAX); } catch { return ''; }
}

// T-Agent terminals set TA_HOOK_URL=<server>/hooks/terminal-activity?task=<id>&terminal=<id> (routes/terminal.js). Only ids T-Agent can have are
// kept (a task number, a terminal id of routes/terminal.js: letters, digits, '_' and '-', at most 64), so the core never cuts one (64 characters).
const TASK_ID = /^\d{1,15}$/;
const TERMINAL_ID = /^[a-zA-Z0-9_-]{1,64}$/;
function tagentFrom(env = process.env) {
  if (!env.TA_HOOK_URL) return null;
  try {
    const url = new URL(env.TA_HOOK_URL);
    const task = url.searchParams.get('task');
    const terminal = url.searchParams.get('terminal');
    return task && terminal && TASK_ID.test(task) && TERMINAL_ID.test(terminal) ? { task_id: task, terminal_id: terminal } : null;
  } catch {
    return null;
  }
}

// ---------- git (time-boxed) ----------
// The branch comes from .git/HEAD (no process); a worktree's .git file points at its git dir.
function branchOf(cwd) {
  if (!cwd) return '';
  let dir = path.resolve(String(cwd));
  for (let depth = 0; depth < 40; depth += 1) {
    const dotGit = path.join(dir, '.git');
    let stat = null;
    try { stat = fs.statSync(dotGit); } catch { /* not here */ }
    if (stat) {
      try {
        let gitDir = dotGit;
        if (stat.isFile()) {
          const match = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, 'utf8'));
          if (!match) return '';
          gitDir = path.resolve(dir, match[1].trim());
        }
        const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
        const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(head);
        return clip(ref ? ref[1] : head.slice(0, 12), 200);
      } catch {
        return '';
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) return '';
    dir = parent;
  }
  return '';
}

// Changed files of the session folder against HEAD: [{path, added, deleted}] or null (not a repo, no git, too slow).
function changedFiles(cwd, timeoutMs = GIT_TIMEOUT_MS) {
  if (!cwd) return Promise.resolve(null);
  return new Promise(resolve => {
    let child;
    let done = false;
    const finish = value => { if (!done) { done = true; clearTimeout(timer); resolve(value); } };
    // Our own timer: a child of git that keeps the pipe open would otherwise delay the callback past the timeout.
    const timer = setTimeout(() => { try { child && child.kill('SIGKILL'); } catch { /* gone */ } finish(null); }, Math.max(50, timeoutMs));
    try {
      child = execFile('git', ['-C', String(cwd), 'diff', '--numstat', 'HEAD'], {
        timeout: Math.max(50, timeoutMs), killSignal: 'SIGKILL', maxBuffer: 1024 * 1024, windowsHide: true,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
      }, (error, stdout) => {
        if (error) { finish(null); return; }
        const files = [];
        for (const line of String(stdout).split('\n')) {
          const match = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line);
          if (!match) continue;
          files.push({ path: clip(match[3], 300), added: match[1] === '-' ? 0 : Number(match[1]), deleted: match[2] === '-' ? 0 : Number(match[2]) });
          if (files.length >= FILES_MAX) break;
        }
        finish(files);
      });
    } catch {
      finish(null);
      return;
    }
    child.on('error', () => finish(null));
  });
}

// ---------- transcript (tail only) ----------
function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(block => block && block.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n');
}

// Reads at most the last 256 KiB of the JSONL transcript and returns {excerpt, lastTool}: the readable user and
// assistant text (newest last, at most 8 KiB, whole lines cut from the start) and the last tool_use {name, input}.
// Tool results, meta lines and command wrappers (<command-name>, <system-reminder>, ...) are skipped.
function readTranscript(file) {
  const out = { excerpt: '', lastTool: null };
  if (!file || !String(file).endsWith('.jsonl')) return out;
  let fd;
  try {
    fd = fs.openSync(String(file), 'r');
    const { size } = fs.fstatSync(fd);
    const length = Math.min(size, TRANSCRIPT_TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, size - length);
    let lines = buffer.toString('utf8').split('\n');
    if (length < size) lines = lines.slice(1); // the first line is cut
    const parts = [];
    let bytes = 0;
    for (let i = lines.length - 1; i >= 0 && bytes < EXCERPT_BYTES; i -= 1) {
      const line = lines[i];
      if (!line || line[0] !== '{') continue;
      let entry;
      try { entry = JSON.parse(line); } catch { continue; }
      if (!entry || (entry.type !== 'user' && entry.type !== 'assistant') || entry.isMeta || !entry.message) continue;
      const content = entry.message.content;
      if (entry.type === 'assistant' && !out.lastTool && Array.isArray(content)) {
        const tool = [...content].reverse().find(block => block && block.type === 'tool_use' && block.name);
        if (tool) out.lastTool = { name: String(tool.name), input: tool.input };
      }
      const text = textOf(content).replace(/\n{3,}/g, '\n\n').trim();
      if (!text || text.startsWith('<')) continue;
      const piece = `${entry.type === 'user' ? 'User' : 'Claude'}: ${clip(text, TEXT_MAX)}`;
      parts.unshift(piece);
      bytes += Buffer.byteLength(piece) + 2;
    }
    // Each piece is at most 2000 characters (< 8 KiB), so dropping whole pieces from the start is enough.
    while (parts.length > 1 && Buffer.byteLength(parts.join('\n\n')) > EXCERPT_BYTES) parts.shift();
    let excerpt = parts.join('\n\n');
    if (Buffer.byteLength(excerpt) > EXCERPT_BYTES) excerpt = '';
    out.excerpt = excerpt;
  } catch {
    /* unreadable transcript: no excerpt */
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* ignore */ } }
  }
  return out;
}

// The sub-agents of this session that still run, from their log files next to the transcript (<dir>/<session>.jsonl ->
// <dir>/<session>/subagents). Counted from the logs, never kept in the session state: hooks run at the same time and would lose updates.
function runningSubagents(transcriptPath, now = Date.now()) {
  if (!agentSessions || typeof transcriptPath !== 'string' || !transcriptPath.endsWith('.jsonl')) return 0;
  return agentSessions.runningSubagentsIn(path.join(transcriptPath.slice(0, -'.jsonl'.length), 'subagents'), now);
}

// All the background work of this session that still runs: { subagents, shells, monitors, tasks }. The sub-agents as above; the background commands, tasks and
// monitors from the transcript itself ("Running background work" in docs/design/attention-cli-and-listener.md, lib/agent-sessions.js). The start of the Claude
// process (this hook runs inside it) is asked only when something is open, so a command that ended before this process started is not counted.
function runningBackground(transcriptPath, now = Date.now(), processStartedAt = () => (agentSessions ? agentSessions.claudeProcessStartedAt(process.ppid, now) : null)) {
  const out = { subagents: runningSubagents(transcriptPath, now), shells: 0, monitors: 0, tasks: 0 };
  if (agentSessions && typeof transcriptPath === 'string' && transcriptPath.endsWith('.jsonl')) {
    Object.assign(out, agentSessions.runningBackgroundIn(transcriptPath, { now, processStartedAt }));
  }
  return out;
}

// The timeline note of a held Stop. Sub-agents alone keep their old words; with any other kind the note names each kind and its count. Fixed text with only
// numbers varying, so the Chinese page translates it from a few templates (public/js/i18n-zh-extra.js).
const BACKGROUND_KINDS = [['subagents', 'sub-agents'], ['shells', 'background commands'], ['tasks', 'background tasks'], ['monitors', 'monitors']];
function waitingNote(background) {
  const counts = typeof background === 'number' ? { subagents: background } : (background || {});
  const present = BACKGROUND_KINDS.filter(([key]) => counts[key] > 0);
  if (present.length === 1 && present[0][0] === 'subagents') return `Waiting for ${counts.subagents} sub-agent${counts.subagents === 1 ? '' : 's'}`;
  return `Waiting for background work: ${present.map(([key, label]) => `${label} ${counts[key]}`).join(', ')}`;
}
const backgroundTotal = background => (typeof background === 'number' ? background : BACKGROUND_KINDS.reduce((sum, [key]) => sum + (Number(background && background[key]) || 0), 0));

// The questions of an AskUserQuestion call ({ questions: [{ question, header, options }] }), one line, joined; '' when there are none.
function questionText(input) {
  const questions = input && Array.isArray(input.questions) ? input.questions : [];
  return questions.map(item => oneLine(item && (item.question || item.header))).filter(Boolean).join(' / ');
}

// ---------- event mapping ----------
function meta(event) {
  const out = { host: os.hostname() };
  if (event.cwd) out.cwd = String(event.cwd);
  return out;
}

function sessionInfo(event) {
  const resume = event.cwd ? `cd ${shellQuote(event.cwd)} && claude --resume ${event.session_id}` : `claude --resume ${event.session_id}`;
  return { agent: 'claude', id: String(event.session_id), resume };
}

// Returns null for an event that changes nothing, else
// {kind: 'upsert' | 'resume' | 'session-end', body, context, activity, title, transition, files}.
// transition: the task enters waiting_user or review (then the excerpt is sent); files: run git diff.
// background: the work still running at a Stop (see runningBackground; a number is a count of sub-agents).
function plan(event, state = null, now = new Date(), background = 0) {
  const previous = state && state.status;
  const at = now.toISOString();
  switch (event.hook_event_name) {
    case 'UserPromptSubmit': {
      const prompt = String(event.prompt || '').trim();
      const turns = (Number(state && state.turns) || 0) + 1;
      // A real prompt starts a new turn. A wake-up continues the turn that waits for its sub-agents, so a held Stop stays remembered.
      const turnState = WAKE_UP_PROMPT.test(prompt) ? {} : { held_stop: false };
      const context = {
        latest_prompt: clip(prompt, TEXT_MAX), turn_started_at: at, turns, pending: null,
        cwd: event.cwd ? String(event.cwd) : undefined, host: os.hostname(), branch: branchOf(event.cwd) || undefined,
        session: sessionInfo(event), tagent: tagentFrom(),
      };
      if (!state || !state.goal) context.goal = clip(prompt, TEXT_MAX) || undefined;
      if (!state || !state.started_at) context.started_at = at;
      return {
        kind: 'upsert', title: titleFrom(event), transition: false, files: false,
        body: { status: 'working', attention_reason: null, meta: meta(event) }, context,
        activity: { kind: 'prompt', text: clip(oneLine(prompt) || '(empty prompt)', ACTIVITY_MAX) },
        state: { status: 'working', turns, goal: Boolean(prompt) || Boolean(state && state.goal), started_at: (state && state.started_at) || at, pending: null, ...turnState },
      };
    }
    case 'PreToolUse': {
      const tool = String(event.tool_name || '');
      if (!WAITING_TOOLS.has(tool)) return null;
      const question = tool === 'AskUserQuestion';
      const text = clip(question ? questionText(event.tool_input) || 'Claude has a question for you' : 'Review the plan', PENDING_MAX);
      const pending = question ? { kind: 'question', text } : { kind: 'permission', text, tool };
      return {
        // No git diff here: the dialog shows only after this hook has finished.
        kind: 'upsert', title: fallbackTitle(event), transition: previous !== 'waiting_user', files: false,
        body: { status: 'waiting_user', attention_reason: clip(text, REASON_MAX) },
        context: { pending, branch: branchOf(event.cwd) || undefined },
        activity: { kind: pending.kind, text: clip(oneLine(text), ACTIVITY_MAX) },
        state: { status: 'waiting_user', pending, tool_wait: { tool, at } },
      };
    }
    case 'Notification': {
      const type = event.notification_type;
      if (type && !WAITING_TYPES.has(type)) return null;
      // The tool's own words (the question, "Review the plan") are better than the Notification of the same dialog.
      const toolWait = state && state.tool_wait;
      if (previous === 'waiting_user' && toolWait && now - new Date(toolWait.at) < PENDING_TOOL_FRESH_MS) return null;
      const text = clip(String(event.message || event.title || 'Claude is waiting for you').trim(), PENDING_MAX);
      const kind = PERMISSION_TYPES.has(type) ? 'permission' : 'question';
      const pending = { kind, text };
      const known = state && state.pending_tool;
      if (kind === 'permission' && known && now - new Date(known.at) < PENDING_TOOL_FRESH_MS) {
        pending.tool = known.tool;
        if (known.command) pending.command = known.command;
      }
      return {
        kind: 'upsert', title: fallbackTitle(event), transition: previous !== 'waiting_user', files: previous !== 'waiting_user',
        body: { status: 'waiting_user', attention_reason: clip(text, REASON_MAX) },
        context: { pending, branch: branchOf(event.cwd) || undefined },
        activity: { kind, text: clip(pending.command ? `${text}: ${oneLine(pending.command)}` : text, ACTIVITY_MAX) },
        state: { status: 'waiting_user', pending },
      };
    }
    case 'Stop': {
      const last = String(event.last_assistant_message || '').trim();
      // Background work still runs (sub-agents, commands, tasks, monitors): this is not the end of the work. Claude Code wakes the session when one finishes,
      // and the Stop after the last one goes to review, so the user is told once. The status stays working, so no notifier or page reminder fires.
      if (backgroundTotal(background) > 0) {
        return {
          kind: 'upsert', title: fallbackTitle(event), transition: false, files: false,
          body: { status: 'working', attention_reason: null },
          context: { last_reply: clip(last, TEXT_MAX) || undefined, pending: null, branch: branchOf(event.cwd) || undefined },
          activity: { kind: 'note', text: waitingNote(background) },
          state: { status: 'working', pending: null, pending_tool: null, held_stop: true },
        };
      }
      return {
        kind: 'upsert', title: fallbackTitle(event), transition: previous !== 'review', files: true,
        // plain_turn_end: this review ends a turn that never waited for sub-agents, so the page shows no in-page notice for it. It is sent only here
        // and belongs to this one update (the server publishes it on the change and does not store it).
        body: { status: 'review', attention_reason: last ? clip(last, REASON_MAX) : null, ...(state && state.held_stop ? {} : { plain_turn_end: true }) },
        context: { last_reply: clip(last, TEXT_MAX) || undefined, pending: null, branch: branchOf(event.cwd) || undefined },
        activity: { kind: 'turn_end', text: clip(oneLine(last) || 'The turn ended', ACTIVITY_MAX) },
        state: { status: 'review', pending: null, pending_tool: null, held_stop: false },
      };
    }
    case 'StopFailure': {
      const details = oneLine(event.error_details);
      const reason = clip(`API error: ${event.error || 'unknown'}${details ? ` (${details})` : ''}`, REASON_MAX);
      const last = String(event.last_assistant_message || '').trim();
      return {
        kind: 'upsert', title: fallbackTitle(event), transition: false, files: true,
        body: { status: 'failed', attention_reason: reason },
        context: { pending: { kind: 'error', text: clip(reason, PENDING_MAX) }, last_reply: clip(last, TEXT_MAX) || undefined, branch: branchOf(event.cwd) || undefined },
        activity: { kind: 'error', text: clip(reason, ACTIVITY_MAX) },
        state: { status: 'failed', pending_tool: null },
      };
    }
    case 'PostToolUse':
    case 'PostToolUseFailure':
      // Claude goes on after the user answered: back to working. Only reached when the state says waiting_user.
      return {
        kind: 'resume', body: { status: 'working', attention_reason: null }, context: { pending: null },
        activity: { kind: 'resumed', text: clip(event.tool_name ? `Claude continued (${event.tool_name})` : 'Claude continued', ACTIVITY_MAX) },
        state: { status: 'working', pending: null, pending_tool: null, tool_wait: null },
      };
    case 'SessionEnd':
      return { kind: 'session-end', activity: { kind: 'session_end', text: clip(`Session ended${event.reason ? ` (${event.reason})` : ''}`, ACTIVITY_MAX) } };
    default:
      return null;
  }
}

function dropUndefined(object) {
  const out = {};
  for (const [key, value] of Object.entries(object)) if (value !== undefined) out[key] = value;
  return out;
}

// Adds the excerpt and, for a permission without a known tool, the transcript's last tool_use.
function withTranscript(event, body) {
  const { excerpt, lastTool } = readTranscript(event.transcript_path);
  if (excerpt) body.excerpt = excerpt;
  const pending = body.context && body.context.pending;
  if (pending && pending.kind === 'permission' && !pending.tool && lastTool) {
    pending.tool = clip(lastTool.name, 200);
    const command = commandOf(lastTool.input);
    if (command) pending.command = command;
  }
}

async function handle(event, api, deadline, state) {
  const step = plan(event, state, new Date(), event.hook_event_name === 'Stop' ? runningBackground(event.transcript_path) : 0);
  if (!step) return;
  // Written before the request: a held Stop whose update fails must still count, or the review after the sub-agents would lose its notice.
  if (step.state && step.state.held_stop) writeState(event.session_id, { held_stop: true });
  const ref = `claude:${event.session_id}`;
  const opts = { deadline };
  const gitBudget = () => Math.min(GIT_TIMEOUT_MS, Math.max(50, deadline - Date.now() - 300));

  if (step.kind === 'session-end') {
    dropState(event.session_id);
    const found = await api.getByRef(ref, opts);
    const item = found && found.item;
    if (!item) return;
    // Only a session that still looks busy goes to review; review, done, failed and cancelled stay as they are.
    if (item.status === 'working' || item.status === 'waiting_user') {
      const files = await changedFiles(event.cwd, gitBudget());
      const body = { status: 'review', source: 'claude', activity: step.activity, context: dropUndefined({ pending: null, files: files || undefined }) };
      withTranscript(event, body);
      await api.update(item.id, body, opts);
    } else {
      await api.update(item.id, { source: 'claude', activity: step.activity }, opts);
    }
    return;
  }

  const body = { ...step.body, source: 'claude', activity: step.activity, context: dropUndefined(step.context) };
  if (step.kind === 'resume') {
    try {
      await api.upsertByRef(ref, body, opts);
    } catch (error) {
      // The task is gone (400: it cannot be created without a title): forget the session instead of creating it.
      if (error && error.kind === 'invalid' && error.status === 400) { dropState(event.session_id); return; }
      throw error;
    }
    writeState(event.session_id, step.state);
    return;
  }

  // The lookup and git run side by side; the title (and the session identity) are sent only when the task is created.
  const [existing, files] = await Promise.all([
    api.getByRef(ref, opts),
    step.files ? changedFiles(event.cwd, gitBudget()) : Promise.resolve(null),
  ]);
  if (files) body.context.files = files;
  if (step.transition) withTranscript(event, body);
  const createBody = () => {
    const context = { ...body.context };
    if (!context.session) context.session = sessionInfo(event);
    if (!context.started_at) context.started_at = new Date().toISOString();
    if (!context.cwd && event.cwd) context.cwd = String(event.cwd);
    if (!context.host) context.host = os.hostname();
    if (context.tagent === undefined) context.tagent = tagentFrom();
    return { ...body, meta: body.meta || meta(event), context, title: step.title };
  };
  try {
    await api.upsertByRef(ref, existing ? body : createBody(), opts);
  } catch (error) {
    // Deleted between the lookup and the update (400: no title for a create): send it again with one.
    if (existing && error && error.kind === 'invalid' && error.status === 400) await api.upsertByRef(ref, createBody(), opts);
    else throw error;
  }
  writeState(event.session_id, { ...step.state, started_at: (state && state.started_at) || step.state.started_at || new Date().toISOString() });
}

function main() {
  const hardStop = setTimeout(exit, BUDGET_MS + 500);
  process.on('uncaughtException', error => { log(`uncaught: ${error && error.message}`); exit(); });
  process.on('unhandledRejection', error => { log(`unhandled: ${error && error.message}`); exit(); });
  if (!client) exit();
  if (process.env.TA_ATTENTION_LISTENER === '0') exit();
  const config = client.resolveConfig();
  if (!config.url || !config.token) exit();
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => {
    input += chunk;
    if (input.length > MAX_INPUT) exit();
  });
  process.stdin.on('error', exit);
  process.stdin.on('end', async () => {
    let event;
    try { event = JSON.parse(input); } catch { log('hook input is not JSON; ignored'); exit(); return; }
    if (!event || typeof event !== 'object' || !event.session_id || !event.hook_event_name) { exit(); return; }
    if (supersededEntry(event.hook_event_name)) { exit(); return; }
    const state = readState(event.session_id);
    if (TOOL_EVENTS.has(event.hook_event_name) && (!state || state.status !== 'waiting_user')) { exit(); return; }
    if (event.hook_event_name === 'PermissionRequest') {
      // Runs before the dialog shows, so it only remembers the tool for the permission Notification; no request.
      writeState(event.session_id, { pending_tool: { tool: clip(String(event.tool_name || ''), 200), command: commandOf(event.tool_input), at: new Date().toISOString() } });
      exit();
      return;
    }
    const deadline = Date.now() + BUDGET_MS;
    try {
      const api = client.createClient({ url: config.url, token: config.token, timeoutMs: BUDGET_MS });
      await handle(event, api, deadline, state);
    } catch (error) {
      log(`${event.hook_event_name} ${event.session_id}: ${error && error.kind ? `${error.kind} ` : ''}${error && error.message}`);
    }
    clearTimeout(hardStop);
    exit();
  });
}

if (require.main === module) main();

module.exports = { WAITING_TOOLS, questionText, supersededEntry, plan, runningSubagents, runningBackground, waitingNote, titleFrom, readTranscript, tagentFrom, branchOf, changedFiles, commandOf, WAITING_TYPES };

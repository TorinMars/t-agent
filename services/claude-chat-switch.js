'use strict';
// "Open as terminal" and "Open as chat" for one Claude session ("Switching between terminal and chat" in docs/design/claude-chat.md). The row stays
// (id, title, order, T-Attention task, Recent entry); only its `ui` changes. One writer at a time: the old way's processes have ended before the new one
// may start, and nothing else starts for the row while the switch runs. routes/terminal.js gives the internals as `deps`.
const fail = (code, statusCode, detail) => Object.assign(new Error(code), { code, statusCode, ...(detail ? { detail } : {}) });
const BUSY_CHAT = 'Claude is working or waiting for your answer. Stop it first, or switch anyway: the turn is then stopped.';
const BUSY_TERMINAL = 'Claude is working or waiting for your answer in the terminal. Wait for it, or switch anyway: the turn is then cut off.';

function createClaudeChatSwitch(deps) {
  const switching = new Set();
  const keyOf = (taskId, id) => `${Number(taskId)}:${id}`;

  async function toTerminal(taskId, id, row, force) {
    const chat = deps.chatState(taskId, id);
    if (chat && chat.busy && !force) throw fail('CHAT_SESSION_BUSY', 409, BUSY_CHAT);
    const saved = await deps.releaseChat(taskId, id);
    deps.setUi(taskId, id, null);
    deps.startTerminal(taskId, id, { ...row, agent_session_id: saved.sessionId || row.agent_session_id }, saved);
    return { ui: 'terminal', changed: true, dropped: saved.dropped };
  }

  async function toChat(taskId, id, row, force) {
    const live = deps.terminalState(taskId, id);
    if (live && live.busy && !force) throw fail('CHAT_SESSION_BUSY', 409, BUSY_TERMINAL);
    if (deps.isBackground(row)) throw fail('CHAT_SWITCH_BACKGROUND', 409, 'This session runs in the background (claude --bg). Attach to it in the terminal and end it first.');
    if (row.fork_from && !deps.hasTranscript(taskId, id, row.agent_session_id)) throw fail('CHAT_SWITCH_FORK_PENDING', 409, 'This forked session has not started yet. Open it in the terminal first.');
    const sessionId = (live && live.sessionId) || row.agent_session_id;
    await deps.endTerminal(taskId, id);
    deps.openChat(taskId, id, sessionId);
    return { ui: 'chat', changed: true, dropped: 0 };
  }

  async function run(taskId, id, body) {
    const { ui, force = false } = body && typeof body === 'object' ? body : {};
    if (!['terminal', 'chat'].includes(ui) || typeof force !== 'boolean') throw fail('INVALID_SESSION_UI', 400);
    const row = deps.row(taskId, id);
    if (!row || row.agent !== 'claude' || !row.agent_session_id) throw fail('CHAT_SWITCH_UNSUPPORTED', 409, 'Only a Claude session can be switched between terminal and chat.');
    if (row.archived) throw fail('TASK_ARCHIVED', 409);
    const current = row.ui === 'chat' ? 'chat' : 'terminal';
    if (current === ui) return { terminal_id: id, ui, changed: false, dropped: 0 };
    const key = keyOf(taskId, id);
    if (switching.has(key)) throw fail('CHAT_SWITCHING', 409, 'This session is being switched.');
    switching.add(key);
    try {
      const result = await (ui === 'terminal' ? toTerminal : toChat)(taskId, id, row, force);
      return { terminal_id: id, ...result };
    } finally {
      switching.delete(key);
      deps.changed();
    }
  }

  return { run, switching: (taskId, id) => switching.has(keyOf(taskId, id)) };
}

module.exports = { createClaudeChatSwitch };

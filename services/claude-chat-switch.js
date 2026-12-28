'use strict';
// "Open as terminal" and "Open as chat" for one Claude session ("Switching between terminal and chat" in docs/design/claude-chat.md). The row stays
// (id, title, order, T-Attention task, Recent entry); only its `ui` changes. One writer at a time: the old way's processes have ended before the new one
// may start, and nothing else starts for the row while the switch runs. routes/terminal.js gives the internals as `deps`.
// A forced switch that cut off a running turn or a waiting request sends SWITCH_CONTINUE_TEXT into the new view, and the answer carries the texts of
// the messages that still waited (`returned`): the page puts them into the session's draft.
const { placeOf, commandName } = require('../lib/chat-command-places');
const fail = (code, statusCode, detail, extra) => Object.assign(new Error(code), { code, statusCode, ...(detail ? { detail } : {}), ...(extra ? { extra } : {}) });
const SWITCH_CONTINUE_TEXT = 'The view was switched and your last turn was cut off. Check what was already done and continue from where you stopped.';
const BUSY_CHAT = 'Claude is working or waiting for your answer. Stop it first, or switch anyway: the turn is then stopped.';
const BUSY_TERMINAL = 'Claude is working or waiting for your answer in the terminal. Wait for it, or switch anyway: the turn is then cut off.';
const BUSY_BACKGROUND = 'Claude has work running in the background. Wait for it, or switch anyway: that work is then stopped.';
const BUSY_UNKNOWN = 'T-Agent cannot tell whether Claude is working in this session. Look at it first, or switch anyway: a running turn is then cut off.';
const TERMINAL_MESSAGES = { waiting: BUSY_TERMINAL, running: BUSY_TERMINAL, background: BUSY_BACKGROUND, unknown: BUSY_UNKNOWN };
// The counts of the background work, on a refusal for it only.
const countsOf = (state, from) => (state === 'background' && from && from.background ? { subagents: from.subagents || 0, shells: from.shells || 0, background: from.background } : {});
// What cannot be read is judged busy: a switch ends processes, so it never runs on a guess.
const judge = read => { try { return read(); } catch (error) { console.warn(`[terminal] the state of a session could not be read before a switch: ${error.message}`); return { busy: true, state: 'unknown' }; } };

function createClaudeChatSwitch(deps) {
  const switching = new Set();
  const keyOf = (taskId, id) => `${Number(taskId)}:${id}`;

  async function toTerminal(taskId, id, row, force) {
    if (deps.rewound?.(taskId, id)) throw fail('CHAT_SWITCH_REWOUND', 409, 'Send a message or undo the rewind before you switch to the terminal.');
    if (deps.unstartedFork?.(taskId, id)) throw fail('CHAT_SWITCH_FORK_PENDING', 409, 'This forked chat has not started yet. Send a message first.');
    const chat = judge(() => deps.chatState(taskId, id));
    // Waiting messages with attachments are asked about even with no process: the switch cannot keep what they carry.
    const attached = (chat && chat.attached) || 0;
    if (chat && (chat.busy || attached) && !force) {
      const queued = chat.returnable ?? chat.queued ?? 0;
      // Waiting messages alone have no state: the question then only says where they go.
      const state = !chat.busy ? null : chat.state === 'unknown' ? 'unknown' : chat.waiting ? 'waiting' : chat.turn ? 'running' : chat.background || !queued ? 'background' : null;
      throw fail('CHAT_SESSION_BUSY', 409, state === 'unknown' ? BUSY_UNKNOWN : BUSY_CHAT, { state, queued, ...(attached ? { attached } : {}), ...countsOf(state, chat) });
    }
    deps.cancelContinue?.(taskId, id);
    const saved = await deps.releaseChat(taskId, id);
    deps.setUi(taskId, id, null);
    deps.startTerminal(taskId, id, { ...row, agent_session_id: saved.sessionId || row.agent_session_id }, saved);
    const returned = saved.returned || [];
    return { ui: 'terminal', changed: true, dropped: saved.dropped, ...(returned.length ? { returned } : {}), ...(saved.lost ? { lost_attachments: saved.lost } : {}), cut: Boolean(saved.cut) };
  }

  async function toChat(taskId, id, row, force) {
    const live = judge(() => deps.terminalState(taskId, id));
    if (live && live.busy && !force) {
      const state = live.state || (live.waiting ? 'waiting' : 'running');
      throw fail('CHAT_SESSION_BUSY', 409, TERMINAL_MESSAGES[state], { state, queued: 0, ...countsOf(state, live) });
    }
    if (deps.isBackground(row)) throw fail('CHAT_SWITCH_BACKGROUND', 409, 'This session runs in the background (claude --bg). Attach to it in the terminal and end it first.');
    if (row.fork_from && !deps.hasTranscript(taskId, id, row.agent_session_id)) throw fail('CHAT_SWITCH_FORK_PENDING', 409, 'This forked session has not started yet. Open it in the terminal first.');
    const sessionId = (live && live.sessionId) || row.agent_session_id;
    deps.cancelContinue?.(taskId, id);
    const carried = deps.terminalSettings?.(taskId, id, sessionId); // before the terminal is gone
    await deps.endTerminal(taskId, id);
    deps.openChat(taskId, id, sessionId, carried);
    return { ui: 'chat', changed: true, dropped: 0, cut: Boolean(live && live.inTurn) };
  }

  async function run(taskId, id, body) {
    const { ui, force = false, auto = false, command } = body && typeof body === 'object' ? body : {};
    // `command`: typed into Claude's input box once the terminal shows it (never sent): only a command that needs the terminal screen.
    if (command !== undefined && (ui !== 'terminal' || placeOf(commandName(command)) !== 'terminal')) throw fail('INVALID_SESSION_UI', 400);
    if (!['terminal', 'chat'].includes(ui) || typeof force !== 'boolean' || typeof auto !== 'boolean' || (auto && (ui !== 'chat' || force))) throw fail('INVALID_SESSION_UI', 400);
    const row = deps.row(taskId, id);
    if (!row || row.agent !== 'claude' || !row.agent_session_id) throw fail('CHAT_SWITCH_UNSUPPORTED', 409, 'Only a Claude session can be switched between terminal and chat.');
    if (row.archived) throw fail('TASK_ARCHIVED', 409);
    const current = row.ui === 'chat' ? 'chat' : 'terminal';
    if (current === ui) return { terminal_id: id, ui, changed: false, dropped: 0 };
    const key = keyOf(taskId, id);
    // `auto`: the page opened the session; nobody asked for a switch. Whatever stands in its way leaves it where it is, without an error.
    const stays = { terminal_id: id, ui: current, changed: false, dropped: 0 };
    if (auto && (switching.has(key) || judge(() => ({ allowed: deps.autoAllowed(taskId, id, row) })).allowed !== true)) return stays;
    if (switching.has(key)) throw fail('CHAT_SWITCHING', 409, 'This session is being switched.');
    switching.add(key);
    let result;
    try {
      result = await (ui === 'terminal' ? toTerminal : toChat)(taskId, id, row, force);
      deps.chose?.(taskId, id);
    } catch (error) {
      if (!auto) throw error;
      // A reason that will not change is named, so that the page turns its control off; a busy session is tried again when it is opened next.
      if (error.code === 'CHAT_SWITCH_BACKGROUND') return { ...stays, refusal: { error: error.code, message: error.detail } };
      if (error.code !== 'CHAT_SESSION_BUSY' && error.code !== 'CHAT_SWITCH_FORK_PENDING') console.warn(`[terminal] the session ${id} stays a terminal: ${error.message}`);
      return stays;
    } finally {
      switching.delete(key);
      deps.changed();
    }
    // Only now: while the switch runs, the host and the terminals take nothing for this session.
    const { cut, ...answer } = result;
    let continued = false;
    if (force && cut && deps.continueTurn) {
      try { continued = Boolean(deps.continueTurn(taskId, id, ui, SWITCH_CONTINUE_TEXT)); } catch (error) { console.warn(`[terminal] the session ${id} could not be continued after the switch: ${error.message}`); }
    }
    if (command !== undefined && answer.changed && !continued && deps.typeCommand) deps.typeCommand(taskId, id, `/${commandName(command)}`);
    return { terminal_id: id, ...answer, ...(continued ? { continued: true } : {}) };
  }

  return { run, switching: (taskId, id) => switching.has(keyOf(taskId, id)) };
}

module.exports = { createClaudeChatSwitch, SWITCH_CONTINUE_TEXT };

'use strict';
// This engine's sessions as `tcli session` sees them ("tcli session" in docs/design/tcli.md): every terminal of the person's tasks with its agent, its state for a
// message (the state the prompt delivery sees: idle, busy, stopped) and when its shell last changed state, and the agent terminals that were deleted while their
// Claude conversation can still be continued. The relay of this engine (routes/tcli-session.js) and the engine route GET /v1/tcli/sessions (routes/engine-v1.js,
// for a linked engine) both list through here, so a session is described the same everywhere.
//
// Entry: { task_id, task_title, task_archived, terminal_id, title, agent: 'claude' | 'shell', state: 'idle' | 'busy' | 'stopped' | 'deleted',
//          resumable? (deleted only: the conversation's transcript is still there), conversation (the Claude conversation id, or null), last_activity (ISO or null),
//          ui? ('chat': shown as a conversation), asking? (true: Claude waits for the person's answer there) }
// Notebook rows are left out (a notebook takes no message).
//
// The deleted ones: a deleted terminal's row is gone, and with it the id of its conversation. routes/terminal.js tells its listeners the conversation of a
// terminal it deletes (onTerminalDeleted); noteDeleted keeps it in system_state `tcli_deleted_sessions_v1` (this machine's own tasks: the newest KEEP_DELETED,
// none older than KEEP_DELETED_MS), so `send <task>:<deleted terminal>` can continue that conversation in a new terminal, as a scheduled prompt does.
const STATE_KEY = 'tcli_deleted_sessions_v1';
const CAPABILITY = 'tcli:sessions'; // GET /v1/tcli/sessions (routes/engine-v1.js)
const KEEP_DELETED = 200;
const KEEP_DELETED_MS = 30 * 24 * 60 * 60 * 1000;
const TERMINAL_ID = /^[A-Za-z0-9_-]{1,64}$/;
const CONVERSATION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{7,80}$/;

const oneLine = (value, max) => String(value || '').replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

// terminals: the parts of routes/terminal.js used here (listTerminals, promptState, terminalSince, deliverySessions), or a fake in the tests.
function createSessionDirectory({ db, terminals = () => require('../routes/terminal'), now = () => Date.now() } = {}) {
  const t = () => (typeof terminals === 'function' ? terminals() : terminals);

  function readDeleted() {
    let list = [];
    try {
      const row = db.prepare('SELECT value FROM system_state WHERE key = ?').get(STATE_KEY);
      const parsed = row ? JSON.parse(row.value) : [];
      list = Array.isArray(parsed) ? parsed : [];
    } catch { list = []; }
    const oldest = now() - KEEP_DELETED_MS;
    return list.filter(entry => entry && Number.isSafeInteger(entry.task_id) && TERMINAL_ID.test(String(entry.terminal_id)) && CONVERSATION_ID.test(String(entry.conversation)) && Date.parse(entry.at) >= oldest);
  }
  function writeDeleted(list) {
    db.prepare(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(STATE_KEY, JSON.stringify(list.slice(0, KEEP_DELETED)));
  }

  // A terminal was deleted (the onTerminalDeleted payload of routes/terminal.js). Only a Claude terminal with a known conversation is kept. -> whether it was kept.
  function noteDeleted({ task_id: taskId, terminal_id: terminalId, title = '', agent = null, agent_session: session = null } = {}) {
    if (agent !== 'claude' || !session || session.agent !== 'claude' || !CONVERSATION_ID.test(String(session.id))) return false;
    if (!Number.isSafeInteger(Number(taskId)) || !TERMINAL_ID.test(String(terminalId))) return false;
    const list = readDeleted().filter(entry => !(entry.task_id === Number(taskId) && entry.terminal_id === String(terminalId)));
    list.unshift({ task_id: Number(taskId), terminal_id: String(terminalId), title: oneLine(title, 80), conversation: String(session.id), at: new Date(now()).toISOString() });
    writeDeleted(list);
    return true;
  }
  function deletedOf(taskId, terminalId) {
    return readDeleted().find(entry => entry.task_id === Number(taskId) && entry.terminal_id === String(terminalId)) || null;
  }

  function entriesOf(task, { deletedToo }) {
    const api = t();
    const base = { task_id: task.id, task_title: oneLine(task.title, 200), task_archived: Boolean(task.archived_at) };
    const out = [];
    let rows = [];
    try { rows = api.listTerminals(task.id); } catch { rows = []; }
    for (const row of rows) {
      if (!row || row.agent === 'notebook') continue;
      const agent = row.agent === 'claude' ? 'claude' : 'shell';
      const state = api.promptState(task.id, row.terminal_id);
      let conversation = null;
      if (agent === 'claude') { try { const session = api.deliverySessions.agentSession(task.id, row.terminal_id); conversation = session ? session.id : null; } catch { conversation = null; } }
      let since = null;
      try { since = typeof api.terminalSince === 'function' ? api.terminalSince(task.id, row.terminal_id) : null; } catch { since = null; }
      let asking = false;
      if (agent === 'claude' && state === 'busy') { try { asking = typeof api.awaitingAnswer === 'function' && api.awaitingAnswer(task.id, row.terminal_id) === true; } catch { asking = false; } }
      out.push({ ...base, terminal_id: row.terminal_id, title: oneLine(row.title, 120), agent, state: state === 'gone' ? 'deleted' : state, conversation, last_activity: since ? new Date(since).toISOString() : null, ...(row.ui === 'chat' ? { ui: 'chat' } : {}), ...(asking ? { asking: true } : {}) });
    }
    if (deletedToo) {
      const listed = new Set(rows.map(row => row && row.terminal_id));
      for (const entry of readDeleted()) {
        if (entry.task_id !== task.id || listed.has(entry.terminal_id)) continue;
        let resumable = false;
        try { resumable = Boolean(api.deliverySessions.conversationExists(task.id, entry.conversation)); } catch { resumable = false; }
        out.push({ ...base, terminal_id: entry.terminal_id, title: entry.title, agent: 'claude', state: 'deleted', resumable, conversation: entry.conversation, last_activity: null, deleted_at: entry.at });
      }
    }
    return out;
  }

  // The sessions of `owner`'s tasks: the tasks that are not archived, the archived ones too with `all`; one task (archived or not) with `taskId`. The deleted
  // ones come with `all` or `taskId`. `visible(tasks)`: a filter of the task rows (the per-task visibility of a service link), or none.
  function list({ owner, all = false, taskId = null, visible = null } = {}) {
    let tasks;
    if (taskId !== null && taskId !== undefined) {
      const row = Number.isSafeInteger(Number(taskId)) ? db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?').get(Number(taskId), owner) : null;
      tasks = row && !String(row.archived_at || '').startsWith('moving:') ? [row] : [];
    } else {
      const archive = require('./task-archive');
      tasks = [...archive.listTasks(db, owner, {}), ...(all ? archive.listTasks(db, owner, { archived: true }) : [])];
    }
    if (typeof visible === 'function') tasks = visible(tasks);
    const deletedToo = Boolean(all) || (taskId !== null && taskId !== undefined);
    return tasks.flatMap(task => entriesOf(task, { deletedToo }));
  }

  return { list, noteDeleted, deletedOf, readDeleted };
}

// GET /v1/tcli/sessions?all=1&task=<id> of the engine API (routes/engine-v1.js): the sessions of the token's principal that its link may see. owner(req): the
// principal; visible(req, rows): the per-task visibility of the asking link. -> { sessions }
function engineSessionsHandler({ directory, owner, visible = (req, rows) => rows }) {
  return (req, res) => {
    try {
      const taskId = /^\d{1,15}$/.test(String(req.query.task || '')) ? Number(req.query.task) : null;
      const sessions = (typeof directory === 'function' ? directory() : directory).list({ owner: owner(req), all: req.query.all === '1', taskId, visible: rows => visible(req, rows) });
      res.set('Cache-Control', 'no-store').json({ sessions });
    } catch (error) {
      console.warn(`[tcli session] the sessions of this engine could not be listed: ${error.message}`);
      res.status(500).json({ error: 'SESSIONS_FAILED', message: 'The sessions could not be listed' });
    }
  };
}

let shared = null;
function getSessionDirectory() {
  if (!shared) shared = createSessionDirectory({ db: require('../db') });
  return shared;
}

module.exports = { createSessionDirectory, getSessionDirectory, engineSessionsHandler, CAPABILITY, STATE_KEY, KEEP_DELETED, KEEP_DELETED_MS };

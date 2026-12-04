// "Delete session" with Undo ("Delete with Undo" in docs/design/terminals.md): ending a session kills its terminal process, which cannot be undone, so the person's
// delete is only a mark first. A marked session is hidden from every list of this machine (routes/terminal.js `listTerminals`, `listedTerminalIds`,
// `isListedTerminal`) while its shell keeps running; `undo` takes the mark away and everything is as before; when the time is over (`DELAY_MS`) the real delete runs
// (`routes/terminal.js` `controlSession(…, 'delete')`). The marks are kept in system_state (`terminal_pending_deletes_v1`) with their deadlines, so a restart of
// the server does not bring a deleted session back: `resume` at start finishes the marks that are due and arms the others.
// The page asks through the terminal control route (`action: 'delete-later'` / `'undo-delete'`), which a linked engine's proxy forwards unchanged; an engine that lists the
// capability `terminal:delete-undo` in /v1/info has it.
const { readState, writeState } = require('./settings-sync-store');

const CAPABILITY = 'terminal:delete-undo';
const KEY = 'terminal_pending_deletes_v1';
// The page offers Undo for 8 seconds; the server waits a little longer, so an Undo tapped at the last moment still arrives.
const DELAY_MS = 10000;
const MAX_PENDING = 200;

const keyOf = (taskId, terminalId) => `${Number(taskId)}:${String(terminalId)}`;
const notFound = () => Object.assign(new Error('DELETE_NOT_PENDING'), { statusCode: 404 });

function createDeleteLater({ db, finish, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, delayMs = DELAY_MS, log = line => console.warn(line) }) {
  const entries = new Map(); // `<task>:<terminal>` -> { task, terminal, deadline, timer }

  function persist() {
    const list = [...entries.values()].map(({ task, terminal, deadline }) => ({ task, terminal, deadline }));
    try { writeState(db, KEY, list.length ? list : null); } catch (error) { log(`[terminal] could not save the pending deletes: ${error.message}`); }
  }

  function arm(entry) {
    clearTimer(entry.timer);
    entry.timer = setTimer(() => fire(entry), Math.max(0, entry.deadline - now()));
    if (entry.timer && typeof entry.timer.unref === 'function') entry.timer.unref();
  }

  // The real delete. A session that is gone already (its task was deleted, another device deleted it) is fine.
  function fire(entry) {
    const key = keyOf(entry.task, entry.terminal);
    if (entries.get(key) !== entry) return;
    entries.delete(key);
    persist();
    try { finish(entry.task, entry.terminal); } catch (error) { if (error.message !== 'TERMINAL_NOT_FOUND') log(`[terminal] could not finish the delete of ${key}: ${error.message}`); }
  }

  return {
    delayMs,
    // Marks a session for deletion. Answers { deadline, delay_ms }. Marking a marked session again keeps its first deadline.
    schedule(taskId, terminalId) {
      const key = keyOf(taskId, terminalId);
      const old = entries.get(key);
      if (old) return { deadline: old.deadline, delay_ms: Math.max(0, old.deadline - now()) };
      if (entries.size >= MAX_PENDING) throw Object.assign(new Error('TOO_MANY_PENDING_DELETES'), { statusCode: 429 });
      const entry = { task: Number(taskId), terminal: String(terminalId), deadline: now() + delayMs, timer: null };
      entries.set(key, entry);
      arm(entry);
      persist();
      return { deadline: entry.deadline, delay_ms: delayMs };
    },
    // Takes the mark away. 404 DELETE_NOT_PENDING when there is none (the delete was done, or never asked).
    undo(taskId, terminalId) {
      const key = keyOf(taskId, terminalId);
      const entry = entries.get(key);
      if (!entry) throw notFound();
      clearTimer(entry.timer);
      entries.delete(key);
      persist();
      return { restored: true };
    },
    has: (taskId, terminalId) => entries.has(keyOf(taskId, terminalId)),
    get size() { return entries.size; },
    // The mark goes without a delete (the session is being deleted by another way, or its task is).
    forget(taskId, terminalId) {
      const key = keyOf(taskId, terminalId);
      const entry = entries.get(key);
      if (!entry) return false;
      clearTimer(entry.timer);
      entries.delete(key);
      persist();
      return true;
    },
    forgetTask(taskId) {
      let any = false;
      for (const entry of [...entries.values()]) if (entry.task === Number(taskId)) { clearTimer(entry.timer); entries.delete(keyOf(entry.task, entry.terminal)); any = true; }
      if (any) persist();
    },
    // At the start of the server: the marks of the last run. A due one is finished at once, the others wait for their deadline.
    resume() {
      const saved = readState(db, KEY);
      if (!Array.isArray(saved)) return 0;
      let count = 0;
      for (const item of saved.slice(0, MAX_PENDING)) {
        if (!item || !Number.isInteger(item.task) || typeof item.terminal !== 'string' || !item.terminal || !Number.isFinite(item.deadline)) continue;
        const key = keyOf(item.task, item.terminal);
        if (entries.has(key)) continue;
        const entry = { task: item.task, terminal: item.terminal, deadline: item.deadline, timer: null };
        entries.set(key, entry);
        arm(entry);
        count += 1;
      }
      persist();
      return count;
    },
    // For the tests and a clean exit: every mark finishes now.
    finishAll() { for (const entry of [...entries.values()]) { clearTimer(entry.timer); fire(entry); } },
  };
}

let shared = null;
function getDeleteLater() {
  if (!shared) {
    shared = createDeleteLater({
      db: require('../db'),
      finish: (taskId, terminalId) => require('../routes/terminal').controlSession(taskId, 'delete', terminalId),
    });
  }
  return shared;
}

module.exports = { CAPABILITY, KEY, DELAY_MS, createDeleteLater, getDeleteLater };

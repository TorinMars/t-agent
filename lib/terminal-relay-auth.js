// The credential of the local relays that programs in a T-Agent terminal call (routes/peer-fs.js for the `t-agent-peers` MCP server,
// routes/tcli.js for `tcli`): the terminal's hook token (routes/terminal.js) in X-T-Agent-Task, X-T-Agent-Terminal and X-T-Agent-Token,
// taken only from this machine. There is no browser login on these routes, so server.js mounts them before the session and the gates.
//
// A scheduled script has its own credential instead ("Schedule grants" in docs/design/attention-schedule-runs.md): X-T-Agent-Grant: tsg_..., from this machine
// only, checked against the grants of this engine (services/schedule-grants.js) and limited to the scopes the relay names (`scope`). A relay that
// names no scope refuses a grant.
//
// Every refusal of a relay is one of the codes of `refusal()`. The refusals of a hook token and of a grant are also kept in `authFailures`
// (the last 50 in memory with a count since the start; never a token), for "tcli authorization failures" in Settings.

const LOOPBACK = /^(?:127\.\d{1,3}\.\d{1,3}\.\d{1,3}|::1|::ffff:127\.\d{1,3}\.\d{1,3}\.\d{1,3})$/;
// From this machine: a loopback peer, or the address the server was reached on (the hook endpoint uses HOST when it is not a wildcard), and no
// proxy in between (a reverse proxy on this machine would make every visitor look local).
function fromThisMachine(req) {
  const remote = req.socket && req.socket.remoteAddress;
  if (!remote) return false;
  if (req.headers['x-forwarded-for'] !== undefined || req.headers.forwarded !== undefined || req.headers['x-real-ip'] !== undefined) return false;
  return LOOPBACK.test(remote) || remote === req.socket.localAddress;
}

// Whether a relay should take this request at all: it carries one of the terminal headers (or the grant header) and comes from this machine. Any other
// request is passed on untouched by the relay, so it meets the login gate like every route.
function isTerminalRequest(req, isLocal = fromThisMachine) {
  const taskHeader = req.get('x-t-agent-task');
  const terminalHeader = req.get('x-t-agent-terminal');
  const token = req.get('x-t-agent-token');
  const grant = req.get('x-t-agent-grant');
  if (taskHeader === undefined && terminalHeader === undefined && token === undefined && grant === undefined) return false;
  return Boolean(isLocal(req));
}

// ---- Refusals ----
const REFUSALS = {
  AUTH_REQUIRED: [401, 'The terminal headers X-T-Agent-Task, X-T-Agent-Terminal and X-T-Agent-Token are required'],
  AUTH_INVALID: [403, 'The terminal token is not valid'],
  GRANT_INVALID: [403, 'This scheduled task authorization is not known here (the scheduled task may have been deleted)'],
};
const TERMINAL_GONE = 'The terminal token is not valid: its terminal was deleted. A program that runs for long should be a scheduled task, which has its own authorization';
const quoted = title => `“${String(title || 'a scheduled task').replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim().slice(0, 80)}”`;
const lowerFirst = text => (text ? text.charAt(0).toLowerCase() + text.slice(1) : text);

// The answer of a refusal: { status, code: 'TCLI_...', message }. result: what verifyTerminalRequest returned ({ error, grant?, detail? }).
function refusal(result) {
  const { error, grant = null, detail = null } = result;
  const code = `TCLI_${error}`;
  if (error === 'GRANT_REVOKED') {
    const why = grant && grant.revoked_reason ? `: ${lowerFirst(grant.revoked_reason)}` : '';
    return { status: 403, code, message: `The authorization of the scheduled task ${quoted(grant && grant.item_title)} was revoked${why}` };
  }
  if (error === 'GRANT_SCOPE') {
    return { status: 403, code, message: detail ? `The scheduled task ${quoted(grant && grant.item_title)} is not allowed to use ${detail}` : `The scheduled task ${quoted(grant && grant.item_title)} is not allowed here` };
  }
  if (error === 'AUTH_INVALID' && detail === 'terminal-gone') return { status: 403, code, message: TERMINAL_GONE };
  const known = REFUSALS[error] || REFUSALS.AUTH_INVALID;
  return { status: known[0], code, message: known[1] };
}

// ---- The failures people should see ----
const KEEP_FAILURES = 50;
const LOG_EVERY_MS = 60 * 1000;
function createAuthFailures({ now = () => Date.now(), log = line => console.warn(line) } = {}) {
  let count = 0;
  const since = now();
  let recent = [];
  let lastLog = 0;
  let unlogged = 0;
  return {
    // relay: the name of the relay ('oss', 'browser', ...); ids are what the request named (task and terminal of a hook token, the grant id of a grant).
    record({ relay, code, taskId = null, terminalId = null, grantId = null, scope = null }) {
      count += 1;
      const at = now();
      const entry = { at: new Date(at).toISOString(), relay: String(relay || 'tcli').slice(0, 40), code: String(code).slice(0, 40), task_id: taskId === null ? null : String(taskId).slice(0, 20), terminal_id: terminalId === null ? null : String(terminalId).slice(0, 64), ...(grantId ? { grant_id: String(grantId).slice(0, 24) } : {}), ...(scope ? { scope: String(scope).slice(0, 20) } : {}) };
      recent.unshift(entry);
      if (recent.length > KEEP_FAILURES) recent = recent.slice(0, KEEP_FAILURES);
      unlogged += 1;
      if (at - lastLog >= LOG_EVERY_MS) {
        lastLog = at;
        const who = entry.grant_id ? `schedule grant ${entry.grant_id}` : `task ${entry.task_id || '?'} terminal ${entry.terminal_id || '?'}`;
        try { log(`[tcli] a program on this machine was refused by the ${entry.relay} relay (${entry.code}; ${who})${unlogged > 1 ? `; ${unlogged} refusals since the last line` : ''}`); } catch { /* a log that fails is no reason to fail a request */ }
        unlogged = 0;
      }
    },
    snapshot: () => ({ count, since: new Date(since).toISOString(), recent: recent.map(entry => ({ ...entry })) }),
    reset() { count = 0; recent = []; lastLog = 0; unlogged = 0; },
  };
}
const authFailures = createAuthFailures();

// ---- The terminal behind a hook token ----
// A hook token is an HMAC of task and terminal, so it also verifies for a terminal that was deleted. The relays take it only while the terminal exists:
// a row of task_terminals, or the default terminal of a task that has not removed it. A session marked "delete later" is still in the table until its
// deadline passes and it is really deleted, so it works until then, and an undone one always did ("Delete with Undo" in docs/design/terminals.md).
// A stopped session keeps its row. A database without those tables (a test's small one) counts as "exists".
function terminalExists(db, taskId, terminalId) {
  try {
    if (terminalId === 'default') return !db.prepare('SELECT 1 FROM task_default_terminal_removed WHERE task_id = ?').get(taskId);
    return Boolean(db.prepare('SELECT 1 FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(taskId, terminalId));
  } catch (error) {
    if (/no such table/i.test(String(error && error.message))) return true;
    throw error;
  }
}

const defaultGrants = () => require('../services/schedule-grants').getScheduleGrants();

// Checks a request. Options: db, verifyToken(taskId, terminalId, token) (routes/terminal.js verifyHookToken), relay (the relay's name, for the failure
// list), scope (the grant scope this relay needs: 'browser' | 'oss' | 'notify' | 'mindmap'; null: a grant is refused), what (what a grant may not use
// here, for the message of a relay without a scope), grants (the service of the grants, or a function that gives it), record (false: do not list a
// refusal, for the pieces of a relay that ask twice).
// Returns { error: 'AUTH_REQUIRED' | 'AUTH_INVALID' | 'GRANT_INVALID' | 'GRANT_REVOKED' | 'GRANT_SCOPE', grant?, detail? } or
// { task: { id, user_id }, terminalId } for a terminal, { task, grant, terminalId: grant.id } for a grant.
function verifyTerminalRequest(req, { db, verifyToken, relay = 'tcli', scope = null, what = null, grants = defaultGrants, record = true } = {}) {
  const note = (result, extra = {}) => {
    if (record) { try { authFailures.record({ relay, code: `TCLI_${result.error}`, ...extra }); } catch { /* best effort */ } }
    return result;
  };
  const grantToken = req.get('x-t-agent-grant');
  if (grantToken !== undefined) return verifyGrant(req, grantToken, { db, relay, scope, what, grants, note });
  const taskHeader = req.get('x-t-agent-task');
  const terminalHeader = req.get('x-t-agent-terminal');
  const token = req.get('x-t-agent-token');
  const named = { taskId: taskHeader === undefined ? null : taskHeader, terminalId: terminalHeader === undefined ? null : terminalHeader };
  if (!taskHeader || !terminalHeader || !token) return note({ error: 'AUTH_REQUIRED' }, named);
  if (!/^\d{1,12}$/.test(taskHeader) || !verifyToken(Number(taskHeader), terminalHeader, token)) return note({ error: 'AUTH_INVALID' }, named);
  const task = db.prepare('SELECT id, user_id FROM tasks WHERE id = ?').get(Number(taskHeader));
  if (!task) return note({ error: 'AUTH_INVALID' }, named);
  // The token is right, but its terminal is gone: a token must not outlive its terminal.
  if (!terminalExists(db, task.id, terminalHeader)) return note({ error: 'AUTH_INVALID', detail: 'terminal-gone' }, named);
  return { task, terminalId: terminalHeader };
}

function verifyGrant(req, token, { db, relay, scope, what, grants, note }) {
  const service = typeof grants === 'function' ? grants() : grants;
  const checked = service.verify(token);
  if (checked.error === 'GRANT_INVALID') return note({ error: 'GRANT_INVALID' });
  const grant = checked.grant;
  if (checked.error === 'GRANT_REVOKED') {
    const result = { error: 'GRANT_REVOKED', grant };
    if (typeof service.noteRefusal === 'function') service.noteRefusal(grant.id, { code: 'TCLI_GRANT_REVOKED', scope, message: refusal(result).message });
    return note(result, { grantId: grant.id, scope });
  }
  if (!scope || !service.allows(grant, scope)) {
    const result = { error: 'GRANT_SCOPE', grant, detail: scope || what || `the ${relay} relay` };
    if (typeof service.noteRefusal === 'function') service.noteRefusal(grant.id, { code: 'TCLI_GRANT_SCOPE', scope: scope || relay, message: refusal(result).message });
    return note(result, { grantId: grant.id, scope: scope || relay });
  }
  if (typeof service.noteUse === 'function') { try { service.noteUse(grant.id, scope); } catch { /* the use is only a note */ } }
  const row = db.prepare('SELECT id, user_id FROM tasks WHERE id = ?').get(grant.task_id);
  return { task: row || { id: grant.task_id, user_id: null }, grant, terminalId: grant.id };
}

module.exports = { fromThisMachine, isTerminalRequest, verifyTerminalRequest, refusal, authFailures, createAuthFailures, terminalExists, KEEP_FAILURES };

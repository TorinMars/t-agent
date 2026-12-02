// The pure logic of the Run dialog of a browser workflow (WorkflowRun.jsx; "Run from the page" in docs/design/browser-workflows.md): the routes of the
// engine that holds a session, what each engine answered, the sessions in the order the dialog lists them, the one chosen at the start, the values of
// the inputs, the body of the run request and the sentences of every state. No React, no DOM: `tr(template, ...values)` translates and fills `{1}`.

export const RUN_AGENTS = ['claude', 'codex', 'opencode'];
export const CAPABILITY = 'browser:workflows';
export const VALUE_MAX = 500;

// An agent terminal is the only kind of session that can take a run over when a step fails.
export const isRunAgent = agent => RUN_AGENTS.includes(agent);

// The default translator of the tests: the English text with its `{1}` filled.
export const fmt = (template, ...values) => String(template).replace(/\{(\d)\}/g, (all, number) => (values[Number(number) - 1] === undefined ? all : String(values[Number(number) - 1])));

// ----- routes ("HTTP routes" in the plan: the page's own engine and the proxy of a linked engine) -----

// `key` is a source key of the page: 'local' or 'remote:<id>'.
const remoteId = key => { const match = /^remote:(.+)$/.exec(String(key)); return match ? match[1] : null; };
const base = key => (remoteId(key) === null ? '/api/browser-workflows' : `/api/remote-servers/${encodeURIComponent(remoteId(key))}/browser-workflows`);
export const targetsPath = key => `${base(key)}/targets`;
export const runPath = (key, workflowId) => `${base(key)}/${encodeURIComponent(workflowId)}/run`;
// The workflows are shared by the settings sync, so this page reads them from the engine that serves it.
export const LIST_PATH = '/api/browser-workflows';
export const workflowPath = id => `${LIST_PATH}/${encodeURIComponent(id)}`;

// ----- the engines of the page ("which engines are named and why") -----

// The engines the dialog asks: this one, then every linked one of the page's device list that the person did not hide. `sources` is `state.sources`;
// `nameOf(source)` is the name the page shows for a device. A linked engine that is offline is not asked (not reachable); one whose `/info` was read and
// lists no `browser:workflows` is not asked either (an older version); the others are asked, and a 501 names them as older too.
export function engineList(sources, nameOf = source => source.label || source.name || source.key) {
  const list = Array.isArray(sources) ? sources : [];
  const own = list.find(source => source && (source.local || source.key === 'local')) || { key: 'local', name: '', label: '' };
  const engines = [own, ...list.filter(source => source && source !== own && source.key !== 'local' && source.label && !source.hidden)];
  return engines.map(source => {
    const local = source === own;
    let skip = null;
    if (!local && source.offline) skip = 'unreachable';
    else if (!local && Array.isArray(source.capabilities) && !source.capabilities.includes(CAPABILITY)) skip = 'older';
    return { key: local ? 'local' : source.key, name: nameOf(source) || source.key, instanceId: source.instanceId || null, source, skip };
  });
}

// The status of an engine from what the request gave: an answer, or an error ({ status, message } of `api`).
export function outcomeStatus(error) {
  if (!error) return 'ok';
  return error.status === 501 || error.message === 'BROWSER_WORKFLOWS_UNSUPPORTED' ? 'older' : 'unreachable';
}

// The answer of GET targets, cleaned; null when it is not one (an old engine answering something else).
export function normalizeTargets(data) {
  if (!data || typeof data !== 'object' || !Array.isArray(data.sessions)) return null;
  const sessions = data.sessions
    .filter(row => row && typeof row === 'object' && row.task_id !== undefined && row.task_id !== null && typeof row.terminal_id === 'string' && row.terminal_id)
    .map(row => ({
      key: typeof row.key === 'string' ? row.key : `${row.task_id}|${row.terminal_id}`, task_id: row.task_id, terminal_id: row.terminal_id,
      task_title: typeof row.task_title === 'string' ? row.task_title : '', name: typeof row.name === 'string' && row.name ? row.name : String(row.terminal_id),
      agent: typeof row.agent === 'string' ? row.agent : '', state: ['running', 'waiting', 'done', 'idle'].includes(row.state) ? row.state : 'running',
      can_take: row.can_take === true, last_browser_at: Number.isFinite(row.last_browser_at) ? row.last_browser_at : null,
    }));
  const browser = data.browser && typeof data.browser === 'object' ? data.browser : {};
  return { engine: data.engine && typeof data.engine === 'object' ? data.engine : null, connected: browser.connected === true, browserName: typeof browser.name === 'string' ? browser.name : null, sessions };
}

// What the dialog knows about each engine: `entries` is a list of { engine, status: 'ok' | 'older' | 'unreachable', targets: normalizeTargets(...) | null }.
// `rows` are the sessions of the engines whose browser is connected, in the order of the list: the ones that can take the run first, then the one that used
// the browser last, then the devices in the page's one order, then the order the engine gave.
export function buildList(entries) {
  const rows = [];
  entries.forEach((entry, engineIndex) => {
    if (entry.status !== 'ok' || !entry.targets || !entry.targets.connected) return;
    entry.targets.sessions.forEach((session, index) => rows.push({
      ...session, id: `${entry.engine.key}|${session.task_id}|${session.terminal_id}`, sourceKey: entry.engine.key, engine: entry.engine, engineIndex, index,
    }));
  });
  rows.sort((a, b) => (b.can_take - a.can_take) || ((b.last_browser_at || 0) - (a.last_browser_at || 0)) || (a.engineIndex - b.engineIndex) || (a.index - b.index));
  const named = status => entries.filter(entry => entry.status === status).map(entry => entry.engine.name);
  return {
    rows,
    older: named('older'),
    unreachable: named('unreachable'),
    capable: entries.filter(entry => entry.status === 'ok').map(entry => entry.engine.name), // the engines that can run a workflow at all
    anyBrowser: entries.some(entry => entry.status === 'ok' && entry.targets && entry.targets.connected),
  };
}

// The session chosen after a list was read: the one the person had chosen while it can still take the run, else the first that can. null when none can.
export function pickSession(rows, current) {
  const kept = current && rows.find(row => row.id === current && row.can_take);
  return kept ? kept.id : (rows.find(row => row.can_take) || { id: null }).id;
}

// ----- the inputs -----

// The values the inputs start with: their defaults ('' where an input has none; it is then required).
export function initialValues(workflow) {
  const values = {};
  for (const input of (workflow && workflow.vars) || []) values[input.name] = typeof input.default === 'string' ? input.default : '';
  return values;
}
// An input without a default (null) must be given; '' is a valid default.
export const isRequired = input => !input || typeof input.default !== 'string';
export function missingInputs(workflow, values) {
  return ((workflow && workflow.vars) || []).filter(input => isRequired(input) && !String((values || {})[input.name] || '').trim()).map(input => input.name);
}

// The body of the run request: the chosen session, every input's value, and the version of the workflow this page showed (the engine of the session
// refuses a run when its own copy is older: WORKFLOW_NOT_SYNCED).
export function runBody(workflow, values, row) {
  const vars = {};
  for (const input of workflow.vars || []) vars[input.name] = String((values || {})[input.name] ?? '');
  const body = { task_id: row.task_id, terminal_id: row.terminal_id, vars };
  if (Number.isFinite(workflow.updated_at)) body.updated_at = workflow.updated_at;
  return body;
}

// ----- sentences -----

export const stepsText = (count, tr = fmt) => tr(count === 1 ? '{1} step' : '{1} steps', count);

export function agoText(at, now, tr = fmt) {
  const minutes = Math.max(0, Math.floor((now - at) / 60000));
  if (minutes < 1) return tr('just now');
  if (minutes < 60) return tr('{1} min ago', minutes);
  if (minutes < 1440) return tr('{1} h ago', Math.floor(minutes / 60));
  return tr('{1} d ago', Math.floor(minutes / 1440));
}

// The state of a session in its row: "Idle · used the browser 2 min ago", "Working".
export function stateText(row, now, tr = fmt) {
  if (row.state === 'idle') return row.last_browser_at ? `${tr('Idle')} · ${tr('used the browser {1}', agoText(row.last_browser_at, now, tr))}` : tr('Idle');
  return tr(row.state === 'waiting' ? 'Waiting for you' : row.state === 'done' ? 'Done' : 'Working');
}

// A list of names in a sentence: "T01", "T01 or K01", "T01, K01 or K02".
export function joinNames(names, tr = fmt) {
  if (names.length < 2) return names[0] || '';
  const head = names.slice(0, -1).reduce((all, name) => tr('{1}, {2}', all, name));
  return tr('{1} or {2}', head, names[names.length - 1]);
}

// The sentences about engines that cannot be asked, in the note of the dialog.
export function engineNotes(list, tr = fmt) {
  const notes = [];
  if (list.older.length) notes.push(list.older.length === 1 ? tr('{1} runs an older version without workflows.', list.older[0]) : tr('{1} run an older version without workflows.', joinNames(list.older, tr)));
  if (list.unreachable.length) notes.push(tr('{1} could not be reached.', joinNames(list.unreachable, tr)));
  return notes;
}

// "No browser is connected." and where to connect one: the engines that can run a workflow, then the ones that cannot.
export function noBrowser(list, tr = fmt) {
  const where = list.capable.length ? tr('Open Chrome with the T-Agent extension on {1}, then try again.', joinNames(list.capable, tr)) : '';
  return { title: tr('No browser is connected.'), text: [where, ...engineNotes(list, tr)].filter(Boolean).join(' ') };
}

// What the dialog says when it was opened from a session (which is fixed) and that session cannot take the run: { title, text } or null.
// `entry` is what the dialog knows about the session's engine; `row` the session in its list (null when it is not there).
export function sessionProblem(entry, row, tr = fmt) {
  if (!entry || entry.status === 'unreachable') return { title: tr('{1} could not be reached.', entry ? entry.engine.name : ''), text: '' };
  if (entry.status === 'older') return { title: tr('{1} runs an older version without workflows.', entry.engine.name), text: tr('Update it first.') };
  if (!entry.targets) return { title: tr('{1} could not be reached.', entry.engine.name), text: '' };
  if (!entry.targets.connected) return { title: tr('No browser is connected.'), text: tr('Open Chrome with the T-Agent extension on {1}, then try again.', entry.engine.name) };
  if (!row) return { title: tr('This session was not found.'), text: tr('Only a Claude, Codex or OpenCode session can run a workflow.') };
  if (!row.can_take) return { title: tr('{1} is busy.', row.name), text: tr('A session takes the run only while it is idle. Try again when it is idle.') };
  return null;
}

// The text of a refused run for the person, or '' to use the server's own message.
export function failureText(error, row, tr = fmt) {
  if (error && error.message === 'SESSION_BUSY' && row) return tr('{1} started working a moment ago, so the run was not sent. Choose another session, or try again when it is idle.', row.name);
  return '';
}

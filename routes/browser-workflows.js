'use strict';
// Browser workflow routes ("Routes" in docs/design/browser-workflows.md). Three routers over one set of handlers:
//  - the tcli relay (mountWorkflowRelay, into createBrowserRelayRouter of routes/browser-ext.js; /api/tcli/browser/workflows..., the terminal hook
//    token, this machine only): list, show, save, make from a recording, remove, the run records of `tcli browser workflow run`;
//  - the page router (createBrowserWorkflowsRouter, /api/browser-workflows, behind the login): the Settings part and the Run dialog;
//  - the linked-engine router (createWorkflowEngineRouter, /v1/browser/workflows, link tokens): the run targets of this engine and "run this
//    workflow in one of its sessions", limited to the tasks the link may see.
// The store (services/browser-workflows.js), the converter (lib/browser-workflow-convert.js), the step sentences (lib/browser-workflow-text.js), the
// terminal module (routes/terminal.js) and the sessions (services/browser-sessions.js) are reached through dependencies, so the tests need none of them.
// Dependencies: bridge, recordings, workflows, terminal, sessions, visibility are functions that return the object; convert is the function itself;
// text is an object ({ stepText }). Answers are never cached; a typed value of a run is never logged.
const express = require('express');
const { parseItemFilter } = require('../lib/browser-recording-query');
const { WorkflowError, WORKFLOW_ID, RUN_ID, VAR_NAME, LIMITS } = require('../lib/browser-workflow-schema');
const { BridgeError } = require('../services/browser-bridge');

const BODY_LIMIT = '64kb'; // a workflow is at most 32 KiB; the rest is room for the envelope
const RECORDING_KINDS = 'click,input,change,submit,key,nav,mark,paste,request,dom';
const ACTION_KINDS = ['click', 'input', 'change', 'key', 'submit'];
const SOURCES = ['user', 'agent', 'all'];
const RECORDINGS_LIMIT = 50;
const VALUE_LIMIT = 500;
const TERMINAL_ID = /^[a-zA-Z0-9_-]{1,64}$/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const invalid = message => new WorkflowError('VALIDATION_FAILED', message);
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

// { error, message } (plus `problems` for INVALID_WORKFLOW) with the error's own status. Anything unknown is a 500 without detail.
function sendError(res, error) {
  const status = Number.isInteger(error && error.status) ? error.status : 500;
  const code = (error && typeof error.code === 'string' && /^[A-Z][A-Z0-9_]+$/.test(error.code)) ? error.code : 'INTERNAL_ERROR';
  const message = status >= 500 && code === 'INTERNAL_ERROR' ? 'Internal error' : String((error && error.message) || code);
  const problems = error && Array.isArray(error.problems) ? { problems: error.problems } : {};
  res.status(status).set('Cache-Control', 'no-store').json({ error: code, message, ...problems });
}
const bodyErrors = (error, req, res, next) => {
  if (error && error.type === 'entity.too.large') return res.status(413).json({ error: 'TOO_LARGE', message: 'The request body is too large' });
  if (error && error.type) return res.status(400).json({ error: 'BAD_JSON', message: 'Invalid JSON body' });
  return next(error);
};
const answer = run => async (req, res) => {
  try { res.set('Cache-Control', 'no-store').json(await run(req)); } catch (error) { sendError(res, error); }
};

const workflowId = value => {
  if (typeof value !== 'string' || !WORKFLOW_ID.test(value)) throw new WorkflowError('BAD_WORKFLOW_ID');
  return value;
};

// "<host of the first origin>, <Mon D>" (the suggested name of a workflow made from a recording).
function suggestedName(summary, draft) {
  let host = '';
  try { host = new URL((summary.origins || [])[0]).hostname; } catch { host = ''; }
  if (!host && draft && typeof draft.site === 'string') host = draft.site;
  const at = new Date(summary.started_at);
  const day = Number.isNaN(at.getTime()) ? '' : `${MONTHS[at.getMonth()]} ${at.getDate()}`;
  return [host || 'Recording', day].filter(Boolean).join(', ').slice(0, LIMITS.name);
}

function createCore(deps = {}) {
  const bridge = () => deps.bridge();
  const recordings = () => deps.recordings();
  const workflows = deps.workflows || (() => require('../services/browser-workflows').getBrowserWorkflows());
  const terminal = deps.terminal || (() => require('./terminal'));
  const text = deps.text || { stepText: step => require('../lib/browser-workflow-text').stepText(step) };
  const convert = deps.convert || ((lines, options) => require('../lib/browser-workflow-convert').convertRecording(lines, options));
  const sessions = deps.sessions || (() => require('../services/browser-sessions').createBrowserSessions({ bridge: bridge(), terminal }));
  const runPrompt = (workflow, values) => {
    const store = workflows();
    return typeof store.runPrompt === 'function' ? store.runPrompt(workflow, values) : require('../services/browser-workflows').runPrompt(workflow, values);
  };

  const engine = () => {
    const info = bridge().engineInfo();
    return info ? { instance_id: info.instance_id, name: info.name } : { instance_id: null, name: '' };
  };
  const by = () => engine().name || 'tcli';
  const texts = workflow => (Array.isArray(workflow && workflow.steps) ? workflow.steps : []).map(step => text.stepText(step));

  // Workflows ---------------------------------------------------------------------------------------------------------------------------------
  const save = body => {
    if (!isObject(body) || !isObject(body.workflow)) throw new WorkflowError('INVALID_WORKFLOW', 'A workflow object is required (the format: tcli browser workflow schema)');
    const { workflow, created } = workflows().save(body.workflow, { by: by() });
    return { workflow, texts: texts(workflow), created: Boolean(created) };
  };

  // The recording -> workflow answer shared by `make` and `preview` (dry: nothing is saved, `workflow.id` is null).
  async function make(body, { dry }) {
    if (!isObject(body)) throw invalid('A JSON body is required');
    const source = body.source === undefined || body.source === null ? 'all' : body.source;
    if (!SOURCES.includes(source)) throw invalid('source must be user, agent or all');
    for (const field of ['name', 'description']) if (body[field] !== undefined && body[field] !== null && typeof body[field] !== 'string') throw invalid(`${field} must be text`);
    const id = typeof body.recording_id === 'string' ? body.recording_id : '';
    const store = recordings();
    const summary = store.get(id); // RECORDING_NOT_FOUND, BAD_RECORDING_ID pass through
    const lines = store.filterItems(id, parseItemFilter({ kind: RECORDING_KINDS }));
    const converted = await convert(lines, { source, mainTab: summary.tab_id === undefined ? null : summary.tab_id, name: typeof body.name === 'string' ? body.name : '' });
    if (!converted || !converted.draft) throw new WorkflowError('WORKFLOW_RECORDING_EMPTY');
    const suggested = suggestedName(summary, converted.draft);
    const started = Date.parse(summary.started_at);
    const draft = {
      ...converted.draft,
      name: (body.name && body.name.trim()) || converted.draft.name || suggested,
      description: typeof body.description === 'string' ? body.description : (converted.draft.description || ''),
      source: converted.draft.source || { recording_id: id, engine: engine().name.slice(0, 60), at: Number.isFinite(started) ? started : Date.now() },
    };
    const warnings = Array.isArray(converted.warnings) ? converted.warnings : [];
    // The warnings that stay with the workflow (`workflow show` repeats them): what a replay will not do.
    const kept = warnings.filter(item => item && item.code === 'NO_TEXT_INPUT' && typeof item.message === 'string').map(item => item.message.slice(0, 300));
    if (kept.length) draft.warnings = kept;
    const stats = converted.stats || {};
    if (dry) return { saved: false, workflow: { ...draft, id: null }, texts: texts(draft), warnings, stats, name: suggested };
    const { workflow } = workflows().save(draft, { by: by() });
    return { saved: true, workflow, texts: texts(workflow), warnings, stats };
  }

  // Runs ----------------------------------------------------------------------------------------------------------------------------------------
  function startRun(id, body, context) {
    workflowId(id);
    if (!isObject(body)) throw invalid('A JSON body is required');
    const total = body.steps_total;
    if (!Number.isInteger(total) || total < 1 || total > LIMITS.steps) throw invalid(`steps_total must be a whole number from 1 to ${LIMITS.steps}`);
    const from = body.from === undefined || body.from === null ? 1 : body.from;
    if (!Number.isInteger(from) || from < 1 || from > total) throw invalid('from must be a step number of the workflow');
    const vars = body.vars === undefined || body.vars === null ? [] : body.vars;
    if (!Array.isArray(vars) || vars.length > LIMITS.vars || vars.some(name => typeof name !== 'string' || !VAR_NAME.test(name))) throw invalid('vars must be a list of input names');
    workflows().get(id); // WORKFLOW_NOT_FOUND
    const key = bridge().sessionKey(context);
    const described = key ? sessions().describeSession(context) : null;
    const session = described ? { key, name: described.name, task_title: described.task_title, agent: described.agent } : null;
    return { run: workflows().startRun(id, { session, engine: engine(), steps_total: total, from, vars: [...new Set(vars)], owner: `${context.task_id}|${context.terminal_id}` }) };
  }
  function updateRun(runId, body, context) {
    if (!RUN_ID.test(String(runId))) throw new WorkflowError('WORKFLOW_RUN_NOT_FOUND');
    if (!isObject(body)) throw invalid('A JSON body is required');
    const change = {};
    if (body.step !== undefined) {
      if (!Number.isInteger(body.step) || body.step < 1 || body.step > LIMITS.steps) throw invalid('step must be a step number');
      change.step = body.step;
    }
    if (body.outcome !== undefined) {
      if (!['ok', 'failed', 'stopped', 'denied', 'needs_person'].includes(body.outcome)) throw invalid('outcome is not valid');
      if (!Number.isInteger(body.steps_done) || body.steps_done < 0 || body.steps_done > LIMITS.steps) throw invalid('steps_done must be a whole number');
      change.outcome = body.outcome;
      change.steps_done = body.steps_done;
      if (body.failed !== undefined && body.failed !== null) {
        const failed = body.failed;
        if (!isObject(failed) || !Number.isInteger(failed.step) || typeof failed.code !== 'string' || typeof failed.message !== 'string') throw invalid('failed must be { step, code, message }');
        change.failed = { step: failed.step, code: failed.code.slice(0, 64), message: failed.message.slice(0, 200) };
      }
    }
    if (!Object.keys(change).length) throw invalid('Nothing to change: give a step, or an outcome with steps_done');
    return { run: workflows().updateRun(String(runId), change, { owner: `${context.task_id}|${context.terminal_id}` }) };
  }

  // Run targets and "run in a session" (the page and the linked engines) ----------------------------------------------------------------------
  const canTake = row => { try { return terminal().promptState(Number(row.task_id), row.terminal_id) === 'idle'; } catch { return false; } };
  function targets(canSee = () => true) {
    const status = bridge().status();
    const active = status.connected ? (status.browsers || []).find(browser => browser.active) || null : null;
    const listed = sessions().list(active ? active.browser_id : null);
    const rows = listed.sessions.filter(row => canSee(Number(row.task_id))).map(row => ({
      key: row.key, task_id: row.task_id, terminal_id: row.terminal_id, task_title: row.task_title, name: row.name, agent: row.agent,
      state: row.state, can_take: canTake(row), last_browser_at: row.last_browser_at,
    }));
    return { engine: listed.engine || engine(), browser: { connected: Boolean(status.connected), name: active ? active.name : null }, sessions: rows };
  }

  // The checks of 1.6 in their order. `canSee(taskId)` is the link's view of the tasks (the page sees all).
  function runInSession(id, body, { canSee = () => true, linked = false } = {}) {
    workflowId(id);
    if (!isObject(body)) throw invalid('A JSON body is required');
    let workflow;
    try { workflow = workflows().get(id); } catch (error) {
      // A linked engine that does not have the workflow the page's engine named: it arrives with the next settings sync.
      if (linked && error && error.code === 'WORKFLOW_NOT_FOUND' && body.updated_at !== undefined && body.updated_at !== null) throw new WorkflowError('WORKFLOW_NOT_SYNCED');
      throw error;
    }
    if (body.updated_at !== undefined && body.updated_at !== null) {
      if (typeof body.updated_at !== 'number' || !Number.isFinite(body.updated_at)) throw invalid('updated_at must be a time in ms');
      if (body.updated_at > workflow.updated_at) throw new WorkflowError('WORKFLOW_NOT_SYNCED');
    }
    const given = body.vars === undefined || body.vars === null ? {} : body.vars;
    if (!isObject(given)) throw invalid('vars must be an object of input values');
    const declared = new Map((workflow.vars || []).map(item => [item.name, item]));
    const values = {};
    for (const [name, value] of Object.entries(given)) {
      if (!declared.has(name)) throw invalid(`There is no input named ${name.slice(0, 40)}`);
      if (typeof value !== 'string') throw invalid(`The value of ${name} must be text`);
      if (value.length > VALUE_LIMIT) throw invalid(`The value of ${name} is longer than ${VALUE_LIMIT} characters`);
      if (/[\u0000-\u001f\u007f\u2028\u2029]/.test(value)) throw invalid(`The value of ${name} has a line break or a control character`);
      values[name] = value;
    }
    const missing = [...declared.values()].filter(item => item.default === null && !(values[item.name] !== undefined && values[item.name] !== '')).map(item => item.name);
    if (missing.length) throw new WorkflowError('WORKFLOW_VAR_MISSING', `These inputs have no value: ${missing.join(', ')}`);

    const taskId = body.task_id === undefined || body.task_id === null ? '' : String(body.task_id);
    const terminalId = typeof body.terminal_id === 'string' ? body.terminal_id : '';
    const notFound = () => new BridgeError('SESSION_NOT_FOUND', 'The session was not found', 404);
    if (!/^\d{1,12}$/.test(taskId) || !TERMINAL_ID.test(terminalId)) throw notFound();
    if (!canSee(Number(taskId))) throw notFound();
    const chosen = bridge().status().default_computer;
    if (chosen) throw new BridgeError('REMOTE_UNSUPPORTED', `Running a workflow is not available with another computer’s browser yet (T-Agent Browser on ${chosen.name}). Nothing was sent.`, 400);
    if (!bridge().status().connected) throw new BridgeError('BROWSER_NOT_CONNECTED', 'No browser with the T-Agent extension is connected. Pair one in Settings → Apps → Browser extension.', 503);
    const state = terminal().promptState(Number(taskId), terminalId);
    if (state === 'busy') throw new BridgeError('SESSION_BUSY', 'The session is working; the run was not sent', 409);
    if (state === 'stopped') throw new BridgeError('SESSION_NOT_RUNNING', 'The session is not running', 409);
    if (state !== 'idle') throw notFound();
    const live = (terminal().liveAgentSessions() || []).find(row => String(row.task_id) === taskId && row.terminal_id === terminalId);
    if (!live) throw invalid('This terminal is not an agent session');
    const prompt = runPrompt(workflow, values);
    if (!terminal().sendPrompt(Number(taskId), terminalId, prompt)) throw new BridgeError('SESSION_NOT_RUNNING', 'The session is not running', 409);
    return { sent: true, session: { name: live.title, task_title: live.task_title }, prompt };
  }

  return { engine, by, texts, workflows, terminal, recordings, bridge, save, make, startRun, updateRun, targets, runInSession, runPrompt };
}

// ── The tcli relay ──
// deps: { bridge, recordings, sendError } (the relay router's own helpers; the others are for the tests).
function mountWorkflowRelay(router, deps) {
  const core = createCore(deps);
  const json = express.json({ limit: BODY_LIMIT });
  const context = req => req.terminalContext;

  router.get('/workflows', answer(req => ({ workflows: core.workflows().list({ site: typeof req.query.site === 'string' && req.query.site ? req.query.site : undefined }) })));
  // `make` and `runs` are fixed words; they come before the routes with an id.
  router.post('/workflows/make', json, answer(req => core.make(req.body, { dry: Boolean(req.body && req.body.dry_run === true) })));
  router.patch('/workflows/runs/:runId', json, answer(req => core.updateRun(req.params.runId, req.body, context(req))));
  router.post('/workflows', json, answer(req => core.save(req.body)));
  router.get('/workflows/:id', answer(req => {
    const workflow = core.workflows().get(workflowId(req.params.id));
    return { workflow, texts: core.texts(workflow), run_prompt: core.runPrompt(workflow, {}) };
  }));
  router.delete('/workflows/:id', answer(req => core.workflows().remove(workflowId(req.params.id))));
  router.get('/workflows/:id/runs', answer(req => ({ runs: core.workflows().runs(workflowId(req.params.id)) })));
  router.post('/workflows/:id/runs', json, answer(req => core.startRun(req.params.id, req.body, context(req))));
}

// ── The page (/api/browser-workflows, behind the login) ──
// deps: { bridge, recordings } and, for the tests, { workflows, convert, text, terminal, sessions }.
function createBrowserWorkflowsRouter(deps) {
  const core = createCore(deps);
  const router = express.Router();
  router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  router.use(express.json({ limit: BODY_LIMIT }));

  router.get('/', answer(() => ({ engine: core.engine(), workflows: core.workflows().list({}), limits: { workflows: LIMITS.workflows } })));
  router.get('/recordings', answer(() => {
    const names = (summary) => {
      if (summary.task_id === null || summary.task_id === undefined || !summary.terminal_id) return null;
      let found = null;
      try { found = core.terminal().terminalNames(summary.task_id, summary.terminal_id); } catch { found = null; }
      return found && (found.task || found.terminal) ? { task_title: found.task || '', name: found.terminal || '' } : null;
    };
    const rows = core.recordings().list().slice(0, RECORDINGS_LIMIT).map(summary => ({
      recording_id: summary.recording_id, started_at: summary.started_at, stopped_at: summary.stopped_at || null, origins: summary.origins || [],
      actions: ACTION_KINDS.reduce((sum, kind) => sum + (Number(summary.kinds && summary.kinds[kind]) || 0), 0), by: names(summary),
    }));
    return { engine: core.engine(), recordings: rows };
  }));
  router.get('/targets', answer(() => core.targets()));
  router.post('/preview', answer(async req => core.make(req.body, { dry: true })));
  router.post('/', answer(async req => {
    const body = req.body;
    if (isObject(body) && isObject(body.workflow)) { const { workflow, texts } = core.save(body); return { workflow, texts }; }
    if (!isObject(body) || typeof body.name !== 'string' || !body.name.trim()) throw invalid('A name is required');
    const made = await core.make(body, { dry: false });
    return { workflow: made.workflow, texts: made.texts, ...(made.warnings.length ? { warnings: made.warnings } : {}) };
  }));
  router.get('/:id', answer(req => {
    const id = workflowId(req.params.id);
    const workflow = core.workflows().get(id);
    return { workflow, texts: core.texts(workflow), runs: core.workflows().runs(id), run_prompt: core.runPrompt(workflow, {}) };
  }));
  router.patch('/:id', answer(req => {
    const id = workflowId(req.params.id);
    const body = req.body;
    if (!isObject(body)) throw invalid('A JSON body is required');
    const change = {};
    for (const field of ['name', 'description']) {
      if (body[field] === undefined) continue;
      if (typeof body[field] !== 'string') throw invalid(`${field} must be text`);
      change[field] = body[field];
    }
    if (body.defaults !== undefined) {
      if (!isObject(body.defaults) || Object.values(body.defaults).some(value => value !== null && typeof value !== 'string')) throw invalid('defaults must be an object of text or null');
      change.defaults = body.defaults;
    }
    const workflow = core.workflows().patch(id, change, { by: core.by() });
    return { workflow, texts: core.texts(workflow) };
  }));
  router.delete('/:id', answer(req => core.workflows().remove(workflowId(req.params.id))));
  router.post('/:id/run', answer(req => core.runInSession(req.params.id, req.body)));
  router.use(bodyErrors);
  return router;
}

// ── Linked engines (/v1/browser/workflows) ──
// deps: { requireEngineAuth } and, for the tests, { visibility, linkIdOf } with the others of the page router. The links see only the tasks that
// per-task visibility ("Per-task visibility" in docs/design/service-links.md) allows them; a token that is not a link's sees all.
function createWorkflowEngineRouter(deps = {}) {
  const core = createCore({ bridge: () => require('../services/browser-bridge').getBrowserBridge(), recordings: () => null, ...deps });
  const authenticate = scope => (deps.requireEngineAuth || require('../middleware/engine-auth'))(scope);
  const visibility = deps.visibility || (() => require('../services/task-visibility').getTaskVisibility());
  const linkIdOf = deps.linkIdOf || (req => { const link = require('../services/service-links').getServiceLinks().linkForToken(req.engineAuth.tokenId); return link ? link.id : null; });
  const canSeeFor = req => {
    const hidden = visibility().hiddenFrom(linkIdOf(req));
    return taskId => !hidden(taskId);
  };
  const router = express.Router();
  router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  router.get('/targets', authenticate('terminal:execute'), answer(req => core.targets(canSeeFor(req))));
  router.post('/:id/run', authenticate('terminal:execute'), express.json({ limit: BODY_LIMIT }), answer(req => core.runInSession(req.params.id, req.body, { canSee: canSeeFor(req), linked: true })));
  router.use(bodyErrors);
  return router;
}

module.exports = { mountWorkflowRelay, createBrowserWorkflowsRouter, createWorkflowEngineRouter, sendError };

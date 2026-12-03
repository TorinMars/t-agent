// routes/browser-approvals.js with throwaway Express apps and stand-in services (no terminal, no browser, no engine): the page's list and answer
// with the owner's tasks, the engine routes with a link's visible tasks, and the proxy to a linked engine ("Approvals on the server: requests,
// rules, the page API" in docs/design/browser-permissions.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createBrowserApprovalsPageRouter, mountEngineRoutes, mountProxyRoutes } = require('../routes/browser-approvals');

const servers = [];
const listen = app => new Promise(resolve => {
  const server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`));
  servers.push(server);
});
async function call(base, method, route, body) {
  const response = await fetch(base + route, {
    method, headers: { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(8000),
  });
  const text = await response.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  return { status: response.status, headers: response.headers, body: parsed };
}

// A stand-in approvals service: open requests by id and the calls it got.
function fakeApprovals() {
  const open = new Map();
  const calls = { answers: [], lists: [] };
  return {
    open,
    calls,
    add(request) { open.set(request.id, request); return request; },
    get(id) {
      const request = open.get(id);
      return request ? { request, state: 'open', outcome: null, scope: null, by: null } : null;
    },
    list(taskIds) {
      calls.lists.push(taskIds);
      const wanted = taskIds.map(Number);
      return [...open.values()].filter(request => wanted.includes(Number(request.task_id)));
    },
    async answer(id, answer) {
      calls.answers.push([id, answer]);
      return { id, outcome: 'allowed', scope: 'once', by: 'page', won: true };
    },
  };
}
const requestOf = (id, taskId) => ({ id, task_id: String(taskId), kind: 'action' });

async function pageServer({ approvals, taskIds = () => [21] } = {}) {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.session = { user: { login: 'owner' } }; next(); });
  app.use('/api/browser-approvals', createBrowserApprovalsPageRouter({ approvals: () => approvals, taskIds }));
  return listen(app);
}

async function engineServer({ approvals, visible }) {
  const scopes = [];
  const app = express();
  app.use(express.json());
  const router = express.Router();
  mountEngineRoutes(router, {
    requireEngineAuth: scope => (req, res, next) => { scopes.push(scope); next(); },
    visibleTo: (req, items) => (visible ? visible(items) : items),
    activeTaskIds: () => [21, 22],
  });
  app.use('/v1', router);
  return { base: await listen(app), scopes, approvals };
}

async function proxyServer(deps) {
  const app = express();
  app.use(express.json());
  const router = express.Router();
  mountProxyRoutes(router, deps);
  app.use('/api/remote-servers', router);
  return listen(app);
}
const target = { row: { base_url: 'http://engine.test' }, token: 'tok' };

test.after(async () => {
  await Promise.all(servers.map(server => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); })));
});

test('the page: GET lists the requests of the owner\'s tasks, never cached', async () => {
  const approvals = fakeApprovals();
  approvals.add(requestOf('ap_one0001', 21));
  approvals.add(requestOf('ap_two0001', 22));
  const base = await pageServer({ approvals });
  const response = await call(base, 'GET', '/api/browser-approvals');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(response.body, { requests: [requestOf('ap_one0001', 21)] });
  assert.deepEqual(approvals.calls.lists, [[21]]);
});

test('the page: POST answer passes the answer on; a request of another task is 404 and is not answered', async () => {
  const approvals = fakeApprovals();
  approvals.add(requestOf('ap_mine001', 21));
  approvals.add(requestOf('ap_theirs1', 22));
  const base = await pageServer({ approvals });
  const ok = await call(base, 'POST', '/api/browser-approvals/ap_mine001/answer', { answer: 'allow_once' });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body, { id: 'ap_mine001', outcome: 'allowed', scope: 'once', by: 'page', won: true });
  assert.deepEqual(approvals.calls.answers, [['ap_mine001', 'allow_once']]);

  const hidden = await call(base, 'POST', '/api/browser-approvals/ap_theirs1/answer', { answer: 'deny' });
  assert.equal(hidden.status, 404);
  assert.deepEqual(hidden.body, { error: 'APPROVAL_NOT_FOUND', message: 'There is no such request' });
  assert.equal(approvals.calls.answers.length, 1, 'an answer of another task is never sent');
});

test('the page: the error bodies and statuses of the service pass through, never cached', async () => {
  const approvals = fakeApprovals();
  approvals.answer = async () => { throw Object.assign(new Error('This request cannot be answered with that'), { code: 'BAD_ANSWER', status: 400 }); };
  let base = await pageServer({ approvals });
  let response = await call(base, 'POST', '/api/browser-approvals/ap_any0001/answer', { answer: 'go_back' });
  assert.equal(response.status, 400);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(response.body, { error: 'BAD_ANSWER', message: 'This request cannot be answered with that' });

  const unknown = fakeApprovals();
  unknown.answer = async () => { throw Object.assign(new Error('There is no such request'), { code: 'APPROVAL_NOT_FOUND', status: 404 }); };
  base = await pageServer({ approvals: unknown });
  response = await call(base, 'POST', '/api/browser-approvals/ap_none0001/answer', { answer: 'deny' });
  assert.equal(response.status, 404);
  assert.deepEqual(response.body, { error: 'APPROVAL_NOT_FOUND', message: 'There is no such request' });
});

test('the engine routes: the requests of the tasks the link may see, and the answer with terminal:execute', async () => {
  const approvals = fakeApprovals();
  approvals.add(requestOf('ap_vis0001', 21));
  approvals.add(requestOf('ap_hid0001', 22));
  const service = require('../services/browser-approvals');
  const original = service.getBrowserApprovals;
  service.getBrowserApprovals = () => approvals;
  try {
    const { base, scopes } = await engineServer({ approvals, visible: items => items.filter(id => Number(id) !== 22) });
    const listed = await call(base, 'GET', '/v1/browser/approvals');
    assert.equal(listed.status, 200);
    assert.deepEqual(listed.body, { requests: [requestOf('ap_vis0001', 21)] });
    assert.deepEqual(approvals.calls.lists, [[21]]);

    const answer = await call(base, 'POST', '/v1/browser/approvals/ap_vis0001/answer', { answer: 'deny' });
    assert.equal(answer.status, 200);
    assert.equal(answer.body.won, true);
    assert.deepEqual(approvals.calls.answers, [['ap_vis0001', 'deny']]);

    const hidden = await call(base, 'POST', '/v1/browser/approvals/ap_hid0001/answer', { answer: 'deny' });
    assert.equal(hidden.status, 404);
    assert.deepEqual(hidden.body, { error: 'APPROVAL_NOT_FOUND', message: 'There is no such request' });
    assert.equal(approvals.calls.answers.length, 1, 'a hidden task is never answered');
    assert.deepEqual(scopes, ['terminal:execute', 'terminal:execute', 'terminal:execute']);
  } finally {
    service.getBrowserApprovals = original;
  }
});

test('the proxy: the engine\'s JSON comes through, with the encoded id and the answer', async () => {
  const requests = [];
  const base = await proxyServer({
    remoteTarget: (req, res) => {
      if (req.params.id !== '7') { res.status(404).json({ error: 'REMOTE_NOT_FOUND' }); return null; }
      return target;
    },
    remoteHas: async (got, res, capability) => got === target && capability === 'browser:approvals',
    request: async (...args) => { requests.push(args); return { id: 'ap_one 2', outcome: 'allowed', scope: 'once', by: 'page', won: true }; },
    safeError: error => (/^[A-Z0-9_]+$/.test(error.message || '') ? error.message : 'REMOTE_CONNECTION_FAILED'),
  });
  const response = await call(base, 'POST', '/api/remote-servers/7/browser-approvals/ap_one%202/answer', { answer: 'allow_once' });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { id: 'ap_one 2', outcome: 'allowed', scope: 'once', by: 'page', won: true });
  assert.deepEqual(requests, [['http://engine.test', '/v1/browser/approvals/ap_one%202/answer', 'tok', { method: 'POST', body: { answer: 'allow_once' } }]]);

  const missing = await call(base, 'POST', '/api/remote-servers/9/browser-approvals/ap_one2/answer', { answer: 'deny' });
  assert.equal(missing.status, 404);
  assert.deepEqual(missing.body, { error: 'REMOTE_NOT_FOUND' }, 'remoteTarget sent its own error');
});

test('the proxy: 501 for an engine without the capability, the errors of remoteHas, and an engine error passes on', async () => {
  let mode = 'unsupported';
  const base = await proxyServer({
    remoteTarget: () => target,
    remoteHas: async (got, res) => {
      if (mode === 'unsupported') return false;
      if (mode === 'unreachable') { res.status(502).json({ error: 'REMOTE_CONNECTION_FAILED' }); return null; }
      return true;
    },
    request: async () => { throw Object.assign(new Error('APPROVAL_NOT_FOUND'), { statusCode: 404 }); },
    safeError: error => (/^[A-Z0-9_]+$/.test(error.message || '') ? error.message : 'REMOTE_CONNECTION_FAILED'),
  });
  const unsupported = await call(base, 'POST', '/api/remote-servers/7/browser-approvals/ap_one1/answer', { answer: 'deny' });
  assert.equal(unsupported.status, 501);
  assert.equal(unsupported.headers.get('cache-control'), 'no-store');
  assert.deepEqual(unsupported.body, {
    error: 'BROWSER_APPROVALS_UNSUPPORTED', message: 'This device runs an older version without browser requests; update it first',
  });

  mode = 'unreachable';
  const unreachable = await call(base, 'POST', '/api/remote-servers/7/browser-approvals/ap_one1/answer', { answer: 'deny' });
  assert.equal(unreachable.status, 502);
  assert.deepEqual(unreachable.body, { error: 'REMOTE_CONNECTION_FAILED' });

  mode = 'supported';
  const failed = await call(base, 'POST', '/api/remote-servers/7/browser-approvals/ap_one1/answer', { answer: 'deny' });
  assert.equal(failed.status, 404);
  assert.equal(failed.headers.get('cache-control'), 'no-store');
  assert.deepEqual(failed.body, { error: 'APPROVAL_NOT_FOUND' });
});

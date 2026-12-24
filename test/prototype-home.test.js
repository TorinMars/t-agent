// Prototypes across engines (services/prototype-home.js, routes/prototype.js): the page's router over a backend that is the main engine, goes through the main
// engine, or keeps its own prototypes (no main marked); the home routes the main engine serves; the hand-over of leftover files; the revise message.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const { createPrototypeService, LIMITS } = require('../services/prototype');
const { createPrototypeBackend, allowsHomeRequest, FEATURE, CAPABILITY } = require('../services/prototype-home');
const { createPrototypeRouter, reviseText } = require('../routes/prototype');

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'prototype-home-'));
const servers = [];
test.after(() => { for (const server of servers) { server.closeAllConnections(); server.close(); } fs.rmSync(work, { recursive: true, force: true }); });
const listen = app => new Promise(resolve => { const server = http.createServer(app); servers.push(server); server.listen(0, '127.0.0.1', () => resolve(server)); });
const newService = () => createPrototypeService({ dataDir: fs.mkdtempSync(path.join(work, 'd-')), log: () => {} });
const ME = { instanceId: 'engine-b', taskId: 5, terminalId: 'term-9' };

async function call(base, method, route, body) {
  const response = await fetch(`${base}${route}`, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

// A main engine: its service and backend, the router the page uses and the home router (trustForwarded) the other engines reach.
async function mainEngine() {
  const service = newService();
  const backend = createPrototypeBackend({ service });
  const page = express();
  page.use('/api/prototypes', createPrototypeRouter({ backend }));
  const home = express();
  home.use('/prototypes', createPrototypeRouter({ backend, trustForwarded: true }));
  const pageServer = await listen(page);
  const homeServer = await listen(home);
  return { service, backend, page: `http://127.0.0.1:${pageServer.address().port}/api/prototypes`, home: `http://127.0.0.1:${homeServer.address().port}` };
}

// The personal-home helper of an engine that is not the main one: `state` says where the main is; call() runs the request on the main's home router.
function fakeHome(main, state = {}) {
  const calls = [];
  const helper = {
    state: { mode: 'other', instance_id: 'main-id', name: 'T01', reason: null, ...state },
    calls,
    home() { return { peer: null, ...helper.state }; },
    async reach() { return { ...helper.state, ok: !helper.state.reason }; },
    async call(feature, request) {
      calls.push({ feature, ...request });
      if (helper.state.reason) throw Object.assign(new Error('REMOTE_OFFLINE'), { statusCode: 502 });
      assert.equal(feature, FEATURE);
      assert.ok(allowsHomeRequest(request.method, request.path), `${request.method} ${request.path} is allowed`);
      return call(main.home, request.method, request.path, request.body);
    },
  };
  return helper;
}

async function engineThrough(main, state) {
  const service = newService();
  const home = fakeHome(main, state);
  const backend = createPrototypeBackend({ service, home });
  const app = express();
  app.use('/api/prototypes', createPrototypeRouter({ backend }));
  const server = await listen(app);
  return { service, home, backend, page: `http://127.0.0.1:${server.address().port}/api/prototypes` };
}

test('the home routes are listed exactly, and nothing else is allowed', () => {
  for (const [method, route] of [['GET', '/prototypes'], ['POST', '/prototypes'], ['POST', '/prototypes/import'], ['GET', '/prototypes/pr-abcde12345'], ['PUT', '/prototypes/pr-abcde12345'],
    ['DELETE', '/prototypes/pr-abcde12345'], ['GET', '/prototypes/pr-abcde12345/head'], ['GET', '/prototypes/pr-abcde12345/versions/3'], ['POST', '/prototypes/pr-abcde12345/versions/3/restore'], ['POST', '/prototypes/pr-abcde12345/comments'],
    ['PATCH', '/prototypes/pr-abcde12345/comments/c2'], ['POST', '/prototypes/pr-abcde12345/comments/c2/replies']]) assert.ok(allowsHomeRequest(method, route), `${method} ${route}`);
  for (const [method, route] of [['GET', '/prototypes/sessions'], ['POST', '/prototypes/pr-abcde12345/revise'], ['DELETE', '/prototypes'], ['GET', '/prototypes/../api'], ['GET', '/mindmaps'],
    ['GET', '/prototypes/pr-abcde12345/comments'], ['PUT', '/prototypes/pr-ABCDE12345'], ['GET', '/prototypes/pr-abcde12345/versions/0'], ['POST', '/prototypes/pr-abcde12345/versions/0/restore'], ['GET', '/prototypes/pr-abcde12345/versions/3/restore'], ['POST', '/prototypes/pr-abcde12345/versions/3/restore/x']]) assert.ok(!allowsHomeRequest(method, route), `${method} ${route}`);
  assert.equal(CAPABILITY, 'prototypes:home');
});

test('on the main engine the page works on its own folder, and its list says where it is', async () => {
  const main = await mainEngine();
  const made = await call(main.page, 'POST', '', { title: 'First', device: 'phone' });
  assert.equal(made.status, 201);
  const id = made.body.id;
  const pushed = await call(main.page, 'PUT', `/${id}`, { screens: [{ id: 'home', html: '<p>hi</p>' }], message: 'v1' });
  assert.equal(pushed.status, 200);
  assert.equal(pushed.body.version, 1);
  const list = await call(main.page, 'GET', '');
  assert.equal(list.body.prototypes.length, 1);
  assert.deepEqual([list.body.where.mode, list.body.where.local], ['none', true], 'no main marked: this engine keeps its own');
  assert.equal((await call(main.page, 'GET', `/${id}/head`)).body.version, 1);
  assert.equal((await call(main.page, 'GET', '/pr-aaaaaaaaaa')).status, 404);
  assert.equal((await call(main.page, 'PUT', `/${id}`, { screens: [] })).status, 400);
  assert.equal((await call(main.page, 'PUT', `/${id}`, { screens: [{ id: 'a', html: 'x'.repeat(LIMITS.screenHtmlBytes + 1) }] })).status, 413);
  const bad = await fetch(`${main.page}`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'x' });
  assert.equal(bad.status, 400);
  const broken = await fetch(`${main.page}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' });
  assert.equal(broken.status, 400);
  assert.equal((await call(main.page, 'DELETE', `/${id}`)).status, 204);
  assert.equal((await call(main.page, 'GET', '')).body.prototypes.length, 0);
});

test('an engine that is not the main one keeps no file: every call goes to the main engine and its answer is the answer', async () => {
  const main = await mainEngine();
  const side = await engineThrough(main);
  const made = await call(side.page, 'POST', '', { title: 'Through' });
  assert.equal(made.status, 201);
  const id = made.body.id;
  assert.deepEqual((await main.service.list()).map(row => row.id), [id], 'it is on the main engine');
  assert.deepEqual(await side.service.list(), [], 'and not here');
  const pushed = await call(side.page, 'PUT', `/${id}`, { screens: [{ id: 'home', html: 'x' }, { id: 'two', html: 'y' }], message: 'hello' });
  assert.equal(pushed.body.version, 1);
  const comment = await call(side.page, 'POST', `/${id}/comments`, { screen: 'two', x: 0.5, y: 0.25, text: 'Bigger', anchor: { path: 'body', tag: 'body', ox: 0.5, oy: 0.25 } });
  assert.equal(comment.status, 201);
  assert.equal(comment.body.anchor.path, 'body', 'the anchor travels with it');
  assert.equal(comment.body.author, 'person');
  const list = await call(side.page, 'GET', '');
  assert.equal(list.body.prototypes[0].screens, 2);
  assert.deepEqual([list.body.where.mode, list.body.where.main.name, list.body.where.main.online, list.body.where.local], ['through', 'T01', true, false]);
  assert.equal((await call(side.page, 'GET', `/${id}`)).body.comments.length, 1);
  assert.equal((await call(side.page, 'PATCH', `/${id}/comments/c1`, { status: 'resolved' })).body.status, 'resolved');
  assert.equal((await call(side.page, 'GET', `/${id}/versions/1`)).body.message, 'hello');
  // The main's own refusals keep their status and code.
  const refused = await call(side.page, 'PUT', `/${id}`, { screens: [{ id: 'Bad Id', html: '' }] });
  assert.deepEqual([refused.status, refused.body.error], [400, 'INVALID_PROTOTYPE']);
  assert.equal((await call(side.page, 'GET', '/pr-aaaaaaaaaa')).status, 404);
  assert.equal((await call(side.page, 'DELETE', `/${id}`)).status, 204);
  assert.deepEqual(await main.service.list(), []);
});

test('an agent through another engine keeps its session and author (the main engine trusts the forwarded caller)', async () => {
  const main = await mainEngine();
  const side = await engineThrough(main);
  // The relay of that engine sets req.prototypeBy; here the router is built with actor 'agent' and a fixed session.
  const app = express();
  app.use((req, res, next) => { req.prototypeBy = ME; next(); });
  app.use('/p', createPrototypeRouter({ backend: side.backend, actor: 'agent', links: true, publicBase: () => 'https://t02.example' }));
  const server = await listen(app);
  const base = `http://127.0.0.1:${server.address().port}/p`;
  const made = await call(base, 'POST', '', { title: 'By agent' });
  assert.equal(made.status, 201);
  assert.deepEqual(made.body.createdBy, ME);
  assert.equal(made.body.link, `https://t02.example/open?to=${encodeURIComponent(`/h5?proto=${made.body.id}`)}`, 'the app-first link, on the address of the engine the caller used');
  assert.equal(made.body.pageLink, `https://t02.example/h5?proto=${made.body.id}`);
  const pushed = await call(base, 'PUT', `/${made.body.id}`, { screens: [{ id: 'a', html: 'x' }] });
  assert.deepEqual((await main.service.get(made.body.id)).versions[0].by, ME);
  assert.equal(pushed.body.link.endsWith(made.body.id), true);
  await call(side.page, 'POST', `/${made.body.id}/comments`, { screen: 'a', x: 0.1, y: 0.1, text: 'q' });
  const replied = await call(base, 'POST', `/${made.body.id}/comments/c1/replies`, { text: 'on it' });
  assert.equal(replied.body.replies[0].author, 'agent');
  const resolved = await call(base, 'PATCH', `/${made.body.id}/comments/c1`, { status: 'resolved', note: 'done' });
  assert.deepEqual([resolved.body.resolvedBy, resolved.body.replies.length], ['agent', 2]);
  // A page request cannot claim another author from the outside: only a home router (trustForwarded) reads _actor.
  const spoof = await call(side.page, 'POST', `/${made.body.id}/comments`, { screen: 'a', x: 0.1, y: 0.1, text: 'spoof', _actor: { author: 'agent' } });
  assert.equal(spoof.body.author, 'person');
});

test('the main engine away: 503 PROTOTYPE_MAIN_OFFLINE, and nothing is kept here', async () => {
  const main = await mainEngine();
  const side = await engineThrough(main, { reason: 'OFFLINE' });
  const list = await call(side.page, 'GET', '');
  assert.deepEqual([list.status, list.body.error], [503, 'PROTOTYPE_MAIN_OFFLINE']);
  assert.match(list.body.message, /T01/);
  assert.equal((await call(side.page, 'POST', '', { title: 'x' })).status, 503);
  assert.deepEqual(await side.service.list(), []);
});

test('an older main engine (no prototypes:home) is no main for prototypes: this engine keeps its own', async () => {
  const main = await mainEngine();
  const side = await engineThrough(main, { reason: 'UNSUPPORTED' });
  const made = await call(side.page, 'POST', '', { title: 'Mine' });
  assert.equal(made.status, 201);
  assert.equal((await side.service.list()).length, 1);
  assert.equal((await main.service.list()).length, 0);
  assert.equal((await call(side.page, 'GET', '')).body.where.mode, 'none');
  assert.deepEqual(side.home.calls, []);
});

test('leftover files are handed over to the main engine when one is marked, then moved to trash', async () => {
  const main = await mainEngine();
  const side = await engineThrough(main, { reason: 'UNSUPPORTED' });
  const a = (await call(side.page, 'POST', '', { title: 'A' })).body.id;
  const b = (await call(side.page, 'POST', '', { title: 'B' })).body.id;
  await call(side.page, 'PUT', `/${a}`, { screens: [{ id: 'one', html: '1' }], css: 'p{}' });
  await call(side.page, 'POST', `/${a}/comments`, { screen: 'one', x: 0.5, y: 0.5, text: 'keep me' });
  await main.service.importRecord(await side.service.exportRecord(b).then(({ meta, content }) => ({ meta, content }))); // B is on the main already, at the same version
  side.home.state = { mode: 'other', instance_id: 'main-id', name: 'T01', reason: null };
  await side.backend.migrate({ force: true });
  assert.deepEqual(await side.service.list(), [], 'no file is left here');
  const moved = await main.service.get(a);
  assert.deepEqual([moved.version, moved.css, moved.comments[0].text], [1, 'p{}', 'keep me']);
  assert.deepEqual((await main.service.list()).map(row => row.id).sort(), [a, b].sort());
  // Through the page now: the same list.
  assert.equal((await call(side.page, 'GET', '')).body.prototypes.length, 2);
});

test('a leftover that is ahead of the main stays here', async () => {
  const main = await mainEngine();
  const side = await engineThrough(main, { reason: 'UNSUPPORTED' });
  const id = (await call(side.page, 'POST', '', { title: 'Ahead' })).body.id;
  await call(side.page, 'PUT', `/${id}`, { screens: [{ id: 'one', html: '1' }] });
  const exported = await side.service.exportRecord(id);
  await main.service.importRecord({ meta: { ...exported.meta, version: 0, versions: [] }, content: { screens: [], css: '' } });
  side.home.state = { mode: 'other', instance_id: 'main-id', name: 'T01', reason: null };
  await side.backend.migrate({ force: true });
  assert.deepEqual((await side.service.list()).map(row => row.id), [id], 'not confirmed: kept');
});

test('"Ask the agent to revise" sends one message through the session delivery and says how it went', async () => {
  const main = await mainEngine();
  const sent = [];
  let state = 'sent';
  const messages = {
    send: async (caller, body) => { sent.push({ caller, body }); return { run_id: 'sm_0123456789abcdef', state: 'waiting', target: { engine: 'T02', task_id: 5, terminal_id: 'term-9', task_title: 'Design', title: 'main' } }; },
    status: async () => ({ state, reason: state === 'failed' ? 'busy_timeout' : undefined }),
    list: async () => ({ engines: [{ name: 'T02', instance_id: 'engine-b', online: true }], sessions: [
      { target: 'T02/5:term-9', engine: 'T02', instance_id: 'engine-b', task_id: 5, terminal_id: 'term-9', task_title: 'Design', title: 'main', agent: 'claude', state: 'idle', conversation: 'secret' },
      { target: 'T02/5:shell', engine: 'T02', instance_id: 'engine-b', task_id: 5, terminal_id: 'shell', task_title: 'Design', title: 'sh', agent: null, state: 'idle' }] }),
  };
  const app = express();
  app.use('/api/prototypes', createPrototypeRouter({ backend: main.backend, page: { messages: () => messages, owner: () => 'owner' } }));
  const base = `http://127.0.0.1:${(await listen(app)).address().port}/api/prototypes`;
  const id = (await call(base, 'POST', '', { title: 'Shop "quoted"', createdBy: ME })).body.id;
  await call(base, 'PUT', `/${id}`, { screens: [{ id: 'home', html: 'x' }] });
  assert.equal((await call(base, 'POST', `/${id}/revise`, {})).status, 409, 'no open comment');
  await call(base, 'POST', `/${id}/comments`, { screen: 'home', x: 0.1, y: 0.1, text: 'one' });
  await call(base, 'POST', `/${id}/comments`, { screen: 'home', x: 0.2, y: 0.2, text: 'two' });
  const answer = await call(base, 'POST', `/${id}/revise`, {});
  assert.equal(answer.status, 200);
  assert.deepEqual([answer.body.state, answer.body.count, answer.body.target.task_title], ['sent', 2, 'Design']);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.target, 'engine-b/5:term-9', 'the session that made it, by the engine-neutral identity');
  assert.equal(sent[0].body.plain, true);
  assert.equal(sent[0].body.text, reviseText({ count: 2, title: "Shop 'quoted'", id }));
  assert.match(sent[0].body.text, new RegExp(`tcli proto comments ${id} --open`));
  assert.deepEqual(sent[0].caller, { owner: 'owner', task_id: 0, terminal_id: 'page' });
  state = 'failed';
  const failed = await call(base, 'POST', `/${id}/revise`, { target: 'T03/9:x' });
  assert.deepEqual([failed.body.state, failed.body.reason], ['failed', 'busy_timeout']);
  assert.equal(sent[1].body.target, 'T03/9:x', 'a chosen session wins');
  // A prototype that was not made in a session needs a chosen one.
  const lone = (await call(base, 'POST', '', { title: 'Lone' })).body.id;
  await call(base, 'PUT', `/${lone}`, { screens: [{ id: 'a', html: 'x' }] });
  await call(base, 'POST', `/${lone}/comments`, { screen: 'a', x: 0.1, y: 0.1, text: 't' });
  const noSession = await call(base, 'POST', `/${lone}/revise`, {});
  assert.deepEqual([noSession.status, noSession.body.error], [409, 'PROTOTYPE_NO_SESSION']);
  // The session list: agent sessions only, without conversation ids.
  const sessions = await call(base, 'GET', '/sessions');
  assert.deepEqual(sessions.body.sessions.map(entry => entry.target), ['T02/5:term-9']);
  assert.ok(!JSON.stringify(sessions.body).includes('secret'));
  assert.equal(sessions.body.sessions[0].instance_id, 'engine-b');
});

test('restore through the page router: on the main engine, and through the main engine with the caller kept', async () => {
  const main = await mainEngine();
  const made = await call(main.page, 'POST', '', { title: 'History' });
  const id = made.body.id;
  await call(main.page, 'PUT', `/${id}`, { screens: [{ id: 'a', html: 'one' }], message: 'first' });
  await call(main.page, 'PUT', `/${id}`, { screens: [{ id: 'a', html: 'two' }, { id: 'b', html: 'x' }], message: 'second' });
  const restored = await call(main.page, 'POST', `/${id}/versions/1/restore`, { baseVersion: 2 });
  assert.equal(restored.status, 200);
  assert.deepEqual([restored.body.version, restored.body.screens.length, restored.body.versions.at(-1).message], [3, 1, 'Restored version 1']);
  const stale = await call(main.page, 'POST', `/${id}/versions/2/restore`, { baseVersion: 2 });
  assert.deepEqual([stale.status, stale.body.error], [409, 'PROTOTYPE_CONFLICT']);
  assert.equal((await call(main.page, 'POST', `/${id}/versions/9/restore`, {})).status, 404);
  assert.equal((await call(main.page, 'GET', `/${id}/versions`)).body.versions.every(entry => Number.isSafeInteger(entry.screens)), true);
  // Through another engine: the same answers, and the session of the agent travels with the request.
  const side = await engineThrough(main);
  const app = express();
  app.use((req, res, next) => { req.prototypeBy = ME; next(); });
  app.use('/p', createPrototypeRouter({ backend: side.backend, actor: 'agent', links: true, publicBase: () => 'https://t02.example' }));
  const server = await listen(app);
  const base = `http://127.0.0.1:${server.address().port}/p`;
  const through = await call(base, 'POST', `/${id}/versions/2/restore`, {});
  assert.equal(through.status, 200);
  assert.deepEqual([through.body.version, through.body.versions.at(-1).message, through.body.versions.at(-1).by], [4, 'Restored version 2', ME]);
  assert.equal(through.body.link, `https://t02.example/open?to=${encodeURIComponent(`/h5?proto=${id}`)}`);
  assert.equal(through.body.pageLink, `https://t02.example/h5?proto=${id}`);
  const conflict = await call(side.page, 'POST', `/${id}/versions/1/restore`, { baseVersion: 1 });
  assert.deepEqual([conflict.status, conflict.body.error], [409, 'PROTOTYPE_CONFLICT'], 'the conflict comes back from the main engine');
  assert.equal((await main.service.get(id)).version, 4);
});

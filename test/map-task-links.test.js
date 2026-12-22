// Mind map topics linked to T-Attention tasks (docs/design/mind-map-task-links.md): the topic's field (scripts/mindmap/doc.mjs), the way back in the
// task's meta (lib/map-task-link.js), the save guard of services/mindmap.js and the page's resolver (scripts/h5-shell/map-task-links.mjs).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createMindmapService } = require('../services/mindmap');
const { cleanMapRef, withMapRef, withoutMapRef, parseTaskArg } = require('../lib/map-task-link');

const docModule = import('../scripts/mindmap/doc.mjs');
const pageModule = import('../scripts/h5-shell/map-task-links.mjs');

const topic = (id, extra = {}, children = []) => ({ id, topic: id, ...extra, children });
const LINK = { instance: 'main-1', id: 7 };

test('the topic field is kept when well formed, dropped otherwise; copies lose it', async () => {
  const { sanitizeDoc, plainDoc, withoutTaskLinks } = await docModule;
  const bad = [{ instance: 'a', id: 0 }, { instance: 'a', id: '7' }, { instance: '', id: 1 }, { instance: 'a b', id: 1 }, { id: 1 }, { instance: 'a', id: 2 ** 60 }, 'a:1', null];
  const doc = sanitizeDoc({ nodeData: topic('root', { task: { ...LINK, title: 'extra' } }, bad.map((task, i) => topic(`b${i}`, { task }))) });
  assert.deepEqual(plainDoc(doc).nodeData.task, LINK);
  assert.ok(doc.nodeData.children.every(node => !('task' in node)));
  const copy = withoutTaskLinks({ ...topic('p', { task: LINK }, [topic('c', { task: LINK, note: 'n' })]) });
  assert.deepEqual(copy, topic('p', {}, [topic('c', { note: 'n' })]));
});

test('the way back in meta: other keys stay, only its own topic removes it', () => {
  const ref = { instance: 'e1', map: 'm1', topic: 't1', title: 'x'.repeat(400) };
  assert.equal(cleanMapRef(ref).title.length, 200);
  for (const bad of [null, {}, { ...ref, map: '../x' }, { ...ref, instance: 1 }]) assert.equal(cleanMapRef(bad), null);
  const meta = withMapRef({ keep: true }, cleanMapRef(ref));
  assert.equal(meta.keep, true);
  assert.equal(withoutMapRef(meta, { ...ref, topic: 'other' }), undefined);
  assert.deepEqual(withoutMapRef(meta, ref), { keep: true });
  assert.equal(withoutMapRef(withMapRef(null, cleanMapRef(ref)), ref), null);
  assert.equal(withoutMapRef(null, ref), undefined);
  assert.deepEqual(parseTaskArg('12'), { instance: null, id: 12 });
  assert.deepEqual(parseTaskArg('ab-1:3'), { instance: 'ab-1', id: 3 });
  for (const bad of ['', '0', 'a:', ':1', '1.5', 'x']) assert.equal(parseTaskArg(bad), null, bad);
});

test('the save guard keeps links a client without the feature drops', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'map-links-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const service = createMindmapService({ dataDir, log: () => {} });
  const data = () => ({ nodeData: topic('root', {}, [topic('a', { task: LINK }), topic('b', { task: { instance: 'x', id: 2 } }, [topic('c')])]) });
  const made = await service.create({ title: 'm', data: data() });
  let revision = 1;
  const save = async (next, features) => {
    await service.update(made.id, { revision, data: next, ...(features ? { features } : {}) });
    revision += 1;
    return (await service.get(made.id)).data.nodeData;
  };
  const stripped = () => ({ nodeData: topic('root', {}, [topic('a'), topic('b', {}, [topic('c')])]) });
  let stored = await save(stripped());
  assert.deepEqual(stored.children.map(node => node.task), [LINK, { instance: 'x', id: 2 }], 'kept');
  // A moved topic keeps its link; a removed one takes it along.
  stored = await save({ nodeData: topic('root', {}, [topic('c', {}, [topic('a')])]) });
  assert.deepEqual(stored.children[0].children[0].task, LINK);
  assert.ok(!JSON.stringify(stored).includes('"x"'));
  // A link the old client still sends (it cannot, but a newer value wins).
  stored = await save({ nodeData: topic('root', {}, [topic('a', { task: { instance: 'z', id: 3 } })]) });
  assert.deepEqual(stored.children[0].task, { instance: 'z', id: 3 });
  stored = await save({ nodeData: topic('root', {}, [topic('a')]) }, ['task']);
  assert.equal(stored.children[0].task, undefined, 'removed on purpose');
  // A map without links is stored exactly as sent.
  const plain = { nodeData: topic('root', {}, [topic('a', { extra: [1, 2] })]), other: 'kept' };
  const sent = JSON.stringify(plain);
  await save(plain);
  assert.equal(JSON.stringify((await service.get(made.id)).data), sent);
});

// ── The page's resolver ──
const item = (id, extra = {}) => ({ id, title: `Task ${id}`, status: 'todo', updated_at: '2026-01-01T00:00:00Z', ...extra });
const tagged = (raw, engine) => ({ ...raw, engine, key: `${engine}:${raw.id}` });
function page(attention, { sources = [], answers = {} } = {}) {
  let state = { attention: { status: 'ready', offline: [], ...attention }, sources, taskList: {}, wide: true };
  const listeners = new Set();
  const reads = [];
  const calls = [];
  const ui = {
    get: () => state,
    set: next => { state = { ...state, ...next }; listeners.forEach(listener => listener()); },
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    actions: {},
  };
  const api = async (method, url) => {
    reads.push(url);
    const answer = answers[url];
    if (answer instanceof Error) throw answer;
    if (!answer) throw Object.assign(new Error('nf'), { status: 404, data: { error: 'NOT_FOUND' } });
    return answer;
  };
  ui.actions.attentionCreate = async (body, engine) => { calls.push(['create', body, engine]); return tagged(item(50), engine); };
  ui.actions.attentionUpdate = async (key, body) => { calls.push(['update', key, body]); return tagged(item(Number(key.split(':').pop()), body), key.slice(0, key.lastIndexOf(':'))); };
  ui.actions.attentionDetail = async key => { calls.push(['detail', key]); return { item: item(1, { meta: { keep: 1 } }) }; };
  ui.actions.attentionAnnounceDone = () => calls.push(['done']);
  ui.actions.attentionAnnounceReject = () => calls.push(['reject']);
  return { ui, api, reads, calls };
}
const settled = () => new Promise(resolve => setTimeout(resolve, 5));
const engine = (key, owner, extra = {}) => ({ key, owner, instanceId: owner, ready: true, ...extra });
const source = (key, instanceId, capabilities = null) => ({ key, instanceId, capabilities });

test('no main engine: items map by their engine, one read for a task out of the capped list, missing and unsupported', async () => {
  const { createMapTaskLinks } = await pageModule;
  const world = page({ owner: 'me', engines: [engine('local', 'me'), engine('remote:3', 'k01')], items: [tagged(item(1), 'local'), tagged(item(1, { status: 'review' }), 'remote:3')] }, {
    sources: [source('local', 'me'), source('remote:3', 'k01', ['attention:remote']), source('remote:4', 'old', [])],
    answers: { '/api/remote-servers/3/attention/9': { item: item(9, { status: 'done', link_url: 'https://example.test/a' }) } },
  });
  const tasks = createMapTaskLinks(world.ui, { api: world.api });
  assert.equal(tasks.resolve({ instance: 'me', id: 1 }).item.status, 'todo');
  assert.equal(tasks.resolve({ instance: 'k01', id: 1 }).item.needsYou, true);
  assert.deepEqual(tasks.resolve({ instance: 'k01', id: 1 }).item.ref, { instance: 'k01', id: 1 });
  assert.ok(!JSON.stringify(tasks.list()).includes('remote:'), 'nothing page-relative');
  let told = 0;
  const stop = tasks.subscribe(() => { told += 1; });
  assert.equal(tasks.resolve({ instance: 'k01', id: 9 }).state, 'loading');
  assert.equal(tasks.resolve({ instance: 'k01', id: 9 }).state, 'loading');
  await settled();
  const found = tasks.resolve({ instance: 'k01', id: 9 });
  assert.deepEqual([found.state, found.item.status, found.item.link], ['ok', 'done', 'https://example.test/a']);
  assert.equal(world.reads.length, 1, 'read once');
  assert.ok(told >= 1);
  stop();
  tasks.resolve({ instance: 'me', id: 404 });
  await settled();
  assert.equal(tasks.resolve({ instance: 'me', id: 404 }).state, 'missing');
  assert.equal(tasks.resolve({ instance: 'old', id: 1 }).state, 'unsupported');
  assert.equal(tasks.resolve({ instance: 'nobody', id: 1 }).state, 'offline');
  assert.equal(tasks.openSession({ instance: 'me', id: 1 }), false);
});

test('a main engine: this machine lists the main\'s tasks; ids of an engine that moved there are missing; main away is offline', async () => {
  const { createMapTaskLinks } = await pageModule;
  const sources = [source('local', 'me'), source('remote:2', 'boss', ['attention:remote', 'attention:main'])];
  const world = page({ owner: 'boss', main: { mode: 'through', instance: 'boss' }, engines: [engine('local', 'boss')], items: [tagged(item(4), 'local')] }, { sources });
  const tasks = createMapTaskLinks(world.ui, { api: world.api });
  assert.equal(tasks.resolve({ instance: 'boss', id: 4 }).state, 'ok');
  assert.equal(tasks.resolve({ instance: 'me', id: 4 }).state, 'missing');
  assert.equal(world.reads.length, 0);
  world.ui.set({ attention: { status: 'error', main: { mode: 'through', instance: 'boss' }, mainOffline: {}, items: [], engines: [], offline: [] } });
  assert.equal(tasks.resolve({ instance: 'boss', id: 4 }).state, 'offline');
  await assert.rejects(tasks.create({ title: 't', map: { instance: 'me', map: 'm', topic: 't' } }));
  assert.equal(world.calls.length, 0, 'nothing is made while the main engine is away');
});

test('a read copy of an offline owner is shown as offline with its item', async () => {
  const { createMapTaskLinks } = await pageModule;
  const copy = { ...tagged(item(3), 'copy:gone'), copy: true, owner: 'gone' };
  const world = page({ owner: 'me', engines: [engine('local', 'me'), engine('copy:gone', 'gone', { copy: true, offline: true })], offline: [{ key: 'copy:gone' }], items: [copy] }, { sources: [source('local', 'me')] });
  const tasks = createMapTaskLinks(world.ui, { api: world.api });
  const found = tasks.resolve({ instance: 'gone', id: 3 });
  assert.deepEqual([found.state, found.item.title], ['offline', 'Task 3']);
  tasks.resolve({ instance: 'gone', id: 8 });
  await settled();
  assert.deepEqual(world.reads, ['/api/attention/copies/gone/8']);
});

test('create, link, unlink, confirm and reject go through T-Attention\'s own actions', async () => {
  const { createMapTaskLinks } = await pageModule;
  const world = page({ owner: 'me', engines: [engine('local', 'me')], items: [tagged(item(1, { meta: { keep: 1 } }), 'local')] }, { sources: [source('local', 'me')] });
  const tasks = createMapTaskLinks(world.ui, { api: world.api });
  const map = { instance: 'me', map: 'm1', topic: 't1', title: 'Plan' };
  assert.deepEqual(await tasks.create({ title: ' New ', notes: 'n', map }), { instance: 'me', id: 50 });
  assert.deepEqual(world.calls.at(-1), ['create', { title: 'New', notes: 'n', status: 'todo', meta: { mindmap: map } }, 'local']);
  await tasks.link({ instance: 'me', id: 1 }, map);
  assert.deepEqual(world.calls.at(-1), ['update', 'local:1', { meta: { keep: 1, mindmap: map } }]);
  const before = world.calls.length;
  await tasks.unlink({ instance: 'me', id: 1 }, map);
  assert.deepEqual(world.calls.slice(before).map(call => call[0]), ['detail'], 'meta that does not point there is left alone');
  await tasks.confirm({ instance: 'me', id: 1 });
  assert.deepEqual(world.calls.slice(-2), [['update', 'local:1', { status: 'done' }], ['done']]);
  await tasks.reject({ instance: 'me', id: 1 }, 'again');
  assert.equal(world.calls.at(-2)[2].activity.text, 'Rejected: again');
  assert.deepEqual(world.calls.at(-1), ['reject']);
});

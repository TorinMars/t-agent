// Which view a device wants for a Claude session and when it acts on it (scripts/h5-shell/view-switch.mjs; "Each device remembers its view" in
// docs/design/claude-chat-page.md). Pure: a map in the place of browser storage, a stand-in server. The real page is
// scripts/test-h5-view-switch-browser.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'view-switch.mjs')).href);
const storage = () => {
  const map = new Map();
  return { map, getItem: key => (map.has(key) ? map.get(key) : null), setItem: (key, value) => map.set(key, String(value)), removeItem: key => map.delete(key) };
};
const tick = () => new Promise(resolve => setImmediate(resolve));

// One session on a stand-in server and one device looking at it.
async function device(server, { phone = false } = {}) {
  const { createViewMemory, createViewSwitch } = await load();
  const memory = createViewMemory(storage());
  const seen = { posts: [], said: [], offers: [], state: null, ask: null };
  const row = { agent: 'claude', terminal_id: 't1' };
  const target = { key: 'local|1|t1', ident: 'engine|1|t1', from: { key: 'local' }, taskId: 1, terminalId: 't1', row };
  const other = { key: 'local|1|t2', ident: 'engine|1|t2', from: { key: 'local' }, taskId: 1, terminalId: 't2', row: { agent: null, terminal_id: 't2' } };
  const me = { memory, seen, row, target, shown: true, status: 'idle', gated: true };
  const read = () => { if (server.view === 'chat') row.ui = 'chat'; else delete row.ui; };
  me.viewer = createViewSwitch({
    publish: patch => { seen.state = patch.viewSwitch; seen.ask = patch.viewAsk; },
    post: async (at, body) => {
      seen.posts.push(body);
      if (server.busy && !body.force) throw Object.assign(new Error('busy'), { data: { error: 'CHAT_SESSION_BUSY', state: server.busy, queued: 0 } });
      if (server.refuse) throw Object.assign(new Error(server.refuse), { data: { error: server.refuse, message: 'No conversation.' } });
      server.view = body.ui;
      return {};
    },
    current: () => (me.shown ? target : other),
    fresh: async () => read(),
    ready: () => true,
    status: () => me.status,
    capable: () => true,
    gated: () => me.gated,
    engineName: () => 'K01',
    phone: () => phone,
    say: message => seen.said.push(message),
    offer: view => seen.offers.push(view),
    switched: () => {},
  }, memory);
  // The page reads the list again.
  me.read = async () => { read(); me.viewer.sync(); await tick(); await tick(); };
  me.leave = () => { me.shown = false; me.viewer.sync(); me.shown = true; };
  return me;
}

test('a choice is kept per device and wins over the default; the oldest of more than 500 and the sessions that are gone are dropped', async () => {
  const { createViewMemory, WISHES_KEY, WISHES_MAX } = await load();
  const store = storage();
  let now = 0;
  const memory = createViewMemory(store, () => (now += 1));
  assert.equal(memory.wish('e|1|a'), null);
  memory.setDefault('chat');
  assert.equal(memory.wish('e|1|a'), 'chat');
  memory.set('e|1|a', 'terminal');
  assert.equal(memory.wish('e|1|a'), 'terminal');
  memory.setDefault('none');
  assert.equal(memory.fallback(), null);
  for (let i = 0; i < WISHES_MAX; i += 1) memory.set(`e|2|${i}`, 'chat');
  assert.equal(Object.keys(JSON.parse(store.getItem(WISHES_KEY))).length, WISHES_MAX);
  assert.equal(memory.own('e|1|a'), null, 'the oldest went');
  memory.set('e|3|b', 'chat');
  memory.keepTask('e|2', new Set(['499']));
  assert.deepEqual(Object.keys(JSON.parse(store.getItem(WISHES_KEY))).sort(), ['e|2|499', 'e|3|b']);
});

test('two devices with different wishes never switch a session back and forth', async () => {
  const server = { view: 'terminal' };
  const computer = await device(server);
  const phone = await device(server, { phone: true });
  computer.memory.set('engine|1|t1', 'terminal');
  phone.memory.set('engine|1|t1', 'chat');
  await computer.read();
  await phone.read(); // the phone comes to the session: its wish applies
  assert.equal(server.view, 'chat');
  for (let i = 0; i < 3; i += 1) { await computer.read(); await phone.read(); }
  assert.equal(server.view, 'chat');
  assert.equal(computer.seen.posts.length, 0, 'the computer only follows');
  assert.equal(phone.seen.posts.length, 1);
  assert.deepEqual(computer.seen.state.bar, { kind: 'elsewhere', view: 'chat' });
  computer.leave();
  await computer.read(); // the person comes to it again on the computer
  assert.equal(server.view, 'terminal');
  for (let i = 0; i < 3; i += 1) { await phone.read(); await computer.read(); }
  assert.equal(server.view, 'terminal');
  assert.equal(phone.seen.posts.length, 1);
});

test('a busy session is not forced by a wish; it switches once when it is idle, and only while the bar is there', async () => {
  const server = { view: 'terminal', busy: 'running' };
  const phone = await device(server, { phone: true });
  phone.memory.set('engine|1|t1', 'chat');
  phone.status = 'running';
  await phone.read();
  assert.deepEqual(phone.seen.posts, [{ ui: 'chat' }]);
  assert.deepEqual(phone.seen.state.bar, { kind: 'wish', view: 'terminal' });
  assert.equal(phone.seen.ask, null);
  server.busy = null;
  phone.status = 'idle';
  phone.viewer.activity();
  await tick(); await tick();
  assert.equal(server.view, 'chat');
  assert.equal(phone.seen.posts.length, 2);

  const dismissed = await device({ view: 'terminal', busy: 'running' });
  dismissed.memory.set('engine|1|t1', 'chat');
  await dismissed.read();
  dismissed.viewer.dismiss();
  dismissed.viewer.activity();
  await tick();
  assert.equal(dismissed.seen.posts.length, 1);
});

test('the control asks before a busy session, forces on the answer, and the default is offered once', async () => {
  const server = { view: 'terminal', busy: 'waiting' };
  const phone = await device(server, { phone: true });
  await phone.read();
  phone.viewer.request(phone.target, 'chat');
  await tick();
  assert.deepEqual(phone.seen.ask, { to: 'chat', state: 'waiting', queued: 0, attached: 0, busy: false });
  assert.equal(server.view, 'terminal');
  phone.viewer.confirm();
  await tick(); await tick(); await tick();
  assert.equal(server.view, 'chat');
  assert.deepEqual(phone.seen.posts.at(-1), { ui: 'chat', force: true });
  assert.equal(phone.memory.own('engine|1|t1'), 'chat');
  assert.deepEqual(phone.seen.offers, ['chat']);
  server.busy = null;
  phone.viewer.request(phone.target, 'terminal');
  await tick(); await tick();
  phone.viewer.request(phone.target, 'chat');
  await tick(); await tick();
  assert.deepEqual(phone.seen.offers, ['chat'], 'never asked again');
});

test('a refusal is said once, turns the control off and is not retried', async () => {
  const server = { view: 'terminal', refuse: 'CHAT_SWITCH_UNSUPPORTED' };
  const phone = await device(server);
  phone.memory.set('engine|1|t1', 'chat');
  await phone.read();
  await phone.read();
  phone.viewer.activity();
  await tick();
  assert.equal(phone.seen.posts.length, 1);
  assert.deepEqual(phone.seen.said, ['No conversation.']);
  assert.deepEqual(phone.seen.state.off, { message: 'No conversation.' });
});

test('an engine without the gate is asked about first unless its data says idle, and the page never switches it on its own then', async () => {
  for (const status of ['running', 'waiting', 'unknown']) {
    const server = { view: 'terminal' };
    const page = await device(server);
    page.gated = false;
    page.status = status;
    await page.read();
    page.viewer.request(page.target, 'chat');
    await tick();
    assert.equal(page.seen.posts.length, 0, status);
    assert.equal(page.seen.ask.state, status);
    page.viewer.cancel();
    assert.equal(page.seen.ask, null);
    assert.equal(server.view, 'terminal');
    page.viewer.request(page.target, 'chat');
    page.viewer.confirm();
    await tick();
    assert.deepEqual(page.seen.posts, [{ ui: 'chat', force: true }], status);
  }
  const server = { view: 'terminal' };
  const phone = await device(server, { phone: true });
  phone.gated = false;
  phone.status = 'unknown';
  phone.memory.set('engine|1|t1', 'chat');
  await phone.read();
  assert.equal(phone.seen.posts.length, 0);
  assert.equal(phone.seen.ask, null, 'the automatic switch does not ask either');
  assert.deepEqual(phone.seen.state.bar, { kind: 'wish', view: 'terminal' });
  phone.status = 'idle';
  phone.viewer.activity();
  await tick();
  await tick();
  assert.deepEqual(phone.seen.posts, [{ ui: 'chat' }], 'once it is idle, without force');
});

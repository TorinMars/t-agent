// A Claude session has one view on every device: what a switch does and what a page says about it (scripts/h5-shell/view-switch.mjs; "One view on
// every device" in docs/design/claude-chat-page.md). Pure: a stand-in server. The real page is scripts/test-h5-view-switch-browser.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'view-switch.mjs')).href);
const tick = () => new Promise(resolve => setImmediate(resolve));

// One session on a stand-in server and one page looking at it. A computer and a phone run the same controller: nothing about the device is passed in.
async function device(server) {
  const { createViewSwitch } = await load();
  const seen = { posts: [], said: [], state: null, ask: null };
  const row = { agent: 'claude', terminal_id: 't1' };
  const target = { key: 'local|1|t1', from: { key: 'local' }, taskId: 1, terminalId: 't1', row };
  const other = { key: 'local|1|t2', from: { key: 'local' }, taskId: 1, terminalId: 't2', row: { agent: null, terminal_id: 't2' } };
  const me = { seen, row, target, shown: true, status: 'idle', gated: true };
  const read = () => { if (server.view === 'chat') row.ui = 'chat'; else delete row.ui; };
  me.viewer = createViewSwitch({
    publish: patch => { seen.state = patch.viewSwitch; seen.ask = patch.viewAsk; },
    post: async (at, body) => {
      seen.posts.push(body);
      if (server.busy && !body.force) throw Object.assign(new Error('busy'), { data: { error: 'CHAT_SESSION_BUSY', state: server.busy, queued: 0 } });
      if (server.refuse) throw Object.assign(new Error(server.refuse), { data: { error: server.refuse, message: 'No conversation.' } });
      if (body.auto && server.answer) return server.answer;
      server.view = body.ui;
      return body.auto ? { changed: true } : {};
    },
    current: () => (me.shown ? target : other),
    fresh: async () => read(),
    ready: () => true,
    status: () => me.status,
    capable: () => true,
    gated: () => me.gated,
    engineName: () => 'K01',
    say: message => seen.said.push(message),
    switched: () => {},
  });
  // The page reads the list again.
  me.read = async () => { read(); me.viewer.sync(); await tick(); await tick(); };
  me.leave = () => { me.shown = false; me.viewer.sync(); me.shown = true; };
  return me;
}

test('coming to a session never switches it, whichever view it runs in: by selecting it, again, or from the background', async () => {
  for (const view of ['terminal', 'chat']) {
    const server = { view };
    const page = await device(server);
    await page.read();
    page.leave();
    await page.read();
    page.viewer.foreground();
    await tick(); await tick();
    assert.equal(page.seen.posts.length, 0, view);
    assert.equal(server.view, view);
    assert.equal(page.seen.state.view, view);
    assert.equal(page.seen.state.bar, null);
    assert.equal(page.seen.ask, null);
  }
});

test('the person\'s switch applies to every page: the other follows it with a bar and never switches it back', async () => {
  const server = { view: 'terminal' };
  const computer = await device(server);
  const phone = await device(server);
  await computer.read();
  await phone.read();
  phone.viewer.request(phone.target, 'chat');
  await tick(); await tick();
  assert.equal(server.view, 'chat');
  assert.deepEqual(phone.seen.state, { key: 'local|1|t1', view: 'chat', off: null, bar: null });
  await computer.read();
  assert.deepEqual(computer.seen.state.bar, { kind: 'elsewhere', view: 'chat' });
  computer.leave();
  await computer.read(); // the person comes to it again
  computer.viewer.foreground();
  await tick(); await tick();
  assert.equal(server.view, 'chat');
  assert.equal(computer.seen.state.bar, null);
  assert.equal(computer.seen.posts.length, 0);
  assert.equal(phone.seen.posts.length, 1);
  // The bar's way back is the person's own switch.
  server.view = 'terminal';
  await computer.read();
  computer.viewer.dismiss();
  assert.equal(computer.seen.state.bar, null);
});

test('the control asks before a busy session and forces only on the answer', async () => {
  const server = { view: 'terminal', busy: 'waiting' };
  const page = await device(server);
  await page.read();
  page.viewer.request(page.target, 'chat');
  await tick();
  assert.deepEqual(page.seen.ask, { to: 'chat', state: 'waiting', queued: 0, attached: 0, busy: false });
  assert.equal(server.view, 'terminal');
  page.viewer.cancel();
  assert.equal(page.seen.ask, null);
  page.viewer.request(page.target, 'chat');
  await tick();
  page.viewer.confirm();
  await tick(); await tick(); await tick();
  assert.equal(server.view, 'chat');
  assert.deepEqual(page.seen.posts, [{ ui: 'chat' }, { ui: 'chat' }, { ui: 'chat', force: true }]);
});

test('a refusal is said once and turns the control off until the person comes to the session again', async () => {
  const server = { view: 'terminal', refuse: 'CHAT_SWITCH_UNSUPPORTED' };
  const page = await device(server);
  await page.read();
  page.viewer.request(page.target, 'chat');
  await tick(); await tick();
  assert.deepEqual(page.seen.said, ['No conversation.']);
  assert.deepEqual(page.seen.state.off, { message: 'No conversation.' });
  page.leave();
  await page.read();
  assert.equal(page.seen.state.off, null);
  assert.equal(page.seen.posts.length, 1);
});

test('an engine without the gate is asked about first unless its data says idle', async () => {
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
});

test('a marked terminal session moves to the chat when the person opens it, with a note; the foreground and an unmarked one do not', async () => {
  const server = { view: 'terminal' };
  const page = await device(server);
  page.viewer.sync();
  await tick(); await tick();
  assert.deepEqual(page.seen.posts, [], 'no mark: an older engine, or a view that was switched before');

  page.row.chat_auto = true;
  page.viewer.foreground();
  await tick(); await tick();
  assert.deepEqual(page.seen.posts, []);

  page.leave();
  await page.read();
  await tick(); await tick();
  assert.deepEqual(page.seen.posts, [{ ui: 'chat', auto: true }]);
  assert.equal(page.row.ui, 'chat');
  assert.deepEqual(page.seen.state.bar, { kind: 'auto', view: 'chat' });
  page.viewer.dismiss();
  assert.equal(page.seen.state.bar, null);
});

test('a session that stays a terminal is told nothing; only a reason that will not change turns the control off', async () => {
  for (const answer of [{ changed: false }, { changed: false, refusal: { error: 'CHAT_SWITCH_BACKGROUND', message: 'It runs in the background.' } }]) {
    const page = await device({ view: 'terminal', answer });
    page.row.chat_auto = true;
    page.viewer.sync();
    await tick(); await tick(); await tick();
    assert.equal(page.seen.posts.length, 1);
    assert.equal(page.row.ui, undefined);
    assert.equal(page.seen.ask, null);
    assert.deepEqual(page.seen.said, []);
    assert.equal(page.seen.state.bar, null);
    assert.deepEqual(page.seen.state.off, answer.refusal ? { message: 'It runs in the background.' } : null);
  }
});

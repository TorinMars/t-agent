// The download tracking of the extension with a mocked chrome.downloads ("Downloads" in docs/design/browser-downloads.md): which downloads are
// tracked (only those that follow an acting command within 10 s), attribution to a tab and session (referrer, site, recency), progress, complete,
// interrupted, downloads.list and downloads.wait (each entry returned once, the timeouts), what another session sees, the 50-entry limit, state
// across a worker restart and tab replacement. The real-browser test is in extension.test.cjs.
const { test } = require('node:test');
const assert = require('node:assert/strict');

function signal() {
  const listeners = [];
  return { addListener: f => listeners.push(f), fire: (...args) => listeners.forEach(f => f(...args)), listeners };
}
const tick = () => new Promise(r => setImmediate(r));
// Waits for a condition that resolves in microtasks or on the event loop, without sleeping longer than needed.
const until = async (check, label = 'condition') => {
  for (let i = 0; i < 500; i += 1) { if (check()) return; await tick(); }
  throw new Error(`Timed out waiting for ${label}`);
};

const A = 'sess-a|21|term-a';
const B = 'sess-b|21|term-b';
const SESSION_A = { key: A, task_id: '21', terminal_id: 'term-a' };
const SESSION_B = { key: B, task_id: '21', terminal_id: 'term-b' };

// One fake browser: tabs, a download list and the storage that survives a "worker restart" (a new `chrome` with the same storage).
function world({ storage = {}, tabs = new Map(), items = new Map() } = {}) {
  const env = { storage, tabs, items, calls: [], dl: [], throws: new Set(), clock: null, ready: Promise.resolve() };
  env.on = { created: signal(), changed: signal(), erased: signal(), removed: signal(), replaced: signal() };
  // The download controls a question uses: they record their calls, can be made to throw, and erase removes the item as Chrome does.
  const control = name => async arg => {
    const id = arg && typeof arg === 'object' ? arg.id : arg;
    env.dl.push([name, id]);
    if (env.throws.has(name)) throw new Error(`${name} refused`);
    if (name === 'erase') items.delete(id);
  };
  global.chrome = {
    storage: { session: { get: async () => storage, set: async v => { env.calls.push('set'); Object.assign(storage, JSON.parse(JSON.stringify(v))); } } },
    tabs: { onRemoved: env.on.removed, onReplaced: env.on.replaced, get: async id => { if (!tabs.has(id)) throw new Error('No tab'); return tabs.get(id); } },
    downloads: {
      onCreated: env.on.created, onChanged: env.on.changed, onErased: env.on.erased,
      search: async query => (items.has(query.id) ? [{ ...items.get(query.id) }] : []),
      pause: control('pause'), resume: control('resume'), cancel: control('cancel'), erase: control('erase'),
    },
  };
  env.item = (id, extra = {}) => {
    const item = {
      id, url: `https://acme.example/files/${id}.pdf`, finalUrl: `https://acme.example/files/${id}.pdf`, referrer: '', filename: `/tmp/dl/f${id}.pdf`, mime: 'application/pdf',
      state: 'in_progress', totalBytes: 1000, bytesReceived: 0, danger: 'safe', startTime: new Date(Date.now()).toISOString(), paused: false, ...extra,
    };
    items.set(id, item);
    return item;
  };
  // Chrome starts a download: the item exists, then onCreated.
  env.start = async (id, extra) => { env.on.created.fire({ ...env.item(id, extra) }); await tick(); await tick(); };
  env.update = async (id, patch, delta = patch) => {
    Object.assign(items.get(id), patch);
    env.on.changed.fire({ id, ...Object.fromEntries(Object.keys(delta).map(k => [k, { current: delta[k] }])) });
    await tick(); await tick();
  };
  env.finish = (id, extra = {}) => env.update(id, { state: 'complete', bytesReceived: items.get(id).totalBytes, endTime: new Date().toISOString(), ...extra }, { state: 'complete' });
  return env;
}

async function load() {
  const mod = await import('../downloads.js');
  return mod;
}
async function boot(env, mod, hooks = {}) {
  mod.initDownloads({ ready: env.ready, event: () => {}, ...hooks });
  return mod;
}
const list = (mod, session, p = {}) => mod.runDownload('downloads.list', p, { session });
const wait = (mod, session, p = {}) => mod.runDownload('downloads.wait', p, { session });
const tabsOf = (...rows) => new Map(rows.map(([id, url]) => [id, { id, url }]));

test('the module lists its methods and registers its own listeners', async () => {
  const mod = await load();
  assert.deepEqual(mod.DOWNLOAD_METHODS, ['downloads.list', 'downloads.wait']);
  const env = world();
  await boot(env, mod);
  assert.equal(env.on.created.listeners.length, 1);
  assert.equal(env.on.changed.listeners.length, 1);
  assert.equal(env.on.removed.listeners.length, 1);
  assert.equal(env.on.replaced.listeners.length, 1);
  // A page-less environment (the other fake-Chrome tests have no chrome.downloads) does not break the start.
  global.chrome = { storage: { session: { get: async () => ({}), set: async () => {} }, tabs: {} } };
  assert.doesNotThrow(() => mod.initDownloads({ ready: Promise.resolve(), event() {} }));
});

test('only a download that follows an acting command within 10 s is tracked', async () => {
  const mod = await load();
  const env = world({ tabs: tabsOf([1, 'https://acme.example/reports']) });
  await boot(env, mod);
  // The person's own download: no command.
  await env.start(1);
  assert.deepEqual((await list(mod, SESSION_A)).downloads, []);
  // A read does not explain a download.
  mod.noteCommand(1, 'page.snapshot', SESSION_A);
  mod.noteCommand(1, 'net.list', SESSION_A);
  mod.noteCommand(1, 'downloads.wait', SESSION_A);
  await env.start(2);
  assert.deepEqual((await list(mod, SESSION_A)).downloads, []);
  // A click does.
  mod.noteCommand(1, 'input.click', SESSION_A);
  await env.start(3);
  const { downloads } = await list(mod, SESSION_A);
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].download_id, 'd_3');
  assert.equal(downloads[0].session_key, A);
  assert.equal(downloads[0].tab_id, 1);
  assert.equal(downloads[0].state, 'in_progress');
  // The window is 10 s.
  const real = Date.now;
  try {
    let now = real();
    Date.now = () => now;
    mod.noteCommand(1, 'input.click', SESSION_A);
    now += 10_500;
    await env.start(4, { startTime: new Date(now).toISOString() });
    assert.equal((await list(mod, SESSION_A)).downloads.length, 1, 'late: not tracked');
    now = real();
  } finally { Date.now = real; }
});

test('attribution: the tab whose address is the referrer, else the one on the same site, else the most recent', async () => {
  const mod = await load();
  const env = world({ tabs: tabsOf([1, 'https://acme.example/reports'], [2, 'https://other.example/page'], [3, 'https://third.example/']) });
  await boot(env, mod);
  const act = (tab, session) => mod.noteCommand(tab, 'input.click', session);
  // By referrer: tab 3 acted last, but the referrer is the address of tab 1 (a fragment does not matter).
  act(1, SESSION_A); act(2, SESSION_B); act(3, SESSION_B);
  await env.start(10, { referrer: 'https://acme.example/reports#top' });
  assert.equal((await list(mod, SESSION_A)).downloads[0].tab_id, 1);
  assert.deepEqual((await list(mod, SESSION_B)).downloads, [], 'session B did not act in tab 1');
  // By site: the referrer is another page of other.example, the download comes from acme.example.
  await env.start(11, { referrer: 'https://other.example/elsewhere', url: 'https://cdn.nosite.example/x', finalUrl: 'https://cdn.nosite.example/x' });
  assert.equal((await list(mod, SESSION_B, { download_id: 'd_11' })).downloads[0].tab_id, 2);
  // By the download's own site when the referrer is empty.
  await env.start(12, { referrer: '', url: 'https://www.third.example/f.zip', finalUrl: 'https://www.third.example/f.zip' });
  assert.equal((await list(mod, SESSION_B, { download_id: 'd_12' })).downloads[0].tab_id, 3);
  // By recency: nothing matches; tab 3 acted last.
  await env.start(13, { referrer: 'https://nowhere.example/', url: 'https://files.nowhere.example/a', finalUrl: 'https://files.nowhere.example/a' });
  const last = (await list(mod, SESSION_B, { download_id: 'd_13' })).downloads[0];
  assert.equal(last.tab_id, 3);
  assert.equal(last.session_key, B);
  // A tab that is gone is not a candidate.
  env.tabs.delete(3);
  await env.start(14, { referrer: '', url: 'https://nowhere.example/b', finalUrl: 'https://nowhere.example/b' });
  assert.equal((await list(mod, SESSION_B, { download_id: 'd_14' })).downloads[0].tab_id, 2);
});

test('progress, complete and interrupted; the entry shape', async () => {
  const mod = await load();
  const env = world({ tabs: tabsOf([1, 'https://acme.example/reports']) });
  await boot(env, mod);
  mod.noteCommand(1, 'input.click', SESSION_A);
  await env.start(20, { filename: '/Users/dana/Downloads/q3.pdf', totalBytes: 214032 });
  let [entry] = (await list(mod, SESSION_A)).downloads;
  assert.deepEqual(Object.keys(entry).sort(), ['bytes_received', 'bytes_total', 'danger', 'download_id', 'ended_at', 'error', 'filename', 'mime', 'path', 'session_key', 'started_at', 'state', 'tab_id', 'url'].sort());
  assert.equal(entry.filename, 'q3.pdf');
  assert.equal(entry.path, '/Users/dana/Downloads/q3.pdf');
  assert.equal(entry.bytes_total, 214032);
  assert.equal(entry.ended_at, null);
  // Chrome sends no event for the bytes: the list asks Chrome.
  env.items.get(20).bytesReceived = 90000;
  [entry] = (await list(mod, SESSION_A)).downloads;
  assert.equal(entry.bytes_received, 90000);
  await env.finish(20);
  [entry] = (await list(mod, SESSION_A)).downloads;
  assert.equal(entry.state, 'complete');
  assert.equal(entry.bytes_received, 214032);
  assert.equal(typeof entry.ended_at, 'number');
  assert.equal(entry.error, null);
  // Interrupted is failed, with Chrome's reason.
  mod.noteCommand(1, 'input.click', SESSION_A);
  await env.start(21);
  await env.update(21, { state: 'interrupted', error: 'NETWORK_FAILED', endTime: new Date().toISOString() }, { state: 'interrupted', error: 'NETWORK_FAILED' });
  const failed = (await list(mod, SESSION_A, { download_id: 'd_21' })).downloads[0];
  assert.equal(failed.state, 'failed');
  assert.equal(failed.error, 'NETWORK_FAILED');
  // A filename that is not absolute (Chrome has not decided yet) gives no path.
  mod.noteCommand(1, 'input.click', SESSION_A);
  await env.start(22, { filename: '' });
  assert.equal((await list(mod, SESSION_A, { download_id: 'd_22' })).downloads[0].path, null);
  await env.update(22, { filename: 'relative/name.bin' });
  assert.equal((await list(mod, SESSION_A, { download_id: 'd_22' })).downloads[0].path, null, 'never a relative path');
  // Newest first, the limit, and the tab filter.
  const all = (await list(mod, SESSION_A)).downloads.map(e => e.download_id);
  assert.deepEqual(all, ['d_22', 'd_21', 'd_20']);
  assert.deepEqual((await list(mod, SESSION_A, { limit: 2 })).downloads.map(e => e.download_id), ['d_22', 'd_21']);
  assert.deepEqual((await list(mod, SESSION_A, { tab_id: 99 })).downloads, []);
  assert.equal((await list(mod, SESSION_A, { tab_id: null })).downloads.length, 3, 'a null tab means no filter');
  await assert.rejects(list(mod, SESSION_A, { tab_id: 'x' }), /BAD_PARAMS/);
  await assert.rejects(list(mod, SESSION_A, { download_id: '../x' }), /BAD_PARAMS/);
  await assert.rejects(list(mod, SESSION_A, { limit: 0 }), /BAD_PARAMS/);
});

test('wait returns each entry once, newest first; the timeouts', async () => {
  const mod = await load();
  const env = world({ tabs: tabsOf([1, 'https://acme.example/'], [2, 'https://other.example/']) });
  await boot(env, mod);
  mod.noteCommand(1, 'input.click', SESSION_A);
  await env.start(30);
  await env.finish(30);
  mod.noteCommand(2, 'input.click', SESSION_A);
  await env.start(31, { url: 'https://other.example/b', finalUrl: 'https://other.example/b' });
  await env.finish(31);
  let answer = await wait(mod, SESSION_A, { timeout_ms: 500 });
  assert.equal(answer.done, true);
  assert.equal(answer.download.download_id, 'd_31');
  answer = await wait(mod, SESSION_A, { timeout_ms: 500 });
  assert.equal(answer.download.download_id, 'd_30', 'the one no wait returned yet');
  await assert.rejects(wait(mod, SESSION_A, { timeout_ms: 60 }), /TIMEOUT: No download started in this tab/);
  // A named one can be asked again.
  assert.equal((await wait(mod, SESSION_A, { download_id: 'd_30', timeout_ms: 50 })).done, true);
  await assert.rejects(wait(mod, SESSION_A, { download_id: 'd_999', timeout_ms: 50 }), /DOWNLOAD_NOT_FOUND/);
  // The tab filter.
  mod.noteCommand(1, 'input.click', SESSION_A);
  await env.start(32);
  await assert.rejects(wait(mod, SESSION_A, { tab_id: 2, timeout_ms: 60 }), /TIMEOUT/);
  // In progress at the timeout: the entry, not done; the entry is not used up.
  const early = await wait(mod, SESSION_A, { tab_id: 1, timeout_ms: 80 });
  assert.equal(early.done, false);
  assert.equal(early.download.download_id, 'd_32');
  assert.equal(early.download.state, 'in_progress');
  // It completes while a wait is running.
  const pending = wait(mod, SESSION_A, { timeout_ms: 5000 });
  await new Promise(r => setTimeout(r, 60));
  await env.finish(32);
  const done = await pending;
  assert.equal(done.done, true);
  assert.equal(done.download.state, 'complete');
  // A wait that starts before the download does: it sees it start and finish.
  const before = wait(mod, SESSION_A, { timeout_ms: 5000 });
  await new Promise(r => setTimeout(r, 40));
  mod.noteCommand(1, 'input.click', SESSION_A);
  await env.start(33);
  await env.update(33, { bytesReceived: 500 }, { totalBytes: 1000 });
  await env.finish(33);
  assert.equal((await before).download.download_id, 'd_33');
  // A failed one ends the wait too.
  mod.noteCommand(1, 'input.click', SESSION_A);
  await env.start(34);
  await env.update(34, { state: 'interrupted', error: 'FILE_NO_SPACE' }, { state: 'interrupted', error: 'FILE_NO_SPACE' });
  const failed = await wait(mod, SESSION_A, { timeout_ms: 500 });
  assert.equal(failed.done, true);
  assert.equal(failed.download.state, 'failed');
  assert.equal(failed.download.error, 'FILE_NO_SPACE');
  await assert.rejects(wait(mod, SESSION_A, { timeout_ms: 'soon' }), /BAD_PARAMS/);
  // The wait is limited to 110 s: a larger number is cut (the entry is already done, so the answer is at once).
  mod.noteCommand(1, 'input.click', SESSION_A);
  await env.start(35);
  await env.finish(35);
  assert.equal((await wait(mod, SESSION_A, { timeout_ms: 999_999 })).done, true);
});

test('a session sees only its own entries', async () => {
  const mod = await load();
  const env = world({ tabs: tabsOf([1, 'https://acme.example/']) });
  await boot(env, mod);
  mod.noteCommand(1, 'input.click', SESSION_A);
  await env.start(40);
  await env.finish(40);
  assert.equal((await list(mod, SESSION_A)).downloads.length, 1);
  assert.deepEqual((await list(mod, SESSION_B)).downloads, []);
  assert.deepEqual((await list(mod, null)).downloads, []);
  await assert.rejects(list(mod, SESSION_B, { download_id: 'd_40' }), /DOWNLOAD_NOT_FOUND: No such download of this session/);
  await assert.rejects(wait(mod, SESSION_B, { download_id: 'd_40', timeout_ms: 50 }), /DOWNLOAD_NOT_FOUND/);
  await assert.rejects(wait(mod, SESSION_B, { timeout_ms: 50 }), /TIMEOUT/);
  // A session as a plain key works too; an older server (no session) has its own, separate entries.
  assert.equal((await list(mod, A)).downloads.length, 1);
  mod.noteCommand(1, 'input.click', null);
  await env.start(41);
  assert.deepEqual((await list(mod, null)).downloads.map(e => e.download_id), ['d_41']);
  assert.equal((await list(mod, SESSION_A)).downloads.length, 1);
});

test('at most 50 entries: the oldest finished one goes first', async () => {
  const mod = await load();
  const env = world({ tabs: tabsOf([1, 'https://acme.example/']) });
  await boot(env, mod);
  // One that never finishes, then 55 that do.
  mod.noteCommand(1, 'input.click', SESSION_A);
  await env.start(100, { startTime: new Date(Date.now() - 100_000).toISOString() });
  for (let i = 1; i <= 55; i += 1) {
    mod.noteCommand(1, 'input.click', SESSION_A);
    await env.start(100 + i, { startTime: new Date(Date.now() - 90_000 + i).toISOString() });
    await env.finish(100 + i);
  }
  const ids = (await list(mod, SESSION_A)).downloads.map(e => e.download_id);
  assert.equal(ids.length, 50);
  assert.ok(ids.includes('d_100'), 'the unfinished one stays');
  assert.ok(!ids.includes('d_101') && !ids.includes('d_106'), 'the oldest finished ones are gone');
  assert.ok(ids.includes('d_155'));
});

test('state survives a worker restart (chrome.storage.session); the worker state is waited for', async () => {
  const mod = await load();
  const storage = {};
  const first = world({ storage, tabs: tabsOf([1, 'https://acme.example/']) });
  await boot(first, mod);
  mod.noteCommand(1, 'input.click', SESSION_A);
  await first.start(50);
  await first.finish(50);
  assert.equal((await wait(mod, SESSION_A, { timeout_ms: 300 })).download.download_id, 'd_50');
  mod.noteCommand(1, 'input.click', SESSION_A);
  await first.start(51);
  assert.ok(Array.isArray(storage.downloads) && storage.downloads.length === 2);
  // The worker restarts: a new chrome and a new module state, the same storage; the recent command is remembered, and so is what a wait returned.
  let release;
  const second = world({ storage, tabs: tabsOf([1, 'https://acme.example/']), items: first.items });
  second.ready = new Promise(resolve => { release = resolve; });
  await boot(second, mod);
  second.on.created.fire({ ...second.item(52) });
  await tick();
  assert.equal(second.on.created.listeners.length, 1);
  release();
  await tick(); await tick(); await tick();
  const ids = (await list(mod, SESSION_A)).downloads.map(e => e.download_id);
  assert.deepEqual(ids, ['d_52', 'd_51', 'd_50']);
  const next = await wait(mod, SESSION_A, { timeout_ms: 100 });
  assert.equal(next.download.download_id, 'd_52', 'd_50 was returned before the restart');
  assert.equal(next.done, false);
  await second.finish(51);
  assert.equal((await list(mod, SESSION_A, { download_id: 'd_51' })).downloads[0].state, 'complete');
});

test('tabs: a replaced tab moves its entries, a closed tab keeps them', async () => {
  const mod = await load();
  const env = world({ tabs: tabsOf([1, 'https://acme.example/'], [2, 'https://acme.example/two']) });
  await boot(env, mod);
  mod.noteCommand(1, 'input.click', SESSION_A);
  await env.start(60);
  env.on.replaced.fire(7, 1);
  await tick(); await tick();
  assert.equal((await list(mod, SESSION_A, { tab_id: 7 })).downloads.length, 1);
  assert.equal((await list(mod, SESSION_A, { tab_id: 1 })).downloads.length, 0);
  // The act of the replaced tab moved too.
  env.tabs.set(7, { id: 7, url: 'https://acme.example/' });
  await env.start(61);
  assert.equal((await list(mod, SESSION_A, { download_id: 'd_61' })).downloads[0].tab_id, 7);
  // The tab closes: its act is dropped (a later download is not attributed to it), its entries stay.
  env.on.removed.fire(7);
  env.tabs.delete(7);
  await tick(); await tick();
  await env.start(62);
  assert.equal((await list(mod, SESSION_A)).downloads.length, 2);
  await env.finish(60);
  assert.equal((await list(mod, SESSION_A, { download_id: 'd_60' })).downloads[0].state, 'complete');
});

test('an erased download is over; an unknown one is ignored; a listener never throws on a broken event', async () => {
  const mod = await load();
  const env = world({ tabs: tabsOf([1, 'https://acme.example/']) });
  await boot(env, mod);
  mod.noteCommand(1, 'input.click', SESSION_A);
  await env.start(70);
  env.on.erased.fire(70);
  env.on.erased.fire(9999);
  env.on.changed.fire({ id: 9999, state: { current: 'complete' } });
  env.on.created.fire(null);
  env.on.created.fire({ id: 'x' });
  await tick(); await tick();
  const [entry] = (await list(mod, SESSION_A)).downloads;
  assert.equal(entry.state, 'failed');
  assert.equal(entry.error, 'ERASED');
  assert.equal((await list(mod, SESSION_A)).downloads.length, 1);
});

test('the url is cut and an unknown method is refused', async () => {
  const mod = await load();
  const env = world({ tabs: tabsOf([1, 'https://acme.example/']) });
  await boot(env, mod);
  mod.noteCommand(1, 'input.click', SESSION_A);
  await env.start(80, { url: `https://acme.example/${'a'.repeat(900)}`, finalUrl: `https://acme.example/${'a'.repeat(900)}` });
  assert.equal((await list(mod, SESSION_A)).downloads[0].url.length, 300);
  await assert.rejects(mod.runDownload('downloads.nope', {}, { session: SESSION_A }), /UNKNOWN_METHOD/);
});

// ── Asking before a download ("Asking before a download" in docs/design/browser-downloads.md) ──
test('a tracked download is paused and asked; while the question is open it shows asking', async () => {
  const mod = await load();
  const env = world({ tabs: tabsOf([1, 'https://acme.example/reports']) });
  const waiting = [];
  const asked = [];
  await boot(env, mod, { ask: info => { asked.push(info); return new Promise(resolve => waiting.push(resolve)); } });
  mod.noteCommand(1, 'input.click', SESSION_A);
  await env.start(90, { totalBytes: 5000 });
  await until(() => waiting.length === 1, 'the question');
  assert.deepEqual(env.dl, [['pause', 90]]);
  assert.deepEqual(asked, [{
    tab_id: 1, session_key: A, filename: 'f90.pdf', bytes: 5000,
    url: 'https://acme.example/files/90.pdf', site_url: 'https://acme.example/reports',
  }]);
  const [entry] = (await list(mod, SESSION_A)).downloads;
  assert.equal(entry.asking, true);
  assert.equal(entry.state, 'in_progress');
  const early = await wait(mod, SESSION_A, { timeout_ms: 80 });
  assert.equal(early.done, false);
  assert.equal(early.download.asking, true);
  waiting[0]('allowed');
  await until(() => env.dl.some(([name]) => name === 'resume'), 'the resume');
  assert.equal((await list(mod, SESSION_A)).downloads[0].asking, undefined);
});

test("'allowed' resumes the download and it completes normally", async () => {
  const mod = await load();
  const env = world({ tabs: tabsOf([1, 'https://acme.example/']) });
  const asked = [];
  await boot(env, mod, { ask: async info => { asked.push(info); return 'allowed'; } });
  mod.noteCommand(1, 'input.click', SESSION_A);
  await env.start(91);
  await until(() => env.dl.length === 2, 'the pause and the resume');
  assert.deepEqual(env.dl, [['pause', 91], ['resume', 91]]);
  assert.equal(asked.length, 1);
  let [entry] = (await list(mod, SESSION_A)).downloads;
  assert.equal(entry.asking, undefined);
  assert.equal(entry.state, 'in_progress');
  await env.finish(91);
  [entry] = (await list(mod, SESSION_A)).downloads;
  assert.equal(entry.state, 'complete');
});

test("a refused download is cancelled and erased; 'expired' is ACTION_TIMEOUT", async () => {
  for (const [verdict, error] of [['denied', 'ACTION_DENIED'], ['expired', 'ACTION_TIMEOUT'], ['cancelled', 'ACTION_DENIED']]) {
    const mod = await load();
    const env = world({ tabs: tabsOf([1, 'https://acme.example/']) });
    await boot(env, mod, { ask: async () => verdict });
    mod.noteCommand(1, 'input.click', SESSION_A);
    await env.start(92);
    await until(() => env.dl.some(([name]) => name === 'erase'), `${verdict}: the erase`);
    assert.deepEqual(env.dl, [['pause', 92], ['cancel', 92], ['erase', 92]], verdict);
    let [entry] = (await list(mod, SESSION_A)).downloads;
    assert.equal(entry.state, 'failed', verdict);
    assert.equal(entry.error, error, verdict);
    assert.equal(entry.asking, undefined);
    assert.equal(typeof entry.ended_at, 'number');
    // The events Chrome sends after the cancel and the erase do not change the answer.
    env.on.changed.fire({ id: 92, state: { current: 'interrupted' }, error: { current: 'USER_CANCELED' } });
    env.on.erased.fire(92);
    await tick(); await tick();
    [entry] = (await list(mod, SESSION_A)).downloads;
    assert.equal(entry.state, 'failed', verdict);
    assert.equal(entry.error, error, verdict);
  }
});

test('a download Chrome will not pause is not asked and is tracked as before', async () => {
  const mod = await load();
  const env = world({ tabs: tabsOf([1, 'https://acme.example/']) });
  env.throws.add('pause');
  const asked = [];
  await boot(env, mod, { ask: async info => { asked.push(info); return 'allowed'; } });
  mod.noteCommand(1, 'input.click', SESSION_A);
  await env.start(93);
  assert.deepEqual(env.dl, [['pause', 93]]);
  assert.equal(asked.length, 0);
  let [entry] = (await list(mod, SESSION_A)).downloads;
  assert.equal(entry.state, 'in_progress');
  assert.equal(entry.asking, undefined);
  await env.finish(93);
  [entry] = (await list(mod, SESSION_A)).downloads;
  assert.equal(entry.state, 'complete');
});

test("the person's own download is neither tracked nor paused", async () => {
  const mod = await load();
  const env = world({ tabs: tabsOf([1, 'https://acme.example/']) });
  const asked = [];
  await boot(env, mod, { ask: async info => { asked.push(info); return 'allowed'; } });
  await env.start(94);
  assert.deepEqual(env.dl, []);
  assert.deepEqual((await list(mod, SESSION_A)).downloads, []);
  assert.equal(asked.length, 0);
});

test('a hook that throws lets the download go on', async () => {
  const mod = await load();
  const env = world({ tabs: tabsOf([1, 'https://acme.example/']) });
  await boot(env, mod, { ask: async () => { throw new Error('broken hook'); } });
  mod.noteCommand(1, 'input.click', SESSION_A);
  await env.start(95);
  await until(() => env.dl.some(([name]) => name === 'resume'), 'the resume');
  assert.deepEqual(env.dl, [['pause', 95], ['resume', 95]]);
  const [entry] = (await list(mod, SESSION_A)).downloads;
  assert.equal(entry.state, 'in_progress');
  assert.equal(entry.asking, undefined);
});

test('without an ask hook every tracked download is allowed at once', async () => {
  const mod = await load();
  const env = world({ tabs: tabsOf([1, 'https://acme.example/']) });
  await boot(env, mod); // the default of initDownloads, as the existing tests use it
  mod.noteCommand(1, 'input.click', SESSION_A);
  await env.start(96);
  await until(() => env.dl.some(([name]) => name === 'resume'), 'the resume');
  assert.deepEqual(env.dl, [['pause', 96], ['resume', 96]]);
  assert.equal((await list(mod, SESSION_A)).downloads[0].asking, undefined);
});

test('events are handled while a question is open', async () => {
  const mod = await load();
  const env = world({ tabs: tabsOf([1, 'https://acme.example/']) });
  const waiting = [];
  const asked = [];
  await boot(env, mod, { ask: info => { asked.push(info); return new Promise(resolve => waiting.push(resolve)); } });
  mod.noteCommand(1, 'input.click', SESSION_A);
  await env.start(97);
  await until(() => waiting.length === 1, 'the first question');
  // While it waits, another command starts a second download: it is attributed, tracked and asked too.
  mod.noteCommand(1, 'input.click', SESSION_A);
  await env.start(98);
  await until(() => waiting.length === 2, 'the second question');
  const entries = (await list(mod, SESSION_A)).downloads;
  assert.deepEqual(entries.map(entry => entry.download_id), ['d_98', 'd_97']);
  assert.ok(entries.every(entry => entry.asking === true));
  assert.deepEqual(env.dl, [['pause', 97], ['pause', 98]]);
  for (const resolve of waiting) resolve('allowed');
  await until(() => env.dl.filter(([name]) => name === 'resume').length === 2, 'the resumes');
  assert.deepEqual((await list(mod, SESSION_A)).downloads.map(entry => entry.asking), [undefined, undefined]);
});

// ── Real headless Chromium: one click on an a[download], then downloads.wait ──
test('real Chromium: a click on a download link is tracked and downloads.wait reaches complete with a readable path', { timeout: 120000 }, async t => {
  const http = require('node:http');
  const fs = require('node:fs/promises');
  const path = require('node:path');
  const os = require('node:os');
  const { WebSocketServer } = require('ws');
  const { chromium } = require('playwright');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tagent-downloads-'));
  const profile = path.join(root, 'profile');
  const downloads = path.join(root, 'downloads'); // a temporary download folder: the person's own folder is never used
  await fs.mkdir(path.join(profile, 'Default'), { recursive: true });
  await fs.mkdir(downloads);
  // Headless Chromium downloads only into a folder it is told about, and without asking where to save.
  await fs.writeFile(path.join(profile, 'Default', 'Preferences'), JSON.stringify({ download: { default_directory: downloads, prompt_for_download: false, directory_upgrade: true }, savefile: { default_directory: downloads } }));
  const body = Buffer.from('report line\n'.repeat(5000));
  const server = http.createServer((req, res) => {
    if (req.url === '/files/report.txt') {
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Length', String(body.length));
      res.end(body);
      return;
    }
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><title>Downloads</title><a id="get" href="/files/report.txt" download="report.txt">Get the report</a>');
  });
  const wss = new WebSocketServer({ server, path: '/api/browser-ext/ws' });
  let socket, hello, seq = 0;
  const pending = new Map();
  wss.on('connection', ws => {
    socket = ws;
    ws.on('message', data => {
      const m = JSON.parse(data);
      if (m.type === 'hello') { hello = m; ws.send(JSON.stringify({ type: 'welcome', protocol: 1, server_name: 'Fixture', browser_id: 'fixture' })); }
      if (m.type === 'ping') ws.send('{"type":"pong"}');
      if (m.type === 'result') { pending.get(m.id)?.(m); pending.delete(m.id); }
    });
  });
  wss.on('error', () => {});
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const ext = path.resolve(__dirname, '..');
  let context;
  t.after(async () => {
    await context?.close();
    for (const c of wss.clients) c.terminate();
    await new Promise(r => wss.close(r));
    await new Promise(r => server.close(r));
    await fs.rm(root, { recursive: true, force: true });
  });
  context = await chromium.launchPersistentContext(profile, { headless: true, channel: 'chromium', downloadsPath: downloads, args: ['--headless=new', `--disable-extensions-except=${ext}`, `--load-extension=${ext}`] });
  const worker = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'));
  const extensionId = new URL(worker.url()).host;
  const setup = await context.newPage();
  // Playwright takes over downloads and names the files by a GUID; Chrome's own naming (the name the page asked for) is what the extension
  // reports in real use, so the behaviour is set back to plain "allow" into the temporary folder (the browser's own setting, no Playwright copy).
  const browserSession = await context.newCDPSession(setup);
  await browserSession.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
  await setup.goto(`chrome-extension://${extensionId}/options.html`);
  await setup.evaluate(async url => chrome.storage.local.set({ token: 'tab_local-fixture-only', server_url: url, name: 'Fixture' }), base);
  for (let n = 0; n < 100 && !hello; n++) await new Promise(r => setTimeout(r, 50));
  assert.ok(hello, 'the extension said hello');
  assert.ok(hello.features.includes('downloads'));
  assert.ok(hello.methods.includes('downloads.list') && hello.methods.includes('downloads.wait'));
  const cmd = (method, params, session) => new Promise((resolve, reject) => {
    const id = `c_${++seq}`;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Timeout: ${method}`)); }, 40000);
    pending.set(id, m => { clearTimeout(timer); resolve(m); });
    socket.send(JSON.stringify({ type: 'cmd', id, method, params, timeout_ms: 35000, ...(session ? { session } : {}) }));
  });
  const ok = async (method, params, session) => {
    const r = await cmd(method, params, session);
    assert.equal(r.ok, true, JSON.stringify(r));
    return r.result;
  };
  const mine = { key: 'engine|21|term-a', task_id: '21', terminal_id: 'term-a', name: 'claude-1' };
  const other = { key: 'engine|21|term-b', task_id: '21', terminal_id: 'term-b', name: 'claude-2' };
  const tabId = (await ok('tabs.open', { url: `${base}/page`, active: true }, mine)).tab.tab_id;
  await ok('page.wait', { tab_id: tabId, selector: '#get' }, mine);
  assert.deepEqual((await ok('downloads.list', {}, mine)).downloads, []);
  assert.equal((await cmd('downloads.wait', { timeout_ms: 300 }, mine)).error.code, 'TIMEOUT', 'nothing started');
  await ok('input.click', { tab_id: tabId, target: { selector: '#get' } }, mine);
  const answer = await ok('downloads.wait', { timeout_ms: 30000 }, mine);
  assert.equal(answer.done, true, JSON.stringify(answer));
  const entry = answer.download;
  assert.equal(entry.state, 'complete', JSON.stringify(entry));
  // The worker's redaction (lib/browser-redact.js) hides any value under a key with the word "session" in it, `session_key` included.
  assert.equal(typeof entry.session_key, 'string');
  assert.equal(entry.tab_id, tabId);
  assert.equal(entry.filename, 'report.txt');
  assert.equal(entry.bytes_total, body.length);
  assert.ok(path.isAbsolute(entry.path), entry.path);
  assert.ok(entry.url.startsWith(`${base}/files/report.txt`));
  assert.ok(Buffer.from(await fs.readFile(entry.path)).equals(body), 'the path is readable and holds the file');
  assert.equal(path.dirname(await fs.realpath(entry.path)), await fs.realpath(downloads), 'it went into the temporary folder');
  // The same session lists it; another session sees nothing and cannot name it.
  assert.deepEqual((await ok('downloads.list', {}, mine)).downloads.map(e => e.download_id), [entry.download_id]);
  assert.deepEqual((await ok('downloads.list', {}, other)).downloads, []);
  assert.equal((await cmd('downloads.list', { download_id: entry.download_id }, other)).error.code, 'DOWNLOAD_NOT_FOUND');
  // A download the person starts themselves (no command) is not tracked.
  await new Promise(r => setTimeout(r, 11000)); // the 10 s window of the click above has passed
  const own = await context.newPage();
  await own.goto(`${base}/page`);
  await own.evaluate(() => document.getElementById('get').click());
  await new Promise(r => setTimeout(r, 3000));
  assert.equal((await ok('downloads.list', {}, mine)).downloads.length, 1, "the person's own download is not listed");
  assert.equal((await ok('downloads.list', {}, other)).downloads.length, 0);
});

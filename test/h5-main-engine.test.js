// The page side of the main engine (scripts/h5-shell/main-engine.mjs, main-engine-store.mjs, core-fetch.mjs): the list of core routes agrees with the
// server's table (lib/main-settings-routes.js), the mapping of a path to /api/main-settings, the field picking of a page the main engine answers whole,
// the states of the shared settings, the words, and the one `fetch` that sends core requests to the main engine. The real sheet is
// scripts/test-h5-main-engine-browser.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const table = require('../lib/main-settings-routes');

const load = file => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', file)).href);

test('the page list of core routes is the server table: same methods, paths, groups, fields and `when`', async () => {
  const { CORE_ROUTES } = await load('main-engine.mjs');
  assert.equal(CORE_ROUTES.length, table.TABLE.length);
  table.TABLE.forEach((entry, index) => {
    const mine = CORE_ROUTES[index];
    assert.equal(mine.method, entry.method, `method of ${entry.path}`);
    assert.equal(mine.path.source, entry.path.source, `path of ${entry.path}`);
    assert.equal(mine.path.flags, entry.path.flags);
    assert.equal(mine.group, entry.group);
    assert.deepEqual(mine.fields || null, entry.fields || null);
    assert.equal(typeof mine.when, typeof entry.when);
    if (entry.when) for (const body of [undefined, null, {}, { language: 'zh' }, { enabled: true }, [], 'x']) assert.equal(mine.when(body), entry.when(body), `when(${JSON.stringify(body)})`);
  });
});

test('every shared page that the main engine answers whole names its shared field, and each is a GET of the table', async () => {
  const { SHARED_FIELD, coreEntry } = await load('main-engine.mjs');
  assert.deepEqual(SHARED_FIELD, { '/agent-config': 'defaults', '/attention-notify/config': 'rules', '/attention/widget/settings': 'language' });
  for (const route of Object.keys(SHARED_FIELD)) assert.ok(coreEntry('GET', `/api${route}`), route);
});

test('coreEntry reads the page path as written: the query is not part of it, Telegram’s plugin settings and other routes are not core', async () => {
  const { coreEntry } = await load('main-engine.mjs');
  assert.equal(coreEntry('PUT', '/api/oss/config').group, 'oss');
  assert.equal(coreEntry('DELETE', '/api/oss/config?provider=cos').group, 'oss');
  assert.equal(coreEntry('put', '/api/learn/enabled').group, 'learn-enabled');
  assert.equal(coreEntry('PUT', '/api/attention/plugins/email/config').group, 'notifier-plugins');
  assert.equal(coreEntry('PUT', '/api/attention/plugins/telegram/config'), null);
  assert.equal(coreEntry('POST', '/api/attention/plugins/email/test'), null);
  assert.equal(coreEntry('PUT', '/api/agent-config/servers/abc'), null);
  assert.equal(coreEntry('PUT', '/api/device-settings/3/attention/widget/settings'), null);
  assert.equal(coreEntry('GET', '/api/oss/config/'), null, 'a trailing slash is another path');
  assert.equal(coreEntry('GET', '/oss/config'), null, 'only page URLs');
  assert.equal(coreEntry('GET', undefined), null);
});

test('mainUrl puts the page path under /api/main-settings and keeps the query', async () => {
  const { mainUrl } = await load('main-engine.mjs');
  assert.equal(mainUrl('/api/translate/config'), '/api/main-settings/translate/config');
  assert.equal(mainUrl('/api/oss/config?provider=cos'), '/api/main-settings/oss/config?provider=cos');
});

test('splitWrite: a whole write, the shared field of a mixed write, and a write that is the device’s own', async () => {
  const { coreEntry, splitWrite } = await load('main-engine.mjs');
  const whole = coreEntry('PUT', '/api/translate/config');
  assert.deepEqual(splitWrite(whole, { a: 1 }), { main: { a: 1 }, rest: null });
  assert.deepEqual(splitWrite(whole, undefined), { main: undefined, rest: null });
  const widget = coreEntry('PUT', '/api/attention/widget/settings');
  assert.deepEqual(splitWrite(widget, { language: 'zh' }), { main: { language: 'zh' }, rest: null });
  assert.deepEqual(splitWrite(widget, { language: 'zh', enabled: false }), { main: { language: 'zh' }, rest: { enabled: false } });
  assert.deepEqual(splitWrite(widget, { enabled: false }), { main: null, rest: { enabled: false } }, 'no language: the device’s own switch');
});

test('mergeShared keeps this engine’s own fields and takes only the shared field of the main engine’s page', async () => {
  const { mergeShared } = await load('main-engine.mjs');
  const mine = { defaults: { claude: { model: 'mine' } }, overrides: { s1: 1 }, servers: [{ key: 'local' }] };
  const theirs = { defaults: { claude: { model: 'main' } }, overrides: { other: 1 }, servers: [{ key: 'x' }] };
  assert.deepEqual(mergeShared('/agent-config', mine, theirs), { defaults: { claude: { model: 'main' } }, overrides: { s1: 1 }, servers: [{ key: 'local' }] });
  assert.deepEqual(mergeShared('/attention-notify/config', { rules: 1, notifiers: ['a'], relay: 'mine' }, { rules: 2, notifiers: ['b'], relay: 'theirs' }), { rules: 2, notifiers: ['a'], relay: 'mine' });
  assert.deepEqual(mergeShared('/attention/widget/settings', { enabled: true, language: 'auto' }, { enabled: false, language: 'zh' }), { enabled: true, language: 'zh' });
  assert.deepEqual(mergeShared('/translate/config', { a: 1 }, { b: 2 }), { b: 2 }, 'a page with no shared field is the main engine’s whole answer');
  assert.deepEqual(mergeShared('/agent-config', mine, { overrides: {} }), mine, 'no shared field in the answer: this engine’s copy');
  assert.deepEqual(mergeShared('/agent-config', null, theirs), theirs);
});

test('kindOfCode maps the codes of /api/main-settings, and only offline, not linked and older block changes', async () => {
  const { kindOfCode, isBlock } = await load('main-engine.mjs');
  for (const code of ['REMOTE_OFFLINE', 'REMOTE_TIMEOUT', 'ENGINE_OFFLINE', 'ENGINE_UNAUTHORIZED']) assert.equal(kindOfCode(code), 'offline');
  assert.equal(kindOfCode('MAIN_ENGINE_NOT_LINKED'), 'not-linked');
  assert.equal(kindOfCode('MAIN_ENGINE_UNSUPPORTED'), 'unsupported');
  assert.equal(kindOfCode('MAIN_ENGINE_NOT_SET'), 'unset');
  assert.equal(kindOfCode('NOT_MAIN_ENGINE'), 'stale');
  assert.equal(kindOfCode('VALIDATION_FAILED'), null);
  assert.equal(kindOfCode(undefined), null);
  assert.equal(kindOfCode('toString'), null);
  assert.deepEqual(['offline', 'not-linked', 'unsupported', 'unset', 'stale', null].map(isBlock), [true, true, true, false, false, false]);
});

const VIEW = {
  main: { instance_id: 'k01', name: 'K01', self: false, online: true, linked: true, supported: true },
  candidates: [
    { instance_id: 't01', name: 'T01', self: true, online: true, supported: true, company_computer: false, reason: null },
    { instance_id: 'k01', name: 'K01', self: false, online: true, supported: true, company_computer: false, reason: null },
    { instance_id: 'w01', name: 'Work', self: false, online: true, supported: true, company_computer: true, reason: 'company_computer' },
    { instance_id: 'o01', name: 'Old', self: false, online: true, supported: false, company_computer: false, reason: 'unsupported' },
    { instance_id: 'a01', name: 'Away', self: false, online: false, supported: null, company_computer: false, reason: null },
  ],
};

test('sharedState: nothing locked without a Shared tab or a server that has no main engine; no main locks; the main’s own state decides the rest', async () => {
  const { normalizeView, sharedState } = await load('main-engine.mjs');
  const view = normalizeView(VIEW);
  assert.deepEqual(sharedState({ shared: false, view }), { locked: false, reason: '', line: '', main: null });
  assert.deepEqual(sharedState({ shared: true, view: null }), { locked: false, reason: '', line: '', main: null });
  const none = sharedState({ shared: true, view: normalizeView({ main: null, candidates: VIEW.candidates }) });
  assert.equal(none.locked, true);
  assert.equal(none.reason, 'no-main');
  assert.equal(none.line, 'Choose the main engine first. Shared settings are changed on it and sent to every engine.');
  const ok = sharedState({ shared: true, view });
  assert.deepEqual([ok.locked, ok.reason, ok.line], [false, '', 'Changes are saved on K01, the main engine, and sent to every engine.']);
  const self = sharedState({ shared: true, view: normalizeView({ ...VIEW, main: { ...VIEW.main, instance_id: 't01', name: 'T01', self: true } }) });
  assert.deepEqual([self.locked, self.line], [false, 'This device is the main engine. Changes here are sent to every engine.']);
  const off = sharedState({ shared: true, view: normalizeView({ ...VIEW, main: { ...VIEW.main, online: false } }) });
  assert.deepEqual([off.locked, off.reason, off.line], [true, 'offline', 'K01, the main engine, is offline. Shared settings can be changed when it is back.']);
  const unlinked = sharedState({ shared: true, view: normalizeView({ ...VIEW, main: { ...VIEW.main, linked: false, online: false } }) });
  assert.deepEqual([unlinked.locked, unlinked.reason, unlinked.line], [true, 'not-linked', 'This device is not linked to K01, the main engine. Link it to change shared settings.']);
  const old = sharedState({ shared: true, view: normalizeView({ ...VIEW, main: { ...VIEW.main, supported: false } }) });
  assert.deepEqual([old.locked, old.reason, old.line], [true, 'unsupported', 'Update K01 to change shared settings.']);
  const failed = sharedState({ shared: true, view, block: 'offline' });
  assert.deepEqual([failed.locked, failed.reason], [true, 'offline'], 'a failed call locks until one works');
  assert.equal(sharedState({ shared: true, view, block: 'unset' }).locked, false, 'a stale view is not a lock');
});

test('the core parts are the shared ones that hold core configuration, and every one of them is a part of the sheet', async () => {
  const { CORE_PARTS, isCorePart } = await load('main-engine.mjs');
  const { PARTS } = await load('settings-tabs.mjs');
  for (const id of CORE_PARTS) assert.ok(Object.hasOwn(PARTS, id) && ['shared', 'telegram'].includes(PARTS[id][1]), id);
  for (const id of ['main-engine', 'settings-sync', 'task-list-devices', 'browser-workflows', 'browser-sites', 'telegram', 'usage-record']) assert.equal(isCorePart(id), false, id);
  assert.equal(isCorePart('oss'), true);
});

test('candidateOptions: a company computer and an older engine are disabled with their reason, an offline one can be chosen, the current main stays listed', async () => {
  const { candidateOptions, normalizeView } = await load('main-engine.mjs');
  const options = candidateOptions(normalizeView(VIEW));
  const by = id => options.find(option => option.value === id);
  assert.deepEqual([by('t01').disabled, by('t01').self, by('t01').note], [false, true, '']);
  assert.deepEqual([by('w01').disabled, by('w01').note], [true, 'Company computers can’t be the main engine']);
  assert.deepEqual([by('o01').disabled, by('o01').note], [true, 'Update Old first']);
  assert.deepEqual([by('a01').disabled, by('a01').note], [false, 'Offline']);
  const gone = candidateOptions(normalizeView({ main: { instance_id: 'z', name: 'Gone', self: false, online: false, linked: false, supported: null }, candidates: VIEW.candidates.slice(0, 1) }));
  assert.deepEqual(gone.map(option => option.value), ['t01', 'z']);
  assert.equal(gone[1].note, 'Not linked');
  assert.deepEqual(candidateOptions(null), []);
});

test('the words of the confirmation and of a refused choice', async () => {
  const { confirmTitle, confirmText, CONFIRM_LABEL, chooseError } = await load('main-engine.mjs');
  assert.equal(confirmTitle('K01'), 'Make K01 the main engine?');
  assert.equal(confirmText('K01'), 'Shared settings are then changed on K01 and sent to every engine. The copy on K01 becomes the one every engine uses.');
  assert.equal(CONFIRM_LABEL, 'Make main engine');
  assert.equal(chooseError('MAIN_ENGINE_COMPANY', 'Work'), 'Company computers can’t be the main engine');
  assert.equal(chooseError('MAIN_ENGINE_UNSUPPORTED', 'Old'), 'Update Old first');
  assert.equal(chooseError('VALIDATION_FAILED', 'x'), '');
});

test('normalizeView drops anything malformed and is null for an older server’s answer', async () => {
  const { normalizeView } = await load('main-engine.mjs');
  assert.equal(normalizeView(null), null);
  assert.equal(normalizeView({}), null);
  assert.equal(normalizeView({ main: null, candidates: 'x' }), null);
  const view = normalizeView({ main: { instance_id: '' }, candidates: [null, { instance_id: 'a', name: 'A' }, { instance_id: 'b' }] });
  assert.equal(view.main, null);
  assert.deepEqual(view.candidates.map(entry => entry.instance_id), ['a']);
  assert.equal(view.candidates[0].online, true);
  assert.equal(view.candidates[0].supported, null);
});

// ---- core-fetch.mjs ----
const reply = (status, body) => ({
  ok: status >= 200 && status < 300, status,
  clone() { return this; }, json: async () => body, text: async () => JSON.stringify(body),
});

function harness(routes, view) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', body: init.body === undefined ? undefined : JSON.parse(init.body) });
    if (url === '/api/main-engine') return reply(200, view);
    const handler = routes[`${init.method || 'GET'} ${url}`];
    if (!handler) return reply(404, { error: 'NOT_FOUND' });
    return typeof handler === 'function' ? handler(init) : handler;
  };
  return { calls, fetch };
}
async function setup(routes, view) {
  const store = await load('main-engine-store.mjs');
  const core = await load('core-fetch.mjs');
  const h = harness(routes, view);
  store.reset();
  store.configure({ fetch: h.fetch, now: () => Date.now() });
  return { ...h, store, core };
}
const writes = calls => calls.filter(call => call.url !== '/api/main-engine');

test('coreFetch: a request that is not a core route is plain fetch, and nothing is asked about the main engine', async () => {
  const { core, calls } = await setup({ 'GET /api/tasks': reply(200, { tasks: [] }) }, VIEW);
  const res = await core.coreFetch('/api/tasks', {});
  assert.equal(res.status, 200);
  assert.deepEqual(calls.map(call => call.url), ['/api/tasks']);
});

test('coreFetch: without a main engine, or when this engine is the main one, a core request goes out as it is', async () => {
  for (const view of [{ main: null, candidates: VIEW.candidates }, { ...VIEW, main: { ...VIEW.main, instance_id: 't01', name: 'T01', self: true } }, null]) {
    const { core, calls } = await setup({ 'PUT /api/translate/config': reply(200, { ok: true }) }, view || {});
    const res = await core.coreFetch('/api/translate/config', { method: 'PUT', body: JSON.stringify({ model: 'm' }) });
    assert.equal(res.status, 200);
    assert.deepEqual(writes(calls), [{ url: '/api/translate/config', method: 'PUT', body: { model: 'm' } }]);
  }
});

test('coreFetch: with another engine as the main one, a write goes to /api/main-settings and never to this engine', async () => {
  const { core, calls, store } = await setup({ 'PUT /api/main-settings/translate/config': reply(200, { saved: 1 }) }, VIEW);
  const res = await core.coreFetch('/api/translate/config', { method: 'PUT', body: JSON.stringify({ model: 'm' }) });
  assert.deepEqual(await res.json(), { saved: 1 });
  assert.deepEqual(writes(calls), [{ url: '/api/main-settings/translate/config', method: 'PUT', body: { model: 'm' } }]);
  assert.equal(store.mainState().block, null);
});

test('coreFetch: the main engine offline, not linked or older: the write fails with the person’s words, the kind is kept, and nothing is written here', async () => {
  const cases = [
    [502, 'REMOTE_OFFLINE', 'offline', 'K01, the main engine, is offline. Shared settings can be changed when it is back.'],
    [502, 'REMOTE_TIMEOUT', 'offline', 'K01, the main engine, is offline. Shared settings can be changed when it is back.'],
    [409, 'MAIN_ENGINE_NOT_LINKED', 'not-linked', 'This device is not linked to K01, the main engine. Link it to change shared settings.'],
    [501, 'MAIN_ENGINE_UNSUPPORTED', 'unsupported', 'Update K01 to change shared settings.'],
  ];
  for (const [status, code, kind, words] of cases) {
    const { core, calls, store } = await setup({ 'PUT /api/main-settings/learn/speech/bailian-key': reply(status, { error: code }) }, VIEW);
    const res = await core.coreFetch('/api/learn/speech/bailian-key', { method: 'PUT', body: JSON.stringify({ api_key: 'k' }) });
    assert.equal(res.status, status);
    const data = await res.json();
    assert.deepEqual([data.error, data.message, data.code], [words, words, code]);
    assert.equal(store.mainState().block, kind);
    assert.deepEqual(writes(calls).map(call => call.url), ['/api/main-settings/learn/speech/bailian-key'], 'only the main engine was asked');
  }
});

test('coreFetch: a refusal of the main engine itself passes as it is, and a write that works clears the failure', async () => {
  const bad = await setup({ 'PUT /api/oss/config': reply(200, {}), 'PUT /api/main-settings/oss/config': reply(400, { error: 'Invalid bucket' }) }, VIEW);
  const res = await bad.core.coreFetch('/api/oss/config', { method: 'PUT', body: '{}' });
  assert.deepEqual([res.status, await res.json()], [400, { error: 'Invalid bucket' }]);
  let up = false;
  const flaky = await setup({ 'PUT /api/main-settings/oss/config': () => (up ? reply(200, { ok: 1 }) : reply(502, { error: 'REMOTE_OFFLINE' })) }, VIEW);
  await flaky.core.coreFetch('/api/oss/config', { method: 'PUT', body: '{}' });
  assert.equal(flaky.store.mainState().block, 'offline');
  up = true;
  await flaky.core.coreFetch('/api/oss/config', { method: 'PUT', body: '{}' });
  assert.equal(flaky.store.mainState().block, null);
});

test('coreFetch: removing one storage service sends its query to the main engine, which passes it on (only that service is removed there)', async () => {
  const { core, calls } = await setup({ 'DELETE /api/main-settings/oss/config?provider=cos': reply(200, {}) }, VIEW);
  const res = await core.coreFetch('/api/oss/config?provider=cos', { method: 'DELETE' });
  assert.equal(res.status, 200);
  assert.deepEqual(writes(calls).map(call => call.url), ['/api/main-settings/oss/config?provider=cos'], 'only the main engine was asked, with the query');
  const all = await setup({ 'DELETE /api/main-settings/oss/config': reply(200, {}) }, VIEW);
  assert.equal((await all.core.coreFetch('/api/oss/config', { method: 'DELETE' })).status, 200);
});

test('coreFetch: a mixed write of the window sends only the language to the main engine and the rest to this one', async () => {
  const { core, calls } = await setup({ 'PUT /api/main-settings/attention/widget/settings': reply(200, { language: 'zh' }), 'PUT /api/attention/widget/settings': reply(200, { enabled: false }) }, VIEW);
  const res = await core.coreFetch('/api/attention/widget/settings', { method: 'PUT', body: JSON.stringify({ language: 'zh', enabled: false }) });
  assert.equal(res.status, 200);
  assert.deepEqual(writes(calls), [
    { url: '/api/main-settings/attention/widget/settings', method: 'PUT', body: { language: 'zh' } },
    { url: '/api/attention/widget/settings', method: 'PUT', body: { enabled: false } },
  ]);
  const own = await setup({ 'PUT /api/attention/widget/settings': reply(200, { enabled: true }) }, VIEW);
  await own.core.coreFetch('/api/attention/widget/settings', { method: 'PUT', body: JSON.stringify({ enabled: true }) });
  assert.deepEqual(writes(own.calls).map(call => call.url), ['/api/attention/widget/settings'], 'the window’s own switch stays here');
});

test('coreFetch: a read comes from the main engine; a page it answers whole keeps this engine’s own fields', async () => {
  const plain = await setup({ 'GET /api/main-settings/translate/config': reply(200, { provider: 'main' }) }, VIEW);
  assert.deepEqual(await (await plain.core.coreFetch('/api/translate/config', {})).json(), { provider: 'main' });
  assert.deepEqual(writes(plain.calls).map(call => call.url), ['/api/main-settings/translate/config']);
  const page = await setup({
    'GET /api/main-settings/agent-config': reply(200, { defaults: { claude: { model: 'main' } }, servers: [{ key: 'main-only' }] }),
    'GET /api/agent-config': reply(200, { defaults: { claude: { model: 'mine' } }, servers: [{ key: 'local' }], overrides: { local: 1 } }),
  }, VIEW);
  assert.deepEqual(await (await page.core.coreFetch('/api/agent-config', {})).json(), { defaults: { claude: { model: 'main' } }, servers: [{ key: 'local' }], overrides: { local: 1 } });
});

test('coreFetch: when the main engine cannot be reached a read is this engine’s copy and the failure is kept', async () => {
  const down = await setup({ 'GET /api/main-settings/speech/config': reply(502, { error: 'REMOTE_OFFLINE' }), 'GET /api/speech/config': reply(200, { copy: 1 }) }, VIEW);
  assert.deepEqual(await (await down.core.coreFetch('/api/speech/config', {})).json(), { copy: 1 });
  assert.equal(down.store.mainState().block, 'offline');
  // The view already says it is offline: this engine’s copy, with no call to the main engine.
  const known = await setup({ 'GET /api/speech/config': reply(200, { copy: 2 }) }, { ...VIEW, main: { ...VIEW.main, online: false } });
  assert.deepEqual(await (await known.core.coreFetch('/api/speech/config', {})).json(), { copy: 2 });
  assert.deepEqual(writes(known.calls).map(call => call.url), ['/api/speech/config']);
});

test('coreFetch: a stale idea of the main engine (it changed) is read again and the write says to try again', async () => {
  const { core, store } = await setup({ 'PUT /api/main-settings/learn/enabled': reply(409, { error: 'NOT_MAIN_ENGINE' }) }, VIEW);
  const res = await core.coreFetch('/api/learn/enabled', { method: 'PUT', body: JSON.stringify({ enabled: false }) });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error, core.CHANGED_LINE);
  assert.equal(store.mainState().at, 0, 'the view is read again at the next request');
});

test('the main engine store: reads GET /api/main-engine once while it is fresh, treats 404 as no main engine, and chooses with PUT', async () => {
  const store = await load('main-engine-store.mjs');
  const seen = [];
  store.reset();
  store.configure({
    now: () => 1000,
    fetch: async (url, init = {}) => {
      seen.push(`${init.method || 'GET'} ${url} ${init.body || ''}`);
      return init.method === 'PUT' ? reply(200, { ...VIEW, main: { ...VIEW.main, instance_id: 't01', name: 'T01', self: true } }) : reply(200, VIEW);
    },
  });
  await store.ensureMainEngine();
  await store.ensureMainEngine();
  assert.deepEqual(seen, ['GET /api/main-engine ']);
  assert.equal(store.mainState().view.main.name, 'K01');
  const view = await store.chooseMainEngine('t01');
  assert.equal(view.main.self, true);
  assert.equal(seen[1], 'PUT /api/main-engine {"instance_id":"t01"}');
  assert.equal(store.mainState().view.main.instance_id, 't01');
  store.reset();
  store.configure({ now: () => 1000, fetch: async () => reply(404, { error: 'NOT_FOUND' }) });
  assert.equal(await store.ensureMainEngine(), null);
  assert.equal(store.mainState().missing, true);
  store.configure({ fetch: async () => reply(400, { error: 'MAIN_ENGINE_COMPANY' }) });
  await assert.rejects(store.chooseMainEngine('w01'), error => error.message === 'MAIN_ENGINE_COMPANY' && error.status === 400);
});

test('the Learn voice sends its key and its status through coreFetch', async () => {
  const voice = await load('learn-voice.mjs');
  const core = await load('core-fetch.mjs');
  const store = await load('main-engine-store.mjs');
  const urls = [];
  store.reset();
  store.configure({
    now: () => Date.now(),
    fetch: async (url, init = {}) => {
      urls.push(`${init.method || 'GET'} ${url}`);
      if (url === '/api/main-engine') return reply(200, VIEW);
      return reply(502, { error: 'REMOTE_OFFLINE' });
    },
  });
  await assert.rejects(voice.saveBailianKey({ api_key: 'k', workspace: 'llm-a' }), error => error.status === 502 && error.message === 'K01, the main engine, is offline. Shared settings can be changed when it is back.');
  assert.ok(urls.includes('PUT /api/main-settings/learn/speech/bailian-key'));
  assert.ok(!urls.includes('PUT /api/learn/speech/bailian-key'), 'never written on this engine');
  assert.equal(typeof core.coreFetch, 'function');
});

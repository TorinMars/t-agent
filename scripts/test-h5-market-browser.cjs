// The plugins in "Apps and plugins" on the MUI page (Settings: scripts/h5-shell/PluginMarketGroup.jsx, CatalogueList.jsx, PluginPage.jsx, plugin-catalog.mjs,
// MarketDialogs.jsx, VscodeInstall.jsx; "Apps and plugins" in docs/design/plugin-market.md) in real Chromium, with the API stubbed by Playwright routes (the list of
// apps is empty here; scripts/test-h5-apps-manage-browser.cjs covers the apps' rows):
// - phone 390x844 (touch): the two tabs with their counts, Installed (the built-in plugins, the plugins of the shared list and the linked folder of this
//   device, one list by name) and Available (the ones that are not installed, with Install, and the tools under them), the search and the kind filter (in the page,
//   no request); Install opens the confirmation with the prepared preview (Cancel installs nothing) and, once installed here, puts the plugin into the
//   shared list (PUT /api/plugin-market/installed) so every linked device installs it; a plugin's page: About with Update / Remove, Every device (this
//   engine, K01 installing, Old Mac too old: "Old Mac needs an update to install plugins from here"), Retry on this engine and on K01 (through the
//   device-settings proxy); Remove from every device (purge here, then the tombstone in the list); a linked folder is unlinked on this device only;
//   a built-in plugin says it cannot be removed; "Install from Git URL…" (bad address, failing clone, "Prepare again" for an expired preview and for
//   PREPARE_EXPIRED), "Link local folder…", "Check for updates", "Sources" (https only, add and remove).
// - phone 390x844: "Install into VS Code" in the page of a VS Code extension (This device): the dialog, done, failed with "Try again", not valid,
//   and no `code` command with "Check again".
// - phone 320x640 (touch): the tabs, a page and the confirmation fit the width, and the buttons are 44px.
// - computer 1440x900 (mouse): a page is a dialog; an install through the confirmation.
// H5_SHOT_DIR=<dir> saves screenshots (phones at 3x).
const { chromium } = require('playwright');
const { openGroup: openSettingsGroup, openPluginPage, closePluginPage, pluginPage } = require('./settings-test-helper.cjs');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const SHA = '0123456789abcdef0123456789abcdef01234567';
const OFFICIAL = 'https://raw.githubusercontent.com/example/t-agent/main/marketplace.json';

const OVERVIEW = () => ({
  listeners: [{ name: 'claude', version: '1.0.0', description: 'Claude Code hooks', origin: 'builtin', dev: false, local: { hookPath: true, loggedIn: true, toolHooks: true, installable: false, itemCount: 0 } }],
  notifiers: [{ name: 'telegram', version: '1.0.0', description: 'Telegram message or call', loaded: true, enabled: true, configured: true, origin: 'builtin', dev: false, statuses: {} }],
});
// The index entries and the user plugins of the stubbed server (GET /api/attention/market).
const INDEX = () => [
  { name: 'telegram', kind: 'notifier', description: 'Telegram message or call', version: '1.0.0', author: 'T-Agent', tags: ['chat', 'call'], builtIn: true, installed: true, installedVersion: '1.0.0', origin: 'builtin', dev: false, updateAvailable: false },
  { name: 'slack', kind: 'notifier', description: 'Slack channel messages', version: '0.3.0', author: 'Ann Example', tags: ['chat', 'work'], repo: 'https://github.com/ann/slack-notifier.git', ref: 'v0.3.0', builtIn: false, installed: false, installedVersion: null, origin: null, dev: false, updateAvailable: false },
  { name: 'hookbox', kind: 'listener', description: 'Example notify hook', version: '2.0.0', author: 'Bob', tags: ['agent'], repo: 'https://github.com/bob/hookbox.git', ref: 'main', builtIn: false, installed: true, installedVersion: '1.0.0', origin: 'index', dev: false, updateAvailable: true },
];
const USER = () => [
  { name: 'hookbox', kind: 'listener', version: '1.0.0', description: 'Example notify hook', origin: 'index', dev: false, source: { type: 'index', url: 'https://github.com/bob/hookbox.git', ref: 'main', commit: 'aaaaaaa' }, updateAvailable: true },
  { name: 'gitty', kind: 'listener', version: '0.1.0', description: 'A listener from a Git URL', origin: 'git', dev: false, source: { type: 'git', url: 'https://example.test/gitty.git', ref: '', commit: 'bbbbbbb' }, updateAvailable: false },
  { name: 'mine', kind: 'notifier', version: '0.0.1', description: 'My notifier in development', origin: 'link', dev: true, source: { type: 'link', url: '/home/me/mine' }, updateAvailable: false },
];
const BUILT = (name, kind) => ({ name, kind, builtIn: true, installed: true, version: '1.0.0', state: 'builtin' });

async function openPage(browser, { viewport, touch = true, vscode = false }) {
  const scale = SHOTS && touch ? { deviceScaleFactor: 3 } : {};
  const context = await browser.newContext({ viewport, ...(touch ? { isMobile: true, hasTouch: true } : {}), ...scale });
  const page = await context.newPage();
  const errors = [];
  const calls = []; // { method, path, body } of every /api/attention, /api/plugin-market and device-settings request
  const db = { index: INDEX(), user: USER(), extra: [], prepared: new Map(), next: 1, expireNext: 0, failInstallOnce: false };
  // This engine (Home Mac): the built-in plugins, hookbox and gitty of the shared list (gitty failed here), and a linked folder.
  db.local = [BUILT('claude', 'listener'), BUILT('telegram', 'notifier'),
    { name: 'hookbox', kind: 'listener', builtIn: false, installed: true, version: '1.0.0', origin: 'index', state: 'installed' },
    { name: 'gitty', kind: 'listener', builtIn: false, installed: false, version: '', origin: 'git', state: 'failed', code: 'GIT_FAILED', message: 'git fetch failed: repository not found' },
    { name: 'mine', kind: 'notifier', builtIn: false, installed: true, version: '0.0.1', origin: 'link', state: 'kept' }];
  // K01 through the link: hookbox still installing, gitty failed there too. Old Mac answers 404: too old to install plugins from here.
  db.k01 = [BUILT('claude', 'listener'), BUILT('telegram', 'notifier'),
    { name: 'hookbox', kind: 'listener', builtIn: false, installed: false, version: '', origin: 'index', state: 'installing' },
    { name: 'gitty', kind: 'listener', builtIn: false, installed: false, version: '', origin: 'git', state: 'failed', code: 'GIT_FAILED', message: 'git fetch failed on K01' }];
  db.list = {
    hookbox: { installed: true, kind: 'listener', source: { type: 'index' }, version: '1.0.0', commit: 'aaaaaaa', at: 10, by: 'i-home' },
    gitty: { installed: true, kind: 'listener', source: { type: 'git', url: 'https://example.test/gitty.git', ref: '', path: '' }, version: '0.1.0', commit: 'bbbbbbb', at: 11, by: 'i-k01' },
  };
  page.on('pageerror', error => errors.push(error.message));
  // The VS Code extensions of the stubbed server and what VS Code has (GET /market/plugins/:name/vscode).
  const NOT = () => ({ installed: false, version: null, up_to_date: false });
  const OLDER = () => ({ installed: true, version: '0.3.1', up_to_date: false });
  const vsc = { cli: true, post: null, posts: [], gets: [], state: { 't-agent-vscode': { desktop: NOT() }, 'yaml-snippets': { desktop: OLDER() } }, version: { 't-agent-vscode': '1.0.0', 'yaml-snippets': '0.4.0' } };
  if (vscode) {
    db.index.push({ name: 't-agent-vscode', kind: 'vscode', description: 'Protocol Buffers (.proto) syntax highlighting for VS Code.', version: '1.0.0', author: 'T-Agent', tags: ['protobuf', 'syntax'], builtIn: true, installed: true, installedVersion: '1.0.0', origin: 'builtin', dev: false, updateAvailable: false },
      { name: 'yaml-snippets', kind: 'vscode', description: 'Snippets for YAML files in VS Code.', version: '0.4.0', author: 'Torin', tags: ['yaml'], builtIn: false, installed: true, installedVersion: '0.3.1', origin: 'index', dev: false, updateAvailable: true });
    db.user.push({ name: 'yaml-snippets', kind: 'vscode', version: '0.3.1', description: 'Snippets for YAML files in VS Code.', origin: 'index', dev: false, source: { type: 'index', url: 'https://github.com/torin/yaml-snippets.git', ref: 'main', commit: 'ccccccc' }, updateAvailable: true });
    db.local.push(BUILT('t-agent-vscode', 'vscode'), { name: 'yaml-snippets', kind: 'vscode', builtIn: false, installed: true, version: '0.3.1', origin: 'index', state: 'installed' });
    db.list['yaml-snippets'] = { installed: true, kind: 'vscode', source: { type: 'index' }, version: '0.3.1', commit: 'ccccccc', at: 12, by: 'i-home' };
  }
  await page.addInitScript(() => {
    window.sockets = [];
    window.WebSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; this.sent = []; window.sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send() {}
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
    window.EventSource = class extends EventTarget { constructor(url) { super(); this.url = url; this.readyState = 1; } close() { this.readyState = 2; } };
    setInterval(() => { const accept = document.getElementById('h5-confirm-accept'); if (accept) accept.click(); }, 20); // the one confirm dialog (Confirm.jsx) is accepted at once
  });
  const listing = (q, kind) => {
    const words = (q || '').toLowerCase().split(/\s+/).filter(Boolean);
    const plugins = db.index.filter(entry => (!kind || entry.kind === kind) && words.every(word => [entry.name, entry.description, entry.author, ...entry.tags].join(' ').toLowerCase().includes(word)));
    return { plugins, installed: db.user, sources: [{ url: OFFICIAL, official: true, ok: true, stale: false, count: db.index.length }, ...db.extra.map(url => ({ url, official: false, ok: false, stale: true, error: 'INDEX_UNAVAILABLE' }))] };
  };
  const preview = body => {
    const prepareId = `p${db.next++}`;
    const ttl = db.expireNext || 600000;
    db.expireNext = 0;
    const expiresAt = new Date(Date.now() + ttl).toISOString();
    const base = { prepareId, expiresAt, commit: SHA, shortCommit: SHA.slice(0, 7), hasPackageJson: false, dependencies: [], warnings: [], update: null, events: [], config: [] };
    if (body.update) {
      const entry = db.index.find(item => item.name === body.update);
      db.prepared.set(prepareId, { name: entry.name, update: true });
      return { ...base, name: entry.name, kind: entry.kind, manifest: { name: entry.name, version: entry.version, kind: entry.kind, description: entry.description },
        source: { type: 'index', url: entry.repo, ref: entry.ref, path: '', commit: SHA }, files: { count: 4, totalBytes: 2048, list: [] },
        update: { from: { version: entry.installedVersion, commit: 'aaaaaaa' }, to: { version: entry.version, commit: SHA }, filesChanged: 2 } };
    }
    if (typeof body.source === 'string') {
      db.prepared.set(prepareId, { name: 'fromgit', git: body.source });
      return { ...base, name: 'fromgit', kind: 'notifier', manifest: { name: 'fromgit', version: '1.0.0', kind: 'notifier', description: 'Installed from Git' },
        source: { type: 'git', url: body.source.split('#')[0], ref: 'v1', path: '', commit: SHA }, files: { count: 1, totalBytes: 300, list: [{ path: 'index.js', size: 300 }] } };
    }
    const entry = db.index.find(item => item.name === body.source.name);
    db.prepared.set(prepareId, { name: entry.name });
    return { ...base, name: entry.name, kind: entry.kind, manifest: { name: entry.name, version: entry.version, kind: entry.kind, description: entry.description },
      source: { type: 'index', url: entry.repo, ref: entry.ref, path: 'plugin', commit: SHA },
      events: ['waiting_user', 'failed'], config: [{ key: 'webhook', label: 'Webhook URL', type: 'secret', required: true }, { key: 'channel', label: 'Channel', type: 'string' }],
      files: { count: 3, totalBytes: 12800, list: [{ path: 'index.js', size: 12000 }] },
      hasPackageJson: true, dependencies: ['axios'], warnings: ['Uses network modules: https'] };
  };
  const setLocal = (name, fields) => {
    const at = db.local.findIndex(item => item.name === name);
    if (fields === null) { if (at >= 0) db.local.splice(at, 1); return; }
    if (at >= 0) Object.assign(db.local[at], fields); else db.local.push({ name, builtIn: false, ...fields });
  };
  await page.route(`${ORIGIN}/**`, async route => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    const p = url.pathname;
    if (p === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(p)) return route.fulfill({ contentType: TYPES[path.extname(p)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', p)) });
    if (p === '/api/remote-servers') return json([]);
    if (p === '/api/apps') return json({ error: 'NOT_FOUND' }, 404); // no rows of apps here: the plugins only
    if (p === '/api/tasks' && method === 'GET') return json([{ id: 1, title: 'Fix login', status: 'doing', work_dir: '/work/fix-login' }]);
    if (p === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (p === '/api/tasks/1/terminals') return json([{ terminal_id: 't1', title: 'Terminal 1' }]);
    if (p === '/api/device-settings/devices') return json({ devices: [{ id: 2, name: 'K01', online: true, supported: true }, { id: 3, name: 'Old Mac', online: true, supported: true }] });
    const body = request.postData() ? JSON.parse(request.postData()) : undefined;
    if (p.startsWith('/api/plugin-market') || p.startsWith('/api/device-settings/')) {
      calls.push({ method, path: p + url.search, body });
      if (p === '/api/plugin-market/status') return json({ supported: true, instance_id: 'i-home', name: 'Home Mac', plugins: db.local });
      if (p === '/api/plugin-market/installed' && method === 'GET') return json({ configured: true, plugins: db.list });
      if (p === '/api/plugin-market/installed' && method === 'PUT') {
        for (const [name, entry] of Object.entries(body.plugins)) db.list[name] = { ...entry, at: Date.now(), by: 'i-home' };
        return json({ configured: true, plugins: db.list });
      }
      const retried = p.match(/^\/api\/plugin-market\/retry\/([^/]+)$/);
      if (retried && method === 'POST') { setLocal(decodeURIComponent(retried[1]), { installed: true, version: '0.1.0', state: 'installed', code: '', message: '' }); return json({ ok: true }); }
      if (p === '/api/device-settings/2/plugin-market/status') return json({ supported: true, instance_id: 'i-k01', name: 'K01', plugins: db.k01 });
      const k01Retry = p.match(/^\/api\/device-settings\/2\/plugin-market\/retry\/([^/]+)$/);
      if (k01Retry && method === 'POST') { Object.assign(db.k01.find(item => item.name === decodeURIComponent(k01Retry[1])), { state: 'installing', message: '' }); return json({ ok: true }); }
      return json({ error: 'NOT_FOUND' }, 404);
    }
    if (p.startsWith('/api/attention')) {
      calls.push({ method, path: p + url.search, body });
      if (p === '/api/attention' && method === 'GET') return json({ items: [], host: 'mac' });
      if (p === '/api/attention/tokens' && method === 'GET') return json({ tokens: [] });
      if (p === '/api/attention/plugins' && method === 'GET') return json(OVERVIEW());
      if (p === '/api/attention/market' && method === 'GET') return json(listing(url.searchParams.get('q'), url.searchParams.get('kind')));
      if (p === '/api/attention/market/updates' && method === 'GET') return json({ updates: db.user.filter(entry => entry.origin !== 'link').map(entry => ({ name: entry.name, kind: entry.kind, version: entry.version, updateAvailable: entry.name === 'gitty' || entry.updateAvailable === true, error: null })) });
      if (p === '/api/attention/market/sources' && method === 'GET') return json({ official: OFFICIAL, extra: db.extra });
      if (p === '/api/attention/market/sources' && method === 'PUT') { db.extra = body.extra; return json({ official: OFFICIAL, extra: db.extra }); }
      if (p === '/api/attention/market/prepare' && method === 'POST') {
        if (typeof body.source === 'string' && body.source.includes('broken')) return json({ error: 'GIT_FAILED', message: 'git clone failed: repository not found' }, 502);
        return json(preview(body));
      }
      if (p === '/api/attention/market/install' && method === 'POST') {
        if (!body.confirm) return json({ error: 'CONFIRM_REQUIRED', message: 'Confirm the install' }, 400);
        if (db.failInstallOnce) { db.failInstallOnce = false; return json({ error: 'PREPARE_EXPIRED', message: 'The prepared install expired; prepare it again' }, 410); }
        const job = db.prepared.get(body.prepareId);
        if (!job) return json({ error: 'NOT_FOUND', message: 'Not found' }, 404);
        const entry = db.index.find(item => item.name === job.name);
        if (entry) Object.assign(entry, { installed: true, installedVersion: entry.version, origin: 'index', updateAvailable: false });
        const user = db.user.find(item => item.name === job.name);
        if (user && entry) Object.assign(user, { version: entry.version, updateAvailable: false });
        const source = job.git ? { type: 'git', index: null, url: job.git.split('#')[0], ref: 'v1', path: 'plugin', commit: SHA } : { type: 'index', index: OFFICIAL, url: entry.repo, ref: entry.ref, path: '', commit: SHA };
        const kind = entry ? entry.kind : 'notifier';
        const version = entry ? entry.version : '1.0.0';
        if (!user) db.user.push({ name: job.name, kind, version, description: entry ? entry.description : 'Installed from Git', origin: job.git ? 'git' : 'index', dev: false, source, updateAvailable: false });
        setLocal(job.name, { kind, installed: true, version, origin: job.git ? 'git' : 'index', state: 'installed' });
        return json({ ok: true, plugin: { name: job.name, kind, version, origin: job.git ? 'git' : 'index', dev: false, source, updateAvailable: false } });
      }
      const removed = p.match(/^\/api\/attention\/market\/(plugins|link)\/([^/]+)$/);
      if (removed && method === 'DELETE') {
        const name = decodeURIComponent(removed[2]);
        db.user = db.user.filter(entry => entry.name !== name);
        setLocal(name, null);
        const entry = db.index.find(item => item.name === name);
        if (entry) Object.assign(entry, { installed: false, installedVersion: null, origin: null, updateAvailable: false });
        return json(removed[1] === 'link' ? { ok: true, name } : { ok: true, name, purged: url.searchParams.get('purge') === '1' });
      }
      if (p === '/api/attention/market/link' && method === 'POST') {
        db.user.push({ name: 'linked', kind: 'listener', version: '0.0.1', description: 'A linked listener', origin: 'link', dev: true, source: { type: 'link', url: body.path }, updateAvailable: false });
        setLocal('linked', { kind: 'listener', installed: true, version: '0.0.1', origin: 'link', state: 'kept' });
        return json({ ok: true, plugin: { name: 'linked', kind: 'listener', origin: 'link', dev: true } });
      }
      const vscodeRoute = p.match(/^\/api\/attention\/market\/plugins\/([^/]+)\/vscode$/);
      if (vscodeRoute && vsc.state[decodeURIComponent(vscodeRoute[1])]) {
        const name = decodeURIComponent(vscodeRoute[1]);
        const state = vsc.state[name];
        if (!vsc.cli) return json({ error: 'VSCODE_NOT_INSTALLED', message: 'VS Code is not installed on this machine: the `code` command was not found (set VSCODE_CLI_PATH or install VS Code)' }, 409);
        if (method === 'GET') { vsc.gets.push(name); return json({ plugin: name, extension: { id: `t.${name}`, version: vsc.version[name] }, cli: { found: true }, targets: state }); }
        vsc.posts.push({ name, ...body });
        let answer = [200, { ok: true, plugin: name, extension: { id: `t.${name}`, version: vsc.version[name] }, results: [{ target: body.target, ok: true, version: vsc.version[name], detail: 'ok' }] }];
        if (vsc.post) answer = vsc.post(name, body);
        if (answer[0] === 200) for (const result of answer[1].results) if (result.ok) state[result.target] = { installed: true, version: result.version, up_to_date: true };
        return json(answer[1], answer[0]);
      }
      return json({ error: 'not mocked' }, 404);
    }
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  const how = touch ? 'tap' : 'click';
  const row = page.locator('#h5-tasks .h5-terminal-list[aria-label="Fix login"] .h5-terminal-main').first();
  if (!(await row.isVisible())) await page.locator('.h5-task-item', { hasText: 'Fix login' })[how]();
  await row[how]();
  await page.waitForFunction(() => window.sockets.length >= 1 && window.sockets.at(-1).readyState === 1);
  await page.waitForFunction(() => innerWidth >= 900 || !document.body.classList.contains('h5-tasks-open'));
  return { context, page, how, errors, calls, db, vsc };
}

// Opens Settings › Apps and plugins and waits for the rows of the Installed tab.
async function openMarket(page) {
  await page.evaluate(() => window.H5UI.set({ settingsOpen: true }));
  await page.locator('#h5-settings').waitFor({ state: 'visible' });
  await openSettingsGroup(page, 'plugins');
  await page.locator('#h5-plugins-installed .h5-catalog-row').first().waitFor();
}
async function chooseMarket(page, how) {
  await page.locator('#h5-plugins-tab-available')[how]();
  await page.locator('#h5-market-list .h5-catalog-row').first().waitFor();
  assert.equal(await page.locator('#h5-plugins-tab-available').getAttribute('aria-selected'), 'true');
  assert.equal(await page.locator('#h5-plugins-installed').count(), 0, 'one list: the tab\'s');
}
const chooseInstalled = async (page, how) => { await page.locator('#h5-plugins-tab-installed')[how](); await page.locator('#h5-plugins-installed').waitFor(); };
const tabLabel = (page, tab) => page.locator(`#h5-plugins-tab-${tab}`).textContent();
const ids = (page, list) => page.locator(`${list} .h5-catalog-row`).evaluateAll(nodes => nodes.map(node => node.dataset.id));
const marketRow = (page, id) => page.locator(`#h5-market-list .h5-catalog-row[data-id="${id}"]`);
const installedRow = (page, id) => page.locator(`#h5-plugins-installed .h5-catalog-row[data-id="${id}"]`);
const chips = row => row.locator('.h5-plugin-chip').evaluateAll(nodes => nodes.map(node => node.dataset.chip));
const deviceStates = plugin => plugin.locator('.h5-plugin-device').evaluateAll(nodes => nodes.map(node => [node.dataset.engine, node.dataset.state]));
const puts = calls => calls.filter(call => call.method === 'PUT' && call.path === '/api/plugin-market/installed').map(call => call.body.plugins);
const installs = calls => calls.filter(call => call.path === '/api/attention/market/install');
const prepares = calls => calls.filter(call => call.path === '/api/attention/market/prepare');
const marketReads = calls => calls.filter(call => call.method === 'GET' && call.path.startsWith('/api/attention/market') && !call.path.includes('/sources') && !call.path.endsWith('/vscode'));
// Nothing in the market panel, an open page or an open dialog is wider than the viewport, and no box scrolls sideways (the tap ripple is left out: it
// is clipped on purpose while it grows).
const overflow = page => page.evaluate(() => [...document.querySelectorAll('#h5-sec-plugin-market *, .MuiDialog-paper, .MuiDialog-paper *')]
  .filter(node => !node.closest('.MuiTouchRipple-root') && !node.closest('.MuiTabs-scroller') && !node.closest('#h5-market-kinds'))
  .filter(node => node.getBoundingClientRect().width && (node.getBoundingClientRect().right > innerWidth + 0.5 || (node.scrollWidth > node.clientWidth + 1 && !['visible', 'hidden', 'clip'].includes(getComputedStyle(node).overflowX) && node.tagName !== 'INPUT')))
  .map(node => `${node.tagName}.${node.id || String(node.className).slice(0, 60)}`));
const smallButtons = (page, selector) => page.evaluate(sel => [...document.querySelectorAll(sel)].filter(node => !node.closest('.MuiSwitch-root, .MuiCheckbox-root')).map(node => node.getBoundingClientRect()).filter(r => r.width && (r.width < 44 || r.height < 44)).map(r => [r.width, r.height]), selector);

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    // ── Phone 390x844, touch ──
    {
      const { context, page, errors, calls, db } = await openPage(browser, { viewport: { width: 390, height: 844 } });
      await openMarket(page);
      // Installed: the built-in plugins and the plugins of the market (the shared list and this device's linked folder), one list by name; a row has a chevron and
      // chips only for what says something.
      assert.deepEqual(await ids(page, '#h5-plugins-installed'), ['claude', 'gitty', 'hookbox', 'mine', 'telegram']);
      assert.equal(await tabLabel(page, 'installed'), 'Installed (5)');
      assert.equal(await tabLabel(page, 'available'), 'Available (1)');
      assert.deepEqual(await chips(installedRow(page, 'telegram')), []);
      assert.equal(await installedRow(page, 'telegram').locator('.h5-catalog-chevron').count(), 1);
      assert.deepEqual(await chips(installedRow(page, 'mine')), ['local'], 'a linked folder is on this device only');
      await page.waitForFunction(() => document.querySelector('#h5-plugins-installed .h5-catalog-row[data-id="hookbox"] .h5-plugin-chip[data-chip="installing"]'));
      assert.deepEqual(await chips(installedRow(page, 'hookbox')), ['update', 'installing', 'old'], 'an update is out, K01 still installs it, Old Mac is too old');
      assert.equal(await installedRow(page, 'hookbox').locator('.h5-plugin-chip:visible').count(), 1, 'a phone shows one chip');
      assert.ok(!(await installedRow(page, 'hookbox').locator('.h5-catalog-desc').isVisible()), 'and no description');
      assert.ok((await installedRow(page, 'hookbox').boundingBox()).height >= 48, '48px rows');
      assert.deepEqual(await chips(installedRow(page, 'gitty')), ['failed', 'old']);
      assert.match(await installedRow(page, 'gitty').locator('.h5-plugin-chip[data-chip="failed"]').innerText(), /^Failed on .+, K01$/);
      assert.ok(calls.some(call => call.path === '/api/device-settings/2/plugin-market/status') && calls.some(call => call.path === '/api/device-settings/3/plugin-market/status'), 'every online linked engine is asked');
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'h5-plugin-market-installed-390.png') });

      // Available: what is not installed, with Install, and the tools under it. The search and the kind filter work in the page.
      await chooseMarket(page, 'tap');
      assert.deepEqual(await ids(page, '#h5-market-list'), ['slack']);
      assert.equal(await marketRow(page, 'slack').locator('.h5-catalog-install').count(), 1);
      await page.locator('#h5-market-tools').waitFor();
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'h5-plugin-market-market-390.png') });
      const reads = marketReads(calls).length;
      await page.locator('#h5-market-search').fill('nothing-like-this');
      await page.locator('#h5-catalog-empty', { hasText: 'No apps or plugins match the search' }).waitFor();
      assert.equal(await page.locator('#h5-catalog-elsewhere').count(), 0);
      await page.locator('#h5-market-search').fill('gitty');
      await page.locator('#h5-catalog-elsewhere', { hasText: '1 in Installed' }).tap();
      assert.deepEqual(await ids(page, '#h5-plugins-installed'), ['gitty']);
      await page.locator('#h5-market-search').fill('');
      await chooseInstalled(page, 'tap');
      await page.locator('.h5-market-kind-filter[data-kind="listener"]').tap();
      assert.equal(await page.locator('.h5-market-kind-filter[data-kind="listener"]').getAttribute('aria-pressed'), 'true');
      assert.deepEqual(await ids(page, '#h5-plugins-installed'), ['claude', 'gitty', 'hookbox']);
      assert.equal(await tabLabel(page, 'installed'), 'Installed (5)', 'the counts are of everything');
      assert.equal(await page.locator('.h5-market-kind-filter[data-kind="feature"]').count(), 0, 'the built-in features are apps now: no filter for them');
      await page.locator('.h5-market-kind-filter[data-kind=""]').tap();
      assert.equal(marketReads(calls).length, reads, 'the search and the filter ask the server nothing');
      await chooseMarket(page, 'tap');

      // Install from the index: the preview, Cancel installs nothing, then Install puts it into the shared list.
      await marketRow(page, 'slack').locator('.h5-catalog-install').tap();
      const dialog = page.locator('#h5-market-confirm');
      await dialog.locator('#h5-market-confirm-name').waitFor();
      assert.deepEqual(prepares(calls).at(-1).body, { source: { name: 'slack' } });
      const fact = name => dialog.locator(`.h5-market-fact[data-fact="${name}"]`).textContent();
      assert.equal(await fact('source'), 'Source:https://github.com/ann/slack-notifier.git : plugin');
      assert.equal(await fact('commit'), 'Commit:0123456 (v0.3.0)');
      assert.equal(await fact('kind'), 'What it can do:Notifier · Events: waiting_user, failed');
      assert.deepEqual(await dialog.locator('.h5-market-warning').allTextContents(), ['Uses network modules: https', 'It lists dependencies that are not installed: axios']);
      assert.equal(installs(calls).length, 0, 'nothing is installed by the preview');
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'h5-plugin-market-confirm-390.png') });
      await page.locator('#h5-market-confirm-cancel').tap();
      await dialog.waitFor({ state: 'hidden' });
      assert.equal(installs(calls).length, 0, 'Cancel installs nothing');
      assert.deepEqual(puts(calls), []);
      await marketRow(page, 'slack').locator('.h5-catalog-install').tap();
      await dialog.locator('#h5-market-confirm-name').waitFor();
      await page.locator('#h5-market-confirm-install').tap();
      await dialog.waitFor({ state: 'hidden' });
      assert.deepEqual(installs(calls).map(call => call.body), [{ prepareId: 'p2', confirm: true }]);
      await page.locator('#h5-plugins-feedback', { hasText: 'Installed: slack · Every linked device installs it too.' }).waitFor();
      assert.deepEqual(puts(calls), [{ slack: { installed: true, kind: 'notifier', source: { type: 'index' }, version: '0.3.0', commit: SHA } }], 'once installed here, every device gets it');
      await marketRow(page, 'slack').waitFor({ state: 'detached' });
      await chooseInstalled(page, 'tap');
      await installedRow(page, 'slack').waitFor();

      // The page of a plugin of the shared list: About, Every device (Home Mac, K01 installing, Old Mac too old), Update.
      let plugin = await openPluginPage(page, 'hookbox');
      assert.equal(await plugin.locator('.h5-plugin-page-title').textContent(), 'hookbox');
      await plugin.locator('.h5-plugin-device[data-engine="3"][data-state="old"]').waitFor();
      assert.deepEqual(await deviceStates(plugin), [['local', 'installed'], ['2', 'installing'], ['3', 'old']]);
      assert.equal(await plugin.locator('.h5-plugin-device[data-engine="local"] .MuiListItemText-secondary').textContent(), 'Installed · 1.0.0');
      assert.equal(await plugin.locator('.h5-plugin-device[data-engine="3"] .MuiListItemText-secondary').textContent(), 'Old Mac needs an update to install plugins from here');
      assert.equal(await plugin.locator('#h5-plugin-builtin-note').count(), 0);
      assert.deepEqual(await smallButtons(page, '.h5-plugin-page button'), []);
      assert.deepEqual(await overflow(page), []);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'h5-plugin-page-390.png') });
      await plugin.locator('#h5-plugin-update').tap();
      await dialog.locator('#h5-market-confirm-name').waitFor();
      assert.deepEqual(prepares(calls).at(-1).body, { update: 'hookbox' });
      assert.equal(await page.locator('#h5-market-confirm-title').textContent(), 'Update plugin');
      assert.equal(await page.locator('#h5-market-confirm-version').textContent(), '1.0.0 → 2.0.0');
      await page.locator('#h5-market-confirm-install').tap();
      await dialog.waitFor({ state: 'hidden' });
      await page.locator('#h5-plugins-feedback', { hasText: 'Updated: hookbox' }).waitFor();
      assert.deepEqual(puts(calls).at(-1), { hookbox: { installed: true, kind: 'listener', source: { type: 'index' }, version: '2.0.0', commit: SHA } }, 'an update of a shared plugin is shared too');
      await plugin.locator('#h5-plugin-update').waitFor({ state: 'detached' });

      // Remove from every device: removed here (with its settings), then the list says removed, and the page closes.
      await plugin.locator('#h5-plugin-remove-open').tap();
      await page.locator('#h5-plugin-remove-title', { hasText: 'Remove from every device?' }).waitFor();
      await page.waitForFunction(selector => { const el = document.activeElement; return Boolean(el && el.closest(selector) && el.textContent === 'Cancel'); }, '#h5-plugin-remove', { timeout: 5000 }); // a destructive question starts on Cancel
      await page.locator('#h5-plugin-remove-purge').check();
      await page.locator('#h5-plugin-remove-confirm').tap();
      await page.locator('#h5-plugin-remove').waitFor({ state: 'hidden' });
      assert.ok(calls.some(call => call.method === 'DELETE' && call.path === '/api/attention/market/plugins/hookbox?purge=1'));
      assert.deepEqual(puts(calls).at(-1), { hookbox: { installed: false } });
      await pluginPage(page, 'hookbox').waitFor({ state: 'detached' });
      await installedRow(page, 'hookbox').waitFor({ state: 'detached' });

      // A failed install: Retry here, and on K01 through the link.
      plugin = await openPluginPage(page, 'gitty');
      await plugin.locator('.h5-plugin-device[data-engine="2"][data-state="failed"]').waitFor();
      assert.equal(await plugin.locator('.h5-plugin-device[data-engine="local"] .MuiListItemText-secondary').textContent(), 'git fetch failed: repository not found');
      assert.equal(await plugin.locator('.h5-plugin-retry').count(), 2);
      await plugin.locator('.h5-plugin-device[data-engine="local"] .h5-plugin-retry').tap();
      await plugin.locator('.h5-plugin-device[data-engine="local"][data-state="installed"]').waitFor();
      assert.ok(calls.some(call => call.method === 'POST' && call.path === '/api/plugin-market/retry/gitty'));
      await plugin.locator('.h5-plugin-device[data-engine="2"] .h5-plugin-retry').tap();
      await plugin.locator('.h5-plugin-device[data-engine="2"][data-state="installing"]').waitFor();
      assert.ok(calls.some(call => call.method === 'POST' && call.path === '/api/device-settings/2/plugin-market/retry/gitty'));
      // While a page is open the engines are read again: K01 finishes on its own.
      db.k01.find(item => item.name === 'gitty').state = 'installed';
      db.k01.find(item => item.name === 'gitty').version = '0.1.0';
      await plugin.locator('.h5-plugin-device[data-engine="2"][data-state="installed"]').waitFor({ timeout: 8000 });
      await closePluginPage(page);

      // A linked folder: unlinked on this device only, without the shared list.
      plugin = await openPluginPage(page, 'mine');
      assert.equal(await plugin.locator('#h5-plugin-remove-open').textContent(), 'Unlink');
      await plugin.locator('#h5-plugin-local-note').waitFor();
      assert.equal(await plugin.locator('#h5-sec-plugin-devices').count(), 0, 'not on the other devices');
      const putCount = puts(calls).length;
      await plugin.locator('#h5-plugin-remove-open').tap();
      await page.locator('#h5-plugin-remove-title', { hasText: 'Remove from this device?' }).waitFor();
      assert.equal(await page.locator('#h5-plugin-remove-purge').count(), 0, 'no purge for a link');
      await page.locator('#h5-plugin-remove-confirm').tap();
      await pluginPage(page, 'mine').waitFor({ state: 'detached' });
      assert.ok(calls.some(call => call.method === 'DELETE' && call.path === '/api/attention/market/link/mine'));
      assert.equal(puts(calls).length, putCount);

      // A built-in plugin: no Remove, and the page says why; its settings are on the page (Telegram).
      plugin = await openPluginPage(page, 'telegram');
      await plugin.locator('#h5-plugin-builtin-note').waitFor();
      assert.equal(await plugin.locator('#h5-plugin-remove-open').count(), 0);
      await plugin.locator('#h5-sec-telegram').waitFor();
      await plugin.locator('.h5-plugin-device[data-engine="2"][data-state="builtin"]').waitFor();
      await closePluginPage(page);

      // "Check for updates": the server's ls-remote result is laid over the list (gitty gets an update).
      await chooseMarket(page, 'tap');
      await page.locator('#h5-market-updates').tap();
      await page.locator('#h5-plugins-feedback', { hasText: '1 update available' }).waitFor();
      await chooseInstalled(page, 'tap');
      await page.waitForFunction(() => document.querySelector('#h5-plugins-installed .h5-catalog-row[data-id="gitty"] .h5-plugin-chip[data-chip="update"]'));
      await chooseMarket(page, 'tap');

      // Git URL: a bad address is refused here; a failing clone shows its error in the dialog; an expired preview offers "Prepare again".
      await page.locator('#h5-market-git-open').tap();
      await page.locator('#h5-market-git-url').fill('http://example.test/x.git');
      assert.equal(await page.locator('#h5-market-git-next').evaluate(el => el.classList.contains('MuiButton-contained')), false, 'Check creates nothing: a text button');
      await page.locator('#h5-market-git-next').tap();
      await page.locator('#h5-market-git-error', { hasText: 'Use an https:// or git@ address' }).waitFor();
      const before = prepares(calls).length;
      await page.locator('#h5-market-git-url').fill('https://example.test/broken.git');
      await page.locator('#h5-market-git-next').tap();
      await page.locator('#h5-market-confirm-error', { hasText: 'git clone failed: repository not found' }).waitFor();
      assert.equal(await page.locator('#h5-market-confirm-install').isDisabled(), true);
      await page.locator('#h5-market-confirm-cancel').tap();
      await dialog.waitFor({ state: 'hidden' });
      await page.locator('#h5-market-git-open').tap();
      await page.locator('#h5-market-git-url').fill('https://example.test/fromgit.git#v1:plugin');
      await page.locator('#h5-market-git-parsed', { hasText: 'Version: v1' }).waitFor();
      db.expireNext = 1500;
      await page.locator('#h5-market-git-next').tap();
      await dialog.locator('#h5-market-confirm-name').waitFor();
      assert.deepEqual(prepares(calls).at(-1).body, { source: 'https://example.test/fromgit.git#v1:plugin' });
      assert.equal(prepares(calls).length, before + 2);
      await page.locator('#h5-market-expired').waitFor({ timeout: 4000 });
      assert.equal(await page.locator('#h5-market-confirm-install').isDisabled(), true, 'an expired preview cannot be installed');
      await page.locator('#h5-market-prepare-again').tap();
      await page.locator('#h5-market-expired').waitFor({ state: 'detached' });
      db.failInstallOnce = true; // the server's PREPARE_EXPIRED also turns the dialog to "Prepare again"
      await page.locator('#h5-market-confirm-install').tap();
      await page.locator('#h5-market-expired').waitFor();
      await page.locator('#h5-market-prepare-again').tap();
      await page.locator('#h5-market-expired').waitFor({ state: 'detached' });
      await page.locator('#h5-market-confirm-install').tap();
      await dialog.waitFor({ state: 'hidden' });
      await chooseInstalled(page, 'tap');
      await installedRow(page, 'fromgit').waitFor();
      await chooseMarket(page, 'tap');
      assert.deepEqual(puts(calls).at(-1), { fromgit: { installed: true, kind: 'notifier', source: { type: 'git', url: 'https://example.test/fromgit.git', ref: 'v1', path: 'plugin' }, version: '1.0.0', commit: SHA } }, 'a Git install is shared with its address');
      assert.equal(installs(calls).filter(call => call.body.confirm === true).length, installs(calls).length, 'every install carries the confirmation');

      // Link local folder: on this device only, never in the shared list.
      const linkPuts = puts(calls).length;
      await page.locator('#h5-market-link-open').tap();
      await page.locator('#h5-market-link-path').fill('relative/path');
      await page.locator('#h5-market-link-save').tap();
      await page.locator('#h5-market-link-error', { hasText: 'Enter the absolute path of the folder' }).waitFor();
      await page.locator('#h5-market-link-path').fill('/home/me/linked');
      await page.locator('#h5-market-link-save').tap();
      await page.locator('#h5-market-link').waitFor({ state: 'hidden' });
      assert.deepEqual(calls.find(call => call.path === '/api/attention/market/link').body, { path: '/home/me/linked' });
      await chooseInstalled(page, 'tap');
      await page.waitForFunction(() => document.querySelector('#h5-plugins-installed .h5-catalog-row[data-id="linked"] .h5-plugin-chip[data-chip="local"]'));
      assert.equal(puts(calls).length, linkPuts);
      await chooseMarket(page, 'tap');

      // Sources: the official one is fixed; http is refused; an https index is added and removed again.
      await page.locator('#h5-market-sources-open').tap();
      await page.locator('#h5-market-sources .h5-market-source[data-official="true"]').waitFor();
      await page.locator('#h5-market-source-url').fill('http://plain.test/m.json');
      await page.locator('#h5-market-source-add').tap();
      await page.locator('#h5-market-sources-error', { hasText: 'Index URLs must start with https://' }).waitFor();
      await page.locator('#h5-market-source-url').fill('https://mine.test/marketplace.json');
      await page.locator('#h5-market-source-add').tap();
      await page.locator('#h5-market-sources .h5-market-source[data-url="https://mine.test/marketplace.json"]').waitFor();
      assert.deepEqual(calls.filter(call => call.method === 'PUT' && call.path === '/api/attention/market/sources').at(-1).body, { extra: ['https://mine.test/marketplace.json'] });
      const remove = page.locator('#h5-market-sources .h5-market-source-remove');
      assert.equal(await remove.getAttribute('aria-label'), 'Remove source');
      assert.equal(await remove.getAttribute('title'), 'Remove source');
      const sourceReads = marketReads(calls).length;
      await page.locator('#h5-market-sources-close').tap();
      await page.locator('#h5-market-source-errors').waitFor();
      assert.ok(marketReads(calls).length > sourceReads, 'the listing is read again after the sources changed');
      assert.match(await page.locator('#h5-market-source-errors').textContent(), /mine\.test.*INDEX_UNAVAILABLE/);
      await page.locator('#h5-market-sources-open').tap();
      await page.locator('#h5-market-sources .h5-market-source-remove').tap();
      await page.locator('#h5-market-sources .h5-market-source-remove').waitFor({ state: 'detached' });
      assert.deepEqual(calls.filter(call => call.method === 'PUT' && call.path === '/api/attention/market/sources').at(-1).body, { extra: [] });
      await page.locator('#h5-market-sources-close').tap();

      // A page opened from the Available tab: Back returns to the same tab and scroll position.
      await page.setViewportSize({ width: 390, height: 420 });
      const pane = page.locator('.h5-settings-body').first();
      await marketRow(page, 'hookbox').locator('.h5-catalog-open').tap(); // the tap scrolls the list to the row
      await pluginPage(page, 'hookbox').waitFor({ state: 'visible' });
      const top = await pane.evaluate(node => node.scrollTop);
      assert.ok(top > 0, 'the list is scrolled');
      await closePluginPage(page);
      assert.equal(await page.locator('#h5-plugins-tab-available').getAttribute('aria-selected'), 'true');
      assert.equal(await pane.evaluate(node => node.scrollTop), top);
      assert.deepEqual(errors, []);
      await context.close();
    }

    // ── Phone 390x844, touch: Install into VS Code, in the page of a VS Code extension ──
    {
      const { context, page, errors, vsc } = await openPage(browser, { viewport: { width: 390, height: 844 }, vscode: true });
      await openMarket(page);
      await page.locator('.h5-market-kind-filter[data-kind="vscode"]').tap();
      assert.deepEqual(await ids(page, '#h5-plugins-installed'), ['t-agent-vscode', 'yaml-snippets']);
      // The built-in extension: no Remove; This device has the install.
      let plugin = await openPluginPage(page, 't-agent-vscode');
      assert.equal(await plugin.locator('.h5-plugin-page-title').textContent(), 'VS Code extension');
      await plugin.locator('#h5-plugin-builtin-note').waitFor();
      const block = plugin.locator('.h5-vscode');
      const line = () => block.locator('.h5-vscode-line-text').textContent();
      const button = block.locator('.h5-vscode-button');
      await block.locator('.h5-vscode-line[data-state="none"]').waitFor();
      assert.equal(await line(), 'Not installed in VS Code');
      assert.equal(await button.textContent(), 'Install into VS Code');
      assert.deepEqual(await smallButtons(page, '.h5-vscode-button'), [], 'the button is 44px on a phone');
      // The dialog names the place and says what it has; there is nothing to choose.
      await button.tap();
      await page.locator('#h5-vscode-dialog').waitFor();
      assert.equal(await page.locator('#h5-vscode-dialog .h5-vscode-row-line').textContent(), 'Not installed');
      assert.equal(await page.locator('#h5-vscode-dialog input[type="radio"]').count(), 0);
      assert.equal(vsc.posts.length, 0, 'nothing is installed before the button');
      assert.deepEqual(await overflow(page), []);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'h5-plugin-vscode-dialog-390.png') });
      assert.equal(await page.locator('#h5-vscode-run').evaluate(el => el.classList.contains('MuiButton-contained')), false, 'the run button is a text button');
      await page.locator('#h5-vscode-run').tap();
      await page.locator('#h5-vscode-done').waitFor();
      assert.deepEqual(vsc.posts, [{ name: 't-agent-vscode', target: 'desktop' }]);
      await page.locator('#h5-vscode-done').tap();
      await page.locator('#h5-vscode-dialog').waitFor({ state: 'detached' });
      await block.locator('.h5-vscode-line[data-state="installed"]').waitFor();
      assert.equal(await line(), 'Installed 1.0.0 in VS Code');
      assert.equal(await button.textContent(), 'Reinstall');
      // No code command on the engine: the line says so, the dialog says what to do, and Check again reads it again.
      vsc.cli = false;
      await closePluginPage(page); // the page reads the state again when it opens
      plugin = await openPluginPage(page, 't-agent-vscode');
      await plugin.locator('.h5-vscode-line[data-state="no-cli"]').waitFor();
      assert.equal(await plugin.locator('.h5-vscode-line-text').textContent(), 'VS Code (code) not found');
      await plugin.locator('.h5-vscode-button').tap();
      await page.locator('#h5-vscode-dialog').waitFor();
      await page.locator('#h5-vscode-notfound').waitFor();
      assert.match(await page.locator('#h5-vscode-notfound').textContent(), /VS Code \(code\) not found.*VSCODE_CLI_PATH/);
      vsc.cli = true;
      assert.equal(await page.locator('#h5-vscode-recheck').evaluate(el => el.classList.contains('MuiButton-contained')), false, 'Check again is a text button');
      await page.locator('#h5-vscode-recheck').tap();
      await page.locator('#h5-vscode-run').waitFor();
      await page.locator('#h5-vscode-dialog .MuiDialogActions-root button', { hasText: 'Cancel' }).tap();
      await page.locator('#h5-vscode-dialog').waitFor({ state: 'detached' });
      await closePluginPage(page);

      // An extension of the shared list: failed, then Try again; then not valid.
      plugin = await openPluginPage(page, 'yaml-snippets');
      const yaml = plugin.locator('.h5-vscode');
      await yaml.locator('.h5-vscode-line[data-state="update"]').waitFor();
      assert.equal(await yaml.locator('.h5-vscode-button').textContent(), 'Update in VS Code', 'the label follows the state');
      assert.equal(await plugin.locator('#h5-plugin-remove-open').textContent(), 'Remove', 'a plugin from an index can be removed');
      await plugin.locator('#h5-sec-plugin-devices').waitFor();
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'h5-plugin-vscode-page-390.png') });
      await yaml.locator('.h5-vscode-button').tap();
      await page.locator('#h5-vscode-run').waitFor();
      assert.equal(await page.locator('#h5-vscode-run').textContent(), 'Update');
      vsc.post = () => [502, { error: 'VSCODE_INSTALL_FAILED', message: 'VS Code could not install t.yaml-snippets: a', results: [{ target: 'desktop', ok: false, error: 'VSCODE_INSTALL_FAILED', detail: 'it needs VS Code 1.85 or newer (found 1.70.0).' }] }];
      await page.locator('#h5-vscode-run').tap();
      await page.locator('#h5-vscode-failed').waitFor();
      assert.equal(await page.locator('#h5-vscode-failed .MuiAlertTitle-root').textContent(), 'The install failed');
      assert.match(await page.locator('#h5-vscode-dialog .h5-vscode-row-line').textContent(), /^Failed: it needs VS Code 1\.85/);
      vsc.post = null;
      assert.equal(await page.locator('#h5-vscode-retry').evaluate(el => el.classList.contains('MuiButton-contained')), false, 'Try again is a text button');
      await page.locator('#h5-vscode-retry').tap();
      await page.locator('#h5-vscode-done').waitFor();
      assert.deepEqual(vsc.posts.slice(-2), [{ name: 'yaml-snippets', target: 'desktop' }, { name: 'yaml-snippets', target: 'desktop' }]);
      await page.locator('#h5-vscode-done').tap();
      await yaml.locator('.h5-vscode-line[data-state="installed"]').waitFor();
      vsc.post = () => [400, { error: 'VSCODE_EXTENSION_INVALID', message: 'package.json has no "publisher"' }];
      await yaml.locator('.h5-vscode-button').tap();
      await page.locator('#h5-vscode-run').tap();
      await page.locator('#h5-vscode-invalid').waitFor();
      assert.equal(await page.locator('#h5-vscode-retry').count(), 0, 'an invalid extension has Close only');
      await page.locator('#h5-vscode-dialog .MuiDialogActions-root button', { hasText: 'Close' }).tap();
      await page.locator('#h5-vscode-dialog').waitFor({ state: 'detached' });
      assert.deepEqual(errors, []);
      await context.close();
    }

    // ── Phone 320x640, touch: everything fits and the buttons are 44px ──
    {
      const { context, page, errors } = await openPage(browser, { viewport: { width: 320, height: 640 } });
      await openMarket(page);
      await page.waitForFunction(() => document.querySelector('#h5-plugins-installed .h5-plugin-chip[data-chip="installing"]'));
      assert.deepEqual(await overflow(page), []);
      assert.deepEqual(await smallButtons(page, '#h5-sec-plugin-market button, #h5-sec-plugin-market [role="tab"], #h5-plugins-installed .h5-catalog-open'), []);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'h5-plugin-market-installed-320.png') });
      await chooseMarket(page, 'tap');
      assert.deepEqual(await overflow(page), []);
      assert.deepEqual(await smallButtons(page, '#h5-market-list button, #h5-market-tools button, .h5-market-kind-filter'), []);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'h5-plugin-market-market-320.png') });
      await marketRow(page, 'slack').locator('.h5-catalog-install').tap();
      await page.locator('#h5-market-confirm-name').waitFor();
      assert.deepEqual(await overflow(page), []);
      assert.deepEqual(await smallButtons(page, '#h5-market-confirm button'), []);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'h5-plugin-market-confirm-320.png') });
      await page.locator('#h5-market-confirm-cancel').tap();
      await page.locator('#h5-market-confirm').waitFor({ state: 'hidden' });
      await chooseInstalled(page, 'tap');
      const plugin = await openPluginPage(page, 'gitty');
      await plugin.locator('.h5-plugin-device[data-engine="3"][data-state="old"]').waitFor();
      assert.equal(Math.round((await plugin.boundingBox()).width), 320, 'the whole width of the layer on a phone');
      assert.deepEqual(await overflow(page), []);
      assert.deepEqual(await smallButtons(page, '.h5-plugin-page button'), []);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'h5-plugin-page-320.png') });
      await closePluginPage(page);
      const attention = await openPluginPage(page, 'feature:attention');
      await attention.locator('#h5-plugins-notifiers .h5-plugin').first().waitFor();
      assert.deepEqual(await overflow(page), []);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'h5-plugin-attention-320.png') });
      assert.deepEqual(errors, []);
      await context.close();
    }

    // ── Computer 1440x900, mouse: a page stands in Settings’ pane; an install through the confirmation ──
    {
      const { context, page, errors, calls } = await openPage(browser, { viewport: { width: 1440, height: 900 }, touch: false });
      await openMarket(page);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'pc-1440-plugin-market.png') });
      const plugin = await openPluginPage(page, 'gitty');
      await plugin.locator('.h5-plugin-device[data-engine="3"][data-state="old"]').waitFor();
      assert.equal(await page.locator('#h5-settings .h5-settings-body .h5-plugin-page[data-page="gitty"]').count(), 1, 'the page is in the pane on a computer');
      assert.equal(await page.locator('.h5-layer').count(), 1, 'no second panel');
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'pc-1440-plugin-page.png') });
      await page.keyboard.press('Escape');
      await pluginPage(page, 'gitty').waitFor({ state: 'detached' });
      await chooseMarket(page, 'click');
      await marketRow(page, 'slack').locator('.h5-catalog-install').click();
      await page.locator('#h5-market-confirm-name').waitFor();
      assert.equal(installs(calls).length, 0);
      await page.locator('#h5-market-confirm-install').click();
      await page.locator('#h5-market-confirm').waitFor({ state: 'hidden' });
      assert.equal(installs(calls).length, 1);
      await marketRow(page, 'slack').waitFor({ state: 'detached' });
      assert.deepEqual(Object.keys(puts(calls).at(-1)), ['slack']);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'pc-1440-plugin-market-installed.png') });
      assert.deepEqual(errors, []);
      await context.close();
    }
    console.log('h5 market browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });

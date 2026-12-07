// "Skip ads: rules", the rule card of the Android app part of Settings \u2192 Info (scripts/h5-shell/SkipRules.jsx; "Rule files" in docs/design/android-app.md) in
// real Chromium at 412px, with /api/android-app/skip-rules mocked by a small stateful engine: import a file (and a refused one, with the number of the rule),
// import an address, the built-in switch, a set's switch, Update, Export, Delete behind a question, the apps where skipping is off, the LiTiaotiao summary,
// and the Convert dialog (Download, Import these rules, Cancel; nothing is stored by converting). H5_SHOT_DIR=<dir> saves screenshots.
const { chromium } = require('playwright');
const { openGroup } = require('./settings-test-helper.cjs');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { activityStreamMock } = require('./h5-activity-stream-mock.cjs');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const pageErrors = [];
const BASE = '/api/android-app/skip-rules';
const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

const GOOD = { format: 't-agent-skip-rules', version: 1, name: 'My rules', rules: [{ id: 'a', app: 'com.example.app', text: ['Close ad'] }, { id: 'b', kind: 'popup', app: 'com.example.app', when: [{ text: 'Update' }], click: 'back' }] };
const BAD = { format: 't-agent-skip-rules', version: 1, name: 'Broken', rules: [{ id: 'a', app: 'com.example.app', text: ['x'] }, { id: 'b', app: 'com.example.app', text: ['x'], window_s: 99 }] };
const LITI = [{ '-973170826': '{"popup_rules":[{"id":"close_btn","action":"close_btn"}]}' }];
const SUMMARY = { format: 'litiaotiao', apps: 1, rules_converted: 1, rules_skipped: [{ app_hash: 123, index: 1, reason: 'EMPTY_TRIGGER' }], skipped_total: 1, apps_skipped: [], repaired: 1, ignored_flags: { ltt_service: 1 }, ignored_rule_keys: 0 };

function world(over = {}) {
  return { sets: [], builtin: true, off: [], calls: [], nextId: 1, ...over };
}
const view = w => ({
  builtin: { enabled: w.builtin }, sets: w.sets.map(({ rules, ...rest }) => rest), off_apps: w.off, limits: { sets: 20, file_bytes: 1048576, rules_per_file: 2000 },
});
const refused = errors => ({ error: 'SKIP_RULES_INVALID', message: 'The rule file is not valid', errors });
function newSet(w, parsed, source, summary = null) {
  const set = {
    id: `s${w.nextId++}`, name: parsed.name || 'Imported rules', source, owner: 'e1', enabled: true, imported_at: 1, last_update: 1790000000000, last_error: null,
    rule_count: parsed.rules.length, summary, kinds: { splash: parsed.rules.filter(rule => rule.kind !== 'popup').length, popup: parsed.rules.filter(rule => rule.kind === 'popup').length }, rules: parsed.rules,
  };
  w.sets.push(set);
  return set;
}

async function serve(w, route) {
  const request = route.request();
  const { pathname, search } = new URL(request.url());
  const method = request.method();
  const body = () => { try { return JSON.parse(request.postData() || '{}'); } catch { return {}; } };
  if (pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
  if (/^\/(js|css|vendor)\//.test(pathname)) return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
  if (pathname.startsWith(BASE)) {
    const rest = pathname.slice(BASE.length);
    w.calls.push(`${method} ${rest || '/'}${search}`);
    if (method === 'GET' && rest === '') return json(route, view(w));
    if (method === 'POST' && rest === '/import') {
      const input = body();
      if (input.url) {
        if (/^https:\/\/private\./.test(input.url)) return json(route, { error: 'SKIP_RULES_URL_BLOCKED_ADDRESS', message: 'This address points to a private or local network' }, 400);
        return json(route, { set: view({ ...w, sets: [newSet(w, GOOD, { type: 'url', url: input.url, format: 'tagent' })] }).sets[0] });
      }
      let parsed;
      try { parsed = JSON.parse(input.content); } catch { return json(route, refused([{ index: null, field: null, code: 'NOT_JSON', message: 'The rule file is not valid JSON' }]), 400); }
      if (parsed.name === 'Broken') return json(route, refused([{ index: 1, field: 'window_s', code: 'OUT_OF_RANGE', message: 'Rule 2, window_s: This value is out of range' }]), 400);
      const fromConverter = input.converted && typeof input.converted === 'object';
      const source = fromConverter && input.converted.url ? { type: 'url', url: input.converted.url, format: 'litiaotiao' } : { type: 'file', file_name: input.file_name || 'rules.json', format: fromConverter ? 'litiaotiao' : 'tagent' };
      const set = newSet(w, parsed, source, fromConverter ? input.converted.summary : null);
      return json(route, { set: view({ ...w, sets: [set] }).sets[0] });
    }
    if (method === 'POST' && rest === '/convert') {
      const input = body();
      if (input.url && /^https:\/\/page\./.test(input.url)) return json(route, { error: 'SKIP_RULES_INVALID', message: 'The rule file is not valid', errors: [{ index: null, field: null, code: 'IS_HTML_PAGE', message: 'This address is a web page, not a rule file. Use the raw JSON address' }] }, 400);
      if (input.content && !/^\s*\[/.test(input.content)) return json(route, refused([{ index: null, field: null, code: 'NOT_LITIAOTIAO', message: 'This is not a LiTiaotiao rule file' }]), 400);
      return json(route, { rules: { ...GOOD, name: 'liti' }, summary: SUMMARY });
    }
    const match = /^\/sets\/([^/]+)(\/refresh)?$/.exec(rest);
    if (match) {
      const set = w.sets.find(item => item.id === match[1]);
      if (!set) return json(route, { error: 'SKIP_RULES_SET_NOT_FOUND', message: 'No such rule set' }, 404);
      if (method === 'PATCH') { Object.assign(set, body()); return json(route, { set }); }
      if (method === 'DELETE') { w.sets = w.sets.filter(item => item !== set); return json(route, { ok: true }); }
      if (method === 'POST' && match[2]) {
        if (w.refreshFails) { set.last_error = 'The address could not be reached'; return json(route, { error: 'SKIP_RULES_FETCH_FAILED', message: 'The address could not be reached' }, 502); }
        set.last_update += 1;
        return json(route, { set });
      }
    }
    if (method === 'PATCH' && rest === '/builtin') { w.builtin = body().enabled; return json(route, { builtin: { enabled: w.builtin } }); }
    if (method === 'PATCH' && rest === '/off-apps') {
      const input = body();
      for (const name of input.add || []) if (!w.off.includes(name)) w.off.push(name);
      w.off = w.off.filter(name => !(input.remove || []).includes(name));
      return json(route, { off_apps: w.off });
    }
    return json(route, { error: 'not mocked' }, 404);
  }
  if (pathname === '/api/system/android-app') return json(route, { available: false });
  if (pathname === '/api/system/app-info') return json(route, { addresses: [], app: null, server: { version: '2.101.0', install_dir: '/srv/t-agent' } });
  if (pathname === '/api/system/version') return json(route, { app_version: '2.101.0', boot_id: 'boot-a', engine_name: 'T01', restart: { supported: true, reason: null } });
  if (pathname === '/api/system/update-status' || pathname === '/api/system/check-update') return json(route, { status: 'current', local_version: '2.101.0', remote_version: '2.101.0', boot_id: 'boot-a', install_type: 'git', is_update_admin: true, log: [] });
  if (pathname === '/api/system/engine-name') return json(route, { name: 'T01', default_name: 't01', custom: true });
  if (pathname === '/api/remote-servers') return json(route, []);
  if (pathname === '/api/service-links') return json(route, { supported: true, links: [] });
  if (pathname === '/api/task-list/hidden-devices') return json(route, { hidden: [] });
  if (pathname === '/auth/me') return json(route, { effective_work_dir: '/home/me/tasks' });
  if (pathname === '/api/tasks') return json(route, [{ id: 1, title: 'Alpha', status: 'doing' }]);
  if (pathname === '/api/task-groups') return json(route, [{ key: 'doing', name: 'Doing', sort_order: 1 }]);
  if (pathname === '/api/tasks/terminal-activity' || pathname === '/api/tasks/terminal-subagents') return json(route, {});
  if (/^\/api\/tasks\/\d+\/terminals$/.test(pathname)) return json(route, [{ terminal_id: 'default', title: 'Terminal 1' }]);
  if (/\/terminal\/(ack|control)$/.test(pathname)) return json(route, { success: true });
  return json(route, { error: 'not mocked' }, 404);
}

const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
async function open(browser, w, { lang = 'en', app = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true, acceptDownloads: true, userAgent: app ? `${ANDROID_UA} T-AgentAndroid/2.214.0` : ANDROID_UA });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(({ language, inApp }) => {
    window.WebSocket = class {
      constructor() { this.readyState = 0; setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send() {}
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
    localStorage.setItem('h5-task:local', '1');
    if (language === 'zh') localStorage.setItem('ta-lang', 'zh');
    if (inApp) for (const name of ['tagentOpen', 'tagentHaptic', 'tagentKeyboard', 'tagentApp']) window[name] = { postMessage: () => {} };
  }, { language: lang, inApp: app });
  await page.addInitScript(activityStreamMock);
  await page.route(`${ORIGIN}/**`, route => serve(w, route));
  await page.goto(`${ORIGIN}/h5`);
  await page.locator('#h5-open-tasks').waitFor();
  await page.evaluate(() => window.H5UI.actions.openSettings());
  await page.locator('#h5-settings').waitFor({ state: 'visible' });
  await openGroup(page, 'info');
  await page.locator('#h5-sec-skip-rules').waitFor();
  await page.locator('#h5-skip-rules[aria-busy="false"]').waitFor();
  return { context, page };
}
const text = (page, selector) => page.locator(selector).textContent();
const file = (name, content) => ({ name, mimeType: 'application/json', buffer: Buffer.from(typeof content === 'string' ? content : JSON.stringify(content)) });
const noOverflow = page => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

const SCENARIOS = {
  async 'the card: the built-in switch, an empty list, then a file is imported and listed'(browser) {
    const w = world();
    const { context, page } = await open(browser, w);
    assert.equal(await text(page, '#h5-sec-skip-rules-title'), 'Skip ads: rules');
    assert.equal(await page.locator('#h5-skip-builtin-enabled').isChecked(), true);
    assert.equal(await text(page, '#h5-skip-rules-empty'), 'No rule files imported yet.');
    await page.locator('#h5-skip-import').click();
    await page.locator('#h5-skip-import-dialog-file-input').setInputFiles(file('mine.json', GOOD));
    await page.locator('.h5-skip-set').waitFor();
    assert.equal(await page.locator('#h5-skip-import-dialog-title').count(), 0, 'the dialog closed');
    assert.equal(await page.locator('.h5-skip-set .h5-switch-label').textContent(), 'My rules');
    assert.match(await page.locator('.h5-skip-set').textContent(), /2 rules \(1 splash, 1 pop-up\)/);
    assert.equal(await text(page, '.h5-skip-set-source'), 'mine.json');
    assert.match(await text(page, '#h5-skip-rules-feedback'), /Imported: My rules/);
    assert.equal(await page.locator('.h5-skip-set-update').count(), 0, 'Update is for a set from an address only');
    assert.equal(await page.locator('.h5-skip-set-export').getAttribute('href'), `${BASE}/sets/s1/export`);
    assert.equal(await noOverflow(page), true);
    if (SHOTS) { await page.locator('#h5-sec-skip-rules').scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(SHOTS, 'skip-rules-412.png') }); }
    await context.close();
  },
  async 'a refused file lists its errors with the number of the rule and stays in the dialog'(browser) {
    const w = world();
    const { context, page } = await open(browser, w);
    await page.locator('#h5-skip-import').click();
    await page.locator('#h5-skip-import-dialog-file-input').setInputFiles(file('broken.json', BAD));
    await page.locator('#h5-skip-rules-errors').waitFor();
    assert.deepEqual(await page.locator('.h5-skip-rules-error').allTextContents(), ['Rule 2, window_s: This value is out of range']);
    assert.equal(await page.locator('#h5-skip-import-dialog-title').count(), 1, 'the dialog stays');
    assert.equal(w.sets.length, 0, 'nothing was stored');
    await page.locator('#h5-skip-import-dialog-file-input').setInputFiles(file('no.json', 'not json'));
    await page.waitForFunction(() => /not valid JSON/.test((document.getElementById('h5-skip-rules-errors') || {}).textContent || ''));
    await page.locator('#h5-skip-import-dialog-cancel').click();
    await page.locator('#h5-skip-import-dialog-title').waitFor({ state: 'detached' });
    assert.equal(await page.locator('#h5-skip-rules-errors').count(), 0, 'the errors go with the dialog');
    await context.close();
  },
  async 'an address: imported with Update; a private address is refused; a failed update says why; Delete asks first'(browser) {
    const w = world();
    const { context, page } = await open(browser, w);
    await page.locator('#h5-skip-import').click();
    await page.locator('#h5-skip-import-dialog-url').fill('https://private.example/rules.json');
    await page.locator('#h5-skip-import-dialog-go').click();
    await page.waitForFunction(() => /private or local network/.test((document.getElementById('h5-skip-import-dialog-feedback') || {}).textContent || ''));
    assert.equal(w.sets.length, 0);
    await page.locator('#h5-skip-import-dialog-url').fill('https://rules.example/mine.json');
    await page.locator('#h5-skip-import-dialog-go').click();
    await page.locator('.h5-skip-set').waitFor();
    assert.equal(await text(page, '.h5-skip-set-source'), 'https://rules.example/mine.json');
    await page.locator('.h5-skip-set-update').click();
    await page.waitForFunction(() => /Updated/.test((document.getElementById('h5-skip-rules-feedback') || {}).textContent || ''));
    assert.ok(w.calls.includes('POST /sets/s1/refresh'));
    w.refreshFails = true;
    await page.locator('#h5-skip-update-all').click();
    await page.locator('.h5-skip-set-error').waitFor();
    assert.match(await text(page, '.h5-skip-set-error'), /Last update failed: The address could not be reached/);
    assert.match(await text(page, '#h5-skip-rules-feedback'), /1 of the rule sets could not be updated/);
    // The switch of the set, then Delete behind a question (Cancel keeps it).
    await page.locator('.h5-skip-set-enabled').click();
    await page.waitForFunction(() => !document.querySelector('.h5-skip-set-enabled').checked);
    assert.equal(w.sets[0].enabled, false);
    await page.locator('.h5-skip-set-delete').click();
    await page.locator('#h5-confirm').waitFor();
    assert.equal(await page.locator('#h5-confirm-accept').textContent(), 'Delete');
    await page.locator('#h5-confirm-cancel').click();
    await page.locator('#h5-confirm').waitFor({ state: 'hidden' });
    assert.equal(w.sets.length, 1);
    await page.locator('.h5-skip-set-delete').click();
    await page.locator('#h5-confirm-accept').click();
    await page.locator('#h5-skip-rules-empty').waitFor();
    assert.equal(w.sets.length, 0);
    await context.close();
  },
  async 'the built-in switch and the apps where skipping is off'(browser) {
    const w = world({ off: ['com.old.app'] });
    const { context, page } = await open(browser, w);
    assert.deepEqual(await page.locator('.h5-skip-off-app').evaluateAll(nodes => nodes.map(node => node.dataset.app)), ['com.old.app']);
    await page.locator('#h5-skip-builtin-enabled').click();
    await page.waitForFunction(() => !document.getElementById('h5-skip-builtin-enabled').checked);
    assert.equal(w.builtin, false);
    await page.locator('#h5-skip-off-add').fill('com.new.app');
    await page.locator('#h5-skip-off-add-button').click();
    await page.waitForFunction(() => document.querySelectorAll('.h5-skip-off-app').length === 2);
    assert.deepEqual(w.off, ['com.old.app', 'com.new.app']);
    await page.locator('.h5-skip-off-app[data-app="com.old.app"] .h5-skip-off-remove').click();
    await page.waitForFunction(() => document.querySelectorAll('.h5-skip-off-app').length === 1);
    assert.deepEqual(w.off, ['com.new.app']);
    await page.locator('.h5-skip-off-remove').click();
    await page.locator('#h5-skip-off-empty').waitFor();
    assert.equal(await text(page, '#h5-skip-off-empty'), 'Skipping is on in every app.');
    await context.close();
  },
  async 'Convert: the summary, Download, Cancel stores nothing, Import these rules keeps the address and shows the summary'(browser) {
    const w = world();
    const { context, page } = await open(browser, w);
    await page.locator('#h5-skip-convert').click();
    // A file that is not a LiTiaotiao file.
    await page.locator('#h5-skip-convert-dialog-file-input').setInputFiles(file('mine.json', GOOD));
    await page.waitForFunction(() => /not a LiTiaotiao rule file/.test((document.getElementById('h5-skip-rules-errors') || {}).textContent || ''));
    // A web page address.
    await page.locator('#h5-skip-convert-dialog-url').fill('https://page.example/rules');
    await page.locator('#h5-skip-convert-dialog-go').click();
    await page.waitForFunction(() => /web page, not a rule file/.test((document.getElementById('h5-skip-rules-errors') || {}).textContent || ''));
    // A LiTiaotiao file.
    await page.locator('#h5-skip-convert-dialog-file-input').setInputFiles(file('AllRules.json', LITI));
    await page.locator('#h5-skip-converted-summary').waitFor();
    const lines = (await text(page, '#h5-skip-converted-summary')).split('\n');
    assert.deepEqual(lines, ['Apps: 1', 'Rules converted: 1', 'Rules skipped: 1', '  app #123, rule 2: no trigger text', 'Entries repaired: 1', 'Settings that were ignored: ltt_service (1)']);
    assert.equal(w.sets.length, 0, 'converting stores nothing');
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#h5-skip-converted-download').click()]);
    assert.equal(download.suggestedFilename(), 't-agent-skip-rules.json');
    const saved = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
    assert.equal(saved.format, 't-agent-skip-rules');
    assert.equal(w.sets.length, 0, 'downloading stores nothing');
    await page.locator('#h5-skip-converted-cancel').click();
    await page.locator('#h5-skip-converted-title').waitFor({ state: 'detached' });
    assert.equal(w.sets.length, 0);
    // Again from an address, then Import these rules.
    await page.locator('#h5-skip-convert').click();
    await page.locator('#h5-skip-convert-dialog-url').fill('https://raw.example/AllRules.json');
    await page.locator('#h5-skip-convert-dialog-go').click();
    await page.locator('#h5-skip-converted-import').click();
    await page.locator('.h5-skip-set').waitFor();
    assert.equal(w.sets.length, 1);
    assert.deepEqual([w.sets[0].source.type, w.sets[0].source.url, w.sets[0].source.format], ['url', 'https://raw.example/AllRules.json', 'litiaotiao']);
    assert.equal(w.calls.filter(call => call.startsWith('POST /convert')).length >= 3, true);
    await page.locator('#h5-skip-import-summary').waitFor();
    assert.match(await text(page, '#h5-skip-import-summary-lines'), /Rules converted: 1/);
    assert.equal(await page.locator('.h5-skip-set-update').count(), 1, 'an address set can be updated for the daily refresh');
    await context.close();
  },
  async 'inside the Android app the card is there too'(browser) {
    const w = world();
    const { context, page } = await open(browser, w, { app: true });
    assert.equal(await page.locator('#h5-android-app-settings').count(), 1);
    assert.equal(await page.locator('#h5-skip-import').count(), 1);
    await context.close();
  },
  async 'Chinese'(browser) {
    const w = world();
    const { context, page } = await open(browser, w, { lang: 'zh' });
    assert.equal(await text(page, '#h5-sec-skip-rules-title'), '\u8df3\u8fc7\u5e7f\u544a\uff1a\u89c4\u5219');
    await page.locator('#h5-skip-import').click();
    await page.locator('#h5-skip-import-dialog-file-input').setInputFiles(file('broken.json', BAD));
    await page.locator('#h5-skip-rules-errors').waitFor();
    assert.equal(await text(page, '.h5-skip-rules-error'), '\u7b2c 2 \u6761\u89c4\u5219, window_s: \u8fd9\u4e2a\u503c\u8d85\u51fa\u8303\u56f4\u3002');
    await context.close();
  },
};

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    for (const [name, run] of Object.entries(SCENARIOS)) {
      await run(browser);
      console.log(`  ok: ${name}`);
    }
  } finally {
    await browser.close();
  }
  assert.deepEqual(pageErrors, [], 'no page errors');
  console.log('Skip rules card passed.');
})().catch(error => { console.error(error); process.exit(1); });

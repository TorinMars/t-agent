// Settings -> Info -> "Claude Code" (scripts/h5-shell/ClaudeCodeSettings.jsx) in real Chromium, against a mocked /api/claude-code:
// - phone 390x844 (touch): the part says the claude of this computer is in use and nothing is installed; Install starts the install (a POST, the part says
//   "Installing…" and asks again every 2 s) and, once the server says it is done, shows T-Agent's copy in use and "Up to date"; the switch (on) turns off with a PUT
//   { source: 'system' } and the chip says the claude of this computer is used; a failed install shows its message.
// - an operator override (CLAUDE_PATH) disables the switch and says so.
// - phone in Chinese: the texts of the part are translated. Everything fits and the buttons are 44px high.
// H5_SHOT_DIR=<dir> saves screenshots (phones at 3x).
const { chromium } = require('playwright');
const { openGroup: openSettingsGroup } = require('./settings-test-helper.cjs');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const PINNED = '2.1.355';
const status = (fields = {}) => ({ pinned: PINNED, installed_version: '', source: 'managed', using: 'system', system_path: '/Users/me/.local/bin/claude', state: 'idle', overridden: false, auto_update: true, ...fields });

async function openPage(browser, { width = 390, height = 844, wide = false, chinese = false, model }) {
  const context = await browser.newContext({ viewport: wide ? { width: 1440, height: 900 } : { width, height }, ...(wide ? {} : { isMobile: true, hasTouch: true }), ...(SHOTS && !wide ? { deviceScaleFactor: 3 } : {}) });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(language => {
    if (language) localStorage.setItem('ta-lang', language);
    window.WebSocket = class { constructor() { this.readyState = 0; } send() {} close() { this.readyState = 3; } };
    window.WebSocket.OPEN = 1;
    window.EventSource = class extends EventTarget { constructor(url) { super(); this.url = url; } close() {} };
  }, chinese ? 'zh' : null);
  await page.route(`${ORIGIN}/**`, async route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const method = request.method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(pathname)) return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
    if (pathname === '/api/remote-servers') return json([]);
    if (pathname === '/api/service-links') return json({ links: [], supported: true });
    if (pathname === '/api/tasks') return json([{ id: 1, title: 'Alpha', status: 'doing' }]);
    if (pathname === '/api/task-groups') return json([{ key: 'doing', name: 'Doing', sort_order: 1 }]);
    if (/^\/api\/tasks\/\d+\/terminals$/.test(pathname)) return json([]);
    if (pathname === '/auth/me') return json({ work_dir: null, effective_work_dir: '/Users/me/tasks' });
    if (pathname === '/api/oss/config') return json({ enabled: false });
    if (pathname === '/api/oss/agent-access') return json({ enabled: true });
    if (pathname === '/api/agent-skills') return json({ skills: [], user: null });
    if (pathname === '/api/claude-code') {
      model.calls.push(`${method} ${pathname}${method === 'PUT' ? ` ${request.postData()}` : ''}`);
      return json(model.answer(method, method === 'PUT' ? JSON.parse(request.postData()) : null));
    }
    if (pathname === '/api/claude-code/install' && method === 'POST') { model.calls.push(`POST ${pathname}`); return json(model.install(), 202); }
    if (pathname === '/api/attention' && method === 'GET') return json({ items: [], host: 'mac' });
    if (pathname === '/api/attention/plugins') return json({ listeners: [], notifiers: [] });
    if (pathname === '/api/attention/settings/guide') return json({ dismissed: true, pageOnly: false, paired: false, tested: false, updatedAt: null });
    if (pathname === '/api/attention/tokens') return json({ tokens: [] });
    if (pathname === '/api/attention/settings/summary') return json({ enabled: false, provider: 'deepseek', model: '', providers: [] });
    if (pathname === '/api/attention/market') return json({ plugins: [] });
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  await page.waitForFunction(() => window.H5UI && window.H5UI.get().sources.length > 0);
  const press = locator => (wide ? locator.click() : locator.tap());
  const settled = () => page.waitForFunction(() => !document.getAnimations().some(animation => animation.playState === 'running' && animation.effect.getComputedTiming().iterations !== Infinity));
  await page.evaluate(() => window.H5UI.set({ settingsOpen: true }));
  await page.locator('#h5-settings').waitFor({ state: 'visible' });
  await settled();
  const openGroup = id => openSettingsGroup(page, id);
  const tap = async selector => { const target = page.locator(selector); await target.scrollIntoViewIfNeeded(); await settled(); await press(target); };
  const shot = async (name, selector = '#h5-sec-claude-code') => { if (SHOTS) { await page.locator(selector).scrollIntoViewIfNeeded(); await settled(); await page.screenshot({ path: path.join(SHOTS, `claude-code-${name}.png`) }); } };
  return { context, page, errors, tap, shot, openGroup, settled };
}

async function assertFits(page, label) {
  const result = await page.evaluate(() => {
    const scope = document.querySelector('#h5-sec-claude-code');
    const nodes = [scope, ...scope.querySelectorAll('*')];
    const inner = document.documentElement.clientWidth;
    const outside = nodes.filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > inner + 0.5 || r.left < -0.5); }).map(el => el.id || String(el.className).slice(0, 60) || el.tagName);
    const small = [...scope.querySelectorAll('button')].filter(el => el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height < 43.99).map(el => el.id);
    return { outside, small, scroll: document.documentElement.scrollWidth - innerWidth };
  });
  assert.deepEqual(result.outside, [], `${label}: nothing is wider than the screen`);
  assert.ok(result.scroll <= 0, `${label}: no horizontal page scroll`);
  assert.deepEqual(result.small, [], `${label}: every button is at least 44px high`);
}

const modelOf = (first = status()) => {
  const model = { calls: [], current: first, polls: 0, outcome: 'ok' };
  model.answer = (method, body) => {
    if (method === 'PUT' && 'auto_update' in body) model.current = { ...model.current, auto_update: body.auto_update };
    else if (method === 'PUT') model.current = { ...model.current, source: body.source, using: body.source === 'managed' && model.current.installed_version ? 'managed' : 'system' };
    else if (model.current.state === 'installing' && (model.polls += 1) >= 2) {
      model.current = model.outcome === 'ok'
        ? status({ installed_version: PINNED, using: 'managed' })
        : status({ state: 'failed', error: 'Claude Code could not be installed: offline' });
    }
    return model.current;
  };
  model.install = () => { model.polls = 0; model.current = { ...model.current, state: 'installing' }; return model.current; };
  return model;
};
const chipText = page => page.locator('#h5-claude-code-chip').innerText();

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    // ── Phone: install, then the switch ──
    {
      const model = modelOf();
      const { context, page, errors, tap, shot, openGroup } = await openPage(browser, { model });
      await openGroup('info');
      await page.locator('#h5-claude-code-chip').waitFor();
      assert.equal(await page.locator('#h5-sec-claude-code-title').textContent(), 'Claude Code');
      assert.equal(await chipText(page), 'Using the claude of this computer');
      assert.equal(await page.locator('#h5-claude-code-versions').innerText(), `Installed: \u2013 \u00b7 Pinned: ${PINNED}`);
      assert.equal(await page.locator('#h5-claude-code-system').innerText(), 'On this computer: /Users/me/.local/bin/claude');
      assert.equal(await page.locator('#h5-claude-code-install').innerText(), 'Install');
      await assertFits(page, 'phone before');
      await shot('phone-before');
      await tap('#h5-claude-code-install');
      await page.waitForFunction(() => document.getElementById('h5-claude-code-chip').innerText === 'Installing\u2026');
      assert.equal(await page.locator('#h5-claude-code-install').isDisabled(), true, 'no second install while one runs');
      await page.waitForFunction(() => document.getElementById('h5-claude-code-chip').innerText === 'Using T-Agent\u2019s copy', null, { timeout: 15000 });
      assert.equal(await page.locator('#h5-claude-code-install').innerText(), 'Up to date');
      assert.equal(await page.locator('#h5-claude-code-install').isDisabled(), true);
      assert.equal(await page.locator('#h5-claude-code-versions').innerText(), `Installed: ${PINNED} \u00b7 Pinned: ${PINNED}`);
      assert.equal(model.calls.filter(call => call === 'POST /api/claude-code/install').length, 1);
      await shot('phone-installed');
      assert.equal(await page.locator('#h5-claude-code-managed').isChecked(), true);
      await tap('#h5-claude-code-managed');
      await page.waitForFunction(() => document.getElementById('h5-claude-code-chip').innerText === 'Using the claude of this computer');
      assert.ok(model.calls.includes('PUT /api/claude-code {"source":"system"}'), model.calls.join(' | '));
      assert.equal(await page.locator('#h5-claude-code-managed').isChecked(), false);
      assert.equal(await page.locator('#h5-claude-code-auto').isChecked(), true);
      await tap('#h5-claude-code-auto');
      await page.waitForFunction(() => !document.getElementById('h5-claude-code-auto').checked);
      assert.ok(model.calls.includes('PUT /api/claude-code {"auto_update":false}'), model.calls.join(' | '));
      assert.deepEqual(errors, []);
      await context.close();
    }
    // ── A failed install keeps its message; an operator override switches the choice off ──
    {
      const model = modelOf(); model.outcome = 'fail';
      const { context, page, errors, tap, openGroup } = await openPage(browser, { model });
      await openGroup('info');
      await page.locator('#h5-claude-code-chip').waitFor();
      await tap('#h5-claude-code-install');
      await page.waitForFunction(() => document.getElementById('h5-claude-code-chip').innerText === 'Install failed', null, { timeout: 15000 });
      assert.equal(await page.locator('#h5-claude-code-error').innerText(), 'Claude Code could not be installed: offline');
      assert.equal(await page.locator('#h5-claude-code-install').isDisabled(), false, 'a new try is possible');
      assert.deepEqual(errors, []);
      await context.close();
      const operator = modelOf(status({ overridden: true }));
      const second = await openPage(browser, { model: operator });
      await second.openGroup('info');
      await second.page.locator('#h5-claude-code-chip').waitFor();
      assert.equal(await chipText(second.page), 'Set by the operator');
      assert.equal(await second.page.locator('#h5-claude-code-managed').isDisabled(), true);
      assert.match(await second.page.locator('#h5-claude-code-overridden').innerText(), /CLAUDE_PATH or CLAUDE_CONFIG_DIR/);
      assert.deepEqual(second.errors, []);
      await second.context.close();
    }
    // ── Phone in Chinese ──
    {
      const model = modelOf();
      const { context, page, errors, shot, openGroup } = await openPage(browser, { model, chinese: true });
      await openGroup('info');
      await page.locator('#h5-claude-code-chip').waitFor();
      const part = await page.locator('#h5-sec-claude-code').innerText();
      assert.ok(part.includes('\u4f7f\u7528\u8fd9\u53f0\u7535\u8111\u4e0a\u7684 claude'), part);
      assert.ok(part.includes('\u5b89\u88c5'), part);
      assert.ok(!/Using the claude|Installed:|Pinned|Nothing is downloaded|Install\b/.test(part), `no English left: ${part}`);
      await assertFits(page, 'phone zh');
      await shot('phone-zh');
      assert.deepEqual(errors, []);
      await context.close();
    }
    console.log('h5 claude code browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });

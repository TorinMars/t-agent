// The settings card "Defaults for new sessions" ("Defaults for new Claude sessions" in docs/design/agent-backends.md), in real Chromium with the routes mocked exactly as
// routes/agent-config.js answers, at computer size (1440x900, a mouse) and phone size (390x844, touch):
// - One card `#h5-sec-agent-config` in Tasks and files with three selects: Default model, Default thinking effort, Default approval level; each starts on
//   "Claude Code's default" (no value); Save is off until something changes.
// - The model select offers Opus, Sonnet, Haiku and "Other model ID…" (a text field for a full name, checked before saving).
// - The PUT body is the saved `defaults.claude` with the three choices replaced (the other saved keys stay); empty = no value.
// - The dangerous approval level is in the error colour with a warning line and asks first; Cancel sends nothing; it is never the start.
// - A saved value is shown again when the card is opened; a server without the route (404) says it is older.
// SCREENSHOTS=<dir> saves the card.
const { chromium } = require('playwright');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { settled } = require('./browser-test-wait.cjs');

const TEMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-session-defaults-'));
process.env.T_AGENT_DATA_DIR = TEMP;

const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.SCREENSHOTS || '';
const SHORT = { timeout: 3000 };
const LOAD = { timeout: 15000 }; // the lazy Settings screen is fetched on first use

async function openPage(browser, wide, { older = false, saved = {} } = {}) {
  const viewport = wide ? { width: 1440, height: 900 } : { width: 390, height: 844 };
  const context = await browser.newContext(wide ? { viewport, ...(SHOTS ? { deviceScaleFactor: 2 } : {}) } : { viewport, isMobile: true, hasTouch: true, ...(SHOTS ? { deviceScaleFactor: 3 } : {}) });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(() => {
    window.WebSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send() {}
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
  });
  const server = { puts: [], claude: { ...saved } };
  await page.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    const { pathname } = url;
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(pathname)) return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
    if (pathname === '/auth/me') return json({ effective_work_dir: '/home/t/tasks' });
    if (pathname === '/api/agent-config' && method === 'GET') {
      if (older) return json({ error: 'Not found' }, 404);
      return json({ schema: { claude: [] }, defaults: { claude: server.claude }, overrides: {}, status: {}, servers: [{ key: 'local', name: 'This machine', local: true }] });
    }
    if (pathname === '/api/agent-config/defaults' && method === 'PUT') {
      const body = route.request().postDataJSON();
      server.puts.push(body);
      server.claude = body.values;
      return json({ success: true });
    }
    if (/\/task-groups$/.test(pathname)) return json([{ key: 'doing', name: 'Doing', sort_order: 1 }]);
    if (pathname === '/api/tasks' && method === 'GET') return json([]);
    if (pathname === '/api/remote-servers') return json([]);
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  const press = locator => (wide ? locator.click() : locator.tap());
  const open = id => page.evaluate(target => window.H5UI.actions.openSettings(target), id);
  return { context, page, server, pageErrors, press, open };
}

const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, name) }); };

async function cardChecks(browser, wide) {
  const size = wide ? 'computer' : 'phone';
  const t = await openPage(browser, wide);
  const { page, server, press } = t;
  const select = id => page.locator(`#${id}`); // the MUI select: a button-like div with the shown text
  const choose = async (id, value) => {
    await press(select(id));
    await press(page.locator(`[role="listbox"] [data-value="${value}"]`));
    await page.locator('[role="listbox"]').waitFor({ state: 'detached', ...SHORT });
  };
  const shown = id => select(id).textContent().then(text => text.trim());
  const save = page.locator('#h5-session-defaults-save');

  await t.open('agent-config');
  await page.locator('#h5-sec-agent-config').waitFor(LOAD);
  await page.waitForFunction(() => document.getElementById('h5-session-defaults-save') && !document.getElementById('h5-session-defaults-model').getAttribute('aria-disabled'), null, SHORT);
  const card = page.locator('#h5-sec-agent-config');
  await card.scrollIntoViewIfNeeded();
  await settled(page);
  assert.equal(await page.locator('#h5-sec-agent-config-title').textContent(), 'Defaults for new sessions', `${size}: the card is named`);
  assert.deepEqual(await card.locator('[id$="-label"]').allTextContents().then(list => list.map(text => text.replace(/\s+/g, ' ').trim())), ['Default model', 'Default thinking effort', 'Default approval level'], `${size}: three choices`);
  for (const id of ['model', 'effort', 'permission']) assert.equal(await shown(`h5-session-defaults-${id}`), 'Claude Code’s default', `${size}: ${id} starts on no value`);
  assert.equal(await save.isDisabled(), true, `${size}: Save is off until something changes`);
  assert.equal(await page.locator('#h5-session-defaults-warning').count(), 0, `${size}: no warning on the start`);
  await shot(page, `${size}-1-start.png`);

  // The offered values.
  await press(select('h5-session-defaults-model'));
  assert.deepEqual(await page.locator('[role="listbox"] [role="option"]').allTextContents(), ['Claude Code’s default', 'Opus', 'Sonnet', 'Haiku', 'Other model ID…'], `${size}: the models`);
  await page.keyboard.press('Escape');
  await page.locator('[role="listbox"]').waitFor({ state: 'detached', ...SHORT });
  await press(select('h5-session-defaults-effort'));
  assert.deepEqual(await page.locator('[role="listbox"] [role="option"]').allTextContents(), ['Claude Code’s default', 'Low', 'Medium', 'High', 'Extra high', 'Max'], `${size}: the efforts`);
  await page.keyboard.press('Escape');
  await page.locator('[role="listbox"]').waitFor({ state: 'detached', ...SHORT });
  await press(select('h5-session-defaults-permission'));
  assert.deepEqual(await page.locator('[role="listbox"] [role="option"]').allTextContents(), ['Claude Code’s default', 'Accept edits automatically', 'Plan mode', 'Auto', 'Don’t ask', 'Skip all permission checks'], `${size}: the approval levels`);
  const colours = await page.locator('[role="listbox"] [role="option"]').evaluateAll(list => list.map(node => getComputedStyle(node).color));
  assert.notEqual(colours.at(-1), colours[0], `${size}: the dangerous level has its own colour`);
  assert.equal(new Set(colours.slice(0, -1)).size, 1, `${size}: the other levels share one colour`);
  await shot(page, `${size}-2-levels.png`);
  await page.keyboard.press('Escape');
  await page.locator('[role="listbox"]').waitFor({ state: 'detached', ...SHORT });

  // A choice turns Save on; the body is the three choices (empty = no value).
  await choose('h5-session-defaults-model', 'opus');
  await choose('h5-session-defaults-effort', 'max');
  await choose('h5-session-defaults-permission', 'plan');
  assert.equal(await save.isDisabled(), false, `${size}: a choice turns Save on`);
  await press(save);
  await page.waitForFunction(() => document.getElementById('h5-session-defaults-feedback')?.textContent === 'Saved', null, SHORT);
  assert.deepEqual(server.puts.at(-1), { tool: 'claude', values: { model: 'opus', effort: 'max', permission: 'plan' } }, `${size}: the three choices are sent`);
  assert.equal(await save.isDisabled(), true, `${size}: Save is off again`);

  // A full model name: Other shows a field, a bad name is refused before saving.
  await choose('h5-session-defaults-model', '__other');
  const name = page.locator('#h5-session-defaults-model-name');
  await name.waitFor(SHORT);
  await name.fill('opus; id');
  assert.equal(await save.isDisabled(), true, `${size}: a name with a shell character cannot be saved`);
  assert.match(await page.locator('#h5-sec-agent-config').textContent(), /Use letters, digits and \. _ : \/ - \[ \] only/);
  await name.fill('claude-opus-4-5-20251101');
  await press(save);
  await page.waitForFunction(() => document.getElementById('h5-session-defaults-feedback')?.textContent === 'Saved', null, SHORT);
  assert.deepEqual(server.puts.at(-1).values, { model: 'claude-opus-4-5-20251101', effort: 'max', permission: 'plan' }, `${size}: the full name is sent`);
  assert.equal(await name.inputValue(), 'claude-opus-4-5-20251101', `${size}: the name stays in its field`);

  // The dangerous level: error colour, a warning line, asks first.
  const puts = server.puts.length;
  await choose('h5-session-defaults-permission', 'bypassPermissions');
  const warning = page.locator('#h5-session-defaults-warning');
  await warning.waitFor(SHORT);
  assert.match(await warning.textContent(), /without asking/, `${size}: the warning line`);
  assert.notEqual(await warning.evaluate(node => getComputedStyle(node).color), await page.locator('#h5-sec-agent-config-title').evaluate(node => getComputedStyle(node).color), `${size}: the warning is in the error colour`);
  await shot(page, `${size}-3-dangerous.png`);
  await press(save);
  await page.locator('#h5-confirm').waitFor(SHORT);
  assert.equal(await page.locator('#h5-confirm-title').textContent(), 'Skip all permission checks?');
  await press(page.locator('#h5-confirm-cancel'));
  await page.locator('#h5-confirm').waitFor({ state: 'detached', ...SHORT });
  assert.equal(server.puts.length, puts, `${size}: Cancel sends nothing`);
  await press(save);
  await page.locator('#h5-confirm').waitFor(SHORT);
  await press(page.locator('#h5-confirm-accept'));
  await page.waitForFunction(() => document.getElementById('h5-session-defaults-feedback')?.textContent === 'Saved', null, SHORT);
  assert.equal(server.puts.at(-1).values.permission, 'bypassPermissions', `${size}: saved after the answer`);

  // Back to no value: the empty strings are sent.
  for (const id of ['model', 'effort', 'permission']) await choose(`h5-session-defaults-${id}`, '');
  await press(save);
  await page.waitForFunction(() => document.getElementById('h5-session-defaults-feedback')?.textContent === 'Saved', null, SHORT);
  assert.deepEqual(server.puts.at(-1), { tool: 'claude', values: { model: '', effort: '', permission: '' } }, `${size}: no value is the empty string`);
  assert.equal(await page.locator('#h5-session-defaults-warning').count(), 0, `${size}: the warning goes with the level`);
  assert.deepEqual(t.pageErrors, [], `${size}: no browser runtime errors`);
  await t.context.close();

  // Saved values are shown again, other saved keys travel with the save, and a stored `default` is no value.
  const back = await openPage(browser, wide, { saved: { language: 'Chinese', model: 'my-model-1', effort: 'xhigh', permission: 'default' } });
  await back.open('agent-config');
  await back.page.waitForFunction(() => document.getElementById('h5-session-defaults-model-name'), null, LOAD);
  assert.equal(await back.page.locator('#h5-session-defaults-model').textContent().then(text => text.trim()), 'Other model ID…', `${size}: an own model shows as Other`);
  assert.equal(await back.page.locator('#h5-session-defaults-model-name').inputValue(), 'my-model-1');
  assert.equal(await back.page.locator('#h5-session-defaults-effort').textContent().then(text => text.trim()), 'Extra high');
  assert.equal(await back.page.locator('#h5-session-defaults-permission').textContent().then(text => text.trim()), 'Claude Code’s default', `${size}: the older "default" is no value`);
  await back.page.locator('#h5-session-defaults-model').click();
  await back.page.locator('[role="listbox"] [data-value="haiku"]').click();
  await back.press(back.page.locator('#h5-session-defaults-save'));
  await back.page.waitForFunction(() => document.getElementById('h5-session-defaults-feedback')?.textContent === 'Saved', null, SHORT);
  assert.deepEqual(back.server.puts.at(-1).values, { language: 'Chinese', model: 'haiku', effort: 'xhigh', permission: '' }, `${size}: the other saved keys stay`);
  await back.context.close();

  // An older server has no such route: the card says so and shows no form.
  const old = await openPage(browser, wide, { older: true });
  await old.open('agent-config');
  await old.page.locator('#h5-session-defaults-older').waitFor(LOAD);
  assert.match(await old.page.locator('#h5-session-defaults-older').textContent(), /older version that cannot keep this setting/, `${size}: an older server is named`);
  assert.equal(await old.page.locator('#h5-session-defaults-model').count(), 0, `${size}: no form on an older server`);
  assert.deepEqual(old.pageErrors, [], `${size}: no browser runtime errors on an older server`);
  await old.context.close();
}

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch();
  try {
    for (const wide of [true, false]) await cardChecks(browser, wide);
    console.log('The Defaults for new sessions card passed: three selects on no value, the offered values, the save bodies, a full model name, the dangerous level with its warning and question, saved values shown again and the older server note.');
  } finally {
    await browser.close();
    fs.rmSync(TEMP, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

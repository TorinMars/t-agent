// The settings card "Defaults for new sessions" ("Defaults for new Claude sessions" in docs/design/agent-backends.md), in real Chromium with the routes mocked exactly as
// routes/agent-config.js answers, at computer size (1440x900, a mouse) and phone size (390x844, touch):
// - One part `#h5-sec-agent-config` in New sessions with three rows: Default model, Default thinking effort, Default approval level; each starts on
//   "Claude Code's default" (no value); there is no Save button: a choice is saved when it is made and "Saved" shows beside it.
// - A failed save puts the stored value back and shows a sentence. In touch input mode every control has a 44px touch area and no value is cut; with a
//   pointer a one-line row is 36px.
// - The model select offers Opus, Sonnet, Haiku and "Other model ID…" (a field for a full name, saved on Enter or on leaving it, checked first).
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
      if (server.fail) return json({ error: server.fail }, 502);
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
  const saved = id => page.waitForFunction(target => document.getElementById(target)?.textContent === 'Saved', `${id}-saved`, SHORT);
  const chooseSaved = async (id, value) => { await choose(id, value); await saved(id); };

  await t.open('agent-config');
  await page.locator('#h5-sec-agent-config').waitFor(LOAD);
  await page.waitForFunction(() => document.getElementById('h5-session-defaults-model') && !document.getElementById('h5-session-defaults-model').getAttribute('aria-disabled'), null, SHORT);
  const card = page.locator('#h5-sec-agent-config');
  await card.scrollIntoViewIfNeeded();
  await settled(page);
  assert.equal(await page.locator('#h5-sec-agent-config-title').textContent(), 'Defaults for new sessions', `${size}: the part is named`);
  assert.equal(await page.locator('h3#h5-sec-agent-config-title').count(), 1, `${size}: its heading is an h3 with an id`);
  assert.equal(await page.locator('#h5-session-defaults-save').count(), 0, `${size}: no Save button`);
  for (const [id, name] of [['model', 'Default model'], ['effort', 'Default thinking effort'], ['permission', 'Default approval level']]) {
    assert.equal(await page.locator(`#h5-session-defaults-${id}-title`).textContent(), name, `${size}: the ${id} row is named`);
    assert.equal(await shown(`h5-session-defaults-${id}`), 'Claude Code’s default', `${size}: ${id} starts on no value`);
    assert.match(await select(`h5-session-defaults-${id}`).getAttribute('aria-labelledby'), new RegExp(`h5-session-defaults-${id}-title`), `${size}: ${id} is tied to its name`);
  }
  assert.equal(await page.locator('#h5-session-defaults-warning').count(), 0, `${size}: no warning on the start`);
  if (wide) {
    const heights = await card.locator('.h5-row').evaluateAll(rows => rows.map(row => Math.round(row.getBoundingClientRect().height)));
    assert.deepEqual(heights, [36, 36, 36], `${size}: a one-line row is 36px`);
  }
  await shot(page, `${size}-1-start.png`);

  // The offered values.
  for (const [id, values] of [
    ['model', ['Claude Code’s default', 'Fable', 'Opus', 'Sonnet', 'Haiku', 'Other model ID…']],
    ['effort', ['Claude Code’s default', 'Low', 'Medium', 'High', 'Extra high', 'Max']],
    ['permission', ['Claude Code’s default', 'Accept edits automatically', 'Plan mode', 'Auto', 'Don’t ask', 'Skip all permission checks']],
  ]) {
    await press(select(`h5-session-defaults-${id}`));
    assert.deepEqual(await page.locator('[role="listbox"] [role="option"]').allTextContents(), values, `${size}: the values of ${id}`);
    if (id === 'permission') {
      const colours = await page.locator('[role="listbox"] [role="option"]').evaluateAll(list => list.map(node => getComputedStyle(node).color));
      assert.notEqual(colours.at(-1), colours[0], `${size}: the dangerous level has its own colour`);
      assert.equal(new Set(colours.slice(0, -1)).size, 1, `${size}: the other levels share one colour`);
      await shot(page, `${size}-2-levels.png`);
    }
    await page.keyboard.press('Escape');
    await page.locator('[role="listbox"]').waitFor({ state: 'detached', ...SHORT });
  }

  // A choice is saved when it is made; the body is the three choices (empty = no value).
  await chooseSaved('h5-session-defaults-model', 'opus');
  assert.deepEqual(server.puts.at(-1), { tool: 'claude', values: { model: 'opus', effort: '', permission: '' } }, `${size}: the model alone is changed`);
  await chooseSaved('h5-session-defaults-effort', 'max');
  await chooseSaved('h5-session-defaults-permission', 'plan');
  assert.deepEqual(server.puts.at(-1), { tool: 'claude', values: { model: 'opus', effort: 'max', permission: 'plan' } }, `${size}: the three choices are sent`);

  // A failed save: the stored value comes back, and a sentence says why.
  server.fail = 'REMOTE_OFFLINE';
  await choose('h5-session-defaults-effort', 'low');
  await page.locator('#h5-session-defaults-effort-error').waitFor(SHORT);
  assert.equal(await page.locator('#h5-session-defaults-effort-error').textContent(), 'That device is offline. Try again when it is back.', `${size}: a code is a sentence`);
  assert.equal(await shown('h5-session-defaults-effort'), 'Max', `${size}: the stored value is back`);
  server.fail = null;
  await chooseSaved('h5-session-defaults-effort', 'low');
  await chooseSaved('h5-session-defaults-effort', 'max');

  // A full model name: Other shows a field, nothing is sent until it is named, a bad name is refused.
  const puts0 = server.puts.length;
  await choose('h5-session-defaults-model', '__other');
  const name = page.locator('#h5-session-defaults-model-name');
  await name.waitFor(SHORT);
  assert.equal(server.puts.length, puts0, `${size}: choosing Other sends nothing`);
  await name.fill('opus; id');
  await name.press('Enter');
  assert.equal(server.puts.length, puts0, `${size}: a name with a shell character is not saved`);
  assert.match(await page.locator('#h5-sec-agent-config').textContent(), /Use letters, digits and \. _ : \/ - \[ \] only/);
  await name.fill('claude-opus-4-5-20251101');
  await name.press('Enter');
  await saved('h5-session-defaults-model-name');
  assert.deepEqual(server.puts.at(-1).values, { model: 'claude-opus-4-5-20251101', effort: 'max', permission: 'plan' }, `${size}: the full name is sent`);
  assert.equal(await name.inputValue(), 'claude-opus-4-5-20251101', `${size}: the name stays in its field`);

  // The dangerous level: error colour, a warning line under the row, asks first; Cancel puts the stored value back.
  const puts = server.puts.length;
  await choose('h5-session-defaults-permission', 'bypassPermissions');
  const warning = page.locator('#h5-session-defaults-warning');
  await warning.waitFor(SHORT);
  assert.match(await warning.textContent(), /without asking/, `${size}: the warning line`);
  assert.notEqual(await warning.evaluate(node => getComputedStyle(node).color), await page.locator('#h5-sec-agent-config-title').evaluate(node => getComputedStyle(node).color), `${size}: the warning is in the error colour`);
  await page.locator('#h5-confirm').waitFor(SHORT);
  assert.equal(await page.locator('#h5-confirm-title').textContent(), 'Skip all permission checks?');
  await shot(page, `${size}-3-dangerous.png`);
  await press(page.locator('#h5-confirm-cancel'));
  await page.locator('#h5-confirm').waitFor({ state: 'detached', ...SHORT });
  assert.equal(server.puts.length, puts, `${size}: Cancel sends nothing`);
  assert.equal(await shown('h5-session-defaults-permission'), 'Plan mode', `${size}: the stored level is back`);
  await choose('h5-session-defaults-permission', 'bypassPermissions');
  await page.locator('#h5-confirm').waitFor(SHORT);
  await press(page.locator('#h5-confirm-accept'));
  await saved('h5-session-defaults-permission');
  assert.equal(server.puts.at(-1).values.permission, 'bypassPermissions', `${size}: saved after the answer`);

  if (!wide) {
    const controls = await page.evaluate(() => [...document.querySelectorAll('#h5-set-new-sessions button, #h5-set-new-sessions [role="combobox"], #h5-set-new-sessions label.h5-switch-row')]
      .filter(node => node.getBoundingClientRect().height > 0)
      .map(node => { const box = node.getBoundingClientRect(); return { id: node.id || node.textContent.slice(0, 30), width: box.width, height: box.height, cut: node.scrollWidth > node.clientWidth + 1 }; }));
    assert.deepEqual(controls.filter(item => item.width < 43.5 || item.height < 43.5), [], `${size}: every control has a 44px touch area`);
    assert.deepEqual(controls.filter(item => item.cut), [], `${size}: no value is cut`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${size}: nothing wider than the screen`);
  }

  // Back to no value: the empty strings are sent.
  for (const id of ['model', 'effort', 'permission']) await chooseSaved(`h5-session-defaults-${id}`, '');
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
  await back.press(back.page.locator('#h5-session-defaults-model'));
  await back.press(back.page.locator('[role="listbox"] [data-value="haiku"]'));
  await back.page.waitForFunction(() => document.getElementById('h5-session-defaults-model-saved')?.textContent === 'Saved', null, SHORT);
  assert.deepEqual(back.server.puts.at(-1).values, { language: 'Chinese', model: 'haiku', effort: 'xhigh', permission: '' }, `${size}: the other saved keys stay`);
  await back.context.close();

  // An older server has no such route: the part says so and shows no form.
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
    console.log('The Defaults for new sessions part passed: three rows on no value, a choice saved when made, a failure put back, a full model name, the dangerous level with its warning and question, sizes, saved values shown again and the older server note.');
  } finally {
    await browser.close();
    fs.rmSync(TEMP, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

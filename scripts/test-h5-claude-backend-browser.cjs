// Claude sessions on DeepSeek in the page ("Claude backends" in docs/design/claude-backends.md), in real Chromium with the routes mocked (never a real
// DeepSeek: the key below is a fake), at computer size (1440x900, a mouse) and phone size (390x844, touch):
// - New session: the DeepSeek chip (scripts/test-h5-agent-backend-browser.cjs covers every chip) puts the tag and the caption on the Claude row; one tap (or Enter on a computer)
//   creates { agent: 'claude', backend: 'deepseek' } (and the typed name); on an engine without 'terminal:claude-backend' the row is greyed with
//   "<engine> needs an update first" and is not a choice; an engine that lists the capability sends the create through its proxy route.
// - No key: the create is refused with 409 DEEPSEEK_KEY_MISSING and the page shows the dialog "DeepSeek key missing" instead of the generic failure (nothing created);
//   Cancel leaves the New session dialog, Open settings asks for the part `agent-backends`.
// - The blue "DeepSeek" tag after the engine tag: the session header, the task row, the Recent tab; none on an Anthropic session.
// - An earlier DeepSeek session is resumed with `backend` (an Anthropic one without it); 409 BACKEND_MISMATCH says so in the dialog.
// - The settings card: the translator key line, Save and Clear key states, the key sent once and never shown back (not in the page, not in browser storage),
//   the models with their defaults as placeholders, Clear key after a question, and an older server that cannot keep the setting.
// SCREENSHOTS=<dir> saves the dialogs and the card.
const { chromium } = require('playwright');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { settled } = require('./browser-test-wait.cjs');

// A temporary data folder, so nothing here can reach the person's own data (the page itself only talks to the mocked routes).
const TEMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-claude-backend-browser-'));
process.env.T_AGENT_DATA_DIR = TEMP;

const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.SCREENSHOTS || '';
const SHORT = { timeout: 3000 };
const FAKE_KEY = 'sk-fake-test-key-0123456789'; // a made-up key: it only proves where a key does and does not appear
const CHOICES = ['Claude session', 'Codex session', 'OpenCode session', 'New Terminal', 'Shell notebook'];
const DEFAULTS = { default_model: 'deepseek-flash[1m]', default_small_model: 'deepseek-flash' };
const AT = new Date(2026, 10, 22, 18, 40).getTime();
const SESSIONS = [
  { id: 's_ds', title: 'Retry tests on DeepSeek', updated_at: AT, backend: 'deepseek' },
  { id: 's_an', title: 'Anthropic session', updated_at: AT - 60000 },
  { id: 's_bad', title: 'Moved session', updated_at: AT - 120000 },
];
const LOCAL_TASKS = [{ id: 1, title: 'release-notes', status: 'doing' }];
const TERMINALS = [
  { terminal_id: 'default', title: 'Terminal 1' },
  { terminal_id: 'cl1', title: 'Claude 1', agent: 'claude' },
  { terminal_id: 'ds1', title: 'CLAUDE-DS', agent: 'claude', backend: 'deepseek' },
];
const REMOTES = [{ id: 7, name: 'K01', capabilities: ['terminal:control'] }, { id: 8, name: 'K02', capabilities: ['terminal:control', 'terminal:claude-backend'] }];

async function openPage(browser, wide, { keySet = false, keySource = null, older = false } = {}) {
  const viewport = wide ? { width: 1440, height: 900 } : { width: 390, height: 844 };
  const context = await browser.newContext(wide ? { viewport, ...(SHOTS ? { deviceScaleFactor: 2 } : {}) } : { viewport, isMobile: true, hasTouch: true, ...(SHOTS ? { deviceScaleFactor: 3 } : {}) });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(() => {
    window.sent = [];
    window.WebSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send(data) { window.sent.push(typeof data === 'string' ? data : new TextDecoder().decode(data)); }
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
  });
  // The saved setting of the fake server: the key itself is kept here only and never answered, as the real route does.
  const translator = keySet && keySource === 'translator'; // the Chinese-to-English key of the fake server, used when there is no own key
  const server = { posts: [], puts: [], created: 0, key: keySet ? FAKE_KEY : '', keySet, keySource, model: '', small: '', answers: [] };
  const view = () => ({ deepseek: {
    keySet: server.keySet, keySource: server.keySource, model: server.model || DEFAULTS.default_model, small_model: server.small || DEFAULTS.default_small_model, ...DEFAULTS,
  } });
  await page.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    const { pathname } = url;
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(pathname)) return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
    if (pathname === '/auth/me') return json({ effective_work_dir: '/home/t/tasks' });
    if (pathname === '/api/claude-backends/settings') {
      if (older) return json({ error: 'Not found' }, 404);
      if (method === 'PUT') {
        const body = route.request().postDataJSON();
        server.puts.push(body);
        if (body.clear) { server.key = ''; server.keySet = translator; server.keySource = translator ? 'translator' : null; }
        if (body.api_key) { server.key = body.api_key; server.keySet = true; server.keySource = 'own'; }
        server.model = body.model || '';
        server.small = body.small_model || '';
      }
      return json(view());
    }
    if (pathname === '/api/remote-servers') return json(REMOTES.map(({ id, name }) => ({ id, name })));
    const info = pathname.match(/^\/api\/remote-servers\/(\d+)\/info$/);
    if (info) return json({ capabilities: REMOTES.find(item => item.id === Number(info[1])).capabilities });
    if (/\/task-groups$/.test(pathname)) return json([{ key: 'doing', name: 'Doing', sort_order: 1 }]);
    if (pathname === '/api/tasks' && method === 'GET') return json(LOCAL_TASKS);
    const remoteTasks = pathname.match(/^\/api\/remote-servers\/(\d+)\/tasks$/);
    if (remoteTasks && method === 'GET') return json([{ id: 1, title: `Remote ${remoteTasks[1]}`, status: 'doing' }]);
    if (method === 'POST' && /\/terminals$/.test(pathname)) {
      const body = route.request().postDataJSON();
      server.posts.push([pathname, body]);
      if (body.backend === 'deepseek' && !server.keySet) return json({ error: 'DEEPSEEK_KEY_MISSING', message: 'No DeepSeek API key is saved.' }, 409);
      if (body.session_id === 's_bad') return json({ error: 'BACKEND_MISMATCH' }, 409);
      server.created += 1;
      return json({ terminal_id: `fresh-${server.created}`, title: body.title || (body.backend ? 'Claude 2' : 'Claude 3'), agent: body.agent || null, ...(body.backend ? { backend: body.backend } : {}) }, 201);
    }
    if (/^\/api\/tasks\/1\/terminals$/.test(pathname) && method === 'GET') return json([...TERMINALS, ...server.answers]);
    if (/^\/api\/remote-servers\/\d+\/tasks\/1\/terminals$/.test(pathname) && method === 'GET') return json([{ terminal_id: 'default', title: 'Terminal 1' }]);
    if (/\/agent-sessions$/.test(pathname)) return json(url.searchParams.get('agent') === 'claude' ? SESSIONS : []);
    if (/\/terminal\/ack$/.test(pathname)) return json({ success: true });
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  const press = locator => (wide ? locator.click() : locator.tap());
  const row = title => `#h5-tasks .h5-task-row:has(.h5-task-title:text-is("${title}"))`;
  const openSheet = async () => {
    if (!wide && !(await page.locator('#h5-tasks').isVisible())) await page.locator('#h5-open-tasks').tap();
    await page.locator('#h5-tasks .h5-task-item', { hasText: 'release-notes' }).waitFor();
    if (!wide) await settled(page);
  };
  const choices = page.locator('#h5-new-session #h5-term-menu-actions button');
  const labels = () => choices.locator('.h5-choice-label').allTextContents();
  const openDialog = async title => {
    await openSheet();
    if (wide) await page.locator(`${row(title)} .h5-task-add`).click();
    else {
      await page.locator(`${row(title)} .h5-task-more`).tap();
      await page.locator('#h5-session-menu-actions [role="menuitem"]', { hasText: 'New session' }).tap();
    }
    await choices.first().waitFor();
    await settled(page);
  };
  const closeDialog = async () => {
    await press(page.locator('#h5-term-menu-cancel'));
    await page.locator('#h5-new-session').waitFor({ state: 'detached', ...SHORT });
  };
  return { context, page, server, pageErrors, wide, press, row, openSheet, choices, labels, openDialog, closeDialog };
}

const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, name) }); };
const rowOf = (choices, text) => choices.filter({ hasText: text });

// The row, the create with and without a name, the greyed row of an older Engine and the proxy route of a newer one.
async function rowChecks(t) {
  const { page, server, wide, choices, labels } = t;
  const size = wide ? 'computer' : 'phone';
  server.keySet = true; server.keySource = 'own';
  await t.openDialog('release-notes');
  assert.deepEqual(await labels(), CHOICES, `${size}: the Claude · DeepSeek row is gone, the DeepSeek chip replaced it`);
  assert.deepEqual(await page.locator('#h5-new-backend [role="radio"]').allTextContents(), ['Official', 'DeepSeek', 'GLM'], `${size}: the chips`);
  await t.press(page.locator('#h5-new-backend-deepseek'));
  const text = await choices.allTextContents();
  assert.equal(text[0], 'Claude sessionDeepSeekClaude Code through the DeepSeek API', `${size}: the Claude row wears the tag and the caption is the second line`);
  assert.equal(await page.locator('#h5-new-session .h5-choice-row').count(), 4, `${size}: Claude, Codex, OpenCode and Shell notebook have an Earlier sessions chevron`);
  const mark = await choices.nth(0).locator('.h5-choice-mark').evaluate(node => ({ mark: node.dataset.mark, glyph: node.dataset.glyph }));
  assert.deepEqual(mark, { mark: 'claude', glyph: '✳' }, `${size}: the row wears Claude's mark`);
  await shot(page, `${size}-1-new-session.png`);
  await t.press(rowOf(choices, 'Claude session'));
  await page.locator('#h5-new-session').waitFor({ state: 'detached', ...SHORT });
  assert.deepEqual(server.posts.at(-1), ['/api/tasks/1/terminals', { agent: 'claude', backend: 'deepseek' }], `${size}: one tap creates a DeepSeek Claude terminal`);
  // Keyboard (computer): Right chooses the chip (the dialog opens on it already, as it was used last), the name is used, Enter creates the highlighted row.
  if (wide) {
    await t.openDialog('release-notes');
    assert.equal(await page.locator('#h5-new-backend-deepseek').getAttribute('aria-checked'), 'true', 'the dialog opens on the chip used last');
    await page.locator('#h5-new-name-input').fill('Retry tests');
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('#h5-term-menu-actions [aria-selected="true"]')].map(node => node.textContent)), ['Claude sessionDeepSeekClaude Code through the DeepSeek API'], 'Claude session is highlighted');
    await page.keyboard.press('Enter');
    await page.locator('#h5-new-session').waitFor({ state: 'detached', ...SHORT });
    assert.deepEqual(server.posts.at(-1), ['/api/tasks/1/terminals', { agent: 'claude', backend: 'deepseek', title: 'Retry tests' }], 'Enter creates it with the typed name');
  }
  // An Engine without the capability (K01): greyed, the reason, not a choice, nothing created.
  await t.openDialog('Remote 7');
  await page.waitForFunction(() => document.querySelector('#h5-new-session .h5-choice-note'), null, SHORT);
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('#h5-new-session #h5-term-menu-actions button')].slice(0, 2)
    .map(button => [button.disabled, button.querySelector('.h5-choice-note')?.textContent || ''])), [[true, 'K01 needs an update first'], [true, 'K01 needs an update first']], `${size}: the Claude row is greyed on K01 with the reason`);
  assert.equal(await choices.nth(0).getAttribute('role'), null, `${size}: the greyed row is not a keyboard choice`);
  const before = server.posts.length;
  await choices.nth(0).dispatchEvent('click');
  await page.waitForTimeout(200);
  assert.equal(server.posts.length, before, `${size}: a press on the greyed row makes nothing`);
  await shot(page, `${size}-2-older-engine.png`);
  await t.closeDialog();
  // An Engine that lists terminal:claude-backend (K02): the create goes through its proxy route.
  await t.openDialog('Remote 8');
  await page.waitForFunction(() => !document.querySelectorAll('#h5-new-session #h5-term-menu-actions button')[0]?.disabled, null, SHORT);
  await t.press(rowOf(choices, 'Claude session'));
  await page.waitForTimeout(300);
  assert.deepEqual(server.posts.at(-1), ['/api/remote-servers/8/tasks/1/terminals', { agent: 'claude', backend: 'deepseek' }], `${size}: K02 creates through the proxy with the backend`);
}

// No key: the dialog, Cancel and Open settings.
async function keyChecks(t) {
  const { page, server, wide, choices } = t;
  const size = wide ? 'computer' : 'phone';
  server.keySet = false; server.keySource = null;
  const created = server.created;
  await t.openDialog('release-notes');
  await page.evaluate(() => { window.opened = []; const actions = window.H5UI.actions; const original = actions.openSettings; actions.openSettings = part => { window.opened.push(part); return original ? original(part) : undefined; }; });
  await t.press(page.locator('#h5-new-backend-deepseek'));
  await t.press(rowOf(choices, 'Claude session'));
  await page.locator('#h5-key-missing').waitFor(SHORT);
  assert.equal(await page.locator('#h5-key-missing-title').textContent(), 'DeepSeek key missing', `${size}: the dialog is named`);
  assert.match(await page.locator('#h5-key-missing-text').textContent(), /Sessions on DeepSeek need a DeepSeek key.*Agent backends.*Chinese-to-English input.*start the session again/, `${size}: it says where to add the key`);
  assert.match(await page.locator('#h5-key-missing').textContent(), /Nothing was created\./, `${size}: nothing was created`);
  assert.equal(await page.locator('#h5-new-session-error').count(), 0, `${size}: not the generic failure line`);
  assert.deepEqual(await page.locator('#h5-key-missing .MuiDialogActions-root button').allTextContents(), ['Cancel', 'Open settings'], `${size}: Cancel first, then Open settings`);
  assert.equal(server.created, created, `${size}: no terminal was made`);
  await shot(page, `${size}-3-key-missing.png`);
  // Cancel leaves the New session dialog as it was.
  await t.press(page.locator('#h5-key-missing-cancel'));
  await page.locator('#h5-key-missing').waitFor({ state: 'detached', ...SHORT });
  assert.equal(await page.locator('#h5-new-session').isVisible(), true, `${size}: Cancel keeps the New session dialog`);
  assert.equal(await choices.filter({ hasText: 'Claude session' }).first().isEnabled(), true, `${size}: and its rows can be pressed again`);
  // Open settings goes to Settings, Agent backends (the part id; the card itself is built by the settings package).
  await t.press(rowOf(choices, 'Claude session'));
  await page.locator('#h5-key-missing').waitFor(SHORT);
  await t.press(page.locator('#h5-key-missing-settings'));
  await page.locator('#h5-new-session').waitFor({ state: 'detached', ...SHORT });
  assert.deepEqual(await page.evaluate(() => window.opened), ['agent-backends'], `${size}: Open settings goes to Agent backends`);
  assert.equal(await page.locator('#h5-key-missing').count(), 0, `${size}: the dialog is gone`);
}

// The tags, and the resume of earlier sessions.
async function tagChecks(t) {
  const { page, server, wide, press, choices, labels } = t;
  const size = wide ? 'computer' : 'phone';
  server.keySet = true; server.keySource = 'own';
  // The task row of a DeepSeek terminal carries the tag; the others do not.
  await page.reload();
  await t.openSheet();
  const list = page.locator('#h5-tasks .h5-terminal-list').first();
  if (!(await list.isVisible().catch(() => false))) await press(page.locator('#h5-tasks .h5-task-item', { hasText: 'release-notes' }));
  const dsRow = page.locator('#h5-tasks .h5-terminal-row', { hasText: 'CLAUDE-DS' }).first();
  await dsRow.waitFor(SHORT);
  assert.equal(await dsRow.locator('.h5-backend-badge').textContent(), 'DeepSeek', `${size}: the task row shows the tag`);
  assert.equal(await page.locator('#h5-tasks .h5-terminal-row:has-text("Claude 1") .h5-backend-badge').count(), 0, `${size}: an Anthropic session has none`);
  assert.equal(await page.locator('#h5-tasks .h5-terminal-row:has-text("Terminal 1") .h5-backend-badge').count(), 0, `${size}: a plain terminal has none`);
  await shot(page, `${size}-4-task-rows.png`);
  // The header says it while that session is shown.
  await press(dsRow.locator('.h5-terminal-main'));
  await page.waitForFunction(() => (document.getElementById('h5-session-name') || {}).textContent === 'CLAUDE-DS', null, SHORT);
  if (!wide) await page.locator('#h5-tasks').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('.h5-header .h5-backend-badge').textContent(), 'DeepSeek', `${size}: the session header shows the tag`);
  assert.equal(await page.locator('.h5-header .h5-backend-badge').getAttribute('data-backend'), 'deepseek');
  await shot(page, `${size}-5-header.png`);
  // Another session: no tag in the header; the Recent tab keeps the tag of the DeepSeek one.
  await t.openSheet();
  await press(page.locator('#h5-tasks .h5-terminal-row', { hasText: 'Claude 1' }).first().locator('.h5-terminal-main'));
  await page.waitForFunction(() => (document.getElementById('h5-session-name') || {}).textContent === 'Claude 1', null, SHORT);
  if (!wide) await page.locator('#h5-tasks').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('.h5-header .h5-backend-badge').count(), 0, `${size}: an Anthropic session has no tag in the header`);
  await t.openSheet();
  await press(page.locator('#h5-tab-recent'));
  const recent = page.locator('.h5-recent-row', { hasText: 'CLAUDE-DS' });
  await recent.waitFor(SHORT);
  assert.equal(await recent.locator('.h5-backend-badge').textContent(), 'DeepSeek', `${size}: the Recent row shows the tag`);
  assert.equal(await page.locator('.h5-recent-row:has-text("Claude 1") .h5-backend-badge').count(), 0, `${size}: and the Anthropic row does not`);
  await shot(page, `${size}-6-recent.png`);
  await press(page.locator('#h5-tab-tasks'));
  // Earlier sessions of Claude session: the DeepSeek one is tagged in its caption and resumed with its backend.
  await t.openDialog('release-notes');
  await t.press(choices.filter({ hasText: 'Claude session' }).locator('xpath=following-sibling::span'));
  await choices.filter({ hasText: 'Retry tests on DeepSeek' }).waitFor(SHORT);
  assert.deepEqual(await labels(), ['New Claude session', 'Retry tests on DeepSeek', 'Anthropic session', 'Moved session', 'Back'], `${size}: the earlier Claude sessions`);
  const notes = await page.locator('#h5-new-session .h5-choice-note').allTextContents();
  assert.deepEqual(notes, ['DeepSeek · 11-22 18:40', '11-22 18:39', '11-22 18:38'], `${size}: the DeepSeek session says so`);
  await t.press(choices.filter({ hasText: 'Retry tests on DeepSeek' }));
  await page.locator('#h5-new-session').waitFor({ state: 'detached', ...SHORT });
  assert.deepEqual(server.posts.at(-1), ['/api/tasks/1/terminals', { agent: 'claude', session_id: 's_ds', backend: 'deepseek' }], `${size}: a DeepSeek session is resumed on DeepSeek`);
  await t.openDialog('release-notes');
  await t.press(choices.filter({ hasText: 'Claude session' }).locator('xpath=following-sibling::span'));
  await choices.filter({ hasText: 'Anthropic session' }).waitFor(SHORT);
  await t.press(choices.filter({ hasText: 'Anthropic session' }));
  await page.locator('#h5-new-session').waitFor({ state: 'detached', ...SHORT });
  assert.deepEqual(server.posts.at(-1), ['/api/tasks/1/terminals', { agent: 'claude', session_id: 's_an' }], `${size}: an Anthropic session is resumed without a backend`);
  // The server refuses a resume on another backend (409 BACKEND_MISMATCH): the dialog says so and stays.
  await t.openDialog('release-notes');
  await t.press(choices.filter({ hasText: 'Claude session' }).locator('xpath=following-sibling::span'));
  await choices.filter({ hasText: 'Moved session' }).waitFor(SHORT);
  await t.press(choices.filter({ hasText: 'Moved session' }));
  await page.locator('#h5-new-session-error').waitFor(SHORT);
  assert.equal(await page.locator('#h5-new-session-error').textContent(), 'This session ran on another backend and can only continue there.', `${size}: BACKEND_MISMATCH is explained`);
  await t.closeDialog();
}

// The settings card.
async function cardChecks(browser, wide) {
  const size = wide ? 'computer' : 'phone';
  const t = await openPage(browser, wide, { keySet: true, keySource: 'translator' });
  const { page, server } = t;
  const open = () => page.evaluate(() => window.H5UI.actions.openSettings('claude-backends'));
  const field = id => page.locator(`#${id}`);
  await open();
  await page.locator('#h5-sec-claude-backends').waitFor(SHORT);
  await page.waitForFunction(() => document.getElementById('h5-backend-key-line')?.dataset.source, null, SHORT);
  const card = page.locator('#h5-sec-claude-backends');
  await card.scrollIntoViewIfNeeded();
  await settled(page);
  assert.equal(await page.locator('#h5-sec-claude-backends-title').textContent(), 'Claude backends', `${size}: the card is named`);
  assert.match(await card.textContent(), /Where a Claude session sends its requests\. Choose it in New session\./);
  assert.match(await card.locator('.h5-backend-anthropic').textContent(), /AnthropicToday’s login, unchanged/, `${size}: Anthropic has nothing to set`);
  assert.equal(await page.locator('#h5-backend-key-line').getAttribute('data-source'), 'translator', `${size}: the translator key is in use`);
  assert.equal((await page.locator('#h5-backend-key-line').textContent()).trim(), 'Using the key from Chinese-to-English input.');
  assert.equal(await field('h5-backend-key').inputValue(), '', `${size}: the key field is empty`);
  assert.equal(await field('h5-backend-key').getAttribute('placeholder'), 'Paste a key to use another one');
  assert.equal(await field('h5-backend-key').getAttribute('type'), 'password', `${size}: the key is a password field`);
  assert.equal(await field('h5-backend-model').getAttribute('placeholder'), 'deepseek-flash[1m]', `${size}: the model default is the placeholder`);
  assert.equal(await field('h5-backend-small').getAttribute('placeholder'), 'deepseek-flash', `${size}: the fast model default is the placeholder`);
  assert.equal(await field('h5-backend-model').inputValue(), '');
  assert.match(await page.locator('#h5-backend-images').textContent(), /starts on DeepSeek Flash.*\/model opus.*DeepSeek Pro.*\/model sonnet.*Flash.*Pro does not process images.*deepseek-v4-pro\[1m\]/, `${size}: the note on Pro and images`);
  assert.equal(await field('h5-backend-save').isDisabled(), true, `${size}: Save is off until something changes`);
  assert.equal(await field('h5-backend-clear').isDisabled(), true, `${size}: Clear key is off without an own key`);
  await shot(page, `${size}-7-card-translator.png`);
  // Typing a key turns Save on; the key goes out once and is never shown back.
  await field('h5-backend-key').fill(FAKE_KEY);
  assert.equal(await field('h5-backend-save').isDisabled(), false, `${size}: a typed key turns Save on`);
  await press(t, field('h5-backend-save'));
  await page.waitForFunction(() => document.getElementById('h5-backend-key-line')?.dataset.source === 'own', null, SHORT);
  assert.deepEqual(server.puts.at(-1), { backend: 'deepseek', api_key: FAKE_KEY, model: '', small_model: '' }, `${size}: the key, and the empty models, are sent`);
  assert.equal((await page.locator('#h5-backend-key-line').textContent()).trim(), 'Own key saved. It is used before the translator key.');
  assert.equal(await field('h5-backend-key').inputValue(), '', `${size}: the key is not filled back`);
  assert.match(await field('h5-backend-key').getAttribute('placeholder'), /^•+$/, `${size}: dots stand for a saved key`);
  assert.match(await card.textContent(), /Type a new key to replace it\. The saved one is never shown\./);
  const leaked = await page.evaluate(key => ({
    html: document.documentElement.outerHTML.includes(key),
    values: [...document.querySelectorAll('input, textarea')].some(node => node.value.includes(key) || (node.getAttribute('placeholder') || '').includes(key)),
    storage: JSON.stringify({ ...localStorage }).includes(key) || JSON.stringify({ ...sessionStorage }).includes(key),
  }), FAKE_KEY);
  assert.deepEqual(leaked, { html: false, values: false, storage: false }, `${size}: the key is not in the page, its fields or the browser's storage`);
  assert.equal(await field('h5-backend-save').isDisabled(), true, `${size}: Save is off again after saving`);
  assert.equal(await field('h5-backend-clear').isDisabled(), false, `${size}: Clear key is on with an own key`);
  await shot(page, `${size}-8-card-own.png`);
  // A model changes: Save sends it and keeps the key (none sent).
  await field('h5-backend-model').fill('deepseek-v4-pro');
  await press(t, field('h5-backend-save'));
  await page.waitForFunction(() => document.getElementById('h5-backend-save')?.disabled, null, SHORT);
  assert.deepEqual(server.puts.at(-1), { backend: 'deepseek', model: 'deepseek-v4-pro', small_model: '' }, `${size}: a model alone does not resend the key`);
  assert.equal(await field('h5-backend-model').inputValue(), 'deepseek-v4-pro', `${size}: the model comes back as saved`);
  // Clear key asks first, then removes the own key (the translator key, if any, is used again).
  await press(t, field('h5-backend-clear'));
  await page.locator('#h5-confirm').waitFor(SHORT);
  assert.equal(await page.locator('#h5-confirm-title').textContent(), 'Clear the DeepSeek key?');
  await press(t, page.locator('#h5-confirm-cancel'));
  await page.locator('#h5-confirm').waitFor({ state: 'detached', ...SHORT });
  assert.equal(server.puts.at(-1).clear, undefined, `${size}: Cancel clears nothing`);
  await press(t, field('h5-backend-clear'));
  await page.locator('#h5-confirm').waitFor(SHORT);
  await press(t, page.locator('#h5-confirm-accept'));
  await page.waitForFunction(() => document.getElementById('h5-backend-key-line')?.dataset.source === 'translator', null, SHORT);
  assert.deepEqual(server.puts.at(-1), { backend: 'deepseek', clear: true }, `${size}: Clear key asks the server to remove the key`);
  assert.equal(await field('h5-backend-clear').isDisabled(), true, `${size}: nothing more to clear`);
  assert.deepEqual(t.pageErrors, [], `${size}: no browser runtime errors`);
  await t.context.close();
  // An older server has no such route: the card says so and cannot save.
  const old = await openPage(browser, wide, { older: true });
  await old.page.evaluate(() => window.H5UI.actions.openSettings('claude-backends'));
  await old.page.locator('#h5-backend-older').waitFor(SHORT);
  assert.match(await old.page.locator('#h5-backend-older').textContent(), /older version that cannot keep this setting/, `${size}: an older server is named`);
  assert.equal(await old.page.locator('#h5-backend-save').isDisabled(), true, `${size}: Save is off on an older server`);
  assert.deepEqual(old.pageErrors, [], `${size}: no browser runtime errors on an older server`);
  await old.context.close();
}
const press = (t, locator) => (t.wide ? locator.click() : locator.tap());

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch();
  try {
    for (const wide of [true, false]) {
      const t = await openPage(browser, wide);
      await rowChecks(t);
      await keyChecks(t);
      await t.context.close();
      const u = await openPage(browser, wide, { keySet: true, keySource: 'own' });
      await tagChecks(u);
      assert.deepEqual(u.pageErrors, [], `${wide ? 'computer' : 'phone'}: no browser runtime errors`);
      await u.context.close();
      await cardChecks(browser, wide);
    }
    console.log('Claude sessions on DeepSeek in the page passed: the New session row, the missing-key dialog, the tags, the resume with its backend and the settings card.');
  } finally {
    await browser.close();
    fs.rmSync(TEMP, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

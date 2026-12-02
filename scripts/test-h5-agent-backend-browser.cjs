// The New session dialog with backend chips ("New session" in docs/design/agent-backends.md), in real Chromium with the routes mocked (never a real provider: the
// keys are made up), at computer size (1440x900, a mouse) and phone size (390x844, touch):
// - A row of choice chips (#h5-new-backend, a radiogroup): Official, DeepSeek, GLM. The Claude and Codex rows carry the tag and the caption of the chip; each chip x
//   Claude / Codex sends the right body (no `backend` for Official); OpenCode and Terminal never send one.
// - Keyboard (computer): Left and Right in the empty name field and on a chip change the chip; Down and Enter create on it.
// - A pair the engine cannot run is a greyed row with "<engine> needs an update first"; an engine that lists it creates through its proxy route.
// - 409 GLM_KEY_MISSING / DEEPSEEK_KEY_MISSING: the dialog "<Backend> key missing", Cancel and Open settings (Agent backends).
// - The chip is remembered (the shared page state key `new-session-backend`) after a session was created from it, and after a reload; a chip that was only looked at is not.
// - Earlier sessions: "GLM · time" resumes on its own backend whatever chip is chosen; "New Codex session" uses the chip.
// SCREENSHOTS=<dir> saves the dialogs.
const { chromium } = require('playwright');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { settled } = require('./browser-test-wait.cjs');

// A temporary data folder, so nothing here can reach the person's own data (the page itself only talks to the mocked routes).
const TEMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-agent-backend-browser-'));
process.env.T_AGENT_DATA_DIR = TEMP;

const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.SCREENSHOTS || '';
const SHORT = { timeout: 3000 };
const AT = new Date(2026, 11, 2, 10, 14).getTime();
const SESSIONS = {
  claude: [{ id: 's_glm', title: 'Fix the sync merge', updated_at: AT, backend: 'glm' }, { id: 's_off', title: 'Official session', updated_at: AT - 60000 }],
  codex: [{ id: 'c_glm', title: 'Add the region setting', updated_at: AT, backend: 'glm' }, { id: 'c_ds', title: 'Retry limits', updated_at: AT - 60000, backend: 'deepseek' }, { id: 'c_off', title: 'Plain codex', updated_at: AT - 120000 }],
};
const REMOTES = [
  { id: 7, name: 'K01', capabilities: ['terminal:control'] },
  { id: 8, name: 'K02', capabilities: ['terminal:control', 'terminal:claude-backend', 'terminal:backend:claude:glm'] },
];

async function openPage(browser, wide, { missing = '' } = {}) {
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
  const server = { posts: [], created: 0, missing };
  await page.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    const { pathname } = url;
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(pathname)) return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
    if (pathname === '/auth/me') return json({ effective_work_dir: '/home/t/tasks' });
    if (pathname === '/api/remote-servers') return json(REMOTES.map(({ id, name }) => ({ id, name })));
    const info = pathname.match(/^\/api\/remote-servers\/(\d+)\/info$/);
    if (info) return json({ capabilities: REMOTES.find(item => item.id === Number(info[1])).capabilities });
    if (/\/task-groups$/.test(pathname)) return json([{ key: 'doing', name: 'Doing', sort_order: 1 }]);
    if (pathname === '/api/tasks' && method === 'GET') return json([{ id: 1, title: 'release-notes', status: 'doing' }]);
    const remoteTasks = pathname.match(/^\/api\/remote-servers\/(\d+)\/tasks$/);
    if (remoteTasks && method === 'GET') return json([{ id: 1, title: `Remote ${remoteTasks[1]}`, status: 'doing' }]);
    if (method === 'POST' && /\/terminals$/.test(pathname)) {
      const body = route.request().postDataJSON();
      server.posts.push([pathname, body]);
      if (body.backend && server.missing === body.backend) return json({ error: `${body.backend.toUpperCase()}_KEY_MISSING`, message: `No ${body.backend} API key is saved.` }, 409);
      server.created += 1;
      return json({ terminal_id: `fresh-${server.created}`, title: body.title || `Session ${server.created}`, agent: body.agent || null, ...(body.backend ? { backend: body.backend } : {}) }, 201);
    }
    if (/^\/api\/tasks\/1\/terminals$/.test(pathname) && method === 'GET') return json([{ terminal_id: 'default', title: 'Terminal 1' }]);
    if (/^\/api\/remote-servers\/\d+\/tasks\/1\/terminals$/.test(pathname) && method === 'GET') return json([{ terminal_id: 'default', title: 'Terminal 1' }]);
    if (/\/agent-sessions$/.test(pathname)) return json(SESSIONS[url.searchParams.get('agent')] || []);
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
  const chip = id => page.locator(`#h5-new-backend-${id}`);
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
  const checked = () => page.evaluate(() => [...document.querySelectorAll('#h5-new-backend [role="radio"]')].filter(node => node.getAttribute('aria-checked') === 'true').map(node => node.dataset.backend));
  const rowOf = text => choices.filter({ hasText: text });
  const created = async (action, expected, message) => {
    await action();
    await page.locator('#h5-new-session').waitFor({ state: 'detached', ...SHORT });
    assert.deepEqual(server.posts.at(-1), expected, message);
  };
  return { context, page, server, pageErrors, wide, press, row, openSheet, choices, chip, openDialog, closeDialog, checked, rowOf, created };
}

const shot = async (page, name) => { if (SHOTS) await page.mouse.move(0, 0); if (SHOTS) await page.waitForTimeout(600); if (SHOTS) await page.screenshot({ path: path.join(SHOTS, name) }); };
const stored = page => page.evaluate(key => window.TAPageState.store.getItem(key), 'new-session-backend');

// The chips, the rows under each chip, and the body of each create.
async function chipChecks(t) {
  const { page, server, wide, choices, chip } = t;
  const size = wide ? 'computer' : 'phone';
  await t.openDialog('release-notes');
  assert.equal(await page.locator('#h5-new-backend').getAttribute('role'), 'radiogroup', `${size}: the chips are a radiogroup`);
  assert.deepEqual(await page.locator('#h5-new-backend [role="radio"]').allTextContents(), ['Official', 'DeepSeek', 'GLM'], `${size}: the three chips, in order`);
  assert.deepEqual(await t.checked(), ['official'], `${size}: the dialog opens on Official`);
  assert.equal(await page.locator('#h5-new-backend-label').textContent(), 'Backend for Claude and Codex');
  assert.equal(await page.locator('#h5-new-session .h5-backend-badge').count(), 0, `${size}: Official shows no tag`);
  const sizes = await page.evaluate(() => ({
    chip: document.getElementById('h5-new-backend-glm').getBoundingClientRect().height,
    group: document.getElementById('h5-new-backend').getBoundingClientRect().height,
    wide: document.documentElement.scrollWidth <= window.innerWidth,
  }));
  assert.equal(sizes.chip, 32, `${size}: a chip is 32px tall`);
  assert.ok(sizes.group >= (wide ? 36 : 44), `${size}: the row of chips is ${wide ? 36 : 44}px or more`);
  assert.equal(sizes.wide, true, `${size}: no horizontal scroll`);
  await shot(page, `${size}-1-official.png`);
  // Official: no backend field. Then each provider chip x Claude / Codex.
  await t.created(() => t.press(t.rowOf('Claude session')), ['/api/tasks/1/terminals', { agent: 'claude' }], `${size}: Official sends no backend (Claude)`);
  await t.openDialog('release-notes');
  await t.created(() => t.press(t.rowOf('Codex session')), ['/api/tasks/1/terminals', { agent: 'codex' }], `${size}: Official sends no backend (Codex)`);
  for (const [id, label] of [['deepseek', 'DeepSeek'], ['glm', 'GLM']]) {
    await t.openDialog('release-notes');
    await t.press(chip(id));
    assert.deepEqual(await t.checked(), [id], `${size}: ${label} is chosen`);
    const rows = await page.locator('#h5-new-session #h5-term-menu-actions button').evaluateAll(nodes => nodes.map(node => ({
      label: node.querySelector('.h5-choice-label')?.firstChild?.textContent, tag: node.querySelector('.h5-backend-badge')?.textContent || '', note: node.querySelector('.h5-choice-note')?.textContent || '',
    })));
    assert.deepEqual(rows[0], { label: 'Claude session', tag: label, note: `Claude Code through the ${label} API` }, `${size}: the Claude row under ${label}`);
    assert.deepEqual(rows[1], { label: 'Codex session', tag: label, note: `Codex through the ${label} API` }, `${size}: the Codex row under ${label}`);
    assert.deepEqual(rows[2], { label: 'OpenCode session', tag: '', note: 'Uses its own provider settings' }, `${size}: OpenCode keeps its own provider`);
    assert.equal(rows[3].tag, '', `${size}: New Terminal has no tag`);
    if (id === 'glm') await shot(page, `${size}-2-glm.png`);
    await t.created(() => t.press(t.rowOf('Claude session').first()), ['/api/tasks/1/terminals', { agent: 'claude', backend: id }], `${size}: Claude on ${label}`);
    await t.openDialog('release-notes');
    assert.deepEqual(await t.checked(), [id], `${size}: the chip of the last create is remembered`);
    await t.created(() => t.press(t.rowOf('Codex session').first()), ['/api/tasks/1/terminals', { agent: 'codex', backend: id }], `${size}: Codex on ${label}`);
  }
  // OpenCode and a plain terminal never carry a backend, whatever chip is chosen (GLM is the remembered one).
  await t.openDialog('release-notes');
  assert.deepEqual(await t.checked(), ['glm']);
  await t.created(() => t.press(t.rowOf('OpenCode session').first()), ['/api/tasks/1/terminals', { agent: 'opencode' }], `${size}: OpenCode sends no backend`);
  await t.openDialog('release-notes');
  await t.created(() => t.press(t.rowOf('New Terminal')), ['/api/tasks/1/terminals', {}], `${size}: a terminal sends no backend`);
  assert.equal(await stored(page), 'glm', `${size}: OpenCode and a terminal do not change the remembered chip`);
  // Back to Official: the choice is stored too, so every device follows.
  await t.openDialog('release-notes');
  await t.press(chip('official'));
  await t.created(() => t.press(t.rowOf('Claude session')), ['/api/tasks/1/terminals', { agent: 'claude' }], `${size}: back on Official`);
  assert.equal(await stored(page), 'official', `${size}: Official is remembered`);
  // Only looking at a chip does not remember it.
  await t.openDialog('release-notes');
  await t.press(chip('glm'));
  await t.closeDialog();
  assert.equal(await stored(page), 'official', `${size}: a chip that was not used is not remembered`);
  assert.equal(server.created > 0, true);
}

// The chip survives a reload (and the sheet shows it on the next opening).
async function rememberChecks(t) {
  const { page, wide, chip } = t;
  const size = wide ? 'computer' : 'phone';
  await t.openDialog('release-notes');
  await t.press(chip('deepseek'));
  await t.created(() => t.press(t.rowOf('Codex session')), ['/api/tasks/1/terminals', { agent: 'codex', backend: 'deepseek' }], `${size}: Codex on DeepSeek`);
  await page.reload();
  await t.openDialog('release-notes');
  assert.deepEqual(await t.checked(), ['deepseek'], `${size}: the chip is remembered after a reload`);
  await t.closeDialog();
}

// Left and Right, Down and Enter (computer).
async function keyChecks(t) {
  const { page, server } = t;
  await t.openDialog('release-notes');
  assert.match(await page.locator('#h5-new-session-keys').textContent(), /←→ backend/, 'the hint names the backend keys');
  await page.keyboard.press('ArrowRight');
  assert.deepEqual(await t.checked(), ['deepseek'], 'Right in the empty name field chooses the next chip');
  await page.keyboard.press('ArrowRight');
  assert.deepEqual(await t.checked(), ['glm']);
  await page.keyboard.press('ArrowRight');
  assert.deepEqual(await t.checked(), ['official'], 'and wraps');
  await page.keyboard.press('ArrowLeft');
  assert.deepEqual(await t.checked(), ['glm'], 'Left goes back');
  await page.locator('#h5-new-name-input').fill('Sync work');
  await page.keyboard.press('ArrowLeft');
  assert.deepEqual(await t.checked(), ['glm'], 'with a name typed the arrows only move the caret');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.locator('#h5-new-session').waitFor({ state: 'detached', ...SHORT });
  assert.deepEqual(server.posts.at(-1), ['/api/tasks/1/terminals', { agent: 'codex', backend: 'glm', title: 'Sync work' }], 'Down and Enter create the highlighted row on the chip, with the name');
  // On a chip: Tab reaches the checked one only (roving), the arrows move and focus, Enter keeps it.
  await t.openDialog('release-notes');
  await page.locator('#h5-new-backend-glm').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'h5-new-backend-official', 'the arrows on a chip move the focus with the choice');
  assert.deepEqual(await t.checked(), ['official']);
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('#h5-new-backend [role="radio"]')].map(node => node.tabIndex)), [0, -1, -1], 'one tab stop in the group');
  await t.closeDialog();
}

// A pair the engine cannot run, and the proxy route of one that can.
async function engineChecks(t) {
  const { page, server, wide, chip, choices } = t;
  const size = wide ? 'computer' : 'phone';
  await t.openDialog('Remote 7');
  await page.waitForFunction(() => document.querySelector('#h5-new-session .h5-choice-note'), null, SHORT);
  const state = () => page.locator('#h5-new-session #h5-term-menu-actions button').evaluateAll(nodes => nodes.slice(0, 2).map(node => [node.disabled, node.querySelector('.h5-choice-note')?.textContent || '']));
  assert.equal((await state())[0][0], false, `${size}: Official runs on K01`);
  await t.press(chip('glm'));
  assert.deepEqual(await state(), [[true, 'K01 needs an update first'], [true, 'K01 needs an update first']], `${size}: GLM rows are greyed on K01 with the reason`);
  const before = server.posts.length;
  await choices.first().dispatchEvent('click');
  await page.waitForTimeout(200);
  assert.equal(server.posts.length, before, `${size}: a press on a greyed row makes nothing`);
  await t.press(chip('official'));
  assert.deepEqual((await state()).map(item => item[0]), [false, false], `${size}: Official is open again`);
  await shot(page, `${size}-3-older-engine.png`);
  await t.closeDialog();
  // K02 lists Claude on GLM only.
  await t.openDialog('Remote 8');
  await t.press(chip('glm'));
  await page.waitForFunction(() => !document.querySelector('#h5-new-session #h5-term-menu-actions button').disabled, null, SHORT);
  assert.deepEqual((await state()).map(item => item[0]), [false, true], `${size}: K02 runs Claude on GLM, not Codex`);
  await t.created(() => t.press(t.rowOf('Claude session').first()), ['/api/remote-servers/8/tasks/1/terminals', { agent: 'claude', backend: 'glm' }], `${size}: K02 creates through the proxy with the backend`);
}

// No key: the dialog, Cancel and Open settings.
async function missingChecks(browser, wide) {
  const size = wide ? 'computer' : 'phone';
  for (const id of ['glm', 'deepseek']) {
    const label = id === 'glm' ? 'GLM' : 'DeepSeek';
    const t = await openPage(browser, wide, { missing: id });
    const { page, server } = t;
    await page.evaluate(() => { window.opened = []; });
    await t.openDialog('release-notes');
    await page.evaluate(() => { const actions = window.H5UI.actions; const original = actions.openSettings; actions.openSettings = part => { window.opened.push(part); return original ? original(part) : undefined; }; });
    await t.press(t.chip(id));
    await t.press(t.rowOf('Codex session').first());
    await page.locator('#h5-key-missing').waitFor(SHORT);
    assert.equal(await page.locator('#h5-key-missing-title').textContent(), `${label} key missing`, `${size}: the dialog is named for ${label}`);
    assert.match(await page.locator('#h5-key-missing-text').textContent(), new RegExp(`Sessions on ${label} need a ${label} key\\..*Agent backends.*start the session again`), `${size}: it says where to add the key`);
    assert.match(await page.locator('#h5-key-missing').textContent(), /Nothing was created\./);
    assert.equal(await page.locator('#h5-new-session-error').count(), 0, `${size}: not the generic failure line`);
    assert.deepEqual(await page.locator('#h5-key-missing .MuiDialogActions-root button').allTextContents(), ['Cancel', 'Open settings']);
    assert.equal(server.created, 0, `${size}: no terminal was made`);
    assert.equal(await stored(page), null, `${size}: a refused create does not remember the chip`);
    if (id === 'glm') await shot(page, `${size}-4-key-missing.png`);
    await t.press(page.locator('#h5-key-missing-cancel'));
    await page.locator('#h5-key-missing').waitFor({ state: 'detached', ...SHORT });
    assert.equal(await page.locator('#h5-new-session').isVisible(), true, `${size}: Cancel keeps the New session dialog`);
    assert.deepEqual(await t.checked(), [id], `${size}: and its chip`);
    await t.press(t.rowOf('Claude session').first());
    await page.locator('#h5-key-missing').waitFor(SHORT);
    await t.press(page.locator('#h5-key-missing-settings'));
    await page.locator('#h5-new-session').waitFor({ state: 'detached', ...SHORT });
    assert.deepEqual(await page.evaluate(() => window.opened), ['agent-backends'], `${size}: Open settings goes to Agent backends`);
    assert.deepEqual(t.pageErrors, [], `${size}: no browser runtime errors`);
    await t.context.close();
  }
}

// Earlier sessions: each resumes on its own backend, "New ..." uses the chip.
async function earlierChecks(t) {
  const { page, wide, chip, choices } = t;
  const labels = t.labels;
  const size = wide ? 'computer' : 'phone';
  const more = text => t.press(choices.filter({ hasText: text }).locator('xpath=following-sibling::span'));
  await t.openDialog('release-notes');
  assert.deepEqual(await t.checked(), ['official']);
  await more('Codex session');
  await choices.filter({ hasText: 'Add the region setting' }).waitFor(SHORT);
  assert.equal(await page.locator('#h5-new-backend').count(), 0, `${size}: the sub-list has no chips`);
  assert.deepEqual(await page.locator('#h5-new-session .h5-choice-label').allTextContents(), ['New Codex session', 'Add the region setting', 'Retry limits', 'Plain codex', 'Back']);
  assert.deepEqual(await page.locator('#h5-new-session .h5-choice-note').allTextContents(), ['GLM · 12-02 10:14', 'DeepSeek · 12-02 10:13', '12-02 10:12'], `${size}: the tags are in the captions`);
  await shot(page, `${size}-5-earlier.png`);
  await t.created(() => t.press(choices.filter({ hasText: 'Add the region setting' })), ['/api/tasks/1/terminals', { agent: 'codex', session_id: 'c_glm', backend: 'glm' }], `${size}: a GLM session resumes on GLM under the Official chip`);
  await t.openDialog('release-notes');
  await more('Codex session');
  await choices.filter({ hasText: 'Plain codex' }).waitFor(SHORT);
  await t.created(() => t.press(choices.filter({ hasText: 'Plain codex' })), ['/api/tasks/1/terminals', { agent: 'codex', session_id: 'c_off' }], `${size}: an Official session resumes without a backend, even under the GLM chip`);
  // Under the DeepSeek chip: the DeepSeek session still resumes on DeepSeek, New Codex session uses the chip and wears its tag; Back keeps the chip.
  await t.openDialog('release-notes');
  await t.press(chip('deepseek'));
  await more('Codex session');
  await choices.filter({ hasText: 'Retry limits' }).waitFor(SHORT);
  assert.equal(await choices.first().locator('.h5-backend-badge').textContent(), 'DeepSeek', `${size}: New Codex session wears the chip's tag`);
  await t.press(choices.filter({ hasText: 'Back' }));
  await chip('deepseek').waitFor(SHORT);
  assert.deepEqual(await t.checked(), ['deepseek'], `${size}: Back keeps the chip`);
  await more('Codex session');
  await choices.filter({ hasText: 'Retry limits' }).waitFor(SHORT);
  await t.created(() => t.press(choices.first()), ['/api/tasks/1/terminals', { agent: 'codex', backend: 'deepseek' }], `${size}: New Codex session uses the chip`);
  await t.openDialog('release-notes');
  await t.press(chip('official'));
  await more('Claude session');
  await choices.filter({ hasText: 'Fix the sync merge' }).waitFor(SHORT);
  assert.deepEqual(await labels(), ['New Claude session', 'Fix the sync merge', 'Official session', 'Back']);
  await t.created(() => t.press(choices.filter({ hasText: 'Fix the sync merge' })), ['/api/tasks/1/terminals', { agent: 'claude', session_id: 's_glm', backend: 'glm' }], `${size}: a GLM Claude session resumes on GLM`);
}

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch();
  try {
    for (const wide of [true, false]) {
      const size = wide ? 'computer' : 'phone';
      for (const [name, run] of [['chips', chipChecks], ['remember', rememberChecks], ...(wide ? [['keys', keyChecks]] : []), ['engines', engineChecks], ['earlier', earlierChecks]]) {
        const t = await openPage(browser, wide);
        t.labels = () => t.choices.locator('.h5-choice-label').allTextContents();
        await run(t);
        assert.deepEqual(t.pageErrors, [], `${size} ${name}: no browser runtime errors`);
        await t.context.close();
      }
      await missingChecks(browser, wide);
    }
    console.log('The New session dialog with backend chips passed: the chips and rows, the create bodies, the keyboard, a greyed pair, the missing-key dialog, the remembered chip and the earlier sessions.');
  } finally {
    await browser.close();
    fs.rmSync(TEMP, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

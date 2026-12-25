// The DeepSeek and GLM groups of Settings ("Settings: Agent backends" in docs/design/agent-backends.md), in real Chromium with the routes mocked exactly as
// services/agent-backends.js answers (never a real provider: the keys below are made up), at computer size (1440x900, a mouse) and phone size (390x844, touch):
// - Two groups with one section each, DeepSeek (`#h5-sec-deepseek`) and GLM (`#h5-sec-glm`); the old part id `claude-backends` opens the DeepSeek group, and there is no Official box.
// - Each block: the key line for its state (DeepSeek: own, translator, none; GLM: own, none), the key field (a password field, never filled back), the
//   Claude model and the Claude fast model with the server's defaults as placeholders; GLM also has the Region buttons (China, International).
// - Save is off until something changes; the PUT body carries the key only when typed, the region, and the three models (empty = default).
// - Clear key asks first, then sends `clear`; Cancel sends nothing; it is off without an own key.
// - GLM only: a second masked field, the Coding Plan key (sent as `coding_plan_key`, cleared with `clear_coding_plan_key`, the line names it).
// - The key is never in the page, its fields or the browser's storage after saving.
// - A server without the route (404) says it is older and shows no card.
// SCREENSHOTS=<dir> saves the card.
const { chromium } = require('playwright');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { settled } = require('./browser-test-wait.cjs');

// A temporary data folder, so nothing here can reach the person's own data (the page itself only talks to the mocked routes).
const TEMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-agent-backends-settings-'));
process.env.T_AGENT_DATA_DIR = TEMP;

const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.SCREENSHOTS || '';
const SHORT = { timeout: 3000 };
const DS_KEY = 'sk-fake-deepseek-key-0123456789';
const GLM_KEY = 'fake-glm-key-9876543210.abcdef';
const PLAN_KEY = 'fake-glm-plan-key-1357924680.zyxwvu';
const DEFAULTS = {
  deepseek: { claude: ['deepseek-flash[1m]', 'deepseek-flash'] },
  glm: { claude: ['glm-5.4[1m]', 'glm-5.3-flash[1m]'] },
};
const REGIONS = [{ id: 'cn', label: 'China', host: 'open.bigmodel.cn' }, { id: 'intl', label: 'International', host: 'api.z.ai' }];

async function openPage(browser, wide, { older = false, deepseek = 'translator' } = {}) {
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
  // The saved state of the fake server. A key is kept here only and never answered, as the real route does. The Chinese-to-English key of the fake
  // server (`translator`) is what DeepSeek uses while it has no own key.
  const translator = deepseek === 'translator';
  const server = {
    puts: [], gets: 0,
    deepseek: { own: false, translator, claude: ['', ''] },
    glm: { own: false, plan: false, region: 'cn', claude: ['', ''] },
  };
  const view = () => {
    const entry = (id, extra) => ({
      label: id === 'glm' ? 'GLM' : 'DeepSeek', ...extra,
      claude: { model: server[id].claude[0] || DEFAULTS[id].claude[0], small_model: server[id].claude[1] || DEFAULTS[id].claude[1], default_model: DEFAULTS[id].claude[0], default_small_model: DEFAULTS[id].claude[1] },
    });
    const ds = server.deepseek;
    return { backends: {
      deepseek: entry('deepseek', { keySet: ds.own || ds.translator, keySource: ds.own ? 'own' : ds.translator ? 'translator' : null }),
      glm: entry('glm', { keySet: server.glm.own, keySource: server.glm.own ? 'own' : null, codingPlanKeySet: server.glm.plan, codingPlanKeySource: server.glm.plan ? 'own' : null, region: server.glm.region, regions: REGIONS }),
    } };
  };
  await page.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    const { pathname } = url;
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(pathname)) return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
    if (pathname === '/auth/me') return json({ effective_work_dir: '/home/t/tasks' });
    if (pathname === '/api/agent-backends/settings') {
      if (older) return json({ error: 'Not found' }, 404);
      if (method === 'PUT') {
        const body = route.request().postDataJSON();
        server.puts.push(body);
        const card = server[body.backend];
        if (body.clear) card.own = false;
        if (body.api_key) card.own = true;
        if (body.clear_coding_plan_key) card.plan = false;
        if (body.coding_plan_key) card.plan = true;
        if (body.region) card.region = body.region;
        card.claude = [body.claude_model || '', body.claude_small_model || ''];
      } else server.gets += 1;
      return json(view());
    }
    if (/\/task-groups$/.test(pathname)) return json([{ key: 'doing', name: 'Doing', sort_order: 1 }]);
    if (pathname === '/api/tasks' && method === 'GET') return json([]);
    if (pathname === '/api/remote-servers') return json([]);
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  const press = locator => (wide ? locator.click() : locator.tap());
  const open = id => page.evaluate(target => window.H5UI.actions.openSettings(target), id);
  return { context, page, server, pageErrors, wide, press, open };
}

const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, name) }); };

async function cardChecks(browser, wide) {
  const size = wide ? 'computer' : 'phone';
  const t = await openPage(browser, wide);
  const { page, server, press } = t;
  const field = id => page.locator(`#${id}`);
  const source = id => page.locator(`#h5-backend-${id}`).getAttribute('data-source');
  const rowState = id => page.locator(`#h5-sec-${id} .h5-row-state`).textContent();
  const waitSource = (id, value) => page.waitForFunction(([name, wanted]) => document.getElementById(`h5-backend-${name}`)?.dataset.source === wanted, [id, value], SHORT);
  // The old part id still opens the DeepSeek group; GLM has a group of its own.
  await t.open('claude-backends');
  await page.locator('#h5-sec-deepseek').waitFor(SHORT);
  await page.waitForFunction(() => document.getElementById('h5-backend-deepseek')?.dataset.source, null, SHORT);
  const card = page.locator('#h5-sec-deepseek');
  await card.scrollIntoViewIfNeeded();
  await settled(page);
  assert.equal(await page.locator('#h5-sec-deepseek-title').textContent(), 'DeepSeek', `${size}: the section is named`);
  assert.equal(await page.locator('.h5-backend-official').count(), 0, `${size}: no Official box (nothing to set)`);
  assert.equal(await page.locator('#h5-backend-deepseek, #h5-backend-glm').count(), 2, `${size}: two provider blocks, one in each group`);
  assert.equal(await page.locator('#h5-set-keys-storage #h5-backend-glm').count(), 1, `${size}: GLM is in the same group, Keys and storage`);

  // DeepSeek: the translator key is in use; the two models show the defaults as placeholders; Save and Clear key are off.
  assert.equal(await source('deepseek'), 'translator', `${size}: the translator key is in use`);
  assert.equal((await page.locator('#h5-backend-deepseek-key-line').textContent()).trim(), 'Using the key from Chinese-to-English input.');
  assert.equal(await field('h5-backend-deepseek-key').getAttribute('type'), 'password', `${size}: the key is a password field`);
  assert.equal(await field('h5-backend-deepseek-key').inputValue(), '', `${size}: the key field is empty`);
  assert.equal(await field('h5-backend-deepseek-claude-model').getAttribute('placeholder'), 'deepseek-flash[1m]');
  assert.equal(await field('h5-backend-deepseek-claude-small').getAttribute('placeholder'), 'deepseek-flash');
  for (const name of ['claude-model', 'claude-small']) assert.equal(await field(`h5-backend-deepseek-${name}`).inputValue(), '', `${size}: ${name} is empty (the default)`);
  assert.deepEqual(await page.locator('#h5-backend-deepseek label').allTextContents().then(list => list.filter(text => /model|key/i.test(text)).map(text => text.replace(/\s+/g, ' ').trim())), ['Own DeepSeek key (optional)', 'Claude model', 'Claude fast model'], `${size}: the DeepSeek field labels`);
  assert.match(await page.locator('#h5-backend-deepseek-note').textContent(), /\/model opus switches to DeepSeek Pro \(no images\)\./);
  assert.equal(await field('h5-backend-deepseek-save').isDisabled(), true, `${size}: Save is off until something changes`);
  assert.equal(await field('h5-backend-deepseek-clear').isDisabled(), true, `${size}: Clear key is off without an own key`);
  assert.equal(await page.locator('#h5-backend-deepseek-region').count(), 0, `${size}: DeepSeek has no region`);

  await t.open('glm');
  await page.locator('#h5-sec-glm').waitFor(SHORT);
  await page.waitForFunction(() => document.getElementById('h5-backend-glm')?.dataset.source, null, SHORT);
  assert.equal(await page.locator('#h5-sec-glm-title').textContent(), 'GLM', `${size}: the GLM section is named`);
  // GLM: no key; the region is a radio inside the form (China is the default); the same two models.
  assert.equal(await source('glm'), 'none', `${size}: GLM has no key`);
  assert.equal((await page.locator('#h5-backend-glm-key-line').textContent()).trim(), 'No key yet. Sessions on GLM cannot start.');
  assert.match(await page.locator('#h5-backend-glm').textContent(), /Region \(a key works in one region only\)/);
  assert.deepEqual(await page.locator('#h5-backend-glm-region button').evaluateAll(list => list.map(node => [node.value, node.getAttribute('aria-pressed')])), [['cn', 'true'], ['intl', 'false']], `${size}: China is chosen`);
  assert.match(await page.locator('#h5-backend-glm-region').textContent(), /China\s*International/);
  assert.equal(await page.locator('#h5-backend-glm-host').textContent(), 'open.bigmodel.cn', `${size}: the host of the chosen region`);
  assert.equal(await field('h5-backend-glm-key').getAttribute('placeholder'), 'Paste a key');
  assert.match(await page.locator('#h5-backend-glm').textContent(), /A standard key is billed by use\. Stored encrypted, never shown again\./);
  // The Coding Plan key: a second masked field of GLM only, with its helper line; DeepSeek has none.
  assert.deepEqual(await page.locator('#h5-backend-glm label').allTextContents().then(list => list.filter(text => /key/i.test(text)).map(text => text.replace(/\s+/g, ' ').trim())), ['API key', 'Coding Plan key'], `${size}: the GLM key labels`);
  assert.equal(await field('h5-backend-glm-plan-key').getAttribute('type'), 'password', `${size}: the Coding Plan key is a password field`);
  assert.equal(await field('h5-backend-glm-plan-key').getAttribute('placeholder'), 'Paste a key');
  assert.match(await page.locator('#h5-backend-glm').textContent(), /Claude sessions use this key first; other features use the API key\./);
  assert.equal(await field('h5-backend-glm-plan-clear').isDisabled(), true, `${size}: nothing to clear yet`);
  assert.equal(await page.locator('#h5-backend-deepseek-plan-key').count(), 0, `${size}: DeepSeek has no Coding Plan key`);
  assert.equal(await field('h5-backend-glm-claude-model').getAttribute('placeholder'), 'glm-5.4[1m]');
  assert.equal(await field('h5-backend-glm-claude-small').getAttribute('placeholder'), 'glm-5.3-flash[1m]');
  assert.equal(await field('h5-backend-glm-save').isDisabled(), true, `${size}: GLM Save is off`);
  assert.equal(await field('h5-backend-glm-clear').isDisabled(), true, `${size}: GLM Clear key is off`);
  await page.locator('#h5-backend-glm').scrollIntoViewIfNeeded();
  await shot(page, `${size}-1-glm-empty.png`);

  // GLM: the region alone turns Save on; the body carries the region and the three (empty) models, and no key.
  await press(page.locator('#h5-backend-glm-region button[value="intl"]'));
  assert.equal(await page.locator('#h5-backend-glm-host').textContent(), 'api.z.ai');
  assert.equal(await field('h5-backend-glm-save').isDisabled(), false, `${size}: another region turns Save on`);
  assert.equal(await field('h5-backend-deepseek-save').isDisabled(), true, `${size}: the other block is not touched`);
  await press(field('h5-backend-glm-save'));
  await page.waitForFunction(() => document.getElementById('h5-backend-glm-save')?.disabled && document.getElementById('h5-backend-glm-feedback')?.textContent === 'Saved', null, SHORT);
  assert.deepEqual(server.puts.at(-1), { backend: 'glm', region: 'intl', claude_model: '', claude_small_model: '' }, `${size}: region alone, no key, empty models`);
  assert.equal(await page.locator('#h5-backend-glm-region button[value="intl"]').getAttribute('aria-pressed'), 'true', `${size}: the region stays as saved`);
  assert.equal(await source('glm'), 'none', `${size}: still no key`);
  assert.equal(await field('h5-backend-glm-clear').isDisabled(), true, `${size}: nothing to clear yet`);

  // GLM: type a key and the models: the key goes out once; the models as typed; the form comes back without the key.
  await field('h5-backend-glm-key').fill(GLM_KEY);
  await field('h5-backend-glm-claude-model').fill('glm-5.1');
  assert.equal(await field('h5-backend-glm-save').isDisabled(), false, `${size}: a typed key turns Save on`);
  await shot(page, `${size}-2-glm-typed.png`);
  await press(field('h5-backend-glm-save'));
  await waitSource('glm', 'own');
  assert.deepEqual(server.puts.at(-1), { backend: 'glm', api_key: GLM_KEY, region: 'intl', claude_model: 'glm-5.1', claude_small_model: '' }, `${size}: the key, the region and the models are sent`);
  assert.equal(await rowState('glm'), 'Key saved');
  assert.equal(await page.locator('#h5-backend-glm-key-line').count(), 0, `${size}: a saved key needs no sentence`);
  assert.equal(await field('h5-backend-glm-key').inputValue(), '', `${size}: the key is not filled back`);
  assert.match(await field('h5-backend-glm-key').getAttribute('placeholder'), /^•+$/, `${size}: dots stand for a saved key`);
  assert.equal(await field('h5-backend-glm-claude-model').inputValue(), 'glm-5.1', `${size}: the model comes back as saved`);
  assert.equal(await field('h5-backend-glm-claude-small').inputValue(), '', `${size}: an empty model stays the default`);
  assert.equal(await field('h5-backend-glm-save').isDisabled(), true, `${size}: Save is off again after saving`);
  assert.equal(await field('h5-backend-glm-clear').isDisabled(), false, `${size}: Clear key is on with an own key`);
  const leaked = await page.evaluate(keys => keys.map(key => ({
    html: document.documentElement.outerHTML.includes(key),
    values: [...document.querySelectorAll('input, textarea')].some(node => node.value.includes(key) || (node.getAttribute('placeholder') || '').includes(key)),
    storage: JSON.stringify({ ...localStorage }).includes(key) || JSON.stringify({ ...sessionStorage }).includes(key),
  })), [GLM_KEY]);
  assert.deepEqual(leaked, [{ html: false, values: false, storage: false }], `${size}: the key is not in the page, its fields or the browser's storage`);
  await shot(page, `${size}-3-glm-saved.png`);

  // The Coding Plan key: typed alone it turns Save on and is sent once under its own name; the API key is not resent; the line names it.
  await field('h5-backend-glm-plan-key').fill(PLAN_KEY);
  assert.equal(await field('h5-backend-glm-save').isDisabled(), false, `${size}: a typed Coding Plan key turns Save on`);
  await press(field('h5-backend-glm-save'));
  await waitSource('glm', 'plan');
  assert.equal(server.puts.at(-1).coding_plan_key, PLAN_KEY, `${size}: the Coding Plan key is sent under its own name`);
  assert.equal(server.puts.at(-1).api_key, undefined, `${size}: the API key is not resent`);
  assert.equal(await rowState('glm'), 'Coding Plan key saved');
  assert.equal(await field('h5-backend-glm-plan-key').inputValue(), '', `${size}: the Coding Plan key is not filled back`);
  assert.match(await field('h5-backend-glm-plan-key').getAttribute('placeholder'), /^•+$/, `${size}: dots stand for a saved Coding Plan key`);
  assert.equal(await field('h5-backend-glm-plan-clear').isDisabled(), false, `${size}: its Clear is on`);
  assert.equal(await page.evaluate(key => document.documentElement.outerHTML.includes(key) || JSON.stringify({ ...localStorage }).includes(key), PLAN_KEY), false, `${size}: the Coding Plan key is not in the page`);
  // Clear Coding Plan key asks first, then sends its own flag; the API key stays and the line goes back to it.
  await press(field('h5-backend-glm-plan-clear'));
  await page.locator('#h5-confirm').waitFor(SHORT);
  assert.equal(await page.locator('#h5-confirm-title').textContent(), 'Clear the Coding Plan key?');
  assert.match(await page.locator('#h5-confirm').textContent(), /Claude sessions on GLM use the API key instead\./);
  await press(page.locator('#h5-confirm-accept'));
  await waitSource('glm', 'own');
  assert.deepEqual(server.puts.at(-1), { backend: 'glm', clear_coding_plan_key: true }, `${size}: its own clear flag`);

  // A model alone: the key is not sent again.
  await field('h5-backend-glm-claude-small').fill('glm-5.2');
  await press(field('h5-backend-glm-save'));
  await page.waitForFunction(() => document.getElementById('h5-backend-glm-save')?.disabled, null, SHORT);
  assert.equal(server.puts.at(-1).api_key, undefined, `${size}: a model alone does not resend the key`);
  assert.equal(server.puts.at(-1).claude_small_model, 'glm-5.2');
  // Emptying a model goes back to the default (the body carries '').
  await field('h5-backend-glm-claude-small').fill('');
  await press(field('h5-backend-glm-save'));
  await page.waitForFunction(() => document.getElementById('h5-backend-glm-save')?.disabled, null, SHORT);
  assert.equal(server.puts.at(-1).claude_small_model, '', `${size}: empty means the default`);

  // DeepSeek: type a key and a model.
  await t.open('deepseek');
  await page.locator('#h5-sec-deepseek').waitFor(SHORT);
  await page.waitForFunction(() => document.getElementById('h5-backend-deepseek-key')?.getAttribute('type') === 'password' && !document.getElementById('h5-backend-deepseek-key').disabled, null, SHORT);
  await field('h5-backend-deepseek-key').fill(DS_KEY);
  await field('h5-backend-deepseek-claude-small').fill('deepseek-v4-lite');
  await press(field('h5-backend-deepseek-save'));
  await waitSource('deepseek', 'own');
  assert.deepEqual(server.puts.at(-1), { backend: 'deepseek', api_key: DS_KEY, claude_model: '', claude_small_model: 'deepseek-v4-lite' }, `${size}: DeepSeek has no region in its body`);
  assert.equal((await page.locator('#h5-backend-deepseek-key-line').textContent()).trim(), 'Own key saved. It is used before the translator key.');
  assert.match(await page.locator('#h5-backend-deepseek').textContent(), /Type a new key to replace it\. The saved one is never shown\./);
  assert.equal(await field('h5-backend-deepseek-key').inputValue(), '');
  assert.equal(await source('glm'), 'own', `${size}: the other block keeps its state`);
  const leakedAll = await page.evaluate(keys => keys.some(key => document.documentElement.outerHTML.includes(key) || JSON.stringify({ ...localStorage }).includes(key)), [DS_KEY, GLM_KEY]);
  assert.equal(leakedAll, false, `${size}: no key is in the page or the browser's storage`);
  await page.locator('#h5-backend-deepseek').scrollIntoViewIfNeeded();
  await shot(page, `${size}-4-deepseek-own.png`);

  // Clear key asks first (Cancel sends nothing), then sends `clear`; DeepSeek falls back to the translator key.
  const puts = server.puts.length;
  await press(field('h5-backend-deepseek-clear'));
  await page.locator('#h5-confirm').waitFor(SHORT);
  assert.equal(await page.locator('#h5-confirm-title').textContent(), 'Clear the DeepSeek key?');
  await press(page.locator('#h5-confirm-cancel'));
  await page.locator('#h5-confirm').waitFor({ state: 'detached', ...SHORT });
  assert.equal(server.puts.length, puts, `${size}: Cancel sends nothing`);
  await press(field('h5-backend-deepseek-clear'));
  await page.locator('#h5-confirm').waitFor(SHORT);
  await press(page.locator('#h5-confirm-accept'));
  await page.waitForFunction(() => document.getElementById('h5-backend-deepseek-key-line')?.dataset.source === 'translator', null, SHORT);
  assert.deepEqual(server.puts.at(-1), { backend: 'deepseek', clear: true }, `${size}: Clear key asks the server to remove the key`);
  assert.equal(await field('h5-backend-deepseek-clear').isDisabled(), true, `${size}: nothing more to clear`);
  await t.open('glm');
  await page.waitForFunction(() => !document.getElementById('h5-backend-glm-clear')?.disabled, null, SHORT);
  await press(field('h5-backend-glm-clear'));
  await page.locator('#h5-confirm').waitFor(SHORT);
  assert.equal(await page.locator('#h5-confirm-title').textContent(), 'Clear the GLM key?');
  await press(page.locator('#h5-confirm-accept'));
  await waitSource('glm', 'none');
  assert.equal((await page.locator('#h5-backend-glm-key-line').textContent()).trim(), 'No key yet. Sessions on GLM cannot start.');
  assert.deepEqual(server.puts.at(-1), { backend: 'glm', clear: true }, `${size}: GLM clear`);
  assert.equal(await page.locator('#h5-backend-glm-region button[value="intl"]').getAttribute('aria-pressed'), 'true', `${size}: the region survives clearing the key`);
  assert.deepEqual(t.pageErrors, [], `${size}: no browser runtime errors`);
  await t.context.close();

  // No DeepSeek key anywhere: the line says so.
  const bare = await openPage(browser, wide, { deepseek: 'none' });
  await bare.open('agent-backends');
  await bare.page.waitForFunction(() => document.getElementById('h5-backend-deepseek')?.dataset.source, null, SHORT);
  assert.equal(await bare.page.locator('#h5-backend-deepseek-key-line').getAttribute('data-source'), 'none', `${size}: no DeepSeek key`);
  assert.equal((await bare.page.locator('#h5-backend-deepseek-key-line').textContent()).trim(), 'No key yet. Save one here, or save one for the Chinese-to-English input.');
  assert.equal(await bare.page.locator('#h5-backend-deepseek-key').getAttribute('placeholder'), 'Paste a key to use another one');
  await bare.context.close();

  // An older server has no such route: the card says so and shows no form.
  const old = await openPage(browser, wide, { older: true });
  await old.open('agent-backends');
  await old.page.locator('#h5-backend-deepseek-older').waitFor(SHORT);
  assert.match(await old.page.locator('#h5-backend-deepseek-older').textContent(), /older version that cannot keep this setting/, `${size}: an older server is named`);
  await old.open('glm');
  await old.page.locator('#h5-backend-glm-older').waitFor(SHORT);
  assert.equal(await old.page.locator('#h5-backend-deepseek, #h5-backend-glm').count(), 0, `${size}: no block on an older server`);
  assert.deepEqual(old.pageErrors, [], `${size}: no browser runtime errors on an older server`);
  await old.context.close();
}

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch();
  try {
    for (const wide of [true, false]) await cardChecks(browser, wide);
    console.log('The DeepSeek and GLM settings passed: the two groups, the key lines, the save bodies, Clear key, no key left in the page and the older server note.');
  } finally {
    await browser.close();
    fs.rmSync(TEMP, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

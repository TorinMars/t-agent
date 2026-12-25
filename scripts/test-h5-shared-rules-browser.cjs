// Settings → Claude → "Shared rules" (scripts/h5-shell/SharedRules.jsx) in real Chromium at 390px (touch) and 1440px (mouse), against a mocked
// /api/shared-rules: the card before anything is shared and after, the old id `rule-sync` opening it, the editor (load, save with the base revision,
// Ctrl/Cmd+S, the 409 flow with Load the latest / Overwrite, errors, the unsaved-changes question), a write that failed on this device, an older
// engine without the route, and Chinese. H5_SHOT_DIR=<dir> saves screenshots at 390px there.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR;
const rev = n => String(n).padStart(64, '0');
const pageErrors = [];

const view = (fields = {}) => ({
  configured: true, content: '# Shared rules\n\nUse short sentences.\n', content_revision: rev(1), size: 38, max_bytes: 262144,
  path: '/Users/me/.config/t-agent/claude/shared/CLAUDE.shared.md', claude_md_path: '/Users/me/.config/t-agent/claude/CLAUDE.md',
  import_line: '@/Users/me/.config/t-agent/claude/shared/CLAUDE.shared.md', import_line_present: true, last: { at: '2026-12-05T10:00:00Z', action: 'unchanged' },
  ...fields,
});

async function openPage(browser, { wide = false, model, zh = false }) {
  const context = await browser.newContext({ viewport: wide ? { width: 1440, height: 900 } : { width: 390, height: 844 }, ...(wide ? {} : { isMobile: true, hasTouch: true }), ...(SHOTS ? { deviceScaleFactor: 3 } : {}) });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(lang => {
    window.WebSocket = class { constructor() { this.readyState = 0; } send() {} close() { this.readyState = 3; } };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
    if (lang) localStorage.setItem('ta-lang', lang);
  }, zh ? 'zh' : '');
  await page.route(`${ORIGIN}/**`, async route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const method = request.method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(pathname)) return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
    if (pathname === '/api/remote-servers') return json([]);
    if (pathname === '/api/service-links') return json({ links: [], supported: true });
    if (pathname === '/api/system/version') return json({ app_version: '2.211.0' });
    if (pathname === '/api/tasks') return json([{ id: 1, title: 'Alpha', status: 'doing' }]);
    if (pathname === '/api/task-groups') return json([{ key: 'doing', name: 'Doing', sort_order: 1 }]);
    if (pathname === '/api/tasks/terminal-activity' || pathname === '/api/tasks/terminal-subagents') return json({});
    if (/^\/api\/tasks\/\d+\/terminals$/.test(pathname)) return json([]);
    if (pathname === '/api/shared-rules') {
      const body = request.postData() ? JSON.parse(request.postData()) : undefined;
      model.calls.push({ method, body });
      if (model.missing) return json({ error: 'NOT_FOUND' }, 404);
      const failing = method === 'GET' ? model.getFail : model.putFail;
      if (failing && failing.length) { const answer = failing.shift(); return json(answer.body, answer.status); }
      if (method === 'GET') return json(model.view);
      if (model.conflict) {
        const current = model.conflict;
        model.conflict = null;
        model.view = { ...model.view, content: current.content, content_revision: current.content_revision };
        return json({ error: 'SHARED_RULES_CHANGED', current }, 409);
      }
      if (body.base_revision !== model.view.content_revision) return json({ error: 'SHARED_RULES_CHANGED', current: { content: model.view.content, content_revision: model.view.content_revision } }, 409);
      model.view = { ...model.view, configured: true, content: body.content, content_revision: rev(Number(model.view.content_revision.replace(/^0+/, '') || 0) + 1), last: { at: '2026-12-05T10:01:00Z', action: 'written' } };
      return json(model.view);
    }
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  await page.waitForFunction(() => window.H5UI && window.H5UI.get().sources.length > 0);
  return { context, page };
}

function helpers(page, wide) {
  const press = locator => (wide ? locator.click() : locator.tap());
  const settled = () => page.waitForFunction(() => !document.getAnimations().some(animation => animation.playState === 'running' && animation.effect.getComputedTiming().iterations !== Infinity));
  // `id`: the part to open; the old id of the removed rules and skills sync opens the same part.
  const open = async (id = 'shared-rules') => {
    await page.evaluate(target => window.H5UI.actions.openSettings(target), id);
    await page.locator('#h5-settings').waitFor({ state: 'visible' });
    await page.waitForFunction(() => { const group = document.getElementById('h5-set-new-sessions'); const pageNode = document.getElementById('h5-settings-page'); return group && !group.hidden && (!pageNode || !pageNode.contains(group) || pageNode.hasAttribute('data-open')); });
    await settled();
  };
  const tap = async selector => { const target = page.locator(selector); await target.scrollIntoViewIfNeeded(); await settled(); await press(target); };
  const shot = async (name, selector) => { if (SHOTS) { if (selector) await page.locator(selector).scrollIntoViewIfNeeded(); await settled(); await page.screenshot({ path: path.join(SHOTS, `shared-rules-${name}.png`), fullPage: false }); } };
  return { press, tap, settled, open, shot };
}

// The card: nothing wider than the screen; on a phone every button is at least 44px high.
async function assertFits(page, label, touch, selector = '#h5-sec-shared-rules') {
  const result = await page.evaluate(scopeSelector => {
    const scope = document.querySelector(scopeSelector);
    const inner = document.documentElement.clientWidth;
    const outside = [...scope.querySelectorAll('*')].filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > inner + 0.5 || r.left < -0.5); }).map(el => el.id || el.className || el.tagName);
    const small = [...scope.querySelectorAll('button')].filter(el => el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height < 44).map(el => el.id || el.textContent);
    return { outside, small };
  }, selector);
  assert.deepEqual(result.outside, [], `${label}: nothing is wider than the screen`);
  if (touch) assert.deepEqual(result.small, [], `${label}: every button is at least 44px high`);
}

// The editor: full screen on a phone, a large dialog on a wide screen, a monospace text.
async function assertEditorFits(page, label, wide) {
  await assertFits(page, label, !wide, '#h5-shared-rules-editor .MuiDialog-paper');
  const box = await page.evaluate(() => {
    const paper = document.querySelector('#h5-shared-rules-editor .MuiDialog-paper').getBoundingClientRect();
    return { width: paper.width, height: paper.height, inner: document.documentElement.clientWidth, innerHeight: window.innerHeight, font: getComputedStyle(document.querySelector('#h5-shared-rules-editor-text')).fontFamily };
  });
  assert.match(box.font, /monospace|Menlo|SFMono/, `${label}: the text is monospace`);
  if (wide) assert.ok(box.width > 800, `${label}: a large dialog on a wide screen (${box.width})`);
  else {
    assert.equal(Math.round(box.width), box.inner, `${label}: full screen on a phone`);
    assert.equal(Math.round(box.height), box.innerHeight);
  }
}

const puts = model => model.calls.filter(call => call.method === 'PUT');
const waitPut = async (page, model, count) => {
  const deadline = Date.now() + 5000;
  while (puts(model).length < count) { if (Date.now() > deadline) throw new Error(`PUT ${count} not seen`); await page.waitForTimeout(20); }
  return puts(model)[count - 1].body;
};
const feedbackMatches = (page, pattern) => page.waitForFunction(source => new RegExp(source).test(document.querySelector('#h5-shared-rules-editor-feedback').textContent), pattern.source);

async function testCardAndEditor(browser, { wide = false } = {}) {
  const model = { view: view({ configured: false, content: '# Mine\n', content_revision: rev(10), last: null }), calls: [] };
  const { context, page } = await openPage(browser, { wide, model });
  const { tap, open, shot, settled } = helpers(page, wide);
  // The old id of the removed rules and skills sync opens this card.
  await open('rule-sync');
  await page.locator('#h5-shared-rules-state').waitFor();
  assert.equal(await page.locator('#h5-sec-shared-rules-title').innerText(), 'Shared rules');
  assert.equal(await page.locator('#h5-shared-rules-state').innerText(), 'Not shared yet');
  assert.match(await page.locator('#h5-sec-shared-rules').innerText(), /Saving shares it with every linked device/);
  assert.equal(await page.locator('#h5-sec-rule-sync').count(), 0, 'the removed sync has no card');
  await assertFits(page, wide ? 'card wide' : 'card 390', !wide);
  await shot('card-unshared', '#h5-sec-shared-rules');

  await tap('#h5-shared-rules-edit');
  const text = page.locator('#h5-shared-rules-editor-text');
  await text.waitFor();
  await settled();
  assert.match(await page.locator('#h5-shared-rules-help').innerText(), /Claude rules for every linked device\./, 'the editor says how the rules reach CLAUDE.md');
  assert.match(await page.locator('#h5-shared-rules-editor-new').innerText(), /^Not shared yet\. The editor starts from this device's shared rules file/);
  assert.equal(await text.inputValue(), '# Mine\n', 'the editor starts from this device\'s file');
  assert.equal(await page.locator('#h5-shared-rules-editor-target').innerText(), 'Saved for every linked device');
  assert.equal(await page.locator('#h5-shared-rules-editor-save').isDisabled(), true, 'nothing to save yet');
  await assertEditorFits(page, wide ? 'editor wide' : 'editor 390', wide);
  await shot('editor');

  // Save sends the text with the revision it was read at; the card follows.
  await text.fill('# Shared\n\nOne.\nTwo.\n');
  await tap('#h5-shared-rules-editor-save');
  assert.deepEqual(await waitPut(page, model, 1), { content: '# Shared\n\nOne.\nTwo.\n', base_revision: rev(10) });
  await feedbackMatches(page, /^Saved\. Every linked device gets it within a few seconds\./);
  assert.equal(await page.locator('#h5-shared-rules-editor-save').isDisabled(), true);

  // Ctrl+S (Cmd+S on a Mac) saves with the new revision; nothing unsaved sends nothing.
  await text.fill('Third.\n');
  await text.press('ControlOrMeta+s');
  assert.deepEqual(await waitPut(page, model, 2), { content: 'Third.\n', base_revision: rev(11) });
  await feedbackMatches(page, /^Saved/);
  await text.press('ControlOrMeta+s');
  await page.waitForTimeout(150);
  assert.equal(puts(model).length, 2);

  // Changed meanwhile on another device: Load the latest, or Overwrite.
  model.conflict = { content: 'From K01.\n', content_revision: rev(30) };
  await text.fill('Mine again.\n');
  await tap('#h5-shared-rules-editor-save');
  await page.locator('#h5-shared-rules-conflict').waitFor();
  assert.match(await page.locator('#h5-shared-rules-conflict').innerText(), /changed on another device while you edited them/);
  assert.equal(await page.locator('#h5-shared-rules-editor-save').isDisabled(), true, 'Save waits for a choice');
  await assertEditorFits(page, wide ? 'conflict wide' : 'conflict 390', wide);
  await shot('conflict', '#h5-shared-rules-conflict');
  assert.ok((await page.locator('#h5-shared-rules-overwrite').getAttribute('class')).includes('MuiButton-colorError'), 'Overwrite in the error colour');
  await tap('#h5-shared-rules-overwrite');
  assert.deepEqual(await waitPut(page, model, 4), { content: 'Mine again.\n', base_revision: rev(30) });
  await page.locator('#h5-shared-rules-conflict').waitFor({ state: 'detached' });
  model.conflict = { content: 'Newest on K01.\n', content_revision: rev(40) };
  await text.fill('Mine once more.\n');
  await tap('#h5-shared-rules-editor-save');
  await page.locator('#h5-shared-rules-conflict').waitFor();
  await tap('#h5-shared-rules-load-latest');
  await page.waitForFunction(() => document.querySelector('#h5-shared-rules-editor-text').value === 'Newest on K01.\n');
  assert.equal(await page.locator('#h5-shared-rules-editor-save').isDisabled(), true, 'the latest text is not a change');

  // Errors use the line of the dialog; the text stays.
  model.putFail = [{ status: 413, body: { error: 'SHARED_RULES_TOO_LARGE', max_bytes: 262144 } }, { status: 500, body: { error: 'SHARED_RULES_FAILED' } }];
  await text.fill('Too long.\n');
  await tap('#h5-shared-rules-editor-save');
  await feedbackMatches(page, /^Not saved: The text is over 256 KiB$/);
  await tap('#h5-shared-rules-editor-save');
  await feedbackMatches(page, /^Not saved: The shared rules could not be saved\. Try again\.$/);
  assert.equal(await text.inputValue(), 'Too long.\n');

  // Unsaved changes: closing asks first (the one confirm dialog of the settings cards).
  await tap('#h5-shared-rules-editor-cancel');
  await page.locator('#h5-confirm').waitFor();
  assert.match(await page.locator('#h5-confirm').innerText(), /Discard changes\?/);
  assert.match(await page.locator('#h5-confirm').innerText(), /Shared rules has edits that are not saved\./);
  await tap('#h5-confirm-cancel');
  await page.locator('#h5-confirm').waitFor({ state: 'hidden' });
  assert.equal(await text.inputValue(), 'Too long.\n', 'still editing');
  await text.press('Escape');
  await page.locator('#h5-confirm').waitFor();
  await tap('#h5-confirm-accept');
  await page.locator('#h5-shared-rules-editor').waitFor({ state: 'hidden' });

  // The card says how long the shared text is now.
  await page.waitForFunction(() => document.querySelector('#h5-shared-rules-state').textContent === '1 line', null, { timeout: 5000 });
  await assertFits(page, wide ? 'card after wide' : 'card after 390', !wide);
  await shot('card', '#h5-sec-shared-rules');

  // Opened again: read again; closing without a change asks nothing.
  await tap('#h5-shared-rules-edit');
  await page.waitForFunction(() => document.querySelector('#h5-shared-rules-editor-text') && document.querySelector('#h5-shared-rules-editor-text').value === 'Newest on K01.\n');
  await tap('#h5-shared-rules-editor-cancel');
  await page.locator('#h5-shared-rules-editor').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#h5-confirm').isVisible(), false);
  await context.close();
}

async function testFailedAndMissing(browser, { wide = false } = {}) {
  // A write that failed on this device is said on the card.
  const model = { view: view({ last: { at: '2026-12-05T10:00:00Z', action: 'failed', code: 'SHARED_RULES_FILE_UNSAFE', message: 'SHARED_RULES_FILE_UNSAFE' } }), calls: [] };
  const { context, page } = await openPage(browser, { wide, model });
  const { open } = helpers(page, wide);
  await open();
  await page.locator('#h5-shared-rules-error').waitFor();
  assert.equal(await page.locator('#h5-shared-rules-error').innerText(), 'The shared rules could not be written on this device: A file is a link that points nowhere; fix it first');
  assert.equal(await page.locator('#h5-shared-rules-state').innerText(), '3 lines');
  await assertFits(page, wide ? 'failed wide' : 'failed 390', !wide);
  await context.close();

  // An older engine without the route: no card.
  const old = await openPage(browser, { wide, model: { view: view(), calls: [], missing: true } });
  await helpers(old.page, wide).open();
  await old.page.locator('#h5-shared-rules').waitFor({ state: 'attached' });
  assert.equal(await old.page.locator('#h5-sec-shared-rules').count(), 0);
  await old.context.close();
}

async function testChinese(browser) {
  const model = { view: view(), calls: [] };
  const { context, page } = await openPage(browser, { model, zh: true });
  const { open, tap } = helpers(page, false);
  assert.equal(await page.evaluate(() => I18n.get()), 'zh');
  await open();
  await page.locator('#h5-shared-rules-state').waitFor();
  const card = await page.locator('#h5-sec-shared-rules').innerText();
  assert.match(card, /\u5171\u4eab\u89c4\u5219/);
  assert.match(card, /\u7528\u4e8e\u6bcf\u53f0\u5173\u8054\u8bbe\u5907/);
  assert.match(card, /3 \u884c/);
  assert.doesNotMatch(card, /Claude rules for every|lines|Edit shared rules|Running Claude/, 'no English left');
  await assertFits(page, 'Chinese 390', true);
  await tap('#h5-shared-rules-edit');
  await page.locator('#h5-shared-rules-editor-text').waitFor();
  assert.match(await page.locator('#h5-shared-rules-help').innerText(), /\u6bcf\u53f0\u5173\u8054\u8bbe\u5907\u5171\u7528\u7684 Claude \u89c4\u5219/);
  assert.equal(await page.locator('#h5-shared-rules-editor-title').innerText(), '\u7f16\u8f91\u5171\u4eab\u89c4\u5219');
  assert.equal(await page.locator('#h5-shared-rules-editor-target').innerText(), '\u4fdd\u5b58\u540e\u7528\u4e8e\u6bcf\u53f0\u5173\u8054\u8bbe\u5907');
  await assertEditorFits(page, 'Chinese editor 390', false);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'shared-rules-editor-zh.png') });
  await context.close();
}

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    await testCardAndEditor(browser);
    await testCardAndEditor(browser, { wide: true });
    await testFailedAndMissing(browser);
    await testFailedAndMissing(browser, { wide: true });
    await testChinese(browser);
    assert.deepEqual(pageErrors, [], 'no page errors');
    console.log('h5 shared rules: ok');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });

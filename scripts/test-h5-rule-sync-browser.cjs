// Settings → Devices → "Rules and skills sync" (scripts/h5-shell/RuleSync.jsx) in real Chromium at 390px (touch) and 1440px (mouse), against a mocked /api/rule-sync:
// the role echo and change, the source part (shared file path, Create it, skill checkboxes, T-Agent's own skills listed apart and never chosen,
// receivers, Sync now, a cap error), the receiver part (the
// followed source, Reset, conflicts), the leftover import line when off, an error notice, the editor of the shared rules (load, save with the base
// revision, Ctrl/Cmd+S, the unsaved-changes question, the 409 flow with Load the latest / Overwrite, errors, no source), and the local changes a receiver
// replaced with Dismiss, and the shared Claude settings (the source's key checklist with its status line scripts, the receiver's "Keep this device's own
// value", an older receiver that gets rules and skills only, Chinese). H5_SHOT_DIR=<dir> saves screenshots at 390px there.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR;
const REV = 'a1b2c3d4e5f6'.padEnd(64, '0');
const rev = n => String(n).padStart(64, '0');
const pageErrors = [];

const base = (fields = {}) => ({
  role: 'off', codex: true, shared_rules_path: '/Users/me/.claude/shared/CLAUDE.shared.md', shared_rules_exists: true,
  import_line: '@~/.claude/shared/CLAUDE.shared.md', import_line_present: false, claude_md_path: '/Users/me/.claude/CLAUDE.md',
  codex_agents_path: '/Users/me/.codex/AGENTS.md', codex_block_present: false, skills: [], following: null,
  received: { revision: null, synced_at: null, conflicts: [] }, revision: null, bundle_error: null, warnings: [], local_error: null, last_change_at: null, targets: [],
  ...fields,
});
// The shared Claude settings part of the view (services/rule-sync.js claudeSettingsView).
const AVAILABLE = [
  { key: 'statusLine', preview: 'bash ~/.claude/statusline-command.sh --with-a-very-long-argument-list-that-must-wrap-on-a-phone-screen' },
  { key: 'model', preview: 'opus' },
  { key: 'permissions.defaultMode', preview: 'acceptEdits' },
  { key: 'spinnerTipsEnabled', preview: 'false' },
];
const claudeSource = (keys = ['statusLine', 'spinnerTipsEnabled']) => ({
  settings_path: '/Users/me/.claude/settings.json', settings_error: null, shared_keys: keys, defaults: false,
  available: AVAILABLE.map(item => ({ ...item, shared: keys.includes(item.key) })),
  files: keys.includes('statusLine') ? [{ name: 'statusline-command.sh', path: '/Users/me/.claude/statusline-command.sh', size: 812 }] : [],
  warnings: [{ path: '/Users/me/.claude/link.sh', warning: 'symlink' }],
});
const claudeReceiver = (keep = []) => ({
  file_path: '/Users/me/.claude/shared/claude-settings.json', file_error: null, statusline_dir: '/Users/me/.claude/shared/statusline', keep_local: keep,
  received: [{ key: 'statusLine', preview: 'bash ~/.claude/shared/statusline/statusline-command.sh' }, { key: 'model', preview: 'opus' }].map(item => ({ ...item, kept_local: keep.includes(item.key) })),
  files: [{ name: 'statusline-command.sh', path: '/Users/me/.claude/shared/statusline/statusline-command.sh' }],
});
const sourceView = (fields = {}) => base({
  claude_settings: claudeSource(),
  role: 'source', import_line_present: true, revision: REV, last_change_at: '2026-11-12T08:00:00Z',
  skills: [
    { name: 'browser', shared: false, synced: false, bundled: true }, { name: 'deploy', shared: true, synced: false }, { name: 'linked-skill', symlink: true, shared: false },
    { name: 'notes', shared: false, synced: false }, { name: 't-attention', shared: false, bundled: true, missing: true }, { name: 'tcli', shared: false, synced: false, bundled: true },
  ],
  targets: [
    { id: 'l1', name: 'Office computer with a very long name that must wrap or cut', online: true, status: 'up-to-date', role: 'receive', revision: REV, last_push_at: '2026-11-12T08:00:05Z', last_error: null, conflicts: [{ skill: 'company', reason: 'local' }] },
    { id: 'l2', name: 'Laptop', online: true, status: 'not-receiving', role: 'off', revision: null, last_push_at: null, last_error: null, conflicts: [] },
    { id: 'l3', name: 'Old box', online: false, status: 'offline', role: null, revision: null, last_push_at: null, last_error: 'REMOTE_TIMEOUT', conflicts: [], claude_settings_supported: false },
  ],
  ...fields,
});
const receiveView = (fields = {}) => base({
  claude_settings: claudeReceiver(),
  role: 'receive', import_line_present: true, following: { instance_id: '11111111-1111-4111-8111-111111111111', name: 'Home Mac', since: '2026-11-10T00:00:00Z' },
  received: { revision: REV, synced_at: '2026-11-12T08:00:05Z', conflicts: [{ skill: 'company', reason: 'local' }] },
  ...fields,
});

async function openPage(browser, { wide = false, model }) {
  const context = await browser.newContext({ viewport: wide ? { width: 1440, height: 900 } : { width: 390, height: 844 }, ...(wide ? {} : { isMobile: true, hasTouch: true }), ...(SHOTS ? { deviceScaleFactor: 3 } : {}) });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(() => {
    window.WebSocket = class { constructor() { this.readyState = 0; } send() {} close() { this.readyState = 3; } };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
  });
  await page.route(`${ORIGIN}/**`, async route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const method = request.method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(pathname)) return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
    if (pathname === '/api/remote-servers') return json([]);
    if (pathname === '/api/service-links') return json({ links: [], supported: true });
    if (pathname === '/api/system/version') return json({ app_version: '2.106.0' });
    if (pathname === '/api/tasks') return json([{ id: 1, title: 'Alpha', status: 'doing' }]);
    if (pathname === '/api/task-groups') return json([{ key: 'doing', name: 'Doing', sort_order: 1 }]);
    if (pathname === '/api/tasks/terminal-activity' || pathname === '/api/tasks/terminal-subagents') return json({});
    if (/^\/api\/tasks\/\d+\/terminals$/.test(pathname)) return json([]);
    if (pathname === '/api/agent-chat/summary') return json({ running: 0, queued: 0, submitted: 0 });
    if (pathname === '/api/rule-sync/shared') {
      // The editor's calls are kept apart, so the settings checks below still see their own last call.
      const body = request.postData() ? JSON.parse(request.postData()) : undefined;
      const shared = model.shared || (model.shared = { content: '# Shared rules\n\nUse short sentences.\n', content_revision: rev(1), source: { name: 'Home Mac', local: false, remote_server_id: 2 } });
      (model.sharedCalls || (model.sharedCalls = [])).push({ method, body });
      const failing = method === 'GET' ? model.getFail : model.putFail;
      if (failing) { const answer = failing.shift ? failing.shift() : failing; if (answer) return json(answer.body, answer.status); }
      if (method === 'GET') return json(shared);
      if (model.conflict) { const current = model.conflict; model.conflict = null; shared.content = current.content; shared.content_revision = current.content_revision; return json({ error: 'RULE_SYNC_SHARED_CHANGED', current, source: shared.source }, 409); }
      if (body.base_revision !== shared.content_revision) return json({ error: 'RULE_SYNC_SHARED_CHANGED', current: { content: shared.content, content_revision: shared.content_revision }, source: shared.source }, 409);
      shared.content = body.content;
      shared.content_revision = rev(Number(shared.content_revision.replace(/^0+/, '')) + 1);
      return json({ content_revision: shared.content_revision, updated_at: '2026-11-12T09:00:00Z', size: body.content.length, source: shared.source });
    }
    if (pathname.startsWith('/api/rule-sync')) {
      const body = request.postData() ? JSON.parse(request.postData()) : undefined;
      model.calls.push({ method, pathname, body });
      if (model.fail && model.fail[pathname]) return json({ error: model.fail[pathname] }, 403);
      if (pathname === '/api/rule-sync' && method === 'GET') return json(model.view);
      if (pathname === '/api/rule-sync' && method === 'PUT') {
        if (body.role) model.view = { source: sourceView, receive: receiveView, off: base }[body.role]({ import_line_present: model.view.import_line_present });
        if (body.skills) model.view = { ...model.view, skills: model.view.skills.map(skill => ({ ...skill, shared: body.skills.includes(skill.name) })) };
        if (body.codex !== undefined) model.view = { ...model.view, codex: body.codex };
        if (body.claude_settings_keys) model.view = { ...model.view, claude_settings: claudeSource(body.claude_settings_keys) };
        if (body.keep_local) model.view = { ...model.view, claude_settings: claudeReceiver(body.keep_local) };
        return json(model.view);
      }
      if (pathname === '/api/rule-sync/create-shared') { model.view = { ...model.view, shared_rules_exists: true }; return json(model.view); }
      if (pathname === '/api/rule-sync/push') return json(model.view);
      if (pathname === '/api/rule-sync/reset-source') { model.view = { ...model.view, following: null, received: { revision: null, synced_at: null, conflicts: [] } }; return json(model.view); }
      if (pathname === '/api/rule-sync/remove-import') { model.view = { ...model.view, import_line_present: false, codex_block_present: false }; return json(model.view); }
      if (pathname === '/api/rule-sync/dismiss-local-changes') { model.view = { ...model.view, local_changes: [] }; return json(model.view); }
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
  const open = async () => {
    // The old group id still opens its part, now in Settings → Devices (h5.js openSettings, settings-target.mjs).
    await page.evaluate(() => window.H5UI.actions.openSettings('rule-sync'));
    await page.locator('#h5-settings').waitFor({ state: 'visible' });
    await page.waitForFunction(() => { const group = document.getElementById('h5-set-devices'); const pageNode = document.getElementById('h5-settings-page'); return group && !group.hidden && (!pageNode || !pageNode.contains(group) || !pageNode.classList.contains('MuiModal-hidden')); });
    await page.locator('#h5-rule-sync-role').waitFor();
    await page.locator('#h5-sec-rule-sync').scrollIntoViewIfNeeded();
    await settled();
  };
  const tap = async selector => { const target = page.locator(selector); await target.scrollIntoViewIfNeeded(); await settled(); await press(target); };
  const shot = async (name, selector) => { if (SHOTS) { if (selector) await page.locator(selector).scrollIntoViewIfNeeded(); await settled(); await page.screenshot({ path: path.join(SHOTS, `rule-sync-${name}.png`), fullPage: false }); } };
  return { press, tap, settled, open, shot };
}

async function assertFits(page, label, touch) {
  const result = await page.evaluate(() => {
    const scope = document.querySelector('#h5-sec-rule-sync');
    const inner = document.documentElement.clientWidth;
    const outside = [...scope.querySelectorAll('*')].filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > inner + 0.5 || r.left < -0.5); }).map(el => el.id || el.className || el.tagName);
    const small = [...scope.querySelectorAll('button, label')].filter(el => el.getBoundingClientRect().width > 0).map(el => { const r = el.getBoundingClientRect(); return { id: el.id || el.className, height: r.height }; }).filter(item => item.height < 44);
    return { outside, small };
  });
  assert.deepEqual(result.outside, [], `${label}: nothing is wider than the screen`);
  if (touch) assert.deepEqual(result.small, [], `${label}: every button and choice is at least 44px high`);
}

const lastCall = model => model.calls.at(-1);
const waitCall = (page, model, predicate) => page.waitForFunction(() => true).then(async () => {
  const deadline = Date.now() + 5000;
  while (!model.calls.some(predicate)) { if (Date.now() > deadline) throw new Error('call not seen'); await page.waitForTimeout(20); }
});

async function testSource(browser, { wide = false } = {}) {
  const model = { view: sourceView(), calls: [] };
  const { context, page } = await openPage(browser, { wide, model });
  const { tap, open, shot } = helpers(page, wide);
  await open();
  assert.equal(await page.locator('#h5-rule-sync-role-source').isChecked(), true, 'the saved role is echoed');
  assert.equal(await page.locator('#h5-rule-sync-codex').isChecked(), true);
  assert.equal(await page.locator('#h5-rule-sync-path').innerText(), '/Users/me/.claude/shared/CLAUDE.shared.md');
  assert.equal(await page.locator('#h5-rule-sync-create').count(), 0, 'an existing file has no Create button');
  assert.equal(await page.locator('#h5-rule-sync-skill-deploy').isChecked(), true);
  assert.equal(await page.locator('#h5-rule-sync-skill-notes').isChecked(), false);
  assert.equal(await page.locator('#h5-rule-sync-skill-linked-skill').isDisabled(), true, 'a symlinked skill cannot be chosen');
  assert.match(await page.locator('.h5-rule-sync-skill[data-skill="linked-skill"]').innerText(), /a link, cannot be shared/);
  // T-Agent's own skills: under their own caption after the shareable ones, a disabled empty checkbox, and the line that says why.
  assert.deepEqual(await page.locator('#h5-rule-sync-skills .h5-rule-sync-skill').evaluateAll(rows => rows.map(row => row.dataset.skill)), ['deploy', 'linked-skill', 'notes']);
  assert.deepEqual(await page.locator('#h5-rule-sync-bundled .h5-rule-sync-skill').evaluateAll(rows => rows.map(row => row.dataset.skill)), ['browser', 't-attention', 'tcli']);
  assert.equal(await page.locator('#h5-rule-sync-bundled-caption').innerText(), 'Installed on every machine by T-Agent');
  assert.equal(await page.evaluate(() => Boolean(document.querySelector('#h5-rule-sync-skills').compareDocumentPosition(document.querySelector('#h5-rule-sync-bundled')) & Node.DOCUMENT_POSITION_FOLLOWING)), true);
  for (const name of ['browser', 't-attention', 'tcli']) {
    assert.equal(await page.locator(`#h5-rule-sync-skill-${name}`).isDisabled(), true, `${name} cannot be chosen`);
    assert.equal(await page.locator(`#h5-rule-sync-skill-${name}`).isChecked(), false, `${name} is never shared`);
    assert.equal(await page.locator(`.h5-rule-sync-skill[data-skill="${name}"]`).innerText(), name, `${name} has no note`);
  }
  assert.equal(await page.locator('#h5-rule-sync-bundled-note').innerText(), 'Each T-Agent installs and updates these itself (Settings → Tasks and files → Agent skills), with the paths of that machine, so they are not shared.');
  assert.equal(await page.locator('.h5-rule-sync-target').count(), 3);
  assert.equal(await page.locator('.h5-rule-sync-target[data-target="l1"] .h5-rule-sync-status').innerText(), 'Up to date');
  assert.match(await page.locator('.h5-rule-sync-target[data-target="l1"]').innerText(), /Revision a1b2c3d4/);
  assert.match(await page.locator('.h5-rule-sync-target[data-target="l1"] .h5-rule-sync-conflicts').innerText(), /company: a local skill has this name/);
  assert.equal(await page.locator('.h5-rule-sync-target[data-target="l2"] .h5-rule-sync-status').innerText(), 'Not receiving');
  assert.equal(await page.locator('.h5-rule-sync-target[data-target="l3"] .h5-rule-sync-error').innerText(), 'Timed out');
  assert.match(await page.locator('#h5-rule-sync-import').innerText(), /@~\/\.claude\/shared\/CLAUDE\.shared\.md/);
  await assertFits(page, wide ? 'source wide' : 'source 390', !wide);
  if (!wide) { await shot('source'); await shot('source-skills', '#h5-rule-sync-bundled-note'); await shot('source-targets', '#h5-rule-sync-push'); }

  await tap('#h5-rule-sync-skill-notes');
  await waitCall(page, model, call => call.method === 'PUT' && call.body.skills);
  assert.deepEqual(lastCall(model).body, { skills: ['deploy', 'notes'] });
  await page.waitForFunction(() => document.querySelector('#h5-rule-sync-skill-notes').checked);
  await tap('#h5-rule-sync-codex');
  await waitCall(page, model, call => call.method === 'PUT' && call.body.codex === false);
  await page.waitForFunction(() => !document.querySelector('#h5-rule-sync-codex').checked);

  await tap('#h5-rule-sync-push');
  await waitCall(page, model, call => call.pathname === '/api/rule-sync/push');
  await page.waitForFunction(() => /Sync finished/.test(document.querySelector('#h5-rule-sync-feedback').textContent));

  // A cap on the source, and a missing shared file.
  model.view = sourceView({ shared_rules_exists: false, bundle_error: { code: 'RULE_SYNC_TOO_LARGE', limit: 'file', item: 'deploy/big.bin' }, warnings: [{ skill: 'deploy', path: 'leak.txt', warning: 'symlink' }] });
  model.fail = { '/api/rule-sync/push': 'RULE_SYNC_NOT_SOURCE' };
  await tap('#h5-rule-sync-push');
  await page.waitForFunction(() => /Only a source can sync/.test(document.querySelector('#h5-rule-sync-feedback').textContent));
  model.fail = null;
  await tap('#h5-rule-sync-skill-notes'); // any save reads the view again
  await page.locator('#h5-rule-sync-bundle-error').waitFor();
  assert.equal(await page.locator('#h5-rule-sync-bundle-error').innerText(), 'A file is over 1 MiB: deploy/big.bin. Nothing is sent until it is fixed.');
  assert.match(await page.locator('#h5-rule-sync-warnings').innerText(), /deploy\/leak\.txt \(a link, not sent\)/);
  await tap('#h5-rule-sync-create');
  await waitCall(page, model, call => call.pathname === '/api/rule-sync/create-shared');
  await page.locator('#h5-rule-sync-create').waitFor({ state: 'detached' });
  await assertFits(page, wide ? 'source errors wide' : 'source errors 390', !wide);
  await context.close();
}

async function testReceiveAndOff(browser, { wide = false } = {}) {
  const model = { view: receiveView(), calls: [] };
  const { context, page } = await openPage(browser, { wide, model });
  const { tap, open, shot } = helpers(page, wide);
  await open();
  assert.equal(await page.locator('#h5-rule-sync-role-receive').isChecked(), true);
  assert.equal(await page.locator('#h5-rule-sync-following').innerText(), 'Follows Home Mac');
  assert.match(await page.locator('#h5-rule-sync-conflicts').innerText(), /company: a local skill has this name/);
  assert.equal(await page.locator('#h5-rule-sync-push').count(), 0, 'a receiver has no Sync now');
  assert.equal(await page.locator('.h5-rule-sync-target').count(), 0);
  await assertFits(page, wide ? 'receive wide' : 'receive 390', !wide);
  if (!wide) await shot('receive', '#h5-rule-sync-conflicts');
  await tap('#h5-rule-sync-reset');
  await waitCall(page, model, call => call.pathname === '/api/rule-sync/reset-source');
  await page.waitForFunction(() => /No source yet/.test(document.querySelector('#h5-rule-sync-following').textContent));

  // Off: the leftover import line can be removed.
  await tap('#h5-rule-sync-role-off');
  await waitCall(page, model, call => call.method === 'PUT' && call.body.role === 'off');
  await page.locator('#h5-rule-sync-remove-import').waitFor();
  assert.equal(await page.locator('#h5-rule-sync-role-off').isChecked(), true);
  assert.equal(await page.locator('#h5-rule-sync-following').count(), 0);
  if (!wide) await shot('off', '#h5-rule-sync-remove-import');
  await tap('#h5-rule-sync-remove-import');
  await waitCall(page, model, call => call.pathname === '/api/rule-sync/remove-import');
  await page.locator('#h5-rule-sync-remove-import').waitFor({ state: 'detached' });
  await tap('#h5-rule-sync-role-source');
  await waitCall(page, model, call => call.method === 'PUT' && call.body.role === 'source');
  await page.locator('#h5-rule-sync-push').waitFor();
  await context.close();
}

// The editor dialog: nothing wider than the screen; on a phone it fills the screen and every button is at least 44px high.
async function assertEditorFits(page, label, wide) {
  const result = await page.evaluate(() => {
    const paper = document.querySelector('#h5-rule-sync-editor .MuiDialog-paper');
    const inner = document.documentElement.clientWidth;
    const outside = [...paper.querySelectorAll('*')].filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > inner + 0.5 || r.left < -0.5); }).map(el => el.id || el.className || el.tagName);
    const small = [...paper.querySelectorAll('button')].filter(el => el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height < 44).map(el => el.id || el.textContent);
    const box = paper.getBoundingClientRect();
    const text = document.querySelector('#h5-rule-sync-editor-text');
    return { outside, small, width: box.width, height: box.height, inner, innerHeight: window.innerHeight, font: getComputedStyle(text).fontFamily };
  });
  assert.deepEqual(result.outside, [], `${label}: nothing is wider than the screen`);
  assert.match(result.font, /monospace|Menlo|SFMono/, `${label}: the text is monospace`);
  if (wide) assert.ok(result.width > 800, `${label}: a large dialog on a wide screen (${result.width})`);
  else {
    assert.deepEqual(result.small, [], `${label}: every button is at least 44px high`);
    assert.equal(Math.round(result.width), result.inner, `${label}: full screen on a phone`);
    assert.equal(Math.round(result.height), result.innerHeight);
  }
}

const sharedPuts = model => (model.sharedCalls || []).filter(call => call.method === 'PUT');
const waitPut = async (page, model, count) => {
  const deadline = Date.now() + 5000;
  while (sharedPuts(model).length < count) { if (Date.now() > deadline) throw new Error(`PUT ${count} not seen`); await page.waitForTimeout(20); }
  return sharedPuts(model)[count - 1].body;
};
const feedbackMatches = (page, pattern) => page.waitForFunction(source => new RegExp(source).test(document.querySelector('#h5-rule-sync-editor-feedback').textContent), pattern.source);

async function testEditor(browser, { wide = false } = {}) {
  const model = { view: receiveView(), calls: [] };
  const { context, page } = await openPage(browser, { wide, model });
  const { tap, open, shot, settled } = helpers(page, wide);
  await open();
  await page.locator('#h5-rule-sync-edit').waitFor();
  assert.equal(await page.locator('#h5-rule-sync-shared-state').innerText(), 'The text is saved on Home Mac, the source.');
  await assertFits(page, wide ? 'shared wide' : 'shared 390', !wide);
  await tap('#h5-rule-sync-edit');
  const text = page.locator('#h5-rule-sync-editor-text');
  await text.waitFor();
  await settled();
  assert.equal(await text.inputValue(), '# Shared rules\n\nUse short sentences.\n', 'the current text is loaded');
  assert.equal(await page.locator('#h5-rule-sync-editor-target').innerText(), 'Saved on Home Mac');
  assert.equal(await page.locator('#h5-rule-sync-editor-save').isDisabled(), true, 'nothing to save yet');
  await assertEditorFits(page, wide ? 'editor wide' : 'editor 390', wide);
  if (!wide) await shot('editor');

  // Save: the PUT carries the text and the revision it was loaded at.
  await text.fill('# Shared rules\n\nUse short sentences.\nOne more rule.\n');
  await tap('#h5-rule-sync-editor-save');
  assert.deepEqual(await waitPut(page, model, 1), { content: '# Shared rules\n\nUse short sentences.\nOne more rule.\n', base_revision: rev(1) });
  await feedbackMatches(page, /Saved\. The receivers get it automatically within a few seconds\. Running Claude and Codex sessions read it after a restart\./);
  assert.equal(await page.locator('#h5-rule-sync-editor-save').isDisabled(), true);

  // Ctrl+S (Cmd+S on a Mac) saves with the new revision.
  await text.fill('Second edit.\n');
  await text.press('ControlOrMeta+s');
  assert.deepEqual(await waitPut(page, model, 2), { content: 'Second edit.\n', base_revision: rev(2) });
  await text.press('ControlOrMeta+s');
  await page.waitForTimeout(150);
  assert.equal(sharedPuts(model).length, 2, 'nothing unsaved: Ctrl+S sends nothing');

  // Changed meanwhile: 409, then Overwrite sends the text with the revision of the other change.
  model.conflict = { content: 'Changed on Home Mac.\n', content_revision: rev(9) };
  await text.fill('Third edit.\n');
  await tap('#h5-rule-sync-editor-save');
  await page.locator('#h5-rule-sync-conflict').waitFor();
  assert.match(await page.locator('#h5-rule-sync-conflict').innerText(), /The shared rules were changed on Home Mac while you edited them\./);
  assert.equal(await page.locator('#h5-rule-sync-editor-save').isDisabled(), true, 'Save waits for a choice');
  assert.equal(await text.inputValue(), 'Third edit.\n', 'the text is kept');
  if (!wide) await shot('editor-conflict', '#h5-rule-sync-conflict');
  await assertEditorFits(page, wide ? 'conflict wide' : 'conflict 390', wide);
  await tap('#h5-rule-sync-overwrite');
  assert.deepEqual(await waitPut(page, model, 4), { content: 'Third edit.\n', base_revision: rev(9) });
  await page.locator('#h5-rule-sync-conflict').waitFor({ state: 'detached' });
  await feedbackMatches(page, /^Saved\./);

  // Changed meanwhile again: Load the latest replaces the text.
  model.conflict = { content: 'Newest on Home Mac.\n', content_revision: rev(20) };
  await text.fill('Fourth edit.\n');
  await tap('#h5-rule-sync-editor-save');
  await page.locator('#h5-rule-sync-load-latest').waitFor();
  await tap('#h5-rule-sync-load-latest');
  await page.waitForFunction(() => document.querySelector('#h5-rule-sync-editor-text').value === 'Newest on Home Mac.\n');
  assert.equal(await page.locator('#h5-rule-sync-conflict').count(), 0);
  assert.equal(await page.locator('#h5-rule-sync-editor-save').isDisabled(), true, 'the latest text is not a change');
  await text.fill('Fifth edit.\n');
  await tap('#h5-rule-sync-editor-save');
  assert.deepEqual(await waitPut(page, model, 6), { content: 'Fifth edit.\n', base_revision: rev(20) });

  // Errors use the notice line of the dialog; the text stays.
  model.putFail = [{ status: 502, body: { error: 'ENGINE_OFFLINE', source: { name: 'Home Mac', local: false } } }, { status: 413, body: { error: 'RULE_SYNC_TOO_LARGE', limit: 'file' } }];
  await text.fill('Sixth edit.\n');
  await tap('#h5-rule-sync-editor-save');
  await feedbackMatches(page, /Not saved: The source cannot be reached: Home Mac/);
  await tap('#h5-rule-sync-editor-save');
  await feedbackMatches(page, /Not saved: The text is over 1 MiB/);
  assert.equal(await text.inputValue(), 'Sixth edit.\n');
  model.putFail = null;

  // Unsaved changes: closing asks first (Escape in the text, and Cancel).
  await text.press('Escape');
  // The question is the one of the settings cards (unsaved-cards.mjs): the one confirm dialog.
  await page.locator('#h5-confirm').waitFor();
  assert.match(await page.locator('#h5-confirm').innerText(), /Discard changes\?/);
  assert.match(await page.locator('#h5-confirm').innerText(), /Shared rules has edits that are not saved\./);
  await tap('#h5-confirm-cancel');
  await page.locator('#h5-confirm').waitFor({ state: 'hidden' });
  assert.equal(await text.inputValue(), 'Sixth edit.\n', 'still editing');
  await tap('#h5-rule-sync-editor-cancel');
  await page.locator('#h5-confirm').waitFor();
  await tap('#h5-confirm-accept');
  await page.locator('#h5-rule-sync-editor').waitFor({ state: 'hidden' });
  assert.equal(sharedPuts(model).length, 8, 'discarding sends nothing');

  // Opened again: the text is read again, without the discarded edit; closing without a change asks nothing.
  await tap('#h5-rule-sync-edit');
  await page.waitForFunction(() => document.querySelector('#h5-rule-sync-editor-text') && document.querySelector('#h5-rule-sync-editor-text').value === 'Fifth edit.\n');
  await tap('#h5-rule-sync-editor-cancel');
  await page.locator('#h5-rule-sync-editor').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#h5-confirm').isVisible(), false);
  await context.close();
}

async function testNoSourceAndLocalChanges(browser, { wide = false } = {}) {
  const changes = [
    { at: '2026-11-12T09:10:00Z', paths: ['/Users/me/.claude/shared/CLAUDE.shared.md', '/Users/me/.claude/skills/deploy/SKILL.md'], backup_dir: '/Users/me/.tagent/rule-sync/overwritten/2026-11-12T09-10-00.000Z', source: 'Home Mac', restored: true },
    { at: '2026-11-12T09:00:00Z', paths: ['/Users/me/.claude/skills/deploy/extra.md'], backup_dir: null, source: 'Home Mac', restored: true },
  ];
  const model = { view: receiveView({ local_changes: changes }), calls: [], getFail: { status: 404, body: { error: 'RULE_SYNC_NO_SOURCE', unreachable: [] } } };
  const { context, page } = await openPage(browser, { wide, model });
  const { tap, open, shot } = helpers(page, wide);
  await open();
  await page.waitForFunction(() => /No linked service is the source yet/.test(document.querySelector('#h5-rule-sync-shared-state').textContent));
  assert.equal(await page.locator('#h5-rule-sync-edit').count(), 0, 'no source: no editor');
  const notice = page.locator('#h5-rule-sync-local-changes');
  assert.equal(await page.locator('.h5-rule-sync-local-change').count(), 2);
  assert.match(await notice.innerText(), /Local changes in \/Users\/me\/\.claude\/shared\/CLAUDE\.shared\.md, \/Users\/me\/\.claude\/skills\/deploy\/SKILL\.md were replaced with the version from Home Mac\./);
  assert.match(await notice.innerText(), /Your edited copy was saved to \/Users\/me\/\.tagent\/rule-sync\/overwritten\/2026-11-12T09-10-00\.000Z\./);
  assert.equal((await page.locator('.h5-rule-sync-local-change').nth(1).innerText()).includes('saved to'), false, 'nothing saved: no backup line');
  await assertFits(page, wide ? 'local changes wide' : 'local changes 390', !wide);
  if (!wide) await shot('local-changes', '#h5-rule-sync-local-changes');
  await tap('#h5-rule-sync-dismiss');
  await waitCall(page, model, call => call.pathname === '/api/rule-sync/dismiss-local-changes');
  await notice.waitFor({ state: 'detached' });

  // Several sources and a source too old: the reason, no button.
  model.getFail = { status: 409, body: { error: 'RULE_SYNC_SEVERAL_SOURCES', sources: ['Home Mac', 'Work Mac'] } };
  await tap('#h5-rule-sync-role-off');
  await page.waitForFunction(() => /Several linked services are set as the source: Home Mac, Work Mac/.test(document.querySelector('#h5-rule-sync-shared-state').textContent));
  model.getFail = { status: 501, body: { error: 'RULE_SYNC_EDIT_UNSUPPORTED', source: { name: 'Home Mac', local: false } } };
  await tap('#h5-rule-sync-role-receive');
  await page.waitForFunction(() => /The source is too old to edit from here; update it first: Home Mac/.test(document.querySelector('#h5-rule-sync-shared-state').textContent));
  assert.equal(await page.locator('#h5-rule-sync-edit').count(), 0);
  // The source itself.
  model.getFail = null;
  model.shared = { content: 'Mine.\n', content_revision: rev(1), source: { name: 'Home Mac', local: true } };
  await tap('#h5-rule-sync-role-source');
  await page.waitForFunction(() => /This service is the source\. The text is saved here\./.test(document.querySelector('#h5-rule-sync-shared-state').textContent));
  await tap('#h5-rule-sync-edit');
  await page.locator('#h5-rule-sync-editor-text').waitFor();
  assert.equal(await page.locator('#h5-rule-sync-editor-target').innerText(), 'Saved on Home Mac (this service)');
  await context.close();
}

async function testClaudeSettings(browser, { wide = false } = {}) {
  const model = { view: sourceView(), calls: [] };
  const { context, page } = await openPage(browser, { wide, model });
  const { tap, open, shot } = helpers(page, wide);
  await open();
  // The source: a checkbox per allowlisted key with its value in short, the scripts sent with the status line, what was skipped.
  await page.locator('#h5-claude-settings').waitFor();
  assert.match(await page.locator('#h5-claude-settings').innerText(), /Applied to Claude sessions started by T-Agent on receiving devices; their own settings\.json is not changed\./);
  assert.deepEqual(await page.locator('.h5-claude-settings-key').evaluateAll(rows => rows.map(row => row.dataset.key)), ['statusLine', 'model', 'permissions.defaultMode', 'spinnerTipsEnabled']);
  assert.equal(await page.locator('#h5-claude-settings-key-statusLine').isChecked(), true);
  assert.equal(await page.locator('#h5-claude-settings-key-model').isChecked(), false);
  assert.equal(await page.locator('#h5-claude-settings-key-permissions-defaultMode').isChecked(), false);
  assert.match(await page.locator('.h5-claude-settings-key[data-key="model"]').innerText(), /model\s+opus/);
  assert.equal(await page.locator('.h5-claude-settings-file').innerText(), '/Users/me/.claude/statusline-command.sh');
  assert.match(await page.locator('#h5-claude-settings-warnings').innerText(), /\/Users\/me\/\.claude\/link\.sh \(a link, not sent\)/);
  assert.match(await page.locator('.h5-rule-sync-target[data-target="l3"] .h5-rule-sync-no-settings').innerText(), /update T-Agent there to share Claude settings/);
  await assertFits(page, wide ? 'claude settings source wide' : 'claude settings source 390', !wide);
  if (!wide) await shot('claude-settings-source', '#h5-claude-settings');
  await tap('#h5-claude-settings-key-model');
  await waitCall(page, model, call => call.method === 'PUT' && call.body.claude_settings_keys);
  assert.deepEqual(lastCall(model).body, { claude_settings_keys: ['statusLine', 'spinnerTipsEnabled', 'model'] });
  await page.waitForFunction(() => document.querySelector('#h5-claude-settings-key-model').checked);
  await tap('#h5-claude-settings-key-statusLine');
  await waitCall(page, model, call => call.method === 'PUT' && call.body.claude_settings_keys && !call.body.claude_settings_keys.includes('statusLine'));
  await page.locator('#h5-claude-settings-files').waitFor({ state: 'detached' });

  // A receiver: the received keys, each with "Keep this device's own value".
  await tap('#h5-rule-sync-role-receive');
  await waitCall(page, model, call => call.method === 'PUT' && call.body.role === 'receive');
  await page.locator('#h5-claude-settings-received').waitFor();
  assert.deepEqual(await page.locator('.h5-claude-settings-received').evaluateAll(rows => rows.map(row => row.dataset.key)), ['statusLine', 'model']);
  assert.equal(await page.locator('#h5-claude-settings-keep-model').isChecked(), false);
  assert.match(await page.locator('#h5-claude-settings-statusline').innerText(), /\/Users\/me\/\.claude\/shared\/statusline/);
  await assertFits(page, wide ? 'claude settings receive wide' : 'claude settings receive 390', !wide);
  if (!wide) await shot('claude-settings-receive', '#h5-claude-settings');
  await tap('#h5-claude-settings-keep-model');
  await waitCall(page, model, call => call.method === 'PUT' && call.body.keep_local);
  assert.deepEqual(lastCall(model).body, { keep_local: ['model'] });
  await page.waitForFunction(() => document.querySelector('#h5-claude-settings-keep-model').checked);
  await tap('#h5-claude-settings-keep-model');
  await waitCall(page, model, call => call.method === 'PUT' && call.body.keep_local && call.body.keep_local.length === 0);
  await page.waitForFunction(() => !document.querySelector('#h5-claude-settings-keep-model').checked);
  // Nothing received yet.
  model.view = receiveView({ claude_settings: { ...claudeReceiver(), received: [], files: [] } });
  await tap('#h5-rule-sync-codex'); // any save reads the view again
  await page.locator('#h5-claude-settings-none').waitFor();
  assert.equal(await page.locator('#h5-claude-settings-none').innerText(), 'No Claude settings received yet.');
  await context.close();
}

async function testChinese(browser) {
  const model = { view: sourceView(), calls: [] };
  const { context, page } = await openPage(browser, { model });
  await page.evaluate(() => { localStorage.setItem('ta-lang', 'zh'); });
  await page.reload();
  await page.waitForFunction(() => window.H5UI && window.H5UI.get().sources.length > 0);
  const { open } = helpers(page, false);
  assert.equal(await page.evaluate(() => I18n.get()), 'zh');
  await open();
  assert.match(await page.locator('#h5-sec-rule-sync').innerText(), /\u89c4\u5219\u548c\u6280\u80fd\u540c\u6b65/);
  assert.match(await page.locator('#h5-rule-sync-bundled-caption').innerText(), /T-Agent \u5b89\u88c5\u5728\u6bcf\u53f0\u673a\u5668\u4e0a/);
  assert.match(await page.locator('#h5-rule-sync-bundled-note').innerText(), /\u6240\u4ee5\u4e0d\u5171\u4eab/);
  await assertFits(page, 'Chinese 390', true);
  // The editor in Chinese: "Edit shared rules" and "Saved on Home Mac".
  await page.locator('#h5-rule-sync-edit').waitFor();
  assert.equal(await page.locator('#h5-rule-sync-edit').innerText(), '\u7f16\u8f91\u5171\u4eab\u89c4\u5219');
  await page.locator('#h5-rule-sync-edit').tap();
  await page.locator('#h5-rule-sync-editor-text').waitFor();
  await page.waitForFunction(() => document.querySelector('#h5-rule-sync-editor-target').textContent === '\u4fdd\u5b58\u5728 Home Mac');
  assert.equal(await page.locator('#h5-rule-sync-editor-title').innerText(), '\u7f16\u8f91\u5171\u4eab\u89c4\u5219');
  await assertEditorFits(page, 'Chinese editor 390', false);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'rule-sync-editor-zh.png') });
  await context.close();

  // The shared Claude settings in Chinese, source and receiver, at 390px.
  for (const view of [sourceView(), receiveView()]) {
    const other = await openPage(browser, { model: { view, calls: [] } });
    await other.page.evaluate(() => { localStorage.setItem('ta-lang', 'zh'); });
    await other.page.reload();
    await other.page.waitForFunction(() => window.H5UI && window.H5UI.get().sources.length > 0);
    await helpers(other.page, false).open();
    await other.page.locator('#h5-claude-settings').waitFor();
    const text = await other.page.locator('#h5-claude-settings').textContent(); // the small heading is an overline (upper case on screen)
    assert.match(text, /Claude \u8bbe\u7f6e/, 'the heading is translated');
    if (view.role === 'source') assert.match(text, /\u4e0d\u4f1a\u4fee\u6539\u90a3\u4e9b\u8bbe\u5907\u81ea\u5df1\u7684 settings\.json/);
    else assert.match(text, /\u4fdd\u7559\u8fd9\u53f0\u8bbe\u5907\u81ea\u5df1\u7684\u503c/);
    assert.doesNotMatch(text, /Keep this device|Applied to Claude sessions|Claude settings/, 'no English left');
    await assertFits(other.page, `Chinese claude settings ${view.role} 390`, true);
    if (SHOTS) { await other.page.locator('#h5-claude-settings').scrollIntoViewIfNeeded(); await other.page.screenshot({ path: path.join(SHOTS, `rule-sync-claude-settings-${view.role}-zh.png`) }); }
    await other.context.close();
  }
}

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    await testSource(browser);
    await testSource(browser, { wide: true });
    await testReceiveAndOff(browser);
    await testReceiveAndOff(browser, { wide: true });
    await testEditor(browser);
    await testEditor(browser, { wide: true });
    await testNoSourceAndLocalChanges(browser);
    await testNoSourceAndLocalChanges(browser, { wide: true });
    await testClaudeSettings(browser);
    await testClaudeSettings(browser, { wide: true });
    await testChinese(browser);
    assert.deepEqual(pageErrors, [], 'no page errors');
    console.log('h5 rule sync: ok');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });

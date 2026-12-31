// Settings -> Claude -> "Agent skills" (scripts/h5-shell/AgentSkillsSettings.jsx), `openSettings('agent-skills')` opening it
// and the tcli switch of Alibaba Cloud OSS (StorageSettings.jsx OssAgentAccess) in real Chromium, against a mocked /api/agent-skills and /api/oss/agent-access:
// - phone 390x844 (touch): both skills listed in order, nothing installed: chips, paths; Install of t-attention installs only t-attention and Install of
//   tcli only tcli; the OSS switch is on, turning it off
//   sends PUT { enabled: false }, a failed PUT shows the error and what is really in effect. Everything fits, the buttons are 44px high.
// - phone 320x700: everything still fits.
// - computer 1440x900 (mouse): tcli is out of date for Claude and Update is refused because the rules and skills sync manages the folder: the refusal is reported; an older
//   server without /api/oss/agent-access (404): no switch; `openSettings('agent-skills')` opens the Claude group at "Agent skills".
// - phone 390x844 in Chinese: the texts of the part, the descriptions and the switch are translated.
// H5_SHOT_DIR=<dir> saves screenshots (phones at 3x).
const { chromium } = require('playwright');
const { held } = require('./h5-press-helper.cjs');
const { openGroup: openSettingsGroup } = require('./settings-test-helper.cjs');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const DESCRIPTIONS = {
  't-attention': 'Teaches Claude Code to register its work and its sub-agents in T-Attention, to ask you when it needs you, and to wait for your confirmation of finished work.',
  tcli: 'Teaches Claude Code to list, upload, download, copy, move and delete files in the bucket of "Image and file upload" with the tcli command.',
};
const where = (agent, name) => `/Users/me/.${agent}/skills/${name}/SKILL.md`;

const state = (agent, name, fields = {}) => ({ installed: false, path: where(agent, name), current: false, conflict: null, ...fields });
const skill = (name, claude = {}, extra = {}) => ({ name, description: DESCRIPTIONS[name], claude: state('claude', name, claude), cli: { path: `/opt/t-agent/scripts/${name}.js`, found: true }, ...extra });
// The shared choice of "Skills on every device" as GET /api/agent-skills/wanted answers it.
const wanted = (skills, configured = true) => ({ configured, skills, last: {}, applied_at: null });
const view = skills => ({ skills, user: null });
const done = { installed: true, current: true };
const AUTO_AT = '2026-12-02T01:02:03.456Z';
const auto = { installed: true, current: true, modified: false, auto_updated_at: AUTO_AT, version: '2.207.1' };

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
    if (pathname === '/api/oss/config') return json({ enabled: true, region: 'oss-cn-hangzhou', bucket: 'my-bucket', accessKeyId: 'AK', hasAccessKeySecret: true, prefix: 'terminal-images/', publicBaseUrl: '' });
    if (pathname === '/api/oss/agent-access') {
      model.calls.push(`${method} ${pathname}${method === 'PUT' ? ` ${request.postData()}` : ''}`);
      if (!model.access) return json({ error: 'NOT_FOUND' }, 404);
      if (method === 'GET') return json({ enabled: model.access.enabled });
      if (method === 'PUT') {
        if (model.access.failPut) return json({ error: 'SAVE_FAILED', message: 'Could not save' }, 500);
        model.access.enabled = JSON.parse(request.postData()).enabled;
        return json({ enabled: model.access.enabled });
      }
    }
    if (pathname === '/api/agent-skills/wanted') {
      model.wantedCalls = model.wantedCalls || [];
      model.wantedCalls.push(`${method}${method === 'PUT' ? ` ${request.postData()}` : ''}`);
      if (!model.wanted) return json({ error: 'NOT_FOUND' }, 404);
      if (method === 'GET') return json(model.wanted);
      if (method === 'PUT') {
        if (model.wanted.failPut) return json({ error: 'AGENT_SKILLS_WANTED_INVALID', message: 'Choose at least one skill.' }, 400);
        Object.assign(model.wanted.skills, JSON.parse(request.postData()).skills);
        model.wanted.configured = true;
        return json(model.wanted);
      }
    }
    if (pathname.startsWith('/api/agent-skills')) {
      model.calls.push(`${method} ${pathname}`);
      if (pathname === '/api/agent-skills' && method === 'GET') return json(model.view);
      const install = /^\/api\/agent-skills\/([^/]+)\/install$/.exec(pathname);
      if (install && method === 'POST') { const answer = model.install(install[1]); model.view = answer.status; return json(answer); }
    }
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
  const shot = async (name, selector = '#h5-sec-agent-skills') => { if (SHOTS) { await page.locator(selector).scrollIntoViewIfNeeded(); await settled(); await page.screenshot({ path: path.join(SHOTS, `agent-skills-${name}.png`) }); } };
  return { context, page, errors, tap, shot, openGroup, settled };
}

const chip = (page, name, agent) => page.locator(`.h5-agent-skill[data-skill="${name}"] .h5-skill-agent[data-agent="${agent}"] .h5-skill-chip`).innerText();
const button = (name) => `#h5-agent-skill-install-${name}`;

async function assertFits(page, label) {
  const result = await page.evaluate(() => {
    const scope = ['#h5-sec-agent-skills', '#h5-oss-agent'].map(id => document.querySelector(id)).filter(Boolean);
    const nodes = scope.flatMap(node => [node, ...node.querySelectorAll('*')]);
    const inner = document.documentElement.clientWidth;
    const outside = nodes.filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > inner + 0.5 || r.left < -0.5); }).map(el => el.id || String(el.className).slice(0, 60) || el.tagName);
    const small = scope.flatMap(node => [...node.querySelectorAll('button')]).filter(el => el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height < 43.99).map(el => el.id);
    return { outside, small, scroll: document.documentElement.scrollWidth - innerWidth };
  });
  assert.deepEqual(result.outside, [], `${label}: nothing is wider than the screen`);
  assert.ok(result.scroll <= 0, `${label}: no horizontal page scroll`);
  assert.deepEqual(result.small, [], `${label}: every button is at least 44px high`);
}

// The quiet details of a row: a button of its own (and a press on the line) opens them, the row's other buttons do not, and nothing overlaps.
async function testDetails(browser, { wide, chinese }) {
  const behind = { installed: true, current: false, version: '2.207.1' };
  const skills = view([skill('t-attention', behind, { wanted: true }), skill('tcli', behind, { wanted: true })]);
  const model = { calls: [], wanted: wanted({ 't-attention': true, tcli: true }), access: { enabled: true }, view: skills, install: name => ({ ok: true, name, results: { claude: { action: 'updated', path: where('claude', name) } }, status: skills }) };
  const label = wide ? 'computer' : `phone${chinese ? ' Chinese' : ''}`;
  const { context, page, errors, tap, openGroup, settled } = await openPage(browser, { wide, chinese, model });
  await openGroup('claude');
  const row = page.locator('.h5-agent-skill[data-skill="t-attention"] .h5-row');
  await row.waitFor();
  const more = row.locator('.h5-list-more');
  const block = page.locator('#h5-skill-more-t-attention-claude');
  const open = () => more.getAttribute('aria-expanded');
  assert.equal(await more.getAttribute('aria-label'), chinese ? '\u8be6\u60c5' : 'Details');
  assert.equal(await more.getAttribute('aria-controls'), 'h5-skill-more-t-attention-claude');
  assert.equal(await open(), 'false', `${label}: closed at first`);
  assert.equal(await block.isVisible(), false);
  await more.scrollIntoViewIfNeeded();
  await settled();
  // The name is whole, and the state, Update and the chevron are side by side.
  const layout = await row.evaluate(node => {
    const box = selector => node.querySelector(selector).getBoundingClientRect();
    const boxes = ['.h5-list-name', '.h5-skill-chip', '.h5-agent-skill-install', '.h5-list-more'].map(box);
    const name = node.querySelector('.h5-list-name');
    return { cut: name.scrollWidth > name.clientWidth, overlap: boxes.some((a, i) => boxes.slice(i + 1).some(b => a.right > b.left + 0.5)), inside: boxes.at(-1).right <= node.getBoundingClientRect().right + 0.5 };
  });
  assert.deepEqual(layout, { cut: false, overlap: false, inside: true }, label);
  const size = await more.evaluate(node => [Math.round(node.getBoundingClientRect().width), Math.round(node.getBoundingClientRect().height)]);
  assert.deepEqual(size, wide ? [28, 28] : [44, 44], `${label}: the button's area`);
  // A held press on the line tints the row; one on its button leaves the row alone.
  const onLine = await held(page, row.locator('.h5-list-name'), '', [row]);
  assert.match(onLine.others[0], /linear-gradient/, `${label}: the row tints while its line is held`);
  const onButton = await held(page, more, '', [row]);
  assert.deepEqual(onButton.others, ['none'], `${label}: not for its button`);
  assert.equal(await open(), 'false');
  await tap('.h5-agent-skill[data-skill="t-attention"] .h5-list-more');
  assert.equal(await open(), 'true');
  assert.equal(await block.isVisible(), true);
  assert.equal(await block.locator('.h5-skill-detail-version').textContent(), chinese ? '\u5b89\u88c5\u65f6\u7684 T-Agent \u7248\u672c 2.207.1' : 'Installed with T-Agent 2.207.1');
  const description = await block.locator('.h5-skill-detail-description').textContent();
  if (chinese) assert.ok(description && description !== DESCRIPTIONS['t-attention'], 'the description is translated'); else assert.equal(description, DESCRIPTIONS['t-attention']);
  assert.equal(await block.locator('.h5-skill-detail-path').textContent(), where('claude', 't-attention'));
  await settled();
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${wide ? 'pc' : 'phone'}${chinese ? '-zh' : ''}-skill-details.png`) });
  await tap('.h5-agent-skill[data-skill="t-attention"] .h5-list-more');
  assert.equal(await open(), 'false');
  assert.equal(await block.isVisible(), false);
  await tap('.h5-agent-skill[data-skill="t-attention"] .h5-list-name');
  assert.equal(await open(), 'true', `${label}: a press on the line opens too`);
  await tap('.h5-agent-skill[data-skill="t-attention"] .h5-skill-detail-path');
  assert.equal(await open(), 'true', `${label}: a press in the details leaves them open`);
  await tap(button('tcli'));
  await page.locator('#h5-agent-skills-feedback', { hasText: 'tcli' }).waitFor();
  assert.equal(await page.locator('.h5-agent-skill[data-skill="tcli"] .h5-list-more').getAttribute('aria-expanded'), 'false', `${label}: Update does not toggle`);
  assert.deepEqual(errors, []);
  await context.close();
}

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    await testDetails(browser, { wide: true });
    await testDetails(browser, { wide: false });
    await testDetails(browser, { wide: false, chinese: true });

    // ── Phone 390x844: nothing installed; install t-attention, install tcli, the OSS switch ──
    {
      let skills = [
        skill('t-attention', {}, { wanted: true, last: { at: AUTO_AT, action: 'failed', code: 'EACCES', message: 'EACCES: permission denied' } }),
        skill('tcli', {}, { wanted: false, last: { at: AUTO_AT, action: 'absent' } }),
      ];
      const model = {
        calls: [],
        wanted: wanted({ 't-attention': true, tcli: false }),
        access: { enabled: true },
        view: view(skills),
        install: name => {
          skills = skills.map(item => (item.name === name ? skill(name, done) : item));
          return { ok: true, name, results: { claude: { action: 'installed', path: where('claude', name) } }, status: view(skills) };
        },
      };
      const { context, page, errors, tap, shot, openGroup } = await openPage(browser, { model });
      await openGroup('claude');
      await page.locator('#h5-agent-skills .h5-agent-skill').first().waitFor();
      assert.deepEqual(await page.locator('#h5-agent-skills .h5-agent-skill').evaluateAll(nodes => nodes.map(node => node.dataset.skill)), ['t-attention', 'tcli']);
      assert.equal(await page.locator('h3#h5-sec-agent-skills-title').textContent(), 'Agent skills');
      assert.equal(await page.locator('#h5-skill-more-tcli-claude .h5-skill-detail-description').textContent(), DESCRIPTIONS.tcli, 'the description is in the details');
      assert.equal(await chip(page, 't-attention', 'claude'), 'Not installed');
      assert.equal(await chip(page, 'tcli', 'claude'), 'Not installed');
      // The status of this device: the shared choice, and why the last automatic change did not work.
      assert.deepEqual(await page.locator('.h5-agent-skill[data-skill="t-attention"] .h5-skill-wanted').allInnerTexts(), ['The last automatic change failed: EACCES: permission denied']);
      assert.equal(await page.locator('#h5-skill-more-t-attention-claude .h5-skill-detail-shared').textContent(), 'Turned on for every device');
      assert.equal(await page.locator('.h5-agent-skill[data-skill="tcli"] .h5-skill-wanted').count(), 0);
      assert.equal(await page.locator('#h5-skill-more-tcli-claude .h5-skill-detail-shared').textContent(), 'Turned off for every device');
      assert.equal(await page.locator('.h5-agent-skill[data-skill="t-attention"] .h5-skill-wanted-failed').evaluate(node => getComputedStyle(node).color !== getComputedStyle(document.querySelector('.h5-skill-path')).color), true, 'a failure is shown as an error');
      // "Skills on every device", the shared part: one switch per skill, a helper line, nothing is saved by opening it.
      await openGroup('claude'); // the shared choice of skills is in the Claude group
      assert.equal(await page.locator('h3#h5-rows-rules-skills-title').textContent(), 'Rules and skills on every device');
      assert.equal(await page.locator('#h5-agent-skills-wanted').getAttribute('aria-label'), 'Skills on every device');
      assert.deepEqual(await page.locator('#h5-agent-skills-wanted .h5-wanted-skill').evaluateAll(nodes => nodes.map(node => node.dataset.skill)), ['t-attention', 'tcli', 'browser']);
      assert.deepEqual(await page.locator('#h5-agent-skills-wanted .h5-switch-label').allInnerTexts(), ['t-attention', 'tcli', 'Browser']);
      assert.equal(await page.locator('#h5-agent-skills-wanted-help').innerText(), 'Turned-on skills are installed on every linked device; turned-off ones are removed.');
      assert.deepEqual(await Promise.all(['t-attention', 'tcli', 'browser'].map(name => page.locator(`#h5-wanted-skill-${name}`).isChecked())), [true, false, false]);
      assert.equal(await page.locator('.h5-wanted-skill[data-skill="browser"]').innerText().then(text => /No choice yet: a copy that is installed stays as it is\./.test(text)), true, 'a skill without a choice says so');
      assert.equal(await page.locator('.h5-wanted-skill[data-skill="tcli"]').innerText().then(text => /No choice yet/.test(text)), false);
      assert.deepEqual(model.wantedCalls, ['GET']);
      await tap('#h5-wanted-skill-tcli');
      await page.waitForFunction(() => document.getElementById('h5-wanted-skill-tcli').checked);
      assert.deepEqual(model.wantedCalls, ['GET', 'PUT {"skills":{"tcli":true}}'], 'a switch saves that skill alone');
      await tap('#h5-wanted-skill-browser');
      await page.locator('#h5-wanted-skill-browser-saved', { hasText: 'Saved' }).waitFor();
      assert.equal(await page.locator('#h5-wanted-skill-browser').isChecked(), true);
      assert.equal(await page.locator('.h5-wanted-skill[data-skill="browser"]').innerText().then(text => /No choice yet/.test(text)), false, 'the note goes once it is chosen');
      assert.deepEqual(model.wanted.skills, { 't-attention': true, tcli: true, browser: true });
      model.wanted.failPut = true;
      await tap('#h5-wanted-skill-tcli');
      await page.locator('#h5-wanted-skill-tcli-error', { hasText: 'Failed: Choose at least one skill.' }).waitFor();
      assert.equal(await page.locator('#h5-wanted-skill-tcli').isChecked(), true, 'the switch shows what is in effect');
      model.wanted.failPut = false;
      await shot('phone-wanted', '#h5-sec-agent-skills-wanted');
      assert.equal(await page.locator('.h5-agent-skill[data-skill="tcli"] .h5-skill-agent[data-agent="claude"] .h5-skill-path').getAttribute('title'), where('claude', 'tcli'));
      assert.equal(await page.locator(button('tcli')).innerText(), 'Install');
      // The OSS switch, in the Alibaba Cloud group (with the OSS settings).
      await openGroup('alibaba-cloud');
      await page.waitForFunction(() => document.getElementById('h5-oss-agent-enabled') && !document.getElementById('h5-oss-agent-enabled').disabled);
      assert.equal(await page.locator('#h5-oss-agent-enabled').isChecked(), true);
      assert.equal(await page.locator('#h5-oss-agent-enabled').evaluate(node => node.closest('#h5-sec-oss-agent-card') !== null), true, 'the switch is a part of the upload storage settings (its own row after the two services)');
      assert.match(await page.locator('#h5-oss-agent').innerText(), /^Let agent sessions manage OSS files \(tcli\)\n+Claude sessions in T-Agent terminals can manage files in this bucket with tcli \(list, upload, download, copy, move, delete\)\. The access key stays on this server\./);
      await assertFits(page, 'phone before');
      await shot('phone-before');
      await shot('phone-oss', '#h5-oss-agent');

      await openGroup('claude');
      await tap(button('t-attention'));
      await page.locator('#h5-agent-skills-feedback', { hasText: 't-attention · Claude Code' }).waitFor();
      assert.deepEqual(model.calls.filter(call => call.includes('agent-skills')), ['GET /api/agent-skills', 'GET /api/agent-skills', 'POST /api/agent-skills/t-attention/install'], 'each showing of the group reads the status again');
      assert.equal(await page.locator('#h5-agent-skills-feedback').innerText(), 't-attention · Claude Code: Installed');
      assert.equal(await chip(page, 't-attention', 'claude'), 'Installed');
      assert.equal(await chip(page, 'tcli', 'claude'), 'Not installed', 'only t-attention was installed');
      assert.equal(await page.locator(button('t-attention')).count(), 0, 'nothing to do, no button');

      await tap(button('tcli'));
      await page.locator('#h5-agent-skills-feedback', { hasText: 'tcli · Claude Code' }).waitFor();
      assert.equal(await page.locator('#h5-agent-skills-feedback').innerText(), 'tcli · Claude Code: Installed');
      assert.equal(await chip(page, 'tcli', 'claude'), 'Installed');
      assert.equal(await page.locator(button('tcli')).count(), 0);

      // Off, then a failed save shows the error and what is in effect.
      await openGroup('alibaba-cloud');
      await tap('#h5-oss-agent-enabled');
      await page.locator('#h5-oss-agent-enabled-saved', { hasText: 'Saved' }).waitFor();
      assert.ok(model.calls.includes('PUT /api/oss/agent-access {"enabled":false}'), model.calls.join(', '));
      assert.equal(await page.locator('#h5-oss-agent-enabled').isChecked(), false);
      model.access.failPut = true;
      await tap('#h5-oss-agent-enabled');
      await page.locator('#h5-oss-agent-enabled-error', { hasText: 'Failed' }).waitFor();
      await page.waitForFunction(() => !document.getElementById('h5-oss-agent-enabled').disabled);
      assert.equal(await page.locator('#h5-oss-agent-enabled').isChecked(), false, 'the switch shows what is in effect');
      await assertFits(page, 'phone after');
      await shot('phone-after');
      assert.deepEqual(errors, []);
      await context.close();
    }

    // ── Phone 320x700: it still fits ──
    {
      const model = { calls: [], access: { enabled: false }, view: view([skill('t-attention', done), skill('tcli', { conflict: 'rule-sync', installed: true, sync_source: 'Studio' })]), install: () => { throw new Error('not expected'); } };
      const { context, page, errors, openGroup, shot } = await openPage(browser, { width: 320, height: 700, model });
      await openGroup('alibaba-cloud');
      await page.locator('#h5-oss-agent-enabled').waitFor();
      assert.equal(await page.locator('#h5-oss-agent-enabled').isChecked(), false);
      await openGroup('claude');
      await page.locator('#h5-agent-skills .h5-agent-skill').first().waitFor();
      assert.equal(await chip(page, 'tcli', 'claude'), 'Copied by the former rules and skills sync');
      assert.ok(await page.locator('#h5-skill-sync-note').isVisible());
      await assertFits(page, 'phone 320');
      await shot('phone-320');
      assert.deepEqual(errors, []);
      await context.close();
    }

    // ── Computer 1440x900: an update with a refusal, no switch on an older server, opened from code ──
    {
      const after = view([skill('t-attention', done), skill('tcli', { installed: true, current: false, conflict: 'rule-sync', sync_source: 'Studio' })]);
      const model = {
        calls: [],
        access: null,
        view: view([skill('t-attention', auto, { wanted: true, last: { at: AUTO_AT, action: 'unchanged' } }), skill('tcli', { installed: true, current: false, modified: true }, { wanted: false, last: { at: AUTO_AT, action: 'kept', code: 'AGENT_SKILL_KEPT', conflict: 'modified' } })]),
        install: name => ({ ok: false, name, results: { claude: { action: 'refused', path: where('claude', name), conflict: 'rule-sync', sync_source: 'Studio' } }, status: after }),
      };
      const { context, page, errors, tap, openGroup, settled } = await openPage(browser, { wide: true, model });
      // `openSettings('agent-skills')` opens the Claude group at Agent skills, next to "Skills on every device".
      await page.evaluate(() => window.H5UI.set({ settingsTarget: { id: 'agent-skills', seq: 1 } }));
      await page.waitForFunction(() => !document.getElementById('h5-set-new-sessions').hidden);
      await page.waitForTimeout(450); // the second look of the reveal (Form.jsx Group)
      await settled();
      await page.locator('#h5-agent-skills .h5-agent-skill').first().waitFor();
      const shown = await page.evaluate(() => {
        const body = [...document.querySelectorAll('.h5-settings-body')].find(el => el.getBoundingClientRect().height > 0).getBoundingClientRect();
        const box = document.getElementById('h5-sec-agent-skills').getBoundingClientRect();
        return box.top >= body.top - 1 && box.top < body.bottom - 20;
      });
      assert.ok(shown, 'the part Agent skills is scrolled into view');

      // A copy changed by hand: its own chip and one sentence; Update (enabled) replaces it. A copy updated automatically: a quiet caption with the time.
      assert.equal(await chip(page, 'tcli', 'claude'), 'Changed by hand');
      assert.equal(await page.locator('.h5-agent-skill[data-skill="tcli"] .h5-skill-agent[data-agent="claude"] .h5-skill-modified').innerText(), 'This copy was changed by hand, so it is not updated automatically. Update replaces it with the version that comes with T-Agent.');
      assert.equal(await page.locator('.h5-agent-skill[data-skill="tcli"] .h5-skill-modified').count(), 1, 'only the hand-edited copy says so');
      // What is quiet is in the row's details.
      const quiet = name => page.locator(`#h5-skill-more-${name}-claude p:not(.h5-skill-detail-description):not(.h5-skill-detail-path)`).allTextContents();
      assert.deepEqual(await quiet('t-attention'), ['Turned on for every device', 'Installed with T-Agent 2.207.1', `Updated automatically ${await page.evaluate(at => new Date(at).toLocaleString(), AUTO_AT)}`]);
      assert.deepEqual(await quiet('tcli'), ['Turned off for every device'], 'a copy changed by hand has no known version');
      assert.deepEqual(await page.locator('.h5-agent-skill[data-skill="tcli"] .h5-skill-wanted').allInnerTexts(), ['Kept: this copy was changed by hand']);
      assert.equal(await page.locator('.h5-agent-skill[data-skill="t-attention"] .h5-skill-wanted').count(), 0, 'a quiet apply says nothing more');
      // An older engine without the shared choice: no card of it, and the per-device part works as it did.
      await openGroup('claude');
      assert.equal(await page.locator('#h5-sec-agent-skills-wanted').count(), 0);
      await openGroup('claude');
      assert.equal(await page.locator(button('tcli')).isDisabled(), false);
      assert.equal(await page.locator(button('t-attention')).count(), 0);
      assert.equal(await page.locator(button('tcli')).innerText(), 'Update');
      await tap(button('tcli'));
      await page.locator('#h5-agent-skills-feedback', { hasText: 'managed elsewhere' }).waitFor();
      assert.equal(await page.locator('#h5-agent-skills-feedback').innerText(), 'tcli · Claude Code: Not changed: this folder is managed elsewhere');
      assert.equal(await chip(page, 'tcli', 'claude'), 'Copied by the former rules and skills sync');
      assert.equal(await page.locator('#h5-agent-skills-feedback').evaluate(node => getComputedStyle(node).color !== getComputedStyle(document.querySelector('#h5-agent-skills .h5-skill-path')).color), true, 'a refusal is shown as an error');
      assert.equal(await page.locator(button('tcli')).count(), 0, 'nothing writable is left');
      // An older server: no switch, and nothing else is missing from the upload settings.
      await openGroup('alibaba-cloud');
      // The group reads the setting as it is shown, and the switch is drawn (disabled) until the answer is in: wait for that answer before looking.
      await page.waitForFunction(() => document.getElementById('h5-oss-agent')?.hidden === true);
      assert.equal(await page.locator('#h5-oss-agent-enabled').count(), 0);
      assert.equal(await page.locator('#h5-oss-agent').isHidden(), true);
      await page.locator('#h5-sec-oss .h5-row-line').click();
      assert.ok(await page.locator('#h5-oss-save').isVisible());
      // Alibaba Cloud shows its switch each time it is shown; nothing is saved.
      assert.deepEqual(model.calls.filter(call => call.includes('agent-access')), ['GET /api/oss/agent-access']);
      assert.deepEqual(errors, []);
      await context.close();
    }

    // ── Phone 390x844 in Chinese ──
    {
      const model = { calls: [], wanted: wanted({ tcli: true }), access: { enabled: true }, view: view([skill('t-attention', auto, { wanted: null, last: null }), skill('tcli', { installed: true, current: false, modified: true }, { wanted: true, last: { at: AUTO_AT, action: 'failed', code: 'EACCES' } })]), install: name => ({ ok: true, name, results: { claude: { action: 'installed', path: where('claude', name) } }, status: view([skill('t-attention', done), skill('tcli', done)]) }) };
      const { context, page, errors, tap, shot, openGroup } = await openPage(browser, { chinese: true, model });
      await openGroup('claude');
      await page.locator('#h5-agent-skills .h5-agent-skill').first().waitFor();
      const part = await page.locator('#h5-sec-agent-skills').innerText();
      assert.ok(part.includes('\u667a\u80fd\u4f53\u6280\u80fd'), 'the heading is translated');
      const tips = (await page.locator('#h5-sec-agent-skills .h5-list-details').allTextContents()).join('\n');
      assert.equal(await chip(page, 't-attention', 'claude'), '\u5df2\u5b89\u88c5');
      assert.equal(await chip(page, 'tcli', 'claude'), '\u5df2\u624b\u52a8\u4fee\u6539');
      assert.ok(tips.includes('\u5df2\u81ea\u52a8\u66f4\u65b0') && part.includes('\u8fd9\u4efd\u6280\u80fd\u88ab\u624b\u52a8\u6539\u8fc7'), 'the two new texts are translated');
      assert.ok(part.includes('tcli') && part.includes('t-attention') && part.includes('Claude Code'), 'names stay as they are');
      assert.ok(!/Teaches|Skills teach|Agent skills|Not installed|Up to date|Install\b|changed by hand|Updated automatically|Turned on|last automatic|Installed with/.test(part), `no English left: ${part}`);
      await openGroup('claude');
      const everywhere = `${await page.locator('#h5-agent-skills-wanted').getAttribute('aria-label')}\n${await page.locator('#h5-rows-rules-skills').innerText()}`;
      assert.ok(everywhere.includes('\u5728\u6bcf\u53f0\u8bbe\u5907\u4e0a\u5b89\u88c5\u7684 Skills'), 'the name of the switches is translated');
      assert.ok(everywhere.includes('\u6253\u5f00\u7684 skill \u4f1a\u5b89\u88c5\u5230\u6bcf\u53f0\u5df2\u8fde\u63a5\u7684\u8bbe\u5907\uff1b\u5173\u95ed\u7684\u4f1a\u88ab\u79fb\u9664\u3002'), 'the helper line is translated');
      assert.ok(everywhere.includes('\u6d4f\u89c8\u5668') && everywhere.includes('\u8fd8\u6ca1\u6709\u9009\u62e9'), 'the Browser row and the note are translated');
      assert.ok(!/Skills on every device|Turned-on|No choice yet|Browser|Rules and skills|Edit shared/.test(everywhere), `no English left: ${everywhere}`);
      assert.ok(tips.includes('\u5df2\u4e3a\u6240\u6709\u8bbe\u5907\u6253\u5f00') && part.includes('\u4e0a\u4e00\u6b21\u81ea\u52a8\u66f4\u6539\u5931\u8d25: EACCES'), 'the device status lines are translated');
      assert.ok(tips.includes('\u5b89\u88c5\u65f6\u7684 T-Agent \u7248\u672c 2.207.1'), 'the version line is translated');
      await openGroup('alibaba-cloud');
      await page.locator('#h5-oss-agent-enabled').waitFor();
      const access = await page.locator('#h5-oss-agent').innerText();
      assert.ok(access.includes('\u5141\u8bb8\u667a\u80fd\u4f53\u4f1a\u8bdd\u7ba1\u7406 OSS \u6587\u4ef6\uff08tcli\uff09'), `the switch is translated: ${access}`);
      assert.ok(!/Let agent sessions|The access key never/.test(access), access);
      await assertFits(page, 'phone zh');
      await shot('phone-zh');
      await openGroup('claude');
      await tap(button('tcli'));
      await page.locator('#h5-agent-skills-feedback', { hasText: 'tcli' }).waitFor();
      const said = await page.locator('#h5-agent-skills-feedback').innerText();
      assert.ok(said.startsWith('tcli · Claude Code: ') && !/Installed/.test(said), `translated lines: ${said}`);
      assert.deepEqual(errors, []);
      await context.close();
    }
    console.log('h5 agent skills browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });

// Browser test of Settings → Plugin market → Browser extension → Browser workflows (scripts/h5-shell/BrowserWorkflows.jsx), headless, with the page routes of "Routes" in
// docs/design/browser-workflows.md mocked in the page: nothing is read until the group opens; the list from an answer (name, site, counts, the chip of the
// last run, "Not run yet"); the empty state; an older engine; opening a workflow (name, inputs, the steps with the inputs marked, the last runs); Save off
// until a change and off again when the value is typed back; the body of the save; a failed save shows the message and keeps the dialog; Delete asks first
// and removes the row; Copy run prompt; Run on a row reads the document; New from a recording through both steps to the new workflow (the engine named, the
// empty state, the preview with its warning lines, a preview that fails); a name with <img onerror> is text; a run that is open is read again every 4 s and
// stops being read when it ends; the Chinese page; the phone's full-screen dialog; touch targets of at least 44px in touch mode; nothing wider than 390px.
// Set SHOT_DIR to a folder to write screenshots (phone and computer) of every state.
const { chromium } = require('playwright');
const { addShell } = require('./h5-shell-test-script.cjs');
const { openPluginPage } = require('./settings-test-helper.cjs');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '').replace(/<link\b[^>]*>/g, '');
const SHOTS = process.env.SHOT_DIR || '';
const PHONE = { width: 390, height: 844 };
const COMPUTER = { width: 1440, height: 900 };
const ENGINE = { instance_id: 'inst-t01', name: 'T01' };
const HOUR = 3600000;
const DAY = 24 * HOUR;
// "Nov 25" this year, "Dec 30, 2026" for a day of another year: the year is expected only then.
const dayPattern = at => {
  const year = new Date(at).getFullYear();
  return `[A-Z][a-z]{2} \\d+${year === new Date().getFullYear() ? '' : `, ${year}`}`;
};

const STEPS = [
  { id: 's1', do: 'go', url: 'https://acme.example/reports' },
  { id: 's2', do: 'type', target: { role: 'textbox', tag: 'input', name: 'Search reports', names: [], selector: '#q' }, text: '{{search}}', clear: true, submit: true },
  { id: 's3', do: 'select', target: { role: 'combobox', tag: 'select', name: 'Period', names: [], selector: '#p' }, values: ['{{period}}'], expect_url: 'acme.example/reports/search*' },
  { id: 's4', do: 'click', target: { role: 'button', tag: 'button', name: 'Apply filters', names: [], selector: '#apply' } },
  { id: 's5', do: 'click', target: { role: 'button', tag: 'button', name: 'Export report', names: [], selector: '#export' } },
  { id: 's6', do: 'wait', for: { text: 'Export ready' } },
  { id: 's7', do: 'manual', target: { role: 'textbox', tag: 'input', name: 'Password', names: [], selector: '#pw' }, note: 'Fill the password' },
];
const TEXTS = ['Go to acme.example/reports', 'Type {search} into “Search reports”', 'Choose {period} in “Period”', 'Click “Apply filters”', 'Click “Export report”', 'Wait for the text “Export ready”', 'You fill “Password” yourself'];
const doc = (id, name, extra = {}) => ({
  id, name, description: '', site: 'acme.example', start_url: 'https://acme.example/reports',
  vars: [{ name: 'search', label: 'Search', default: 'Q3 revenue', kind: 'text' }, { name: 'period', label: 'Period', default: 'Last week', kind: 'choice' }],
  steps: STEPS, source: { recording_id: 'rec_0000000001', engine: 'T01', at: Date.now() - 3 * DAY }, created_at: 1, updated_at: 5, updated_by: 'T01', version: 1, ...extra,
});
const run = (id, extra) => ({
  id, workflow_id: 'wf_aaaaaaaaaa', workflow_version: 1, engine: ENGINE, session: { key: 'k', name: 'claude-1', task_title: 'Weekly report', agent: 'claude' },
  started_at: Date.now() - 600000, finished_at: Date.now() - 540000, outcome: 'ok', steps_total: 7, steps_done: 7, from: 1, failed: null, vars: ['search'], ...extra,
});
const stopped = id => run(id, { outcome: 'stopped', steps_done: 3, failed: { step: 4, code: 'WORKFLOW_TARGET_NOT_FOUND', message: 'Step 4 of 7: no button named “Apply filters” is on the page' }, started_at: Date.now() - 2 * DAY, finished_at: Date.now() - 2 * DAY + 60000 });
const RECORDINGS = [
  { recording_id: 'rec_1111111111', started_at: Date.now() - HOUR, stopped_at: Date.now() - 50 * 60000, origins: ['https://acme.example'], actions: 38, by: { task_title: 'Weekly report', name: 'claude-1' } },
  { recording_id: 'rec_2222222222', started_at: Date.now() - 2 * DAY, stopped_at: Date.now() - 2 * DAY + 600000, origins: ['https://chat.northwind.example'], actions: 21, by: { task_title: 'Standup', name: 'oc-2' } },
  { recording_id: 'rec_3333333333', started_at: Date.now() - 5 * DAY, stopped_at: Date.now() - 5 * DAY + 600000, origins: ['https://billing.example'], actions: 1, by: null },
];
const DEFAULT_STATE = () => ({
  docs: [doc('wf_aaaaaaaaaa', 'Export the weekly report'), doc('wf_bbbbbbbbbb', 'Post the standup note', { site: 'chat.northwind.example', vars: [{ name: 'note', label: 'Note', default: 'Done', kind: 'text' }] }), doc('wf_cccccccccc', 'Download last month’s invoices', { site: 'billing.example' })],
  runs: { wf_aaaaaaaaaa: [run('wr_aaaaaaaaa1', {}), stopped('wr_aaaaaaaaa2')], wf_bbbbbbbbbb: [stopped('wr_bbbbbbbbb1')], wf_cccccccccc: [] },
  recordings: RECORDINGS,
});

// Opens the page with the routes mocked. `state` is the fixture (docs, runs, recordings); `flags` are set on `window.wf` (older, failSave, ...).
async function openPage(browser, { viewport = PHONE, touch = true, zh = false, state = DEFAULT_STATE(), flags = {} } = {}) {
  const page = await browser.newPage({ viewport, hasTouch: touch });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('http://app.test/', route => route.fulfill({ contentType: 'text/html', body: html }));
  await page.goto('http://app.test/');
  await page.addStyleTag({ content: fs.readFileSync(path.join(root, 'public/css/h5.css'), 'utf8') });
  if (zh) {
    await page.evaluate(() => localStorage.setItem('ta-lang', 'zh'));
    for (const file of ['local-keys.js', 'i18n.js', 'i18n-zh-ui.js', 'i18n-zh-server.js', 'i18n-zh-extra.js']) await page.addScriptTag({ content: fs.readFileSync(path.join(root, 'public/js', file), 'utf8') });
  }
  await page.evaluate(({ state, flags, ENGINE, STEPS, TEXTS }) => {
    window.calls = [];
    window.copied = [];
    window.wf = { docs: Object.fromEntries(state.docs.map(item => [item.id, item])), runs: state.runs, recordings: state.recordings, older: false, failSave: '', failPreview: false, failCreate: false, live: {}, ...flags };
    const summary = item => {
      const list = window.wf.runs[item.id] || [];
      return { id: item.id, name: item.name, site: item.site, steps: item.steps.length, vars: item.vars.map(entry => entry.name), updated_at: item.updated_at, updated_by: 'T01', last_run: window.wf.live[item.id] || list[0] || null };
    };
    window.fetch = async (url, options = {}) => {
      const method = options.method || 'GET';
      const body = options.body ? JSON.parse(options.body) : undefined;
      calls.push({ method, url, body });
      const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
      if (url === '/api/remote-servers') return reply([]);
      if (!url.startsWith('/api/browser-workflows') || window.wf.older) return new Response('Not found', { status: 404 });
      const rest = url.slice('/api/browser-workflows'.length).replace(/^\//, '');
      if (rest === '' && method === 'GET') return reply({ engine: ENGINE, workflows: Object.values(window.wf.docs).map(summary), limits: { workflows: 50 } });
      if (rest === 'recordings') return reply({ engine: ENGINE, recordings: window.wf.recordings });
      if (rest === 'preview') {
        if (window.wf.failPreview) return reply({ error: 'WORKFLOW_RECORDING_EMPTY', message: 'The recording has no click, typing or navigation to make steps from' }, 422);
        const made = JSON.parse(JSON.stringify(Object.values(window.wf.docs)[0] || { vars: [], steps: [], site: 'acme.example' }));
        made.id = null;
        made.vars = [{ name: 'search', label: 'Search', default: 'Q3 revenue', kind: 'text' }, { name: 'period', label: 'Period', default: 'Last week', kind: 'choice' }];
        made.steps = STEPS;
        return reply({
          saved: false, name: 'acme.example, Dec 2', workflow: made, texts: TEXTS, stats: { items: 38, used: 30, other_tabs: 3, secret_fields: 1 },
          warnings: [{ code: 'OTHER_TABS', message: '3 recorded items in other tabs were left out; a workflow follows the first tab only' }, { code: 'SECRET_FIELD', step: 7, message: 'Step 7 is a field the person fills (its value looks secret and is not kept)' }],
        });
      }
      if (rest === '' && method === 'POST') {
        if (window.wf.failCreate) return reply({ error: 'WORKFLOW_LIMIT', message: 'There are 50 workflows already' }, 409);
        const made = { id: 'wf_dddddddddd', name: body.name, description: '', site: 'acme.example', start_url: 'https://acme.example/reports', vars: [{ name: 'search', label: 'Search', default: 'Q3 revenue', kind: 'text' }, { name: 'period', label: 'Period', default: 'Last week', kind: 'choice' }], steps: STEPS, source: { recording_id: body.recording_id, engine: 'T01', at: Date.now() }, created_at: 9, updated_at: 9, updated_by: 'T01', version: 1 };
        window.wf.docs[made.id] = made;
        window.wf.runs[made.id] = [];
        return reply({ workflow: made, texts: TEXTS });
      }
      const id = decodeURIComponent(rest);
      const found = window.wf.docs[id];
      if (!found) return reply({ error: 'WORKFLOW_NOT_FOUND', message: 'No such workflow' }, 404);
      if (method === 'GET') return reply({ workflow: found, texts: TEXTS, runs: window.wf.runs[id] || [], run_prompt: `Run the browser workflow "${found.name}": tcli browser workflow run ${id}.` });
      if (method === 'PATCH') {
        if (window.wf.failSave) return reply({ error: 'INVALID_WORKFLOW', message: window.wf.failSave }, 400);
        if (body.name !== undefined) found.name = body.name;
        for (const [name, value] of Object.entries(body.defaults || {})) { const item = found.vars.find(entry => entry.name === name); if (item) item.default = value; }
        found.updated_at += 1;
        return reply({ workflow: found, texts: TEXTS });
      }
      if (method === 'DELETE') { delete window.wf.docs[id]; return reply({ id, removed: true }); }
      return new Response('Not found', { status: 404 });
    };
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copied.push(text); } }, configurable: true });
  }, { state, flags, ENGINE, STEPS, TEXTS });
  await addShell(page);
  await page.evaluate(() => window.H5UI.set({ settingsOpen: true }));
  await page.locator('#h5-settings').waitFor({ state: 'visible' });
  return page;
}

const apiCalls = page => page.evaluate(() => window.calls.filter(call => call.url.startsWith('/api/browser-workflows')));
// The workflows are in the Browser extension's page of the Plugin market.
const openGroup = async page => { await openPluginPage(page, 'feature:browser'); };
const shot = async (page, name) => {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.waitForTimeout(450); // the dialog's own animation
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
};
const sectionShot = async (page, name) => {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.locator('#h5-sec-browser-workflows').scrollIntoViewIfNeeded();
  await page.waitForTimeout(450);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
};

async function assertFits(page, label, selector) {
  const outside = await page.evaluate(selector => [...document.querySelectorAll(selector)].filter(el => {
    const box = el.getBoundingClientRect();
    return box.width > 0 && (box.right > document.documentElement.clientWidth + 0.5 || box.left < -0.5);
  }).map(el => el.id || el.className), selector);
  assert.deepEqual(outside, [], `${label}: nothing is wider than the screen`);
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  assert.ok(width <= (await page.evaluate(() => document.documentElement.clientWidth)), `${label}: no sideways scroll (${width})`);
}

// Every visible button of `selector` is at least 44 x 44 (touch mode). A text button may be wider; the height is what a finger needs.
async function assertTouchTargets(page, label, selector) {
  const small = await page.evaluate(selector => [...document.querySelectorAll(selector)].filter(el => {
    const box = el.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && (box.height < 43.5 || box.width < 43.5);
  }).map(el => `${el.id || el.className}:${Math.round(el.getBoundingClientRect().width)}x${Math.round(el.getBoundingClientRect().height)}`), selector);
  assert.deepEqual(small, [], `${label}: touch targets of at least 44px`);
}

const rowTexts = page => page.locator('.h5-workflow-row').evaluateAll(rows => rows.map(row => ({
  id: row.dataset.id, name: row.querySelector('.h5-workflow-name').textContent, counts: row.querySelector('.h5-workflow-counts').textContent,
  chip: row.querySelector('.h5-workflow-chip').textContent, tone: row.querySelector('.h5-workflow-chip').dataset.tone, when: (row.querySelector('.h5-workflow-when') || {}).textContent || '',
})));

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    // The list: nothing is read before the group opens; rows, chips, the order of the parts.
    for (const [label, viewport, touch] of [['phone', PHONE, true], ['computer', COMPUTER, false]]) {
      const page = await openPage(browser, { viewport, touch });
      if (touch) assert.equal((await apiCalls(page)).length, 0, `${label}: nothing is read until the group opens`); // a computer shows the first group at once
      await openGroup(page);
      await page.locator('.h5-workflow-row').first().waitFor();
      assert.equal(await page.locator('#h5-sec-browser-workflows-title').textContent(), 'Browser workflows');
      assert.match(await page.locator('#h5-sec-browser-workflows').textContent(), /tcli browser workflow make/);
      const headings = await page.locator('.h5-plugin-page .h5-setting-subheading').allTextContents();
      assert.ok(headings.indexOf('Browser workflows') >= 0 && headings.indexOf('Browser workflows') === headings.indexOf('Site library') - 1, `${label}: the part sits directly above Site library: ${headings}`);
      const rows = await rowTexts(page);
      assert.equal(rows.length, 3);
      assert.deepEqual(rows.map(row => [row.name, row.counts, row.chip, row.tone]), [
        ['Export the weekly report', 'acme.example· 7 steps · 2 inputs', 'Done', 'success'],
        ['Post the standup note', 'chat.northwind.example· 7 steps · 1 input', 'Stopped at step 4', 'warning'],
        ['Download last month’s invoices', 'billing.example· 7 steps · 2 inputs', 'Not run yet', 'default'],
      ], `${label}: the rows`);
      assert.match(rows[0].when, /^(Today|Yesterday) \d\d:\d\d · T01$/);
      const stoppedAt = await page.evaluate(() => window.wf.runs.wf_bbbbbbbbbb[0].started_at);
      assert.match(rows[1].when, new RegExp(`^(Yesterday|${dayPattern(stoppedAt)}) \\d\\d:\\d\\d · T01$`));
      assert.equal(rows[2].when, '', 'a workflow never run has no time');
      assert.equal(await page.locator('#h5-browser-workflows-new').textContent(), 'New from a recording');
      assert.equal((await apiCalls(page)).filter(call => call.method === 'GET' && call.url === '/api/browser-workflows').length, 1);
      await assertFits(page, `${label} list`, '#h5-sec-browser-workflows, #h5-sec-browser-workflows *');
      if (touch) {
        await assertTouchTargets(page, 'list', '#h5-sec-browser-workflows .h5-workflow-run, #h5-sec-browser-workflows .h5-workflow-open, #h5-browser-workflows-new');
      }
      await sectionShot(page, `${label}-1-list`);

      // Run on a row reads the document (the Run dialog itself is the page's other package) and shows no error.
      await page.locator('.h5-workflow-row[data-id="wf_aaaaaaaaaa"] .h5-workflow-run').click();
      await page.waitForFunction(() => window.calls.some(call => call.url === '/api/browser-workflows/wf_aaaaaaaaaa'));
      assert.equal(await page.locator('#h5-browser-workflows-feedback[role="status"]').count(), 0, 'no error line');
      await page.close();
    }

    // The empty state, and an older engine.
    {
      const page = await openPage(browser, { state: { docs: [], runs: {}, recordings: [] } });
      await openGroup(page);
      await page.locator('#h5-browser-workflows-empty').waitFor();
      assert.match(await page.locator('#h5-browser-workflows-empty').textContent(), /^No workflows yet\. Ask an agent session to record what you do in the browser/);
      assert.equal(await page.locator('.h5-workflow-row').count(), 0);
      await sectionShot(page, 'phone-1b-empty');
      await page.close();
      const old = await openPage(browser, { flags: { older: true } });
      await openGroup(old);
      await old.locator('#h5-browser-workflows-older').waitFor();
      assert.equal(await old.locator('#h5-browser-workflows-new').count(), 0, 'nothing to start on an engine without the feature');
      await old.close();
    }

    // The workflow dialog, on a phone (full screen) and on a computer.
    for (const [label, viewport, touch] of [['phone', PHONE, true], ['computer', COMPUTER, false]]) {
      const page = await openPage(browser, { viewport, touch });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await openGroup(page);
      await page.locator('.h5-workflow-row[data-id="wf_aaaaaaaaaa"] .h5-workflow-open').click();
      await page.locator('#h5-workflow-name').waitFor();
      assert.equal(await page.inputValue('#h5-workflow-name'), 'Export the weekly report', 'the name is echoed');
      assert.equal(await page.inputValue('#h5-workflow-input-search'), 'Q3 revenue');
      assert.equal(await page.inputValue('#h5-workflow-input-period'), 'Last week');
      const meta = await page.locator('.h5-workflow-meta').textContent();
      const recordedAt = await page.evaluate(() => window.wf.docs.wf_aaaaaaaaaa.source.at);
      assert.match(meta, new RegExp(`^acme\\.example · made from a recording on T01, ${dayPattern(recordedAt)}$`), label);
      const steps = await page.locator('.h5-workflow-step').allTextContents();
      assert.equal(steps.length, 7);
      assert.equal(steps[1], '2Type {search} into “Search reports”');
      assert.equal(steps[2], '3Choose {period} in “Period”then the page is acme.example/reports/search*');
      assert.deepEqual(await page.locator('.h5-workflow-input-mark').allTextContents(), ['{search}', '{period}'], 'the inputs are marked in the sentences');
      assert.equal(await page.locator('.h5-workflow-run-row').count(), 2);
      const runLines = await page.locator('.h5-workflow-run-row').allTextContents();
      assert.match(runLines[0], /(Today|Yesterday) \d\d:\d\dT01claude-1 · Weekly reportDone$/);
      assert.match(runLines[1], /T01claude-1 · Weekly report · Step 4 of 7: no button named “Apply filters” is on the pageStopped at step 4$/);
      assert.equal(await page.locator('#h5-workflow-save').isDisabled(), true, 'Save is off until a change');
      await assertFits(page, `${label} dialog`, '#h5-workflow-dialog .MuiDialog-paper, #h5-workflow-dialog .MuiDialog-paper *');
      // Delete apart at the left; at the right the other actions, then Cancel, then Save: the same on a phone and on a computer.
      assert.deepEqual(await page.locator('#h5-workflow-dialog .MuiDialogActions-root button').allTextContents(), ['Delete', 'Copy run prompt', 'Run', 'Cancel', 'Save'], `${label}: the one dialog pattern, Save last`);
      const boxes = {};
      for (const id of ['delete', 'copy', 'cancel', 'save']) boxes[id] = await page.locator(`#h5-workflow-${id}`).boundingBox();
      const paper = await page.locator('#h5-workflow-dialog .MuiDialog-paper').boundingBox();
      assert.ok(boxes.delete.x - paper.x < 24 && paper.x + paper.width - (boxes.save.x + boxes.save.width) < 24, `${label}: Delete at the left, Save at the right`);
      assert.ok(boxes.cancel.x < boxes.save.x && boxes.cancel.y === boxes.save.y, `${label}: Cancel before Save`);
      assert.equal(await page.locator('#h5-workflow-dialog-run').evaluate(el => el.classList.contains('MuiButton-text')), true, `${label}: Run is a text button`);
      if (!touch) {
        assert.ok(paper.width < COMPUTER.width - 200, 'a centred dialog on a computer');
      } else {
        assert.ok(Math.abs(paper.width - PHONE.width) < 1 && Math.abs(paper.height - PHONE.height) < 1, 'full screen on a phone');
        const close = await page.locator('#h5-workflow-close').boundingBox();
        assert.ok(close.x < 16, 'Close at the top left');
        await assertTouchTargets(page, 'dialog', '#h5-workflow-dialog button, #h5-workflow-dialog .MuiOutlinedInput-root');
      }
      await shot(page, `${label}-2-workflow`);

      // Save is on only after a change, and off again when the value is typed back.
      await page.fill('#h5-workflow-name', 'Weekly report export');
      assert.equal(await page.locator('#h5-workflow-save').isDisabled(), false);
      await page.fill('#h5-workflow-name', 'Export the weekly report');
      assert.equal(await page.locator('#h5-workflow-save').isDisabled(), true, 'typing the loaded name back turns Save off');
      await page.fill('#h5-workflow-input-search', 'Q4 revenue');
      assert.equal(await page.locator('#h5-workflow-save').isDisabled(), false);
      await page.fill('#h5-workflow-name', '   ');
      assert.equal(await page.locator('#h5-workflow-save').isDisabled(), true, 'an empty name cannot be saved');
      await page.fill('#h5-workflow-name', 'Weekly report export');

      // A failed save shows the message and keeps the dialog.
      await page.evaluate(() => { window.wf.failSave = 'The workflow has 1 problem (the format: tcli browser workflow schema):\nname: too long'; });
      await page.click('#h5-workflow-save');
      await page.locator('#h5-workflow-error').waitFor();
      assert.match(await page.locator('#h5-workflow-error').textContent(), /^Failed: The workflow has 1 problem/);
      assert.equal(await page.locator('#h5-workflow-dialog').count(), 1, 'the dialog stays open');
      assert.equal(await page.locator('#h5-workflow-save').isDisabled(), false, 'and can be saved again');
      await shot(page, `${label}-3-save-failed`);

      // The save: only what changed is sent; the dialog closes and the row shows the new name.
      await page.evaluate(() => { window.wf.failSave = ''; window.calls.length = 0; });
      await page.click('#h5-workflow-save');
      await page.locator('#h5-workflow-dialog').waitFor({ state: 'detached' });
      const patch = (await apiCalls(page)).find(call => call.method === 'PATCH');
      assert.deepEqual(patch.body, { name: 'Weekly report export', defaults: { search: 'Q4 revenue' } });
      assert.equal(patch.url, '/api/browser-workflows/wf_aaaaaaaaaa');
      await page.waitForFunction(() => document.querySelector('.h5-workflow-row[data-id="wf_aaaaaaaaaa"] .h5-workflow-name').textContent === 'Weekly report export');

      // Copy run prompt.
      await page.locator('.h5-workflow-row[data-id="wf_aaaaaaaaaa"] .h5-workflow-open').click();
      await page.locator('#h5-workflow-copy').waitFor();
      await page.click('#h5-workflow-copy');
      await page.waitForFunction(() => window.copied.length === 1);
      assert.match(await page.evaluate(() => window.copied[0]), /^Run the browser workflow "Weekly report export": tcli browser workflow run wf_aaaaaaaaaa\./);
      await page.getByText('Copied', { exact: true }).first().waitFor();

      // Delete asks first (Cancel keeps it), then removes the row.
      await page.evaluate(() => { window.calls.length = 0; });
      await page.click('#h5-workflow-delete');
      await page.locator('#h5-confirm').waitFor();
      assert.equal(await page.locator('#h5-confirm-title').textContent(), 'Delete this workflow on every device?');
      assert.equal(await page.locator('#h5-confirm-accept').textContent(), 'Delete');
      await page.click('#h5-confirm-cancel');
      await page.locator('#h5-confirm').waitFor({ state: 'hidden' });
      assert.equal((await apiCalls(page)).filter(call => call.method === 'DELETE').length, 0, 'Cancel deletes nothing');
      await page.click('#h5-workflow-delete');
      await page.click('#h5-confirm-accept');
      await page.locator('#h5-workflow-dialog').waitFor({ state: 'detached' });
      assert.equal((await apiCalls(page)).filter(call => call.method === 'DELETE').length, 1);
      await page.waitForFunction(() => !document.querySelector('.h5-workflow-row[data-id="wf_aaaaaaaaaa"]'));
      assert.equal(await page.locator('.h5-workflow-row').count(), 2);
      assert.deepEqual(errors, []);
      await page.close();
    }

    // New from a recording: choose, preview, create; the empty list; a preview that fails.
    for (const [label, viewport, touch] of [['phone', PHONE, true], ['computer', COMPUTER, false]]) {
      const page = await openPage(browser, { viewport, touch });
      await openGroup(page);
      await page.click('#h5-browser-workflows-new');
      await page.locator('.h5-workflow-recording').first().waitFor();
      assert.equal(await page.locator('#h5-workflow-new-title').textContent(), 'New workflow from a recording');
      // A long form, as the edit form: full screen on a phone, a centred dialog on a computer.
      await page.waitForTimeout(300);
      const size = await page.locator('#h5-workflow-new .MuiDialog-paper').boundingBox();
      if (touch) assert.ok(Math.abs(size.width - PHONE.width) < 1 && Math.abs(size.height - PHONE.height) < 1, `${label}: the form from a recording fills the screen: ${JSON.stringify(size)}`);
      else assert.ok(size.width < COMPUTER.width - 200 && size.height < COMPUTER.height, `${label}: a centred dialog`);
      assert.equal(await page.locator('#h5-workflow-new-engine').textContent(), 'Recordings of the browser paired with T01. They are kept 14 days.', 'the engine is named');
      assert.equal(await page.locator('#h5-workflow-new-engine b').textContent(), 'T01');
      const recordings = await page.locator('.h5-workflow-recording').evaluateAll(rows => rows.map(row => row.textContent));
      assert.equal(recordings.length, 3);
      assert.match(recordings[0], /^acme\.example((Today|Yesterday) \d\d:\d\d|[A-Z][a-z]{2} \d+ \d\d:\d\d) · 38 actions · recorded by claude-1$/);
      assert.match(recordings[1], /^chat\.northwind\.example.* · 21 actions · recorded by oc-2$/);
      assert.match(recordings[2], /^billing\.example.* · 1 action$/, 'no "recorded by" for a recording nobody names');
      assert.equal(await page.locator('.h5-workflow-recording input:checked').count(), 1, 'the newest is chosen');
      assert.equal(await page.locator('#h5-workflow-new-next').textContent(), 'Continue');
      await assertFits(page, `${label} pick`, '#h5-workflow-new .MuiDialog-paper, #h5-workflow-new .MuiDialog-paper *');
      if (touch) await assertTouchTargets(page, 'pick', '#h5-workflow-new button, .h5-workflow-recording');
      await shot(page, `${label}-4-new-pick`);
      await page.locator('.h5-workflow-recording[data-recording="rec_2222222222"]').click();
      await page.evaluate(() => { window.calls.length = 0; });
      await page.click('#h5-workflow-new-next');
      await page.locator('#h5-workflow-new-name').waitFor();
      assert.deepEqual((await apiCalls(page)).find(call => call.url.endsWith('/preview')).body, { recording_id: 'rec_2222222222' });
      assert.equal(await page.inputValue('#h5-workflow-new-name'), 'acme.example, Dec 2', 'the suggested name');
      assert.equal(await page.locator('.h5-workflow-step').count(), 7);
      const found = await page.locator('.h5-workflow-found-row').allTextContents();
      assert.deepEqual(found, ['Search starts as Q3 revenue', 'Period starts as Last week']);
      assert.match(await page.locator('#h5-workflow-new').textContent(), /Steps found \(7\)/);
      assert.match(await page.locator('#h5-workflow-new').textContent(), /Inputs found \(2\)/);
      assert.deepEqual(await page.locator('.h5-workflow-warning').allTextContents(), [
        '3 recorded items in other tabs were left out; a workflow follows the first tab only',
        'Step 7 is a field the person fills (its value looks secret and is not kept)',
      ], 'the warnings of the preview');
      assert.equal(await page.locator('#h5-workflow-new-create').count(), 1);
      assert.equal(await page.locator('#h5-workflow-new-back').count(), 1);
      await assertFits(page, `${label} preview`, '#h5-workflow-new .MuiDialog-paper, #h5-workflow-new .MuiDialog-paper *');
      await shot(page, `${label}-5-new-preview`);
      // Back returns to the list with the choice kept; Create sends the name and opens the new workflow.
      await page.click('#h5-workflow-new-back');
      await page.locator('.h5-workflow-recording').first().waitFor();
      assert.equal(await page.locator('.h5-workflow-recording input:checked').count(), 1);
      await page.click('#h5-workflow-new-next');
      await page.locator('#h5-workflow-new-name').waitFor();
      await page.fill('#h5-workflow-new-name', 'Weekly export from acme');
      await page.evaluate(() => { window.calls.length = 0; });
      await page.click('#h5-workflow-new-create');
      await page.locator('#h5-workflow-dialog').waitFor();
      assert.deepEqual((await apiCalls(page)).find(call => call.method === 'POST' && !call.url.endsWith('/preview')).body, { recording_id: 'rec_2222222222', name: 'Weekly export from acme' });
      assert.equal(await page.inputValue('#h5-workflow-name'), 'Weekly export from acme', 'Create opens the new workflow');
      await page.click(touch ? '#h5-workflow-close' : '#h5-workflow-cancel');
      await page.locator('#h5-workflow-dialog').waitFor({ state: 'detached' });
      assert.equal(await page.locator('.h5-workflow-row[data-id="wf_dddddddddd"]').count(), 1, 'the new row is in the list');
      assert.equal((await rowTexts(page)).find(row => row.id === 'wf_dddddddddd').chip, 'Not run yet');
      await page.close();
    }
    {
      // A preview that fails shows the message and stays on the list; the list is empty on an engine without recordings; a failed create stays on the preview.
      const page = await openPage(browser, { flags: { failPreview: true } });
      await openGroup(page);
      await page.click('#h5-browser-workflows-new');
      await page.locator('.h5-workflow-recording').first().waitFor();
      await page.click('#h5-workflow-new-next');
      await page.locator('#h5-workflow-new-error').waitFor();
      assert.match(await page.locator('#h5-workflow-new-error').textContent(), /^Failed: The recording has no click, typing or navigation to make steps from/);
      assert.equal(await page.locator('.h5-workflow-recording').count(), 3, 'still on the list of recordings');
      await page.evaluate(() => { window.wf.failPreview = false; window.wf.failCreate = true; });
      await page.click('#h5-workflow-new-next');
      await page.locator('#h5-workflow-new-name').waitFor();
      await page.click('#h5-workflow-new-create');
      await page.locator('#h5-workflow-new-error').waitFor();
      assert.match(await page.locator('#h5-workflow-new-error').textContent(), /There are 50 workflows already/);
      assert.equal(await page.locator('#h5-workflow-new-name').count(), 1, 'the preview stays');
      await page.fill('#h5-workflow-new-name', '');
      await page.click('#h5-workflow-new-create');
      assert.match(await page.locator('#h5-workflow-new-error').textContent(), /Enter a name/);
      await page.close();
      const none = await openPage(browser, { state: { ...DEFAULT_STATE(), recordings: [] } });
      await openGroup(none);
      await none.click('#h5-browser-workflows-new');
      await none.locator('#h5-workflow-new-empty').waitFor();
      assert.equal(await none.locator('#h5-workflow-new-empty').textContent(), 'No recordings on T01');
      assert.match(await none.locator('#h5-workflow-new').textContent(), /No recording of what you want\? Ask an agent session/);
      assert.equal(await none.locator('#h5-workflow-new-next').isDisabled(), true);
      await shot(none, 'phone-6-new-empty');
      await none.close();
    }

    // User content is text: a name with markup is shown as it is, never run.
    {
      const evil = '<img src=x onerror="window.__pwned=1"> & <b>bold</b>';
      const state = DEFAULT_STATE();
      state.docs[0].name = evil;
      state.docs[0].vars[0].label = '<i>Label</i>';
      const page = await openPage(browser, { state });
      await openGroup(page);
      await page.locator('.h5-workflow-row').first().waitFor();
      assert.equal(await page.locator('.h5-workflow-row .h5-workflow-name').first().textContent(), evil);
      await page.locator('.h5-workflow-row .h5-workflow-open').first().click();
      await page.locator('#h5-workflow-name').waitFor();
      assert.equal(await page.inputValue('#h5-workflow-name'), evil);
      assert.equal(await page.locator('#h5-workflow-dialog label', { hasText: '<i>Label</i>' }).count(), 1, 'an input label is text');
      assert.equal(await page.locator('#h5-sec-browser-workflows img, #h5-workflow-dialog img, #h5-sec-browser-workflows i').count(), 0, 'no element came out of the text');
      assert.equal(await page.evaluate(() => window.__pwned), undefined, 'nothing ran');
      await page.close();
    }

    // A run that is open: the row is read again every 4 s, and stops being read when it ends.
    {
      const going = run('wr_aaaaaaaaa9', { outcome: 'running', finished_at: null, steps_done: 2, live: { step: 3 } });
      const state = DEFAULT_STATE();
      state.runs.wf_aaaaaaaaaa = [going, ...state.runs.wf_aaaaaaaaaa];
      const page = await openPage(browser, { state });
      await openGroup(page);
      const chip = () => page.locator('.h5-workflow-row[data-id="wf_aaaaaaaaaa"] .h5-workflow-chip').textContent();
      await page.locator('.h5-workflow-row').first().waitFor();
      assert.equal(await chip(), 'Running · step 3 of 7 · claude-1');
      assert.equal(await page.locator('.h5-workflow-row[data-id="wf_aaaaaaaaaa"] .h5-workflow-chip').getAttribute('data-tone'), 'info');
      assert.equal(await page.locator('.h5-workflow-row[data-id="wf_aaaaaaaaaa"] .h5-workflow-when').count(), 0, 'no time while it runs');
      await sectionShot(page, 'phone-7-running');
      const reads = () => page.evaluate(() => window.calls.filter(call => call.method === 'GET' && call.url === '/api/browser-workflows').length);
      const first = await reads();
      await page.evaluate(() => { window.wf.live.wf_aaaaaaaaaa = { ...window.wf.runs.wf_aaaaaaaaaa[0], live: { step: 5 } }; });
      await page.waitForFunction(() => document.querySelector('.h5-workflow-row[data-id="wf_aaaaaaaaaa"] .h5-workflow-chip').textContent === 'Running · step 5 of 7 · claude-1', null, { timeout: 8000 });
      assert.ok((await reads()) > first, 'the list was read again');
      await page.evaluate(() => { window.wf.live.wf_aaaaaaaaaa = { ...window.wf.runs.wf_aaaaaaaaaa[0], outcome: 'ok', live: undefined, finished_at: Date.now(), steps_done: 7 }; });
      await page.waitForFunction(() => document.querySelector('.h5-workflow-row[data-id="wf_aaaaaaaaaa"] .h5-workflow-chip').textContent === 'Done', null, { timeout: 8000 });
      await page.evaluate(() => { window.wf.live = {}; window.wf.runs.wf_aaaaaaaaaa.shift(); });
      const ended = await reads();
      await page.waitForTimeout(9000);
      assert.equal(await reads(), ended, 'no more reads once no run is open');
      // Leaving the group (another group shown) stops the reads of a run that is open.
      await page.close();
    }

    // The Chinese page: the chips, the counts, the sentences of the steps, the source line and the warnings are the dictionary's text (and differ from English).
    {
      const page = await openPage(browser, { zh: true });
      const zh = (...texts) => page.evaluate(list => list.map(text => I18n.t(text)), texts);
      await openGroup(page);
      await page.locator('.h5-workflow-row').first().waitFor();
      const rows = await rowTexts(page);
      const wanted = await zh('Done', 'Stopped at step 4', 'Not run yet');
      assert.deepEqual(rows.map(row => row.chip), wanted);
      assert.ok(wanted.every(text => /[^\x00-\x7f]/.test(text)), 'the chips are Chinese');
      const [steps7, inputs2, today, yesterday] = await zh('steps', 'inputs', 'Today', 'Yesterday');
      assert.ok(rows[0].counts.endsWith(`7 ${steps7} · 2 ${inputs2}`), rows[0].counts);
      assert.ok([today, yesterday].some(day => rows[0].when.startsWith(`${day} `)) && rows[0].when.endsWith(' · T01'), rows[0].when); // ten minutes ago: yesterday just after midnight
      assert.equal(await page.locator('#h5-sec-browser-workflows-title').textContent(), (await zh('Browser workflows'))[0]);
      await page.locator('.h5-workflow-row .h5-workflow-open').first().click();
      await page.locator('#h5-workflow-name').waitFor();
      const steps = await page.locator('.h5-workflow-step').allTextContents();
      const sentences = await zh(...TEXTS);
      for (const [index, text] of sentences.entries()) {
        assert.ok(steps[index].startsWith(String(index + 1)) && steps[index].includes(text), `step ${index + 1}: ${steps[index]} has ${text}`);
        assert.ok(/[^\x00-\x7f]/.test(text), `step ${index + 1} is translated: ${text}`);
      }
      assert.deepEqual(await page.locator('.h5-workflow-input-mark').allTextContents(), ['{search}', '{period}']);
      assert.match(await page.locator('.h5-workflow-meta').textContent(), /[^\x00-\x7f]/, 'the source line is Chinese');
      assert.deepEqual(await page.locator('#h5-workflow-dialog .MuiDialogActions-root button').allTextContents(), await zh('Delete', 'Copy run prompt', 'Run', 'Cancel', 'Save'));
      await page.close();
      const wide = await openPage(browser, { zh: true, viewport: COMPUTER, touch: false });
      const zhw = (...texts) => wide.evaluate(list => list.map(text => I18n.t(text)), texts);
      await openGroup(wide);
      await wide.click('#h5-browser-workflows-new');
      await wide.locator('.h5-workflow-recording').first().waitFor();
      assert.equal(await wide.locator('#h5-workflow-new-engine').textContent(), (await zhw('Recordings of the browser paired with T01. They are kept 14 days.'))[0]);
      assert.match(await wide.locator('#h5-workflow-new-engine').textContent(), /[^\x00-\x7f]/);
      await wide.click('#h5-workflow-new-next');
      await wide.locator('#h5-workflow-new-name').waitFor();
      const warnings = await wide.locator('.h5-workflow-warning').allTextContents();
      assert.deepEqual(warnings, await zhw('3 recorded items in other tabs were left out; a workflow follows the first tab only', 'Step 7 is a field the person fills (its value looks secret and is not kept)'));
      assert.ok(warnings.every(text => /[^\x00-\x7f]/.test(text)), 'the warnings are Chinese');
      assert.match(await wide.locator('#h5-workflow-new').textContent(), new RegExp((await zhw('Steps found (7)'))[0].replace(/[()]/g, '\\$&')));
      await wide.close();
    }
    console.log('browser workflows: ok');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });

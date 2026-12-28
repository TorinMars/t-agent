// Browser requests on the T-Agent page ("Browser requests" in docs/design/page-attention.md; scripts/h5-shell/attention-browser-requests.mjs,
// AttentionBrowserRequests.jsx, h5.js `publishActivity`), in real Chromium with every API route mocked and the terminal activity stream pushed through
// scripts/h5-activity-stream-mock.cjs:
// - phone 390x844 (touch): two requests of this machine (an action and a site question) give two blue cards at the top of "Needs you" (not a row, no
//   "None"), the red count of the Attention destination (2), a banner whose pulled-down rows are Allow once / Always allow on <site> / Deny (the last in
//   the error colour); "Allow" on the card posts { answer: 'allow_once' } to /api/browser-approvals/<id>/answer and shows "Allowed"; the next snapshot
//   without the request takes the cards and the count back; "won: false" shows "Already answered" and a 404 "This request is gone"; a request of a
//   linked engine (K01) posts to /api/remote-servers/<n>/browser-approvals/<id>/answer; with the page in Chinese one card is translated;
// - computer 1440x900 (mouse): the notice card's three buttons in the order Deny, Always allow, Allow once, the last filled;
// - in the session (Terminal.jsx `SessionRequest`, BrowserAsk.jsx), on a computer and on a phone: with terminal session t2 shown, its question is the
//   chat's request card at the bottom of the terminal and a request of another terminal is not; two show the oldest as "1 of 2" and raise no notice;
//   the session waits for the person; "Allow once" posts the answer; the snapshot without it takes the card and the wait back. The chat view is
//   test-h5-chat-browser-approval-browser.cjs.
// - a setting request of a linked engine, on a phone and a computer: without the engine's capability, or with its switch off, no buttons and "Answer on the own
//   page of K01."; with both, Deny and Allow once, and the press posts to /api/remote-servers/<n>/setting-requests/<id>/answer.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { activityStreamMock } = require('./h5-activity-stream-mock.cjs');
const { unmarked } = require('./browser-test-text.cjs');
const { openAttention, ATTENTION_LABEL, attentionLabel } = require('./h5-phone-nav.cjs');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const STREAM = '/api/tasks/terminal-activity/stream';
const REMOTE_STREAM = '/api/remote-servers/7/terminal-activity/stream';
const SHEET = '#h5-attention-sheet';
const TASKS = [{ id: 1, title: 'Fix login', status: 'doing', work_dir: '/work/fix-login', archived_at: null }];
const REMOTE_TASKS = [{ id: 5, title: 'Deploy site', status: 'doing', work_dir: '/srv/site', archived_at: null }];
const SERVERS = [{ id: 7, name: 'K01', status: 'online', enabled: true, instance_id: 'inst-k01' }];
const ATTENTION = () => [{ id: 1, title: 'Fix login', status: 'working', priority: 'none', source: 'claude', updated_at: new Date().toISOString(), created_at: new Date().toISOString() }];

const actionRequest = (extra = {}) => ({
  id: 'ap_action_1', engine_id: 'inst-t01', kind: 'action', risk: 'send', task_id: '1', terminal_id: 't2',
  session: { name: 'claude-1', task_title: 'Fix login', agent: 'claude' },
  action: { verb: 'click', name: 'Send invoice', n: null, http_method: null, why: 'text' },
  site: 'acme.example', to_site: null, cause: null, created_at: Date.now(), expires_at: Date.now() + 300000,
  answers: ['deny', 'allow_once', 'allow_always'], ...extra,
});
const siteRequest = (extra = {}) => ({
  id: 'ap_site_1', engine_id: 'inst-t01', kind: 'site', risk: null, task_id: '1', terminal_id: 't2',
  session: { name: 'claude-1', task_title: 'Fix login', agent: 'claude' },
  action: null, site: 'acme.example', to_site: 'partner.example', cause: 'page', created_at: Date.now() - 1000, expires_at: null,
  answers: ['take_back', 'allow_once'], ...extra,
});
const remoteRequest = (extra = {}) => actionRequest({
  id: 'ap_remote_1', engine_id: 'inst-k01', task_id: '5', terminal_id: 'r1',
  session: { name: 'claude-2', task_title: 'Deploy site', agent: 'claude' }, ...extra,
});

const pageErrors = [];
const shot = async (page, name) => { if (process.env.SCREENSHOTS) await page.screenshot({ path: path.join(process.env.SCREENSHOTS, name) }); };

async function openPage(browser, { viewport, touch = true, zh = false, capabilities = null }) {
  const context = await browser.newContext({ viewport, ...(touch ? { isMobile: true, hasTouch: true } : {}) });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(({ chinese }) => {
    localStorage.setItem('h5-input-block', 'off'); // the card of the session is tested above the classic bottom bar; the input block's own layout is in test-h5-input-block-browser.cjs
    window.sockets = [];
    window.WebSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; this.sent = []; window.sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send(data) { this.sent.push(typeof data === 'string' ? data : new TextDecoder().decode(data)); }
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
    // T-Attention's own live stream: a fake EventSource. The list is read through the API; no change event is needed here.
    window.streams = [];
    window.EventSource = class extends EventTarget {
      constructor(url) { super(); this.url = url; this.readyState = 0; window.streams.push(this); setTimeout(() => { if (this.readyState !== 2) { this.readyState = 1; this.dispatchEvent(new Event('open')); } }, 0); }
      close() { this.readyState = 2; }
    };
    try { if (chinese) localStorage.setItem('ta-lang', 'zh'); } catch { /* storage blocked */ }
  }, { chinese: zh });
  await page.addInitScript(activityStreamMock);
  const answers = []; // every answer POST: { path, body }
  const db = { mode: 'won', capabilities }; // what the answer route answers: 'won' | 'lost' | 'gone'; `capabilities`: the linked engine's
  await page.route(`${ORIGIN}/**`, async route => {
    const request = route.request();
    const url = new URL(request.url());
    const p = url.pathname;
    const method = request.method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    const body = () => { const text = request.postData(); return text ? JSON.parse(text) : undefined; };
    const answer = id => {
      answers.push({ path: p, body: body() });
      if (db.mode === 'gone') return json({ error: 'APPROVAL_NOT_FOUND', message: 'There is no such request' }, 404);
      if (db.mode === 'lost') return json({ id, outcome: 'allowed', scope: 'once', by: 'panel', won: false });
      return json({ id, outcome: 'allowed', scope: 'once', by: 'page', won: true });
    };
    if (p === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(p)) {
      const file = path.join(root, 'public', p);
      if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
      return route.fulfill({ contentType: TYPES[path.extname(p)] || 'text/plain', body: fs.readFileSync(file) });
    }
    if (p === '/api/system/version') return json({ engine_name: 'T01', instance_id: 'inst-t01' });
    if (p === '/api/remote-servers') return json(SERVERS);
    if (p === '/api/task-list/hidden-devices') return json({ hidden: [] });
    if (p === '/api/tasks' && method === 'GET') return json(TASKS);
    if (p === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (p === '/api/tasks/terminal-activity') return json({ activity: {}, waiting_kind: {} });
    if (p === '/api/tasks/terminal-subagents') return json({});
    if (p === '/api/tasks/1/terminals') return json([{ terminal_id: 't2', title: 'Claude work', agent: 'claude' }]);
    if (p === '/api/attention' && method === 'GET') return json({ items: ATTENTION(), host: 'T01' });
    if (p.startsWith('/api/browser-approvals/') && method === 'POST') return answer(p.split('/')[3]);
    const remote = p.match(/^\/api\/remote-servers\/(\d+)(\/.*)$/);
    if (remote) {
      const rest = remote[2];
      if (rest === '/info') return json({ capabilities: db.capabilities || ['browser:approvals'] });
      if (/^\/setting-requests\/.+\/answer$/.test(rest) && method === 'POST') return answer(decodeURIComponent(rest.split('/')[2]));
      if (rest === '/tasks' && method === 'GET') return json(REMOTE_TASKS);
      if (rest === '/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
      if (rest === '/tasks/5/terminals') return json([{ terminal_id: 'r1', title: 'Remote shell' }]);
      if (/^\/terminal-activity$/.test(rest)) return json({ activity: {}, waiting_kind: {} });
      if (/terminal-subagents$/.test(rest)) return json({});
      if (/^\/browser-approvals\/.+\/answer$/.test(rest) && method === 'POST') return answer(decodeURIComponent(rest.split('/')[2]));
      return json({ error: 'not mocked' }, 404);
    }
    return json({ error: 'not mocked' }, 404);
  });
  await page.addInitScript(() => { if (!localStorage.getItem('h5-attention-view')) localStorage.setItem('h5-attention-view', 'all'); }); // the List view, not the Desk
  await page.goto(`${ORIGIN}/h5`);
  return { context, page, answers, db };
}

const push = (page, url, requests) => page.waitForFunction(([path, list]) => window.activityStream && window.activityStream.push(path, { activity: {}, subagents: {}, waiting_kind: {}, browser_requests: list }), [url, requests], { timeout: 8000 });
const pushEmpty = (page, url) => page.waitForFunction(path => window.activityStream && window.activityStream.push(path, { activity: {}, subagents: {}, waiting_kind: {} }), url, { timeout: 8000 });
const badge = (page, selector) => page.evaluate(sel => { const el = document.querySelector(`${sel} .MuiBadge-badge:not(.MuiBadge-invisible)`); return el ? el.textContent : null; }, selector);
const waitBadge = (page, selector, text) => page.waitForFunction(([sel, want]) => { const el = document.querySelector(`${sel} .MuiBadge-badge:not(.MuiBadge-invisible)`); return want === null ? !el : Boolean(el) && el.textContent === want; }, [selector, text], { timeout: 8000 });
const gone = (page, selector) => page.locator(selector).first().waitFor({ state: 'detached', timeout: 5000 });
const settle = page => page.waitForTimeout(450);

// A touch drag, finger by finger (the pull down of a banner): CDP touch events make real pointer events.
async function drag(page, cdp, from, to, { steps = 6 } = {}) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x, y: from.y }] });
  for (let step = 1; step <= steps; step += 1) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + ((to.x - from.x) * step) / steps, y: from.y + ((to.y - from.y) * step) / steps }] });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

async function waitTasks(page, touch) {
  await page.locator('#h5-tasks .h5-task-item', { hasText: 'Fix login' }).first().waitFor({ timeout: 8000 });
  if (touch) {
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.body.classList.contains('h5-tasks-open') && !document.getElementById('h5-app').inert, null, { timeout: 5000 });
  }
  await page.waitForFunction(() => window.activityStream && window.activityStream.open('/api/tasks/terminal-activity/stream'), null, { timeout: 8000 });
}

async function openPanel(page, how) {
  await openAttention(page, how);
  await openPanelSettled(page);
}

async function openPanelSettled(page) {
  await page.locator(`${SHEET} .h5-attention-panel`).waitFor({ state: 'visible' });
  await page.waitForFunction(sheet => { const el = document.querySelector(`${sheet} .h5-attention-panel`); return el && ['none', 'matrix(1, 0, 0, 1, 0, 0)'].includes(getComputedStyle(el).transform); }, SHEET);
}

const cardOf = (page, id) => page.locator(`${SHEET} .h5-browser-request[data-request-id="${id}"]`);
const cardText = card => card.evaluate(node => ({
  title: node.querySelector('.h5-browser-request-title').textContent,
  body: node.querySelector('.h5-browser-request-body').textContent,
  meta: node.querySelector('.h5-browser-request-meta').textContent,
  bg: getComputedStyle(node).backgroundColor,
  radius: getComputedStyle(node).borderTopLeftRadius,
}));
const buttonsOf = card => card.evaluate(node => [...node.querySelectorAll('.h5-browser-request-button')].map(button => ({
  answer: button.dataset.answer, label: button.textContent.trim(), height: Math.round(button.getBoundingClientRect().height),
  contained: button.classList.contains('MuiButton-contained'), outlined: button.classList.contains('MuiButton-outlined'),
})));

async function phone(browser) {
  const { context, page, answers, db } = await openPage(browser, { viewport: { width: 390, height: 844 } });
  const cdp = await context.newCDPSession(page);
  await waitTasks(page, true);

  // ── Two requests of this machine: the cards first in "Needs you", the badge, the banner and its pulled-down rows ──
  await push(page, STREAM, [siteRequest(), actionRequest()]);
  await page.waitForFunction(`${ATTENTION_LABEL} === 'Attention (2)'`);
  assert.equal(await attentionLabel(page), 'Attention (2)');
  await page.locator('.h5-notice-banner').first().waitFor();
  await settle(page);
  assert.equal(await page.locator('.h5-notice-banner .h5-notice-title').first().textContent(), 'Needs you · FIX LOGIN', 'the newest request on top');
  assert.equal(await page.locator('.h5-notice-more').textContent(), '1 more', 'the site request is the banner behind');
  // By the action: the banner lies over the top of the drawer's rail until it goes, and this scene keeps the banner.
  await page.evaluate(() => window.H5UI.actions.openAttention());
  await openPanelSettled(page);
  await cardOf(page, 'ap_action_1').waitFor();
  assert.equal(await page.locator(`${SHEET} .h5-browser-request`).count(), 2);
  const needs = page.locator(`${SHEET} .h5-attention-group[data-group="needs_you"]`);
  assert.equal(await needs.locator('.h5-attention-none').count(), 0, 'the cards replace "None" when there are no task rows');
  assert.equal(await needs.evaluate(el => el.children[1] && el.children[1].classList.contains('h5-attention-requests')), true, 'the cards come first, right under the heading');
  assert.equal(await page.locator('#h5-attention-counts').textContent(), 'Needs you: 2 · Open: 1');

  const action = await cardText(cardOf(page, 'ap_action_1'));
  assert.equal(action.title, 'Allow Claude to click “Send invoice”?');
  assert.match(action.body, /^It sends something from acme\.example\. Refused in \d+:\d+\.$/);
  assert.match(action.meta, /^Browser · claude-1 · Fix login · T01 · (now|\d+ min ago)$/);
  assert.equal(action.bg, 'rgb(21, 101, 192)', 'the theme\'s notice blue');
  assert.equal(action.radius, '8px');
  const actionButtons = await buttonsOf(cardOf(page, 'ap_action_1'));
  assert.deepEqual(actionButtons.map(button => [button.answer, button.label]), [['deny', 'Deny'], ['allow_always', 'Always allow'], ['allow_once', 'Allow']]);
  assert.ok(actionButtons.every(button => button.height >= 44), `every button is 44px: ${JSON.stringify(actionButtons)}`);
  assert.deepEqual(actionButtons.map(button => button.contained), [false, false, true], 'the filled one is last');
  assert.deepEqual(actionButtons.map(button => button.outlined), [true, true, false]);
  const site = await cardText(cardOf(page, 'ap_site_1'));
  assert.equal(site.title, 'Allow Claude on partner.example?');
  assert.equal(site.body, 'The page went there by itself. claude-1 is paused.');
  assert.match(site.meta, /^Browser · claude-1 · Fix login · T01 · /);
  const siteButtons = await buttonsOf(cardOf(page, 'ap_site_1'));
  assert.deepEqual(siteButtons.map(button => [button.answer, button.label, button.contained]), [['take_back', 'Take back', false], ['allow_once', 'Allow once', true]]);
  assert.ok(siteButtons.every(button => button.height >= 44));

  // The pulled-down banner: the three rows in their order, the last in the error colour.
  const banner = page.locator('.h5-notice-banner').first();
  const box = await banner.boundingBox();
  await drag(page, cdp, { x: box.x + box.width / 2, y: box.y + 20 }, { x: box.x + box.width / 2, y: box.y + 90 });
  await page.locator('.h5-notice-rows').waitFor();
  await settle(page);
  const rows = await page.locator('.h5-notice-rows .h5-notice-action-button').evaluateAll(nodes => nodes.map(node => ({ label: node.textContent.trim(), height: Math.round(node.getBoundingClientRect().height), color: getComputedStyle(node).color })));
  assert.deepEqual(rows.map(row => [row.label, row.height]), [['Allow once', 46], ['Always allow on acme.example', 46], ['Deny', 46]]);
  assert.equal(rows.at(-1).color, 'rgb(229, 115, 115)', 'Deny in the error colour (error.light)');
  assert.notEqual(rows[0].color, rows.at(-1).color);
  assert.equal(await page.locator('.h5-notice-dim').count(), 1);
  await page.touchscreen.tap(195, 600); // the dimming layer closes the opened banner
  await page.locator('.h5-notice-rows').waitFor({ state: 'detached', timeout: 5000 });

  // ── "Allow" on the card posts to this machine's route and shows "Allowed" ──
  await cardOf(page, 'ap_action_1').locator('[data-answer="allow_once"]').tap();
  await page.waitForFunction(() => [...document.querySelectorAll('.h5-notice-capsule .h5-notice-message')].some(node => node.textContent.trim() === 'Allowed'), null, { timeout: 5000 });
  assert.deepEqual(answers.at(-1), { path: '/api/browser-approvals/ap_action_1/answer', body: { answer: 'allow_once' } });

  // ── The next snapshot without the request takes the cards, the notice and the count back ──
  await pushEmpty(page, STREAM);
  await page.waitForFunction(() => !document.querySelector('.h5-browser-request'), null, { timeout: 5000 });
  await page.waitForFunction(() => !document.querySelector('.h5-notice-banner'), null, { timeout: 5000 });
  await page.waitForFunction(`${ATTENTION_LABEL} === 'Attention'`);
  assert.equal(await page.locator('.h5-attention-requests').count(), 0);
  await page.evaluate(() => window.H5UI.clearNotices());

  // ── Another answer won: "Already answered" ──
  db.mode = 'lost';
  await push(page, STREAM, [actionRequest({ id: 'ap_action_2' })]);
  await cardOf(page, 'ap_action_2').waitFor();
  await cardOf(page, 'ap_action_2').locator('[data-answer="allow_once"]').tap();
  await page.waitForFunction(() => [...document.querySelectorAll('.h5-notice-capsule .h5-notice-message')].some(node => node.textContent.trim() === 'Already answered'), null, { timeout: 5000 });
  assert.deepEqual(answers.at(-1), { path: '/api/browser-approvals/ap_action_2/answer', body: { answer: 'allow_once' } });
  await pushEmpty(page, STREAM);
  await gone(page, `${SHEET} .h5-browser-request[data-request-id="ap_action_2"]`);
  await page.evaluate(() => window.H5UI.clearNotices());

  // ── An answer for a request that is gone: "This request is gone" ──
  db.mode = 'gone';
  await push(page, STREAM, [actionRequest({ id: 'ap_action_3' })]);
  await cardOf(page, 'ap_action_3').waitFor();
  await cardOf(page, 'ap_action_3').locator('[data-answer="allow_once"]').tap();
  await page.waitForFunction(() => [...document.querySelectorAll('.h5-notice-capsule .h5-notice-message')].some(node => node.textContent.includes('This request is gone')), null, { timeout: 5000 });
  await pushEmpty(page, STREAM);
  await gone(page, `${SHEET} .h5-browser-request[data-request-id="ap_action_3"]`);
  await page.evaluate(() => window.H5UI.clearNotices());

  // ── A request of a linked engine answers through this Client's proxy, and its card goes with its snapshot ──
  db.mode = 'won';
  await page.waitForFunction(() => window.activityStream.open('/api/remote-servers/7/terminal-activity/stream'), null, { timeout: 8000 });
  await push(page, REMOTE_STREAM, [remoteRequest()]);
  await cardOf(page, 'ap_remote_1').waitFor({ timeout: 8000 });
  await page.waitForFunction(`${ATTENTION_LABEL} === 'Attention (1)'`);
  const remoteCard = await cardText(cardOf(page, 'ap_remote_1'));
  assert.equal(remoteCard.title, 'Allow Claude to click “Send invoice”?');
  assert.match(remoteCard.meta, /^Browser · claude-2 · Deploy site · K01 · /);
  await cardOf(page, 'ap_remote_1').locator('[data-answer="allow_once"]').tap();
  await page.waitForFunction(() => [...document.querySelectorAll('.h5-notice-capsule .h5-notice-message')].some(node => node.textContent.trim() === 'Allowed'), null, { timeout: 5000 });
  assert.deepEqual(answers.at(-1), { path: '/api/remote-servers/7/browser-approvals/ap_remote_1/answer', body: { answer: 'allow_once' } });
  await pushEmpty(page, REMOTE_STREAM);
  await gone(page, `${SHEET} .h5-browser-request[data-request-id="ap_remote_1"]`);
  await page.waitForFunction(`${ATTENTION_LABEL} === 'Attention'`);

  assert.deepEqual(pageErrors, []);
  await context.close();
}

async function chinese(browser) {
  const { context, page } = await openPage(browser, { viewport: { width: 390, height: 844 }, zh: true });
  await waitTasks(page, true);
  await push(page, STREAM, [actionRequest()]);
  await page.locator('.h5-notice-banner').first().waitFor();
  await settle(page);
  assert.equal(unmarked(await page.locator('.h5-notice-banner .h5-notice-title').first().textContent()), '\u9700\u8981\u4f60 \u00b7 FIX LOGIN');
  await openPanel(page, 'tap');
  await cardOf(page, 'ap_action_1').waitFor();
  assert.equal((await cardText(cardOf(page, 'ap_action_1'))).title, '\u5141\u8bb8 Claude \u70b9\u51fb\u201cSend invoice\u201d\u5417\uff1f');
  const labels = await buttonsOf(cardOf(page, 'ap_action_1'));
  assert.deepEqual(labels.map(button => button.label), ['\u62d2\u7edd', '\u59cb\u7ec8\u5141\u8bb8', '\u5141\u8bb8'], 'the card buttons are translated');
  assert.deepEqual(pageErrors, []);
  await context.close();
}

async function computer(browser) {
  const { context, page } = await openPage(browser, { viewport: { width: 1440, height: 900 }, touch: false });
  await waitTasks(page, false);
  await push(page, STREAM, [actionRequest()]);
  const card = page.locator('.h5-notice-card').first();
  await card.waitFor();
  await settle(page);
  assert.match(await card.locator('.h5-notice-message').textContent(), /^claude-1 wants to click “Send invoice” on acme\.example\. Refused in \d+:\d\d\.$/, 'the computer notice carries the time left');
  await card.hover();
  await page.waitForTimeout(300);
  const buttons = await card.locator('.h5-notice-action-button').evaluateAll(nodes => nodes.map(node => ({ label: node.textContent.trim(), contained: node.classList.contains('MuiButton-contained') })));
  assert.deepEqual(buttons, [{ label: 'Deny', contained: false }, { label: 'Always allow', contained: false }, { label: 'Allow once', contained: true }], 'the filled one is last');
  assert.deepEqual(pageErrors, []);
  await context.close();
}

async function inSession(browser, { viewport, touch }) {
  const { context, page, answers } = await openPage(browser, { viewport, touch });
  await waitTasks(page, touch);
  await page.evaluate(() => window.H5UI.actions.openTerminalLink({ sourceKey: 'local', taskId: 1, terminalId: 't2' }));
  await page.waitForFunction(() => { const target = window.H5UI.get().shownTarget; return target && target.sourceKey === 'local' && String(target.taskId) === '1' && target.terminalId === 't2'; }, null, { timeout: 8000 });
  const spot = page.locator('#h5-session-request');
  await push(page, STREAM, [actionRequest({ terminal_id: 't9', id: 'ap_elsewhere' })]);
  await settle(page);
  assert.equal(await spot.count(), 0, 'a request of another terminal has no card in this session');
  await page.locator('.h5-notice-banner, .h5-notice-card').first().waitFor({ timeout: 8000 }); // it has its notice
  await push(page, STREAM, [siteRequest({ created_at: Date.now() - 5000 }), actionRequest()]);
  await spot.locator('.h5-ask-card[data-request-id="ap_site_1"]').waitFor({ timeout: 8000 });
  assert.equal((await spot.locator('.h5-ask-count').textContent()).trim(), '1 of 2');
  assert.deepEqual(await spot.locator('.h5-ask-button').evaluateAll(nodes => nodes.map(node => node.dataset.answer)), ['take_back', 'allow_once']);
  await settle(page);
  assert.equal(await page.locator('.h5-notice-banner, .h5-notice-card').count(), 0, 'the requests of the session on screen raise no notice: they have the card');
  await push(page, STREAM, [actionRequest()]);
  const card = spot.locator('.h5-ask-card[data-request-id="ap_action_1"]');
  await card.waitFor({ timeout: 8000 });
  assert.equal(await spot.locator('.h5-ask-count').count(), 0);
  assert.equal((await card.locator('.h5-ask-title').textContent()).trim(), 'Claude wants to click “Send invoice” in the browser');
  assert.deepEqual(await card.locator('.h5-ask-button').evaluateAll(nodes => nodes.map(node => node.textContent.trim())), ['Deny', 'Always allow on this site', 'Allow once']);
  if (touch) assert.ok((await card.locator('.h5-ask-button').evaluateAll(nodes => nodes.every(node => node.getBoundingClientRect().height >= 43.5))), '44px to touch');
  // A session with a question open waits for the person.
  await page.waitForFunction(() => (((window.H5UI.get().terminalActivity.local || {})[1]) || {}).t2 === 'accept', null, { timeout: 5000 });
  const box = await card.boundingBox();
  const bottom = await page.locator('#h5-bottom').boundingBox();
  assert.ok(box && bottom && box.y >= 0 && box.y + box.height <= bottom.y + 1, `the card is in view, above the bottom bar: ${JSON.stringify({ box, bottom })}`);
  await shot(page, `terminal-${touch ? 'phone' : 'computer'}.png`);
  await card.locator('.h5-ask-button[data-answer="allow_once"]').click();
  await page.waitForTimeout(200);
  assert.deepEqual(answers.map(a => [a.path, a.body]), [['/api/browser-approvals/ap_action_1/answer', { answer: 'allow_once' }]]);
  await pushEmpty(page, STREAM);
  await gone(page, '#h5-session-request');
  await page.waitForFunction(() => !(((window.H5UI.get().terminalActivity.local || {})[1]) || {}).t2, null, { timeout: 5000 });
  assert.deepEqual(pageErrors, []);
  await context.close();
}

// A request about a setting that a linked engine holds: buttons only when that engine offers the answer from here and its switch is on.
async function linkedSetting(browser, { viewport, touch }) {
  const settingRequest = linked => ({
    id: 'sr_1a2b', kind: 'setting', what: 'change', task_id: '5', terminal_id: 'r1', session: { name: 'claude-2', task_title: 'Deploy site', agent: 'claude' },
    title: 'Main engine', old_text: 'K01', new_text: 'T01', detail: '', engine_label: '', created_at: Date.now(), expires_at: Date.now() + 300000,
    answers: ['deny', 'allow_once'], linked_answer: linked,
  });
  const pushSetting = (page, requests) => page.waitForFunction(([url, list]) => window.activityStream && window.activityStream.push(url, { activity: {}, subagents: {}, waiting_kind: {}, setting_requests: list }), [REMOTE_STREAM, requests], { timeout: 8000 });
  for (const [name, capabilities, linked] of [['no capability', ['browser:approvals'], true], ['the switch off', ['setting-requests:answer'], false], ['offered', ['setting-requests:answer'], true]]) {
    const { context, page, answers } = await openPage(browser, { viewport, touch, capabilities });
    await waitTasks(page, touch);
    await page.waitForFunction(url => window.activityStream.open(url), REMOTE_STREAM, { timeout: 8000 });
    await pushSetting(page, [settingRequest(linked)]);
    if (touch) await openPanel(page, 'tap'); else await openPanel(page, 'click');
    const card = cardOf(page, 'sr_1a2b');
    await card.waitFor({ timeout: 8000 });
    if (name !== 'offered') {
      await settle(page);
      assert.match((await cardText(card)).body, /Answer on the own page of K01\./, name);
      assert.deepEqual(await buttonsOf(card), [], name);
    } else {
      await card.locator('.h5-browser-request-button[data-answer="allow_once"]').waitFor({ timeout: 8000 });
      assert.doesNotMatch((await cardText(card)).body, /own page/);
      assert.deepEqual((await buttonsOf(card)).map(button => button.answer), ['deny', 'allow_once']);
      await card.locator('[data-answer="allow_once"]').click();
      await page.waitForFunction(() => [...document.querySelectorAll('.h5-notice-capsule .h5-notice-message')].some(node => node.textContent.trim() === 'Allowed'), null, { timeout: 5000 });
      assert.deepEqual(answers.map(answer => [answer.path, answer.body]), [['/api/remote-servers/7/setting-requests/sr_1a2b/answer', { answer: 'allow_once' }]]);
      await pushEmpty(page, REMOTE_STREAM);
      await gone(page, `${SHEET} .h5-browser-request[data-request-id="sr_1a2b"]`);
    }
    assert.deepEqual(pageErrors, []);
    await context.close();
  }
}

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    await phone(browser);
    await chinese(browser);
    await computer(browser);
    await inSession(browser, { viewport: { width: 1440, height: 900 }, touch: false });
    await inSession(browser, { viewport: { width: 390, height: 844 }, touch: true });
    await linkedSetting(browser, { viewport: { width: 390, height: 844 }, touch: true });
    await linkedSetting(browser, { viewport: { width: 1440, height: 900 }, touch: false });
    console.log('attention browser requests browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });

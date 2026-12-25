// Settings → Connection → "Link a device" (scripts/h5-shell/ServiceLinks.jsx) and the linked rows of the device list (Engines.jsx) in real Chromium at 390px (touch), 320px (touch) and
// 1440px (mouse), against a mocked /api/service-links: the code dialog and its countdown, the localhost warning, the success state, the join form and its
// confirmation, every error text, the list states, unlink, the Engines row, the back gesture, and an older server (404) showing nothing.
// H5_SHOT_DIR=<dir> saves screenshots at 390px there.
const { chromium } = require('playwright');
const { openGroup: openSettingsGroup, engineAction, engineActions } = require('./settings-test-helper.cjs');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR;
const LONG_NAME = '\u4e00\u4e2a\u540d\u5b57\u975e\u5e38\u975e\u5e38\u957f\u7684\u5173\u8054\u670d\u52a1\u7528\u6765\u6d4b\u8bd5\u7a84\u5c4f\u5e55\u4e0a\u7684\u6362\u884c\u6548\u679c\u662f\u5426\u6b63\u5e38';
const pageErrors = [];

const link = (id, name, fields = {}) => ({ id, name, role: 'initiator', peer_url: null, online: true, state: 'online', remote_server_id: null, created_at: '2026-11-10T00:00:00Z', last_seen_at: null, ...fields });
const server = (id, name, fields = {}) => ({ id, name, base_url: `http://tunnel-${id}.invalid`, status: 'online', remote_version: '2.95.1', last_checked_at: null, last_error: null, ...fields });

async function openPage(browser, { width = 390, wide = false, origin = ORIGIN, model, clock = false }) {
  const context = await browser.newContext({ viewport: wide ? { width: 1440, height: 900 } : { width, height: 844 }, ...(wide ? {} : { isMobile: true, hasTouch: true }), ...(SHOTS ? { deviceScaleFactor: 3 } : {}) });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(() => {
    window.WebSocket = class { constructor() { this.readyState = 0; } send() {} close() { this.readyState = 3; } };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
    window.copied = [];
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copied.push(text); } }, configurable: true });
  });
  await page.route(`${origin}/**`, async route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const method = request.method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(pathname)) return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
    if (pathname === '/api/remote-servers') return json(model.servers);
    if (pathname === '/api/task-list/hidden-devices') {
      if (method === 'PUT') model.hidden = request.postDataJSON().hidden;
      return json({ hidden: model.hidden });
    }
    if (pathname === '/api/sign-in-handover/peers') return json({ instance_id: 'me', name: 'Me', accepting: true, peers: model.peers || [] });
    if (pathname === '/api/system/version') return json({ app_version: '2.95.1' });
    if (pathname === '/api/tasks') return json([{ id: 1, title: 'Alpha', status: 'doing' }]);
    if (pathname === '/api/task-groups') return json([{ key: 'doing', name: 'Doing', sort_order: 1 }]);
    if (pathname === '/api/tasks/terminal-activity' || pathname === '/api/tasks/terminal-subagents') return json({});
    if (/^\/api\/tasks\/\d+\/terminals$/.test(pathname)) return json([]);
    if (pathname.startsWith('/api/service-links')) {
      model.calls.push({ method, pathname, body: request.postData() ? JSON.parse(request.postData()) : undefined });
      if (model.unsupported) return json({ error: 'Not found' }, 404);
      if (pathname === '/api/service-links' && method === 'GET') return json({ links: model.links, supported: true });
      if (pathname === '/api/service-links/code') return json({ code: '123456', expires_in_seconds: model.expires }, 201);
      if (pathname === '/api/service-links/join') {
        if (model.joinError) return json({ error: model.joinError }, 400);
        const made = link('new-join', 'Joined box', { role: 'joiner', peer_url: 'http://10.0.0.9:4000', remote_server_id: 42 });
        model.links.push(made);
        model.servers.push(server(42, 'Joined box', { instance_id: 'inst-42' }));
        return json(made, 201);
      }
      const one = pathname.match(/^\/api\/service-links\/([^/]+)$/);
      if (one && method === 'DELETE') {
        const gone = model.links.find(item => item.id === one[1]);
        model.links = model.links.filter(item => item !== gone);
        model.servers = model.servers.filter(item => item.id !== gone.remote_server_id);
        return route.fulfill({ status: 204 });
      }
    }
    return json({ error: 'not mocked' }, 404);
  });
  if (clock) await page.clock.install(); // time runs normally; the polling windows run the page's own timers ahead instead of sleeping
  await page.goto(`${origin}/h5`);
  await page.waitForFunction(() => window.H5UI && window.H5UI.actions.enginesChanged && window.H5UI.get().sources.length > 0); // the engine selector has been read
  return { context, page };
}

const newModel = (fields = {}) => ({ links: [], servers: [], calls: [], hidden: [], expires: 600, unsupported: false, joinError: null, ...fields });

function helpers(page, wide) {
  const press = locator => (wide ? locator.click() : locator.tap());
  const settled = () => page.waitForFunction(() => !document.getAnimations().some(animation => animation.playState === 'running' && animation.effect.getComputedTiming().iterations !== Infinity));
  const openSettings = async () => { await page.evaluate(() => window.H5UI.set({ settingsOpen: true })); await page.locator('#h5-settings').waitFor({ state: 'visible' }); await settled(); };
  // "engines" (the device list) and "service-links" (Link a device) are both in the Devices group: a group that is already open stays open.
  const openGroup = async part => {
    const id = { engines: 'connection', 'service-links': 'connection' }[part] || part;
    await openSettingsGroup(page, id);
    if (part === 'service-links') { await page.locator('#h5-sec-link').waitFor(); await page.locator('#h5-sec-link').scrollIntoViewIfNeeded(); }
  };
  // Press a control inside the moving sheet: wait until it has stopped first, so a tap cannot land beside it.
  const tap = async selector => { const target = page.locator(selector); await target.scrollIntoViewIfNeeded(); await settled(); await press(target); };
  const shot = async name => { if (SHOTS) { await settled(); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };
  return { press, tap, settled, openSettings, openGroup, shot };
}

// Nothing sticks out of the screen, and every button is a real target on a touch screen.
async function assertFits(page, label, touch) {
  const result = await page.evaluate(() => {
    const dialog = [...document.querySelectorAll('.MuiDialog-root')].at(-1);
    const scope = dialog || document.querySelector('#h5-settings');
    const inner = document.documentElement.clientWidth;
    const outside = [...scope.querySelectorAll('*')].filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > inner + 0.5 || r.left < -0.5); }).map(el => el.id || el.className || el.tagName);
    const small = [...scope.querySelectorAll('button')].filter(el => el.getBoundingClientRect().width > 0).map(el => { const r = el.getBoundingClientRect(); return { id: el.id || el.className, width: r.width, height: r.height }; }).filter(item => item.height < 44 || item.width < 44);
    return { outside, small };
  });
  assert.deepEqual(result.outside, [], `${label}: nothing is wider than the screen`);
  if (touch) assert.deepEqual(result.small, [], `${label}: every button is at least 44px`);
}

async function testOldServer(browser) {
  const model = newModel({ unsupported: true });
  const { context, page } = await openPage(browser, { model });
  const { openSettings, openGroup } = helpers(page, false);
  await openSettings();
  await openGroup('engines');
  await page.waitForFunction(() => performance.getEntriesByType('resource').some(entry => entry.name.endsWith('/api/service-links') && entry.responseEnd > 0));
  await page.locator('#h5-engine-empty').waitFor();
  assert.equal(await page.locator('#h5-link-generate, #h5-link-join').count(), 0, 'an older server has no rows that add a link');
  model.servers.push(server(7, 'Plain'));
  await page.evaluate(() => window.H5UI.actions.closeSettings()); // the list is read when the group opens
  await page.locator('#h5-settings').waitFor({ state: 'hidden' });
  await openSettings();
  await openGroup('engines');
  await page.locator('.h5-engine-row[data-engine="7"]').waitFor();
  assert.ok((await engineActions(page, 7)).includes('h5-engine-edit'), 'a normal Engine keeps Edit connection');
  assert.equal(await page.locator('.h5-engine-linked').count(), 0);
  await context.close();
}

async function testCode(browser) {
  const model = newModel({ links: [link('old', 'Existing')] });
  const { context, page } = await openPage(browser, { model, clock: true });
  const { tap, openSettings, openGroup, shot, settled } = helpers(page, false);
  await openSettings();
  await openGroup('service-links');
  await page.locator('.h5-link-row[data-link="old"]').waitFor();
  await shot('group');
  await tap('#h5-link-generate');
  await page.locator('#h5-link-code').waitFor();
  assert.equal(await page.locator('#h5-link-code').innerText(), '123 456', 'the six digits are grouped for reading');
  assert.equal(await page.locator('#h5-link-address').innerText(), ORIGIN);
  assert.equal(await page.locator('#h5-link-address-warning').count(), 0, 'a real address has no warning');
  assert.match(await page.locator('#h5-link-code-dialog').innerText(), /On the other service, open Settings → Engines → Join another service \(Settings → Connection → Link a device on older versions\) and enter this address and code\./);
  await tap('#h5-link-copy');
  await page.waitForFunction(() => window.copied.length === 1);
  assert.deepEqual(await page.evaluate(() => window.copied), [`${ORIGIN} 123456`], 'Copy gives the address and the code in one line, the code without a space');
  assert.equal((await page.locator('#h5-link-copy').innerText()).toLowerCase(), 'copied');
  // The countdown is live: it moves on by itself.
  const first = await page.locator('#h5-link-countdown').innerText();
  assert.match(first, /^Valid for (10:00|9:5\d)$/);
  await page.waitForFunction(text => document.querySelector('#h5-link-countdown').textContent !== text, first);
  // The list is read before the code is made, and only while the dialog is open.
  const posted = model.calls.findIndex(call => call.pathname === '/api/service-links/code');
  assert.ok(model.calls.slice(0, posted).some(call => call.method === 'GET'), 'the list is read first');
  await shot('code');
  await assertFits(page, 'code dialog 390', true);
  // The other service uses the code: an old link does not count, a new one does.
  const reads = () => model.calls.filter(call => call.method === 'GET').length;
  const before = reads();
  await page.clock.runFor(3300); // the page's poll of the list (every 3 s) runs on the page clock
  assert.ok(reads() > before, 'the list is polled while the dialog is open');
  assert.equal(await page.locator('#h5-link-code-done').count(), 0, 'a link that existed before is not a success');
  model.links.push(link('fresh', LONG_NAME, { remote_server_id: 9 }));
  model.servers.push(server(9, LONG_NAME));
  await page.clock.runFor(3100); // the next poll
  await page.locator('#h5-link-code-done').waitFor({ timeout: 6000 });
  assert.match(await page.locator('#h5-link-code-done').innerText(), new RegExp(`Linked: ${LONG_NAME}`));
  assert.equal(await page.locator('#h5-link-code').count(), 0, 'the code is gone after the success');
  await shot('code-success');
  await page.waitForFunction(() => window.H5UI.get().sources.some(item => item.key === 'remote:9'));
  await page.locator('.h5-link-row[data-link="fresh"]').waitFor();
  await tap('#h5-link-code-close');
  await page.locator('#h5-link-code-dialog').waitFor({ state: 'detached' });
  await settled();
  // Closed: no more reads.
  const closed = reads();
  await page.clock.runFor(3500); // longer than a poll: the page clock runs its timers
  assert.equal(reads(), closed, 'nothing is polled after the dialog closed');
  // The code runs out: copy is off and a new code can be made.
  model.expires = 2;
  await tap('#h5-link-generate');
  await page.locator('#h5-link-code').waitFor();
  await page.waitForFunction(() => /The code expired/.test(document.querySelector('#h5-link-countdown').textContent), null, { timeout: 5000 });
  assert.equal(await page.locator('#h5-link-copy').isDisabled(), true, 'an expired code cannot be copied');
  model.expires = 600;
  const codes = model.calls.filter(call => call.pathname === '/api/service-links/code').length;
  await tap('#h5-link-code-new');
  await page.waitForFunction(() => /Valid for/.test(document.querySelector('#h5-link-countdown')?.textContent || ''));
  assert.equal(model.calls.filter(call => call.pathname === '/api/service-links/code').length, codes + 1, 'New code asks for one more code');
  // The back gesture closes the dialog and leaves the sheet open.
  await settled();
  await page.goBack();
  await page.locator('#h5-link-code-dialog').waitFor({ state: 'detached', timeout: 3000 });
  assert.equal(await page.locator('#h5-settings').isVisible(), true, 'back closes only the dialog');
  await context.close();
}

async function testLocalhostWarning(browser) {
  for (const origin of ['http://localhost:4599', 'http://127.0.0.1:4599']) {
    const model = newModel();
    const { context, page } = await openPage(browser, { model, origin });
    const { tap, openSettings, openGroup, shot } = helpers(page, false);
    await openSettings();
    await openGroup('service-links');
    await tap('#h5-link-generate');
    await page.locator('#h5-link-address-warning').waitFor();
    assert.equal(await page.locator('#h5-link-address').innerText(), origin);
    assert.match(await page.locator('#h5-link-address-warning').innerText(), /will not be able to reach this address.*an address it can reach/);
    const colours = await page.evaluate(() => [getComputedStyle(document.querySelector('#h5-link-address-warning')).color, getComputedStyle(document.querySelector('#h5-link-address')).color]);
    assert.notEqual(colours[0], colours[1], `the warning stands out from the text around it: ${colours}`);
    if (origin.includes('localhost')) await shot('code-localhost');
    await context.close();
  }
}

const ERRORS = [
  ['CONFIRM_REQUIRED', /Accept the warning/],
  ['INVALID_CODE', /wrong or has expired\. Generate a new code on the other service/],
  ['SELF_LINK', /address of this service/],
  ['ALREADY_LINKED', /already linked/],
  ['LINK_UNSUPPORTED', /does not support linking/],
  ['LINK_UNREACHABLE', /This service itself must be able to reach the address you entered/],
  ['SOME_NEW_CODE', /Something went wrong \(SOME_NEW_CODE\)\./],
];

async function testJoin(browser) {
  const model = newModel();
  const { context, page } = await openPage(browser, { model });
  const { press, tap, openSettings, openGroup, shot, settled } = helpers(page, false);
  await openSettings();
  await openGroup('service-links');
  await page.locator('#h5-engine-empty').waitFor();
  await tap('#h5-link-join');
  await page.locator('#h5-link-url').waitFor();
  await settled();
  const code = page.locator('#h5-link-code-input');
  const send = page.locator('#h5-link-join-send');
  assert.deepEqual(await code.evaluate(el => [el.inputMode, el.autocomplete, el.type]), ['numeric', 'one-time-code', 'text']);
  // One dialog: the title, the address with its helper, the code, "More" with the port folded away, the warning as plain text, Cancel and Link services.
  assert.equal(await page.locator('#h5-link-join-dialog-title').innerText(), 'Link a device');
  assert.match(await page.locator('#h5-link-join-dialog').innerText(), /The address shown on the other device/);
  assert.equal(await page.locator('#h5-link-port').isVisible(), false, 'the port is folded under More');
  assert.equal(await page.locator('#h5-link-more').getAttribute('aria-expanded'), 'false');
  assert.equal(await page.locator('#h5-link-warning').innerText(), 'The two devices will be able to open each other’s tasks and terminals.');
  assert.deepEqual(await page.locator('#h5-link-join-dialog .MuiDialogActions-root button').allInnerTexts(), ['Cancel', 'Link services']);
  assert.equal(await send.isDisabled(), true, 'nothing to send yet');
  // The address takes host, host:port or a full URL; the port is under More.
  await page.locator('#h5-link-url').fill('http://10.0.0.9');
  await tap('#h5-link-more');
  await page.locator('#h5-link-port').waitFor({ state: 'visible' });
  await page.locator('#h5-link-port').fill('4000');
  // The port is a text field (the mouse wheel must not change a number field) that keeps digits only.
  const port = page.locator('#h5-link-port');
  assert.deepEqual(await port.evaluate(el => [el.type, el.inputMode]), ['text', 'numeric']);
  await port.fill('4a0 00');
  assert.equal(await port.inputValue(), '4000');
  await code.fill('12345');
  assert.equal(await send.isDisabled(), true, 'five digits are not enough');
  await code.fill('12345a');
  assert.equal(await send.isDisabled(), true, 'a letter is not a digit');
  // A pasted code keeps none of its spaces or dashes, and the field has no maxlength that would cut it first.
  const paste = async text => { await code.fill(''); await code.focus(); await page.keyboard.insertText(text); };
  await paste(' 123 456 ');
  await page.waitForFunction(() => document.querySelector('#h5-link-code-input').value === '123456');
  assert.equal(await send.isDisabled(), false, 'six digits can be sent');
  // What Copy of the other side made ("<address> <code>") pasted into either field fills both.
  const pasteLine = async (field, text) => {
    await page.evaluate(([selector, value]) => {
      const input = document.querySelector(selector);
      input.focus();
      const data = new DataTransfer();
      data.setData('text/plain', value);
      input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, [field, text]);
  };
  await pasteLine('#h5-link-url', '192.168.1.20:14002 482916');
  await page.waitForFunction(() => document.querySelector('#h5-link-url').value === '192.168.1.20:14002' && document.querySelector('#h5-link-code-input').value === '482916');
  await code.fill('');
  await pasteLine('#h5-link-code-input', 'http://10.0.0.5:14002 777 888');
  await page.waitForFunction(() => document.querySelector('#h5-link-url').value === 'http://10.0.0.5:14002' && document.querySelector('#h5-link-code-input').value === '777888');
  assert.equal(await page.locator('#h5-link-port').inputValue(), '', 'the port is taken from the address');
  await page.locator('#h5-link-url').fill('http://10.0.0.9');
  await page.locator('#h5-link-port').fill('4000');
  await code.fill('123456');
  await shot('join');
  await assertFits(page, 'join form 390', true);
  // Link services sends at once: there is no second warning dialog.
  // Every error has its own text.
  for (const [error, expected] of ERRORS) {
    model.joinError = error;
    if (!(await code.inputValue())) await code.fill('123456');
    await press(send);
    await page.waitForFunction(text => new RegExp(text).test((document.querySelector('#h5-link-join-result') || {}).textContent || ''), expected.source);
    assert.equal(await page.locator('#h5-link-confirm').count(), 0, 'no second dialog');
    await settled();
    if (error === 'LINK_UNREACHABLE') { await shot('join-error'); }
    if (error === 'INVALID_CODE') {
      assert.doesNotMatch(await page.locator('#h5-link-join-result').innerText(), /try again|retry/i);
      assert.equal(await code.inputValue(), '', 'a wrong code is cleared: it cannot work again');
      assert.equal(await send.isDisabled(), true);
    }
  }
  const sent = model.calls.find(call => call.pathname.endsWith('/join'));
  assert.deepEqual(sent.body, { url: 'http://10.0.0.9', port: '4000', code: '123456', confirm: true });
  // Success: the same dialog says "Linked: <name>" and lists what to do next; the list and the engine selector follow.
  model.joinError = null;
  model.peers = [{ instance_id: 'inst-42', name: 'Joined box', online: true, supported: true, accepting: true, addresses: ['http://10.0.0.9:4000'] }];
  await page.locator('#h5-link-port').fill('');
  await page.waitForFunction(() => document.querySelector('#h5-link-port').value === '');
  await press(send);
  await page.locator('#h5-link-next').waitFor();
  assert.equal(await page.locator('#h5-link-join-dialog-title').innerText(), 'Linked: Joined box');
  await page.locator('#h5-link-next-sign-in').waitFor();
  assert.match(await page.locator('#h5-link-next-sign-in').innerText(), /^Sign in on Joined box too\s+Sign in$/, 'the row and its text button');
  assert.equal(await page.locator('#h5-link-next-show-input').isChecked(), true, 'the new device is shown in the task list, as today');
  await tap('#h5-link-next-show');
  await page.waitForFunction(() => !document.querySelector('#h5-link-next-show-input').checked);
  assert.deepEqual(model.hidden, ['remote:42'], 'the switch is the shared setting of the task list');
  await tap('#h5-link-next-show');
  await page.waitForFunction(() => document.querySelector('#h5-link-next-show-input').checked);
  assert.deepEqual(model.hidden, []);
  assert.equal(await page.locator('#h5-link-next-rules').count(), 0, 'no rules sync to set up: the shared rules come with the shared settings');
  assert.deepEqual(await page.locator('#h5-link-join-dialog .MuiDialogActions-root button').allInnerTexts(), ['Done']);
  await page.waitForFunction(() => window.H5UI.get().sources.some(item => item.key === 'remote:42'));
  await shot('join-done');
  await assertFits(page, 'after linking 390', true);
  // The switch is the shared "Show in task list" setting (hidden devices); the old line at the bottom of the card is gone.
  assert.equal(await page.locator('#h5-link-feedback').innerText().catch(() => ''), '');
  await page.locator('.h5-link-row[data-link="new-join"]').waitFor({ state: 'attached' });
  assert.match(await page.locator('.h5-link-row[data-link="new-join"] .h5-engine-linked').innerText(), /linked, joined with a code/);
  assert.deepEqual(model.calls.filter(call => call.pathname.endsWith('/join')).at(-1).body, { url: 'http://10.0.0.9', code: '123456', confirm: true }, 'without a port, no port is sent');
  // Done closes the dialog.
  await tap('#h5-link-join-done');
  await page.locator('#h5-link-join-dialog').waitFor({ state: 'detached' });
  await context.close();
}

// Every dialog fits at the narrowest phone and on a wide screen, where the join form is a normal dialog.
async function testDialogSizes(browser, options, label) {
  const model = newModel();
  const { context, page } = await openPage(browser, { ...options, model, origin: 'http://localhost:4599' });
  const { press, tap, openSettings, openGroup, settled } = helpers(page, Boolean(options.wide));
  await openSettings();
  await openGroup('service-links');
  await tap('#h5-link-generate');
  await page.locator('#h5-link-address-warning').waitFor();
  await settled();
  await assertFits(page, `code dialog ${label}`, !options.wide);
  await press(page.locator('#h5-link-code-close'));
  await page.locator('#h5-link-code-dialog').waitFor({ state: 'detached' });
  await tap('#h5-link-join');
  await page.locator('#h5-link-url').fill('http://10.0.0.9');
  await page.locator('#h5-link-code-input').fill('123456');
  await settled();
  await assertFits(page, `join form ${label}`, !options.wide);
  const box = await page.locator('#h5-link-join-dialog .MuiDialog-paper').boundingBox();
  if (options.wide) assert.ok(box.width < 1000, `${label}: the form is a normal dialog on a wide screen (${box.width})`);
  else assert.equal(Math.round(box.width), options.width - 32, `${label}: the dialog keeps the 16px margins of a phone`);
  await context.close();
}

async function testListAndEngines(browser, { width = 390, wide = false, shots = false } = {}) {
  const model = newModel({
    links: [
      link('on', LONG_NAME, { remote_server_id: 5 }),
      link('off', 'Offline box', { role: 'joiner', online: false, state: 'offline', peer_url: 'http://10.0.0.8', remote_server_id: 6 }),
      link('gone', 'Ended box', { online: false, state: 'revoked', remote_server_id: 8 }),
    ],
    servers: [server(5, LONG_NAME), server(6, 'Offline box', { status: 'offline', base_url: 'http://should-not-show.invalid' }), server(7, 'Plain engine'), server(8, 'Ended box', { status: 'offline' })],
  });
  const { context, page } = await openPage(browser, { model, width, wide });
  const { press, tap, openSettings, openGroup, shot, settled } = helpers(page, wide);
  const label = `${wide ? 'wide' : width}`;
  await openSettings();
  await openGroup('service-links');
  await page.locator('.h5-link-row[data-link="gone"]').waitFor();
  const row = id => page.locator(`.h5-link-row[data-link="${id}"]`);
  assert.deepEqual(await row('on').locator('.h5-engine-status, .h5-link-status').allInnerTexts(), ['Online'], label);
  assert.deepEqual(await row('off').locator('.h5-engine-status, .h5-link-status').allInnerTexts(), ['Offline'], label);
  assert.deepEqual(await row('gone').locator('.h5-link-status').allInnerTexts(), ['Revoked'], label);
  assert.match(await row('on').locator('.h5-engine-meta').innerText(), /linked, the code was made here/);
  assert.match(await row('off').locator('.h5-engine-meta').innerText(), /10\.0\.0\.8.*linked, joined with a code/);
  assert.match(await row('gone').locator('.h5-link-revoked').innerText(), /other service ended this link/);
  for (const [id, words] of [[8, 'Remove'], [5, 'Unlink']]) {
    await page.locator(`.h5-engine-row[data-engine="${id}"] .h5-engine-more`).click();
    const item = page.locator(`#h5-engine-menu-${id} .h5-engine-remove`);
    assert.equal(await item.innerText(), words, `the menu of row ${id}`);
    await page.keyboard.press('Escape');
    await item.waitFor({ state: 'detached' });
  }
  await assertFits(page, `list ${label}`, !wide);
  // The Engines list: linked rows have no edit, and their Remove leads to the Unlink confirmation.
  await openGroup('engines');
  const engine = id => page.locator(`.h5-engine-row[data-engine="${id}"]`);
  await engine(5).locator('.h5-engine-linked').waitFor();
  assert.equal(await engine(5).locator('.h5-engine-linked').innerText(), 'linked, the code was made here');
  assert.equal((await engineActions(page, 5)).includes('h5-engine-edit'), false, 'a linked row cannot be edited');
  assert.ok((await engineActions(page, 7)).includes('h5-engine-edit'), 'a normal row can');
  assert.equal(await engine(7).locator('.h5-engine-linked').count(), 0);
  assert.doesNotMatch(await engine(6).locator('.h5-engine-meta').innerText(), /should-not-show/, 'the address of a linked row is the link\'s');
  await settled();
  if (shots) await shot('engines');
  await assertFits(page, `engines ${label}`, !wide);
  // An offline tunnel Engine is in the selector, like any Engine.
  assert.ok((await page.evaluate(() => window.H5UI.get().sources.map(item => item.key))).includes('remote:6'), 'the offline linked Engine is in the selector');
  // Unlink from the Engines list.
  await engineAction(page, 5, 'h5-engine-remove');
  await page.locator('#h5-link-unlink-accept').waitFor();
  await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'h5-link-unlink-cancel', null, { timeout: 5000 }); // a destructive question starts on Cancel
  await settled();
  const text = await page.locator('#h5-link-unlink').innerText();
  assert.ok(text.includes('The two services will stop seeing each other.') && text.includes('Tasks and files on both stay where they are.'), `${label}: the confirmation says what happens: ${text}`);
  assert.ok(text.includes(LONG_NAME));
  if (shots) await shot('unlink-confirm');
  await assertFits(page, `unlink ${label}`, !wide);
  await press(page.locator('#h5-link-unlink-cancel'));
  await page.locator('#h5-link-unlink').waitFor({ state: 'detached' });
  await settled();
  assert.equal(model.calls.filter(call => call.method === 'DELETE').length, 0, 'Cancel deletes nothing');
  await engineAction(page, 5, 'h5-engine-remove');
  await page.locator('#h5-link-unlink-accept').waitFor();
  await settled();
  await press(page.locator('#h5-link-unlink-accept'));
  await page.locator('#h5-link-unlink').waitFor({ state: 'detached' });
  await engine(5).waitFor({ state: 'detached' });
  await row('on').waitFor({ state: 'detached' });
  await page.waitForFunction(() => !window.H5UI.get().sources.some(item => item.key === 'remote:5'));
  assert.match(await page.locator('#h5-engines-feedback').innerText(), /Unlinked/);
  // Unlink from the list, and Remove on a revoked row; both read the Engines list again.
  await engineAction(page, 6, 'h5-engine-remove');
  await page.locator('#h5-link-unlink-accept').waitFor();
  await settled();
  await press(page.locator('#h5-link-unlink-accept'));
  await row('off').waitFor({ state: 'detached' });
  await engine(6).waitFor({ state: 'detached' });
  await engineAction(page, 8, 'h5-engine-remove');
  await page.locator('#h5-link-unlink-accept').waitFor();
  await settled();
  assert.match(await page.locator('#h5-link-unlink').innerText(), /already ended this link/);
  await press(page.locator('#h5-link-unlink-accept'));
  await row('gone').waitFor({ state: 'detached' });
  await engine(8).waitFor({ state: 'detached' });
  assert.deepEqual(model.calls.filter(call => call.method === 'DELETE').map(call => call.pathname), ['/api/service-links/on', '/api/service-links/off', '/api/service-links/gone']);
  assert.equal(await page.locator('.h5-link-row').count(), 0, 'no link is left');
  await context.close();
}

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    await testOldServer(browser);
    await testCode(browser);
    await testLocalhostWarning(browser);
    await testJoin(browser);
    await testDialogSizes(browser, { width: 320 }, '320');
    await testDialogSizes(browser, { wide: true }, 'wide');
    await testListAndEngines(browser, { shots: true });
    await testListAndEngines(browser, { width: 320 });
    await testListAndEngines(browser, { wide: true });
    assert.deepEqual(pageErrors, [], 'no page errors');
    console.log('h5 service links: ok');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });

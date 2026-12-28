// The in-app notices in real Chromium ("In-app notices" in docs/design/toast.md). A phone (390px, touch): a banner for an event (tap opens, swipe up
// dismisses, a pull down or a long press expands it to the whole text and a list of actions), three events as a stack with "N more" that opens to a list,
// the capsule for feedback (Undo, the timers, an error that stays, a long info text that opens on a tap), a banner and a capsule together, the draft box
// keeping its focus when a notice arrives and when one is tapped, and reduced motion. A computer (1440px, pointer): cards at the top right with the close
// button and the actions shown by the pointer, no timer while the pointer is over them, the stack with Show less and Clear all, capsules at the top
// centre, Escape, and the roles (a notice is announced once). H5_SHOT_DIR=<dir> saves 2x screenshots.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { backCloses } = require('./h5-back-helper.cjs');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const pageErrors = [];
const LONG = 'A long note that does not fit on a single line of a phone and must open to be read in full, ending with the word omega';

async function openPage(browser, { viewport, touch, reducedMotion }) {
  const context = await browser.newContext({ viewport, ...(touch ? { isMobile: true, hasTouch: true } : {}), ...(reducedMotion ? { reducedMotion: 'reduce' } : {}), ...(process.env.H5_SHOT_DIR ? { deviceScaleFactor: 2 } : {}) });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(() => {
    window.sockets = []; // every socket the page opened, so a case can drop one and watch the page reconnect
    window.WebSocket = class {
      constructor() { window.sockets.push(this); this.readyState = 0; setTimeout(() => { this.readyState = 1; this.onopen?.(); this.onmessage?.({ data: '$ ' }); }, 0); /* a shell's prompt: the input row lies on it */ }
      send() {}
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
  });
  await page.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(url.pathname)) return route.fulfill({ contentType: TYPES[path.extname(url.pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', url.pathname)) });
    if (url.pathname === '/api/remote-servers') return json([]);
    if (url.pathname === '/api/tasks') return json([{ id: 1, title: 'Fix login', status: 'doing' }]);
    if (url.pathname === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (url.pathname === '/api/tasks/terminal-activity') return json({});
    if (url.pathname === '/api/tasks/terminal-subagents') return json({});
    if (url.pathname === '/api/tasks/1/terminals') return json([{ terminal_id: 'h5-default', title: 'Terminal 1' }]);
    return json({ error: 'not mocked' }, 404);
  });
  await page.clock.install(); // time runs normally; the checks of how long a notice stays jump over its duration instead of waiting it out
  await page.goto(`${ORIGIN}/h5`);
  await page.waitForFunction(() => Boolean(window.H5UI && window.H5UI.notify && window.H5UI.notifyEvent));
  return { context, page };
}

// An event: a reminder-like notice whose `open` counts in window.opened (by title).
const event = (page, title, message = '', extra = {}) => page.evaluate(([name, text, more]) => {
  window.opened = window.opened || [];
  return window.H5UI.notifyEvent({ title: name, message: text, kind: more.kind || 'attention', ...(more.type ? { type: more.type } : null), open: () => window.opened.push(name),
    ...(more.actions ? { actions: more.actions.map(label => ({ label, run: () => { window.ran = (window.ran || []).concat(`${name}:${label}`); } })) } : null) });
}, [title, message, extra]);
const feedback = (page, message, type = 'info', extra = {}) => page.evaluate(([text, kind, more]) => window.H5UI.notify(text, kind, { ...(more.undo ? { action: { label: 'Undo', run: () => { window.undone = (window.undone || 0) + 1; } } } : null), ...(more.two ? { actions: [{ label: 'Undo', run: () => {} }, { label: 'Add a reason', run: () => {} }] } : null) }), [message, type, extra]);
const live = page => page.evaluate(() => window.H5UI.get().notices.length);
const gone = (page, selector) => page.locator(selector).first().waitFor({ state: 'detached', timeout: 4000 });
const settle = page => page.waitForTimeout(450); // the entry animation
const rect = (page, selector, index = 0) => page.locator(selector).nth(index).evaluate(node => { const box = node.getBoundingClientRect(); return { x: box.x, y: box.y, width: box.width, height: box.height, right: box.right, bottom: box.bottom }; });
const noSideScroll = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
const shot = async (page, name) => { if (process.env.H5_SHOT_DIR) await page.screenshot({ path: path.join(process.env.H5_SHOT_DIR, `${name}.png`) }); };
const clearAll = page => page.evaluate(() => window.H5UI.clearNotices());

// A touch drag, finger by finger: CDP touch events make real pointer events.
async function drag(page, cdp, from, to, { steps = 6, hold = 0, pace = 0 } = {}) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x, y: from.y }] });
  if (hold) await page.waitForTimeout(hold);
  for (let step = 1; step <= steps; step += 1) {
    if (pace) await page.waitForTimeout(pace); // a slow finger: no flick
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + ((to.x - from.x) * step) / steps, y: from.y + ((to.y - from.y) * step) / steps }] });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

async function phone(browser) {
  const { context, page } = await openPage(browser, { viewport: { width: 390, height: 844 }, touch: true });
  const cdp = await context.newCDPSession(page);
  const banner = '.h5-notice-banner';
  const composer = '#h5-translate-input';
  await page.waitForSelector(composer, { state: 'attached' });
  // A phone starts with the task sheet open (no session is chosen, and no draft box then): open the session, so that the draft box can take the focus.
  await page.locator('.h5-task-item', { hasText: 'Fix login' }).tap();
  await page.locator('#h5-tasks .h5-terminal-list[aria-label="Fix login"] .h5-terminal-main').first().tap();
  await page.locator(composer).waitFor();
  await page.waitForFunction(() => !document.getElementById('h5-app').inert, null, { timeout: 5000 });

  // A banner: under the top edge with 8px side margins, 22px corners, the blurred material, a 38px icon tile, the title in semibold, the text, the time.
  await page.locator(composer).focus();
  await event(page, 'Needs you · ONCALL-CC', 'Claude needs your permission to run npm ci in SELF-ONCALL');
  await page.locator(banner).waitFor();
  await settle(page);
  await shot(page, 'phone-banner');
  const box = await rect(page, banner);
  assert.ok(box.y >= 8 && box.y < 16, `at the top: ${box.y}`);
  assert.ok(Math.abs(box.x - 8) < 1 && Math.abs(box.right - 382) < 1, `8px side margins: ${JSON.stringify(box)}`);
  const look = await page.locator(banner).evaluate(node => { const style = getComputedStyle(node); const tile = node.querySelector('.h5-notice-icon').getBoundingClientRect(); const title = node.querySelector('.h5-notice-title'); return { radius: style.borderTopLeftRadius, blur: style.backdropFilter || style.webkitBackdropFilter, tile: [tile.width, tile.height], weight: getComputedStyle(title).fontWeight, title: title.textContent, time: node.querySelector('.h5-notice-time').textContent, role: node.getAttribute('role'), text: node.querySelector('.h5-notice-message').textContent }; });
  assert.equal(look.radius, '22px');
  assert.match(look.blur, /blur/, 'the blurred material');
  assert.deepEqual(look.tile, [38, 38]);
  assert.ok(Number(look.weight) >= 600, 'semibold title');
  assert.equal(look.title, 'Needs you · ONCALL-CC');
  assert.equal(look.time, 'now');
  assert.equal(look.role, 'status');
  assert.ok(look.text.startsWith('Claude needs your permission'));
  // It never takes the focus, and the page beside it still gets its taps.
  assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), 'h5-translate-input', 'the draft box keeps the focus when a notice arrives');
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.h5-notices')).pointerEvents), 'none', 'the stack is click-through beside the notices');
  assert.ok(await page.evaluate(() => { const el = document.elementFromPoint(195, 400); return Boolean(el) && !el.closest('.h5-notices'); }), 'a tap below the banner reaches the page');
  assert.ok(await noSideScroll(page));

  // A tap opens what it is about, sends the banner away and leaves the focus in the draft box.
  await page.touchscreen.tap(box.x + 120, box.y + 30);
  await gone(page, banner);
  assert.deepEqual(await page.evaluate(() => window.opened), ['Needs you · ONCALL-CC']);
  assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), 'h5-translate-input', 'a tap on a notice keeps the focus in the draft box');

  // A swipe up sends it away without opening it.
  await event(page, 'Review · DOWN CODE MAIN', 'Finished: the retry tests pass.');
  await page.locator(banner).waitFor();
  await settle(page);
  let at = await rect(page, banner);
  await drag(page, cdp, { x: 195, y: at.y + 30 }, { x: 195, y: at.y - 40 });
  await gone(page, banner);
  assert.deepEqual(await page.evaluate(() => window.opened), ['Needs you · ONCALL-CC'], 'a swipe does not open');

  // A short pull springs back and the banner stays.
  await event(page, 'Failed · Nightly backup', 'The script exited with 2');
  await page.locator(banner).waitFor();
  await settle(page);
  at = await rect(page, banner);
  await drag(page, cdp, { x: 195, y: at.y + 30 }, { x: 195, y: at.y + 15 }, { steps: 3 });
  await page.waitForTimeout(500);
  assert.equal(await page.locator(banner).count(), 1);
  assert.ok(Math.abs((await rect(page, banner)).y - at.y) < 2, 'it springs back');
  await clearAll(page);

  // A pull down opens it: the whole text and the actions as rows of 46px, with a dimming layer that closes it on a tap.
  await event(page, 'Due now · Call the bank', 'Ask about the transfer limit and the new card. They close at 17:00, so call before the stand-up, not after it.', { actions: ['Open', 'Later', 'Done'] });
  await page.locator(banner).waitFor();
  await settle(page);
  const clamped = await page.locator(`${banner} .h5-notice-message`).evaluate(node => node.scrollHeight > node.clientHeight + 1);
  assert.ok(clamped, 'two lines before it is open');
  at = await rect(page, banner);
  await drag(page, cdp, { x: 195, y: at.y + 20 }, { x: 195, y: at.y + 90 });
  await page.locator('.h5-notice-rows').waitFor();
  await settle(page);
  await shot(page, 'phone-expanded');
  assert.equal(await page.locator(`${banner} .h5-notice-message`).evaluate(node => node.scrollHeight <= node.clientHeight + 1), true, 'the whole text');
  const rows = await page.locator('.h5-notice-rows .h5-notice-action-button').evaluateAll(nodes => nodes.map(node => [node.textContent, Math.round(node.getBoundingClientRect().height)]));
  assert.deepEqual(rows, [['Open', 46], ['Later', 46], ['Done', 46]]);
  assert.equal(await page.locator('.h5-notice-dim').count(), 1);
  await page.clock.fastForward(60000);
  await page.waitForTimeout(100);
  assert.equal(await page.locator(banner).count(), 1, 'an opened one stays');
  await page.locator('.h5-notice-rows [data-action="Later"]').tap();
  await gone(page, banner);
  assert.deepEqual(await page.evaluate(() => window.ran), ['Due now · Call the bank:Later'], 'a row runs its action');
  assert.equal(await page.locator('.h5-notice-dim').count(), 0);
  // The dimming layer closes an opened banner on a tap; a long press opens one too.
  await event(page, 'Link from ONCALL-OPEN', 'https://preview.example.dev/pr/42', { kind: 'link' });
  await page.locator(banner).waitFor();
  await settle(page);
  at = await rect(page, banner);
  await drag(page, cdp, { x: 195, y: at.y + 30 }, { x: 195, y: at.y + 30 }, { steps: 1, hold: 700 });
  await page.locator('.h5-notice-dim').waitFor();
  await page.touchscreen.tap(195, 600);
  await gone(page, banner);
  assert.equal(await page.locator('.h5-notice-dim').count(), 0);

  // The time of an event moves on.
  await event(page, 'Due now · Call the bank', 'Time');
  await page.locator(banner).waitFor();
  await page.clock.fastForward(61000 - 0);
  await page.waitForTimeout(100);
  await clearAll(page);

  // The timers: 5 seconds, 8 with actions.
  await event(page, 'Quick', 'plain');
  await page.locator(banner).waitFor();
  await page.clock.fastForward(4500);
  assert.equal(await page.locator(banner).count(), 1, 'still there before 5 seconds');
  await page.clock.fastForward(800);
  await gone(page, banner);
  await event(page, 'Slow', 'with actions', { actions: ['Open'] });
  await page.locator(banner).waitFor();
  await page.clock.fastForward(6000);
  assert.equal(await page.locator(banner).count(), 1, 'actions: still there after 6 seconds');
  await page.clock.fastForward(2500);
  await gone(page, banner);

  // Three events: the newest on top with the edges of two others behind it and "2 more"; a tap on the pill opens them as a list.
  await event(page, 'First event', 'one');
  await event(page, 'Second event', 'two');
  await event(page, 'Third event', 'three');
  await page.locator('.h5-notice-more').waitFor();
  await settle(page);
  await shot(page, 'phone-stack');
  assert.equal(await page.locator(banner).count(), 1);
  assert.equal(await page.locator(`${banner} .h5-notice-title`).textContent(), 'Third event');
  assert.equal(await page.locator('.h5-notice-edge').count(), 2);
  assert.equal(await page.locator('.h5-notice-more').textContent(), '2 more');
  assert.equal(await page.locator('.h5-notices [role="status"]').count(), 1, 'the edges are silent');
  await page.locator('.h5-notice-more').tap();
  await page.locator('.h5-notice-less').waitFor();
  await settle(page);
  await shot(page, 'phone-list');
  assert.deepEqual(await page.locator(`${banner} .h5-notice-title`).allTextContents(), ['Third event', 'Second event', 'First event']);
  assert.equal(await page.locator('.h5-notices [role="status"]').count(), 0, 'the list does not announce them again');
  await backCloses(page, '.h5-notice-less', banner); // the system's Back closes the list, the notices stay
  await page.locator('.h5-notice-more').tap();
  await page.locator('.h5-notice-less').waitFor();
  await settle(page);
  // Each banner of the list has its own swipe (aside) and tap.
  at = await rect(page, banner, 1);
  await drag(page, cdp, { x: 120, y: at.y + 30 }, { x: 320, y: at.y + 30 });
  await page.waitForFunction(() => document.querySelectorAll('.h5-notice-banner').length === 2);
  at = await rect(page, banner, 1);
  await page.touchscreen.tap(150, at.y + 30);
  await page.waitForFunction(() => window.opened.includes('First event'));
  await page.waitForFunction(() => window.H5UI.get().notices.length === 1);
  await clearAll(page);

  // An expired notice inside a stack leaves the stack: the oldest goes first.
  await event(page, 'Old one', 'x');
  await page.clock.fastForward(3000);
  await event(page, 'Middle one', 'y');
  await page.clock.fastForward(2200);
  await page.waitForFunction(() => window.H5UI.get().notices.length === 1);
  assert.equal(await page.locator(`${banner} .h5-notice-title`).textContent(), 'Middle one');
  await clearAll(page);

  // The capsule: one line, 44px, an icon, one action inside it; 3 seconds, 8 with an action; Undo runs once.
  await feedback(page, 'Copied', 'success');
  await page.locator('.h5-notice-capsule').waitFor();
  await settle(page);
  await shot(page, 'phone-capsule-copied');
  const capsule = await rect(page, '.h5-notice-capsule');
  assert.ok(Math.abs(capsule.height - 44) < 1, `44px high: ${capsule.height}`);
  assert.ok(Math.abs(capsule.x + capsule.width / 2 - 195) < 2, 'centred');
  assert.equal(await page.locator('.h5-notice-capsule').evaluate(node => getComputedStyle(node).borderTopLeftRadius), '22px');
  await page.clock.fastForward(3300);
  await gone(page, '.h5-notice-capsule');
  await feedback(page, 'Marked done: Renew the domain', 'success', { undo: true });
  await page.locator('.h5-notice-capsule .h5-notice-action-button').waitFor();
  await settle(page);
  await shot(page, 'phone-capsule-undo');
  assert.ok(Math.abs((await rect(page, '.h5-notice-capsule')).height - 44) < 1, 'still one line with the action');
  await page.clock.fastForward(6000);
  assert.equal(await page.locator('.h5-notice-capsule').count(), 1, 'with an action it stays longer than 3 seconds');
  await page.locator('.h5-notice-capsule .h5-notice-action-button').tap();
  await gone(page, '.h5-notice-capsule');
  assert.equal(await page.evaluate(() => window.undone), 1);
  assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), 'h5-translate-input', 'Undo does not take the focus');
  // Two actions make it two lines, both reachable.
  await feedback(page, 'Rejected: Update the lock file', 'info', { two: true });
  await page.locator('.h5-notice-capsule').waitFor();
  await settle(page);
  assert.deepEqual(await page.locator('.h5-notice-capsule .h5-notice-action-button').allTextContents(), ['Undo', 'Add a reason']);
  assert.ok((await rect(page, '.h5-notice-capsule')).height > 44, 'two lines');
  await clearAll(page);
  // A capsule with an action stays while a finger rests on it ("Deleting and undo" in docs/design/deleting-and-undo.md); after the finger lifts, the
  // time that was left runs on.
  await feedback(page, 'Chat deleted', 'info', { undo: true });
  await page.locator('.h5-notice-capsule').waitFor();
  await settle(page);
  const rest = await rect(page, '.h5-notice-capsule');
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: rest.x + 20, y: rest.y + rest.height / 2 }] });
  await page.clock.fastForward(30000);
  await page.waitForTimeout(100);
  assert.equal(await page.locator('.h5-notice-capsule').count(), 1, 'held while a finger rests on it');
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.clock.fastForward(8500);
  await gone(page, '.h5-notice-capsule');
  assert.equal(await page.evaluate(() => window.undone), 1, 'resting on it is not a tap on Undo');

  // An error is red, shows the whole text, has a close button, stays, and is replaced by a newer error only.
  await feedback(page, 'Could not save the task: K01 did not answer in time. Your edits are kept in the form: try Save again when the device is back.', 'error');
  await page.locator('.h5-notice-error').waitFor();
  await settle(page);
  await shot(page, 'phone-error');
  assert.equal(await page.locator('.h5-notice-error').getAttribute('role'), 'alert');
  assert.equal(await page.locator('.h5-notice-error .h5-notice-message > div').first().textContent(), 'Could not save the task');
  assert.match(await page.locator('.h5-notice-error').textContent(), /try Save again when the device is back/);
  await page.clock.fastForward(120000);
  await page.waitForTimeout(100);
  assert.equal(await page.locator('.h5-notice-error').count(), 1, 'an error stays');
  await feedback(page, 'Saved', 'success');
  await page.locator('.h5-notice-success').waitFor();
  assert.equal(await page.locator('.h5-notice-error').count(), 1, 'another kind of notice does not take it away');
  await clearAll(page);
  await feedback(page, 'First error', 'error');
  await feedback(page, 'Second error', 'error');
  await page.waitForFunction(() => document.querySelectorAll('.h5-notice-error').length === 1);
  assert.match(await page.locator('.h5-notice-error').textContent(), /Second error/);
  await page.locator('.h5-notice-error .h5-notice-close').tap();
  await gone(page, '.h5-notice-error');

  // A long info text is a two-line capsule that a tap opens (and holds).
  await feedback(page, LONG, 'info');
  const longText = page.locator('.h5-notice-capsule button[aria-expanded]');
  await longText.waitFor();
  assert.equal(await longText.getAttribute('aria-expanded'), 'false');
  assert.equal(await longText.evaluate(node => node.scrollHeight > node.clientHeight + 1), true, 'cut at two lines');
  await longText.tap();
  assert.equal(await longText.getAttribute('aria-expanded'), 'true');
  assert.match(await longText.textContent(), /omega$/);
  await page.clock.fastForward(30000);
  await page.waitForTimeout(100);
  assert.equal(await page.locator('.h5-notice-capsule').count(), 1, 'an opened one stays');
  await clearAll(page);

  // A banner and a capsule together: the capsule sits under the banner stack. Nothing overflows sideways.
  await event(page, 'Review · DOWN CODE MAIN', 'Finished');
  await feedback(page, 'Marked done: Renew the domain', 'success', { undo: true });
  await page.locator('.h5-notice-capsule').waitFor();
  await settle(page);
  await shot(page, 'phone-both');
  assert.ok((await rect(page, '.h5-notice-capsule')).y >= (await rect(page, banner)).bottom - 1, 'the capsule is under the banner');
  assert.ok(await noSideScroll(page));
  await clearAll(page);

  // A full-screen layer with an app bar (Settings, Learn, the Files sheet): a notice sits below the bar, never over its close button, an error that stays included; back at the
  // top of the page when the layer closes ("In-app notices" in docs/design/toast.md).
  await clearAll(page);
  for (const [open, bar, close] of [['openSettings', '#h5-settings .h5-layer-bar', '#h5-close-settings'], ['openLearn', '#h5-learn .h5-layer-bar', '#h5-learn-close'], ['openFiles', '#h5-files-sheet [data-layer-bar]', '#h5-files-close']]) { // the Files sheet is a top Drawer whose header is a marked box, not an app bar
    await page.evaluate(name => window.H5UI.actions[name](), open);
    await page.locator(bar).first().waitFor();
    await page.waitForTimeout(450);
    await feedback(page, 'Could not save the task: K01 did not answer in time.', 'error');
    await event(page, 'Review \u00b7 DOWN CODE MAIN', 'Finished');
    await page.locator('.h5-notice-error').waitFor();
    await page.locator(banner).waitFor();
    await settle(page);
    await page.waitForFunction(() => document.querySelector('.h5-notices-touch')?.dataset.belowBar === 'true');
    const barBox = await rect(page, bar);
    for (const selector of [banner, '.h5-notice-error']) assert.ok((await rect(page, selector)).y >= barBox.bottom, `${open}: ${selector} is below the app bar`);
    // Nothing covers the close button: the point at its centre belongs to the button.
    assert.equal(await page.evaluate(selector => { const box = document.querySelector(selector).getBoundingClientRect(); const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2); return Boolean(hit && hit.closest(selector)); }, close), true, `${open}: the close button is reachable`);
    await page.locator(close).tap();
    await page.locator(bar).first().waitFor({ state: 'hidden', timeout: 5000 }); // the Files sheet stays mounted, hidden
    await page.waitForFunction(() => document.querySelector('.h5-notices-touch')?.dataset.belowBar !== 'true');
    assert.ok((await rect(page, banner)).y < 20, `${open}: back at the top when the layer is closed`);
    await clearAll(page);
  }

  // The same text again replaces the capsule instead of piling up.
  await feedback(page, 'Copied', 'success');
  await feedback(page, 'Copied', 'success');
  assert.equal(await page.locator('.h5-notice-capsule').count(), 1);
  await context.close();
}

// A finger sweeps the notices away ("Phone (touch input)" in docs/design/toast.md): every capsule up, left or right, from its text or one of its buttons, and a
// phone's banner sideways. The ones with an action stay 8 seconds, so "gone at once" is the sweep and not the timer.
async function sweep(browser) {
  const { context, page } = await openPage(browser, { viewport: { width: 390, height: 844 }, touch: true });
  const cdp = await context.newCDPSession(page);
  const capsule = '.h5-notice-capsule';
  const banner = '.h5-notice-banner';
  const composer = '#h5-translate-input';
  await page.waitForSelector(composer, { state: 'attached' });
  await page.locator('.h5-task-item', { hasText: 'Fix login' }).tap();
  await page.locator('#h5-tasks .h5-terminal-list[aria-label="Fix login"] .h5-terminal-main').first().tap();
  await page.locator(composer).waitFor();
  await page.waitForFunction(() => !document.getElementById('h5-app').inert, null, { timeout: 5000 });
  await page.locator(composer).focus();
  const focused = () => page.evaluate(() => document.activeElement && document.activeElement.id);
  const shown = async selector => { await page.locator(selector).first().waitFor(); await settle(page); return rect(page, selector); };
  const goneAtOnce = (what) => page.waitForFunction(() => window.H5UI.get().notices.length === 0, null, { timeout: 1500 }).catch(() => assert.fail(`${what}: the notice is not swept away`));
  // From the middle of `selector`, by (dx, dy).
  const swipe = async (selector, dx, dy, options) => {
    const box = await rect(page, selector);
    const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await drag(page, cdp, from, { x: from.x + dx, y: from.y + dy }, options);
  };
  const undo = () => feedback(page, 'Chat deleted', 'info', { undo: true });
  const undone = () => page.evaluate(() => window.undone || 0);

  // Up, left and right; on the text and on Undo, which does not run.
  for (const [name, dx, dy] of [['up', 0, -60], ['left', -90, 0], ['right', 90, 0]]) {
    for (const start of [`${capsule} .h5-notice-message`, `${capsule} .h5-notice-action-button`]) {
      await undo();
      await shown(capsule);
      await swipe(start, dx, dy, { pace: 40 });
      await goneAtOnce(`${name} from ${start}`);
      await gone(page, capsule);
      assert.equal(await undone(), 0, `${name}: a swipe does not run Undo`);
      assert.equal(await focused(), 'h5-translate-input', `${name}: the draft box keeps the focus`);
    }
  }
  // A quick flick of less distance.
  await undo();
  await shown(capsule);
  await swipe(`${capsule} .h5-notice-message`, 30, 0, { steps: 1 });
  await goneAtOnce('a flick');
  await gone(page, capsule);
  // A tap on Undo still runs it, a small wobble of the finger included.
  await undo();
  await shown(capsule);
  await swipe(`${capsule} .h5-notice-action-button`, 3, 2, { steps: 1 });
  await gone(page, capsule);
  assert.equal(await undone(), 1, 'a tap runs Undo');
  assert.equal(await focused(), 'h5-translate-input');

  // A short slow drag (and a slow one downwards) springs back without running Undo; then the timer goes on.
  for (const [dx, dy] of [[28, 0], [0, -20], [0, 80]]) {
    await undo();
    const at = await shown(capsule);
    await swipe(`${capsule} .h5-notice-action-button`, dx, dy, { pace: 60 });
    await page.waitForTimeout(500);
    assert.equal(await page.locator(capsule).count(), 1, `(${dx}, ${dy}): it stays`);
    const back = await rect(page, capsule);
    assert.ok(Math.abs(back.x - at.x) < 2 && Math.abs(back.y - at.y) < 2, `(${dx}, ${dy}): it springs back`);
    assert.equal(await undone(), 1, `(${dx}, ${dy}): no click after a drag`);
    await page.clock.fastForward(8500);
    await gone(page, capsule);
  }
  // It follows the finger along its first axis, and waits while the finger is on it.
  await undo();
  const at = await shown(capsule);
  const middle = { x: at.x + at.width / 2, y: at.y + at.height / 2 };
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [middle] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: middle.x + 20, y: middle.y + 2 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: middle.x + 30, y: middle.y + 25 }] });
  await page.clock.fastForward(30000);
  await page.waitForTimeout(100);
  const held = await rect(page, capsule);
  assert.ok(Math.abs(held.x - at.x - 30) < 2 && Math.abs(held.y - at.y) < 2, `it follows along the first axis: ${JSON.stringify([at, held])}`);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  await page.clock.fastForward(8500);
  await gone(page, capsule); // a cancelled touch ends the hold

  // An error, one with two actions, a long text and the close button.
  await feedback(page, 'Could not save the task: K01 did not answer in time.', 'error');
  await shown('.h5-notice-error');
  await swipe('.h5-notice-error .h5-notice-message', -90, 0, { pace: 40 });
  await goneAtOnce('an error');
  await gone(page, capsule);
  await feedback(page, 'Could not save the task', 'error');
  await shown('.h5-notice-error');
  await swipe('.h5-notice-error .h5-notice-close', 0, -60, { pace: 40 });
  await goneAtOnce('from the close button');
  await gone(page, capsule);
  await feedback(page, 'Rejected: Update the lock file', 'info', { two: true });
  await shown(capsule);
  await swipe(`${capsule} .h5-notice-action-button`, 90, 0, { pace: 40 });
  await goneAtOnce('two actions');
  await gone(page, capsule);
  await feedback(page, LONG, 'info');
  await shown(capsule);
  await swipe(`${capsule} button[aria-expanded]`, 0, -60, { pace: 40 });
  await goneAtOnce('a long text');
  await gone(page, capsule);
  assert.equal(await focused(), 'h5-translate-input');

  // A banner goes sideways too, without opening; a sticky one springs back.
  for (const dx of [-90, 90]) {
    await event(page, 'Review · DOWN CODE MAIN', 'Finished');
    await shown(banner);
    await swipe(banner, dx, 0, { pace: 40 });
    await goneAtOnce(`a banner by ${dx}`);
    await gone(page, banner);
  }
  assert.deepEqual(await page.evaluate(() => window.opened || []), [], 'a swipe does not open');
  assert.equal(await focused(), 'h5-translate-input');
  await page.evaluate(() => window.H5UI.notifyEvent({ title: 'Update ready', message: 'Restart to use it', sticky: true, actions: [{ label: 'Open', run: () => {} }] }));
  const still = await shown(banner);
  for (const [dx, dy] of [[150, 0], [-150, 0], [0, -80]]) {
    await swipe(banner, dx, dy);
    await page.waitForTimeout(500);
    assert.equal(await page.locator(banner).count(), 1, 'a sticky notice stays');
    const back = await rect(page, banner);
    assert.ok(Math.abs(back.x - still.x) < 2 && Math.abs(back.y - still.y) < 2, 'and springs back');
  }
  await context.close();

  // Reduced motion: it follows the finger, then fades where it is instead of sliding out.
  const calm = await openPage(browser, { viewport: { width: 390, height: 844 }, touch: true, reducedMotion: true });
  const session = await calm.context.newCDPSession(calm.page);
  await feedback(calm.page, 'Chat deleted', 'info', { undo: true });
  await calm.page.locator(capsule).waitFor();
  await settle(calm.page);
  const box = await rect(calm.page, capsule);
  await calm.page.evaluate(selector => {
    window.left = [];
    const node = document.querySelector(selector);
    new MutationObserver(() => window.left.push([node.style.opacity, node.style.transform, node.style.transition])).observe(node, { attributes: true, attributeFilter: ['style'] });
  }, capsule);
  await drag(calm.page, session, { x: box.x + 30, y: box.y + 20 }, { x: box.x + 100, y: box.y + 20 }, { pace: 40 });
  await gone(calm.page, capsule);
  const last = (await calm.page.evaluate(() => window.left)).filter(([opacity]) => opacity === '0').pop();
  assert.ok(last, 'it fades out');
  assert.match(last[1], /^translate\(7\dpx(, 0px)?\)$/, `no slide: ${last[1]}`);
  assert.match(last[2], /^opacity/);
  await calm.context.close();
}

async function reduced(browser) {
  const { context, page } = await openPage(browser, { viewport: { width: 390, height: 844 }, touch: true, reducedMotion: true });
  const cdp = await context.newCDPSession(page);
  await event(page, 'Review · DOWN CODE MAIN', 'Finished');
  await page.locator('.h5-notice-banner').waitFor();
  const name = await page.locator('.h5-notice-banner').evaluate(node => getComputedStyle(node).animationName);
  const plain = await openPage(browser, { viewport: { width: 390, height: 844 }, touch: true });
  await event(plain.page, 'Review · DOWN CODE MAIN', 'Finished');
  await plain.page.locator('.h5-notice-banner').waitFor();
  const slide = await plain.page.locator('.h5-notice-banner').evaluate(node => getComputedStyle(node).animationName);
  assert.notEqual(name, slide, 'with reduced motion it fades instead of sliding');
  await plain.context.close();
  const at = await rect(page, '.h5-notice-banner');
  await drag(page, cdp, { x: 195, y: at.y + 30 }, { x: 195, y: at.y + 12 }, { steps: 2 });
  await page.waitForTimeout(100);
  assert.equal(await page.locator('.h5-notice-banner').evaluate(node => node.style.transition), 'none', 'no spring animation');
  await context.close();
}

async function computer(browser) {
  const { context, page } = await openPage(browser, { viewport: { width: 1440, height: 900 }, touch: false });
  const card = '.h5-notice-card';
  await event(page, 'Due now · Call the bank', 'Ask about the transfer limit and the new card.', { actions: ['Open', 'Later', 'Done'] });
  await event(page, 'Needs you · ONCALL-CC', 'Claude needs your permission to run npm ci in SELF-ONCALL');
  await page.locator(card).nth(1).waitFor();
  await settle(page);
  assert.equal(await page.locator('.h5-notice-banner').count(), 0, 'cards, not banners');
  assert.equal(await page.locator(`${card} .h5-notice-title`).first().textContent(), 'Needs you · ONCALL-CC', 'the newest on top');
  let box = await rect(page, card);
  assert.ok(Math.abs(box.width - 352) < 1, `352px wide: ${box.width}`);
  assert.ok(Math.abs(box.right - 1424) < 1, `at the right: ${box.right}`);
  assert.ok(box.y >= 48 && box.y < 90, `under the header: ${box.y}`);
  assert.equal(await page.locator(card).first().evaluate(node => getComputedStyle(node).borderTopLeftRadius), '16px');
  assert.match(await page.locator(card).first().evaluate(node => getComputedStyle(node).backdropFilter), /blur/);
  assert.equal(await page.locator(card).first().getAttribute('role'), 'status');
  await shot(page, 'computer-cards');
  // The close button and the actions show under the pointer; the buttons are real buttons in the tab order.
  const second = page.locator(card).nth(1);
  assert.equal(await second.locator('.h5-notice-close').evaluate(node => getComputedStyle(node).opacity), '0');
  assert.equal(await second.locator('button.h5-notice-action-button').count(), 3);
  assert.equal(await second.locator('button.h5-notice-action-button').first().evaluate(node => node.tabIndex), 0);
  const hover = await rect(page, card, 1);
  await page.mouse.move(hover.x + 100, hover.y + 20);
  await page.waitForTimeout(300);
  await shot(page, 'computer-hover');
  assert.equal(await second.locator('.h5-notice-close').evaluate(node => getComputedStyle(node).opacity), '1');
  assert.ok((await second.locator('.h5-notice-action-button').first().boundingBox()).height > 10, 'the actions show');
  const closeBox = await second.locator('.h5-notice-close').boundingBox();
  const cardBox = await second.boundingBox();
  assert.ok(closeBox.x < cardBox.x + 8 && closeBox.y < cardBox.y + 8, 'the close button is at the top left corner');
  // While the pointer is over the cards no timer runs; away from them the time that was left runs on (6 seconds, 10 with actions).
  await page.clock.fastForward(30000);
  await page.waitForTimeout(100);
  assert.equal(await page.locator(card).count(), 2, 'nothing leaves while the pointer is over the cards');
  await page.mouse.move(300, 500);
  await page.clock.fastForward(6500);
  await page.waitForFunction(() => document.querySelectorAll('.h5-notice-card').length === 1);
  await page.clock.fastForward(4500);
  await gone(page, card);
  // A click on a card opens what it is about; an action runs and closes it.
  await event(page, 'Review · DOWN CODE MAIN', 'Finished', { actions: ['Done'] });
  await page.locator(card).waitFor();
  await settle(page);
  box = await rect(page, card);
  await page.mouse.click(box.x + 150, box.y + 30);
  await gone(page, card);
  assert.ok((await page.evaluate(() => window.opened)).includes('Review · DOWN CODE MAIN'));
  await event(page, 'Review · UP CODE', 'Finished', { actions: ['Done'] });
  await page.locator(card).waitFor();
  await page.locator(card).hover();
  await page.locator('[data-action="Done"]').click();
  await gone(page, card);
  assert.ok((await page.evaluate(() => window.ran)).includes('Review · UP CODE:Done'));
  assert.ok((await page.evaluate(() => window.opened)).every(name => name !== 'Review · UP CODE'), 'an action does not also open the card');
  // A card that leaves while the pointer is over it (its action or its close button was clicked) gets no "mouse left" event from the browser:
  // the hold of the pointer must not outlive the card, or every later notice would stay for ever (the "Saved" that never went away).
  await feedback(page, 'Saved', 'success');
  await page.locator('.h5-notice-capsule').waitFor();
  await page.clock.fastForward(3500);
  await gone(page, '.h5-notice-capsule');
  await event(page, 'Review · CLOSE ME', 'Finished');
  await page.locator(card).waitFor();
  await page.locator(card).hover();
  await page.locator(`${card} .h5-notice-close`).click();
  await gone(page, card);
  await feedback(page, 'Saved', 'success');
  await page.locator('.h5-notice-capsule').waitFor();
  await page.clock.fastForward(3500);
  await gone(page, '.h5-notice-capsule');
  await page.mouse.move(300, 500);

  // The stack: three cards, then "N notices", which opens to the list with Show less and Clear all. The roles are not announced again.
  for (const n of [1, 2, 3, 4, 5]) await event(page, `Event ${n}`, `text ${n}`, { type: n === 5 ? 'error' : 'info' });
  await page.locator('.h5-notice-more').waitFor();
  await settle(page);
  assert.equal(await page.locator(card).count(), 3);
  assert.equal(await page.locator('.h5-notice-more').textContent(), '5 notices');
  assert.equal(await page.locator(`${card} .h5-notice-title`).first().textContent(), 'Event 5');
  assert.equal(await page.locator(card).first().getAttribute('role'), 'alert', 'a failed one is an alert');
  await page.locator('.h5-notice-more').click();
  await page.locator('.h5-notice-clear').waitFor();
  await settle(page);
  await shot(page, 'computer-list');
  assert.equal(await page.locator(card).count(), 5);
  assert.equal(await page.locator('.h5-notice-listhead').textContent(), '5 noticesShow lessClear all');
  // The three cards that were shown keep their element (and their role); the two that join the list are not announced again.
  assert.equal(await page.locator('[role="status"], [role="alert"]').count(), 3, 'the list does not announce the others again');
  await page.locator('.h5-notice-less').click();
  await page.waitForFunction(() => document.querySelectorAll('.h5-notice-card').length === 3);
  assert.equal(await page.locator('[role="status"], [role="alert"]').count(), 3, 'folding does not announce them again');
  await page.locator('.h5-notice-more').click();
  await page.locator('.h5-notice-clear').click();
  await page.waitForFunction(() => window.H5UI.get().notices.length === 0);

  // Capsules stay at the top centre; an error shows its whole text and stays.
  await feedback(page, 'Copied', 'success');
  await page.locator('.h5-notice-capsule').waitFor();
  await settle(page);
  const capsule = await rect(page, '.h5-notice-capsule');
  assert.ok(Math.abs(capsule.x + capsule.width / 2 - 720) < 2 && capsule.y < 20, `top centre: ${JSON.stringify(capsule)}`);
  await shot(page, 'computer-capsule');
  // A capsule with an action stays while the pointer is over it and while the keyboard focus is in it; away from it, the time that was left runs on.
  await clearAll(page);
  await feedback(page, 'Chat deleted', 'info', { undo: true });
  const undoCapsule = page.locator('.h5-notice-capsule', { hasText: 'Chat deleted' });
  await undoCapsule.waitFor();
  await settle(page);
  await undoCapsule.hover();
  await page.clock.fastForward(30000);
  await page.waitForTimeout(100);
  assert.equal(await undoCapsule.count(), 1, 'held under the pointer');
  await page.mouse.move(300, 500);
  await page.clock.fastForward(8500);
  await gone(page, '.h5-notice-capsule');
  await feedback(page, 'Chat deleted', 'info', { undo: true });
  await undoCapsule.waitFor();
  await undoCapsule.locator('.h5-notice-action-button').focus();
  await page.clock.fastForward(30000);
  await page.waitForTimeout(100);
  assert.equal(await undoCapsule.count(), 1, 'held while the focus is in it');
  await undoCapsule.locator('.h5-notice-action-button').blur();
  await page.clock.fastForward(8500);
  await gone(page, '.h5-notice-capsule');
  await feedback(page, 'Copied', 'success');
  await page.locator('.h5-notice-capsule').waitFor();
  await settle(page);
  await feedback(page, 'Could not link the device: Enter the address as host, host:port or a full URL, e.g. 192.168.1.20:14002', 'error');
  await page.locator('.h5-notice-error').waitFor();
  await page.clock.fastForward(60000);
  await page.waitForTimeout(100);
  assert.equal(await page.locator('.h5-notice-error').count(), 1, 'an error stays');

  // Escape closes the newest notice when nothing else is open, and belongs to a dialog when one is.
  await clearAll(page);
  await event(page, 'Older', 'a');
  await event(page, 'Newer', 'b');
  await page.locator(card).nth(1).waitFor();
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelectorAll('.h5-notice-card').length === 1);
  assert.equal(await page.locator(`${card} .h5-notice-title`).textContent(), 'Older', 'the newest went');
  await page.evaluate(() => { window.answered = window.H5UI.confirm({ title: 'A question', body: ['Sure?'] }); });
  await page.locator('.MuiDialog-root').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.MuiDialog-root').waitFor({ state: 'detached' });
  assert.equal(await page.locator(card).count(), 1, 'Escape went to the dialog, not to the notice');
  await page.keyboard.press('Escape');
  await gone(page, card);
  assert.ok(await noSideScroll(page));
  await context.close();
}

// Notices that go away by themselves (a key names the condition), a capsule under a full-screen layer's bar on a computer, and the notices in the
// accessibility tree while a dialog is open ("In-app notices" in docs/design/toast.md).
async function keyed(browser) {
  const { context, page } = await openPage(browser, { viewport: { width: 1440, height: 900 }, touch: false });
  await page.route(`${ORIGIN}/api/tasks/1/terminals`, route => route.fulfill({ contentType: 'application/json', body: JSON.stringify([{ terminal_id: 'h5-default', title: 'Terminal 1' }, { terminal_id: 'second', title: 'Terminal 2' }]) }));
  await page.reload();
  await page.waitForFunction(() => Boolean(window.H5UI && window.H5UI.notify));
  const dropSocket = () => page.evaluate(() => { const socket = window.sockets[window.sockets.length - 1]; socket.readyState = 3; socket.onclose({ code: 1006 }); return window.sockets.length; });
  const notices = () => page.evaluate(() => window.H5UI.get().notices.map(entry => ({ message: entry.message, key: entry.key, type: entry.type })));
  const openTerminal = async name => {
    if (!(await page.locator('#h5-tasks').isVisible())) await page.locator('#h5-open-tasks').click();
    const row = page.locator('#h5-tasks .h5-terminal-main', { hasText: name });
    if (!(await row.count())) await page.locator('.h5-task-item', { hasText: 'Fix login' }).click();
    await page.locator('#h5-tasks .h5-terminal-main', { hasText: name }).click();
  };
  await openTerminal('Terminal 1');
  await page.waitForFunction(() => window.sockets.length > 0 && window.sockets[window.sockets.length - 1].readyState === 1 && document.querySelector('.h5-xterm:not([hidden]) .xterm-rows'));
  await page.waitForTimeout(800);

  // "Not sent" goes when the same terminal's socket opens again.
  let count = await dropSocket();
  assert.equal(await page.evaluate(() => window.H5UI.actions.insertCommand('ls')), false);
  let list = await notices();
  assert.equal(list.length, 1);
  assert.match(list[0].key, /^terminal-offline:.+\|1\|h5-default$/, 'keyed by engine, task and terminal');
  assert.equal(list[0].message, 'Not sent: the terminal is not connected');
  await page.evaluate(() => window.H5UI.actions.insertCommand('ls')); // a second try: one notice, not two
  assert.equal((await notices()).length, 1, 'the same condition replaces itself');
  await page.waitForFunction(n => window.sockets.length > n && window.sockets[window.sockets.length - 1].readyState === 1, count, { timeout: 8000 }); // the retry
  await page.waitForFunction(() => window.H5UI.get().notices.length === 0);
  await page.locator('.h5-notice-error').waitFor({ state: 'detached' });

  // A failed save is an action of the person: it stays when the terminal comes back.
  count = await dropSocket();
  await page.evaluate(() => window.H5UI.actions.insertCommand('ls'));
  await feedback(page, 'Could not save the task: K01 did not answer in time.', 'error'); // an error replaces the earlier one, as it always did
  await page.waitForFunction(n => window.sockets.length > n && window.sockets[window.sockets.length - 1].readyState === 1, count, { timeout: 8000 });
  await page.waitForTimeout(300);
  list = await notices();
  assert.deepEqual(list.map(entry => entry.message), ['Could not save the task: K01 did not answer in time.'], 'the failed save stays');
  await clearAll(page);

  // Showing another session takes it back, though its own terminal is still down.
  await dropSocket();
  await page.evaluate(() => window.H5UI.actions.insertCommand('ls'));
  assert.equal((await notices()).length, 1);
  await openTerminal('Terminal 2');
  await page.waitForFunction(() => window.H5UI.get().notices.length === 0, null, { timeout: 4000 });

  // A computer's capsule and cards sit under the bar of a full-screen layer; no frame over the bar when the layer opens after the notice.
  await clearAll(page);
  await feedback(page, 'Could not save the task: K01 did not answer in time.', 'error');
  await event(page, 'Review \u00b7 DOWN CODE MAIN', 'Finished');
  await page.locator('.h5-notice-error').waitFor();
  await page.locator('.h5-notice-card').waitFor();
  await settle(page);
  assert.ok((await rect(page, '.h5-notice-error')).y < 20, 'at the top without a layer');
  await page.evaluate(() => {
    window.frames = [];
    const bar = () => document.querySelector('#h5-copy .MuiAppBar-root');
    const watch = () => {
      const box = bar() && bar().getBoundingClientRect();
      const notices = [...document.querySelectorAll('.h5-notice-error, .h5-notice-card')];
      if (box && box.height > 0) for (const node of notices) { const r = node.getBoundingClientRect(); if (r.height > 0 && r.top < box.bottom - 1) window.frames.push({ top: r.top, bar: box.bottom, cls: node.className }); }
      window.watching = requestAnimationFrame(watch);
    };
    watch();
    window.H5UI.set({ copyText: 'hello' });
  });
  await page.locator('#h5-copy .MuiAppBar-root').waitFor();
  await page.waitForTimeout(600);
  const barBox = await rect(page, '#h5-copy .MuiAppBar-root');
  for (const selector of ['.h5-notice-error', '.h5-notice-card']) assert.ok((await rect(page, selector)).y >= barBox.bottom, `${selector} is below the bar of the full-screen layer`);
  assert.deepEqual(await page.evaluate(() => window.frames), [], 'no frame with a notice over the bar');
  assert.equal(await page.locator('.h5-notices-capsules').getAttribute('data-below-bar'), 'true');

  // The notices are not inside an aria-hidden subtree while the dialog is open, and an error is an alert.
  const hidden = await page.evaluate(() => ['.h5-notice-error', '.h5-notice-card'].map(selector => { const node = document.querySelector(selector); return Boolean(node.closest('[aria-hidden="true"]')); }));
  assert.deepEqual(hidden, [false, false], 'not hidden from assistive technology');
  assert.equal(await page.evaluate(() => document.getElementById('h5-root').getAttribute('aria-hidden')), 'true', 'the page behind the dialog is hidden, as MUI does');
  assert.equal(await page.evaluate(() => Boolean(document.querySelector('.h5-notice-error').closest('#h5-root'))), false, 'drawn outside the page root');
  assert.equal(await page.locator('.h5-notice-error').getAttribute('role'), 'alert');
  assert.equal(await page.locator('.h5-notice-card').getAttribute('role'), 'status');
  await feedback(page, 'Another error while the dialog is open', 'error'); // announced when it arrives over the dialog
  assert.equal(await page.locator('.h5-notice-error').getAttribute('role'), 'alert');
  assert.equal(await page.evaluate(() => Boolean(document.querySelector('.h5-notice-error').closest('[aria-hidden="true"]'))), false);
  assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.closest('.h5-notices') !== null), false, 'the notices never take the focus');

  // The layer closes: back at the top.
  await page.evaluate(() => { cancelAnimationFrame(window.watching); window.H5UI.set({ copyText: null }); });
  await page.locator('#h5-copy').waitFor({ state: 'detached', timeout: 5000 });
  await page.waitForFunction(() => document.querySelector('.h5-notices-capsules')?.dataset.belowBar !== 'true');
  assert.ok((await rect(page, '.h5-notice-error')).y < 20, 'back at the top when the layer is closed');
  assert.equal(await page.evaluate(() => document.getElementById('h5-root').getAttribute('aria-hidden')), null);
  await context.close();
}

// A phone's navigation drawer is open: a banner and a capsule keep clear of its rail ("While the drawer is open" in docs/design/toast.md).
async function drawer(browser) {
  for (const width of [390, 320]) {
    const { context, page } = await openPage(browser, { viewport: { width, height: 667 }, touch: true });
    // A phone with no session to bring back starts on its drawer.
    await page.evaluate(() => window.H5UI.actions.closeTasks());
    await page.waitForFunction(() => !document.body.classList.contains('h5-tasks-open'));
    await event(page, 'Review · DOWN CODE MAIN', 'Finished the migration and wrote a long summary of everything that changed');
    await feedback(page, 'Saved the settings of this device and of every linked engine', 'error');
    await page.locator('.h5-notice-banner').waitFor();
    await settle(page);
    assert.ok((await rect(page, '.h5-notices-touch')).x <= 8, 'the banner spans the width while the drawer is closed');
    await page.evaluate(() => window.H5UI.actions.openTasks());
    await page.locator('#h5-drawer-rail').waitFor({ state: 'visible' });
    await page.waitForFunction(() => document.body.classList.contains('h5-tasks-open'));
    await page.waitForFunction(() => Math.round(document.querySelector('#h5-drawer-rail').getBoundingClientRect().left) === 0);
    const rail = await rect(page, '#h5-drawer-rail');
    for (const selector of ['.h5-notice-banner', '.h5-notice-capsule']) {
      const box = await rect(page, selector);
      assert.ok(box.x >= rail.right + 7.5, `${selector} starts right of the rail at ${width}px: ${box.x} / ${rail.right}`);
      assert.ok(box.right <= width - 7.5, `${selector} stays on the screen at ${width}px: ${box.right}`);
    }
    // Every item of the rail is the topmost element at its centre.
    const covered = await page.evaluate(() => [...document.querySelectorAll('#h5-drawer-rail button, #h5-drawer-rail a')].filter(el => el.getClientRects().length).filter(el => {
      const box = el.getBoundingClientRect();
      const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return !(top && (el.contains(top) || top.contains(el)));
    }).map(el => el.id || el.getAttribute('aria-label')));
    assert.deepEqual(covered, [], `no notice over the rail's items at ${width}px`);
    assert.ok(await noSideScroll(page));
    await shot(page, `drawer-open-${width}`);
    await page.evaluate(() => window.H5UI.actions.closeTasks());
    await page.waitForFunction(() => !document.body.classList.contains('h5-tasks-open'));
    assert.ok((await rect(page, '.h5-notices-touch')).x <= 8, 'back to the whole width when the drawer closes');
    await context.close();
  }
}

(async () => {
  if (process.env.H5_SHOT_DIR) fs.mkdirSync(process.env.H5_SHOT_DIR, { recursive: true });
  const browser = await chromium.launch();
  try {
    for (const [name, run] of [['phone', phone], ['sweeping notices away', sweep], ['reduced motion', reduced], ['computer', computer], ['keyed notices and layers', keyed], ['the drawer of a phone', drawer]]) {
      await run(browser);
      console.log(`ok ${name}`);
    }
    assert.deepEqual(pageErrors, [], 'no page errors');
    console.log('h5 notices browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });

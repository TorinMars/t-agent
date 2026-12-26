// Copy on select on the real page in Chromium, in touch mode (a phone, 390 px) and pointer mode (a computer, 1440 px). One rule for every copy
// from the terminal (public/js/terminal-clipboard.js), so a page selection and a program's OSC 52 copy cannot be told apart:
// - a double / triple tap (touch) or a finished mouse drag (pointer) copies at once and shows the bar copied ("Copied N characters"); Cmd+C gives no second bar;
// - a program's copy right after the user's own tap or click is written at once with the identical bar (split request, duplicate merged);
// - a program's copy without a gesture shows the bar with a one-line preview; Copy writes, Cancel does not, later output cannot replace it;
// - the bar hides by itself after 10 s (nothing written): a 3px aria-hidden countdown line along its bottom edge shrinks over those 10 s; a mouse
//   over the bar (pointer mode) or the keyboard focus inside it holds it past 10 s, and leaving starts the full 10 s and the line again;
// - a write the browser refuses shows the same bar ("Press Copy to finish copying", same DOM) for both sources, and its Copy writes; when that
//   fails too, one error notice; the same text from the page and the program within 2 s is one copy; replayed history never copies;
// - the bar's look: a filled blue bar (the theme's `notice` blue, white text at WCAG AA), the copy icon, a title line over the preview, a white
//   filled Copy and a text Cancel, inside the terminal box under the header; it slides in and pulses once, and not at all with reduced motion
//   (the countdown line is hidden then, and the bar still hides after 10 s);
//   at 320 px with a long text and the on-screen keyboard open it still fits, with 44 px buttons;
// - Translate (between Copy and Cancel): `translateFlow` below. A successful copy of text with a Latin letter (a page selection or a program's copy) shows the
//   bar `copied` ("Copied N characters", Translate / Dismiss) instead of the notice; other text keeps the notice.
// The page is served over https (routed), so the real clipboard API is used with granted permissions. H5_SHOT_DIR=<dir> saves screenshots of the bar.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'https://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const osc = text => `\x1b]52;c;${Buffer.from(text).toString('base64')}\x07`;

// WCAG relative luminance and contrast of two `rgb(...)` colours (getComputedStyle form).
const rgb = text => (text.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
const luminance = colour => { const [r, g, b] = rgb(colour).map(v => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
const SHOTS = process.env.H5_SHOT_DIR;
// Waits until the bar's slide-in and pulse (on the bar and its ::after) have finished, so boxes are measured at rest. The countdown line runs
// for the bar's whole life and is left out.
const settled = page => page.evaluate(() => Promise.all((document.querySelector('#h5-clipboard-bar')?.getAnimations({ subtree: true }) || [])
  .filter(animation => animation.animationName !== 'h5-clipboard-timer').map(animation => animation.finished)));
// The countdown line of the bar: its holder, its animation (the CSS name, duration, easing and progress) and its box against the bar's.
const timerLine = page => page.evaluate(() => {
  const bar = document.querySelector('#h5-clipboard-bar');
  const holder = bar.querySelector('.h5-clipboard-timer');
  const line = holder && holder.querySelector('.h5-clipboard-timer-line');
  if (!line) return null;
  const [animation] = line.getAnimations();
  const style = getComputedStyle(line);
  const box = line.getBoundingClientRect();
  const outer = bar.getBoundingClientRect();
  return {
    hidden: holder.getAttribute('aria-hidden'), display: getComputedStyle(holder).display, holding: bar.dataset.holding || null,
    name: style.animationName, duration: style.animationDuration, easing: style.animationTimingFunction, count: style.animationIterationCount,
    running: animation ? animation.playState : null, time: animation ? animation.currentTime : null, total: animation ? animation.effect.getComputedTiming().duration : null,
    height: box.height, full: line.offsetWidth, barWidth: bar.clientWidth, bottomGap: outer.bottom - box.bottom, background: style.backgroundColor,
  };
});

async function openPage(browser, touch, size) {
  const viewport = size || (touch ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  const context = await browser.newContext({ viewport, ...(touch ? { isMobile: true, hasTouch: true } : {}), ...(SHOTS ? { deviceScaleFactor: touch ? 3 : 2 } : {}) });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ORIGIN });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.sockets = [];
    window.FakeSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; this.sent = []; window.sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send(data) { this.sent.push(typeof data === 'string' ? data : new TextDecoder().decode(data)); }
      close() { this.readyState = 3; }
      emit(data) { this.onmessage?.({ data }); }
    };
    window.FakeSocket.OPEN = 1;
    window.FakeSocket.CONNECTING = 0;
    window.WebSocket = window.FakeSocket;
  });
  await page.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(url.pathname)) return route.fulfill({ contentType: TYPES[path.extname(url.pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', url.pathname)) });
    if (url.pathname === '/api/remote-servers') return json([]);
    if (url.pathname === '/api/tasks' && route.request().method() === 'GET') return json([{ id: 1, title: 'Fix login', status: 'doing', work_dir: '/work/fix-login' }]);
    if (url.pathname === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (url.pathname === '/api/tasks/1/terminals') return json([{ terminal_id: 'h5-default', title: 'Terminal 1' }]);
    return json({ error: 'not mocked' }, 404);
  });
  await page.clock.install(); // time runs normally; the expiry test fast-forwards it
  await page.goto(`${ORIGIN}/h5`);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.input), touch ? 'touch' : 'pointer');
  const how = touch ? 'tap' : 'click';
  // A phone with nothing to bring back opens on the task sheet by itself (h5.js start), and the sheet covers the button that opens it: tapping it waited out
  // the whole 30 s action timeout. A wide page has the list in its sidebar.
  if (!touch && !(await page.locator('.h5-task-item', { hasText: 'Fix login' }).isVisible())) await page.locator('#h5-open-tasks')[how]();
  await page.locator('.h5-task-item', { hasText: 'Fix login' })[how]();
  await page.locator('#h5-tasks .h5-terminal-list[aria-label="Fix login"] .h5-terminal-main').first()[how]();
  await page.waitForFunction(() => window.sockets.length === 1 && window.sockets[0].readyState === 1);
  await page.evaluate(() => window.sockets[0].emit(JSON.stringify({ type: 'history', data: '$ ', cols: 60, rows: 20 })));
  await page.evaluate(() => window.sockets[0].emit('hello world from the shell\r\n$ '));
  await page.waitForFunction(() => document.querySelector('.h5-xterm:not([hidden]) .xterm-rows')?.textContent.includes('hello world'));
  await page.clock.fastForward(400); // the replay pause ends
  // Every notice the page shows, with its type (toast.js `notify`, looked up at call time by h5.js and terminal-clipboard.js).
  await page.evaluate(() => {
    window.notices = [];
    const real = window.notify;
    window.notify = (message, type) => { window.notices.push([message, type]); return real(message, type); };
  });
  return { page, context, errors };
}

async function run(browser, touch) {
  const mode = touch ? 'touch' : 'pointer';
  const { page, context, errors } = await openPage(browser, touch);
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  const setClipboard = text => page.evaluate(value => navigator.clipboard.writeText(value), text);
  const emit = data => page.evaluate(value => window.sockets[0].emit(value), data);
  const bar = page.locator('#h5-clipboard-bar');
  const press = locator => locator[touch ? 'tap' : 'click']();
  const notices = () => page.evaluate(() => window.notices.splice(0));
  const waitNotice = message => page.waitForFunction(text => window.notices.some(([m]) => m === text), message, { timeout: 5000 })
    .catch(async error => { throw new Error(`${mode}: no notice "${message}"; seen ${JSON.stringify(await page.evaluate(() => window.notices))}, clipboard ${JSON.stringify(await clipboard())}`, { cause: error }); });
  // A successful copy of text with a Latin letter shows the bar `copied` ("Copied N characters", the preview, Translate / Dismiss) instead of the notice.
  const copiedTitle = count => (count === 1 ? 'Copied 1 character' : `Copied ${count} characters`);
  const waitCopied = count => page.waitForFunction(text => document.querySelector('#h5-clipboard-bar')?.dataset.kind === 'copied' && document.querySelector('#h5-clipboard-title')?.textContent === text, copiedTitle(count), { timeout: 5000 })
    .catch(async error => { throw new Error(`${mode}: no bar "${copiedTitle(count)}"; bar ${JSON.stringify(await page.evaluate(() => document.querySelector('#h5-clipboard-title')?.textContent ?? null))}, notices ${JSON.stringify(await page.evaluate(() => window.notices))}`, { cause: error }); });
  const dismissCopied = async () => { await press(page.locator('#h5-clipboard-cancel')); await bar.waitFor({ state: 'hidden' }); };
  // The look of the bar without its text: tag, classes, ids and button labels, so the two sources can be compared.
  const barShape = () => page.evaluate(() => {
    const node = document.querySelector('#h5-clipboard-bar');
    const parts = [...node.querySelectorAll('*')].filter(child => child.id || child.tagName === 'BUTTON' || /^h5-clipboard-/.test(child.className))
      .map(child => `${child.tagName}#${child.id}.${child.className}${child.tagName === 'BUTTON' || child.id === 'h5-clipboard-title' ? `:${child.textContent}` : ''}`);
    return { className: node.className, kind: node.dataset.kind, label: node.getAttribute('aria-label'), parts };
  });
  // The look of the notice that is shown (MUI Alert severity and classes).
  const noticeShape = () => page.evaluate(() => [...document.querySelectorAll('.h5-notice')].pop()?.className.replace(/css-\S+/g, '').trim());
  // A gesture on the terminal: a finger tap in touch mode, a mouse click in pointer mode (on an empty row, away from the text).
  const gesture = async () => {
    const box = await page.locator('.h5-xterm:not([hidden]) .xterm-screen').boundingBox();
    if (touch) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height - 20);
    else await page.mouse.click(box.x + box.width / 2, box.y + box.height - 20);
  };
  // Where the text `word` is on the row that contains `rowStart` (a range over its characters).
  const where = (rowStart, word) => page.evaluate(([start, text]) => {
    const plain = node => node.textContent.replace(/\u00a0/g, ' ');
    const row = [...document.querySelectorAll('.h5-xterm:not([hidden]) .xterm-rows > div')].find(item => plain(item).includes(start));
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    let offset = plain(row).indexOf(text);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (offset < node.length) {
        const range = document.createRange();
        range.setStart(node, offset);
        range.setEnd(node, Math.min(node.length, offset + text.length));
        const box = range.getBoundingClientRect();
        return { x: box.left, y: box.top + box.height / 2, right: box.right };
      }
      offset -= node.length;
    }
    return null;
  }, [rowStart, word]);
  // The page's own selection: a double (word) or triple (line) tap with a finger; a mouse drag over the text.
  const select = async (rowStart, word, count = 2) => {
    const point = await where(rowStart, word);
    if (touch) {
      await page.clock.fastForward(450); // the previous multi-tap is over
      for (let i = 0; i < count; i++) await page.touchscreen.tap(point.x + 3, point.y);
    } else {
      await page.mouse.move(point.x + 1, point.y);
      await page.mouse.down();
      await page.mouse.move(point.right + 1, point.y, { steps: 6 });
      await page.mouse.up();
    }
  };
  // The text to select sits lower on the screen, away from the notice at the top.
  await emit('\r\n'.repeat(6) + 'pick a word from the shell\r\n$ ');
  await page.waitForFunction(() => document.querySelector('.h5-xterm:not([hidden]) .xterm-rows')?.textContent.includes('pick'));
  // Wait out the gesture window (1500 ms) of the taps that opened the terminal.
  await page.clock.fastForward(1600); // a time window of the page: its clock jumps (the test clock is installed)
  await notices();

  // 1. Page selection copies at once and shows the bar `copied` (Translate / Dismiss) instead of the notice.
  await setClipboard('before');
  await select('pick a word', 'word');
  await waitCopied(4);
  assert.equal(await clipboard(), 'word', `${mode}: the selection is copied on select`);
  assert.deepEqual(await notices(), [], `${mode}: the bar is the notice`);
  const pageBar = await barShape();
  assert.equal(await page.locator('#h5-clipboard-text').textContent(), 'word');
  assert.equal(await page.locator('#h5-clipboard-copy').count(), 0, `${mode}: no Copy on the bar copied`);
  assert.equal(await page.locator('#h5-clipboard-translate').textContent(), 'Translate');
  assert.equal(await page.locator('#h5-clipboard-cancel').textContent(), 'Dismiss');
  await dismissCopied();
  assert.equal(await clipboard(), 'word', `${mode}: Dismiss writes nothing`);
  if (touch) {
    await select('pick a word', 'word', 3); // a triple tap copies the whole line
    await waitCopied(26);
    assert.equal((await clipboard()).trim(), 'pick a word from the shell', `${mode}: triple tap copies the line`);
    await dismissCopied();
  } else {
    // Cmd+C on the selection just copied: no second bar.
    await page.keyboard.press('Meta+c');
    await page.waitForTimeout(300);
    assert.deepEqual(await notices(), [], `${mode}: Cmd+C on the same text gives no second notice`);
    assert.equal(await bar.count(), 0, `${mode}: Cmd+C on the same text gives no second bar`);
    // A plain click copies nothing (it clears the selection).
    await setClipboard('kept');
    await gesture();
    await page.waitForTimeout(300);
    assert.equal(await clipboard(), 'kept', `${mode}: a plain click copies nothing`);
    await page.clock.fastForward(2100); // the merge window is over
    // A double click copies the word, Cmd+C on a fresh selection still copies.
    const point = await where('pick a word', 'pick');
    await page.mouse.dblclick(point.x + 3, point.y);
    await waitCopied(4);
    assert.equal(await clipboard(), 'pick', `${mode}: a double click copies the word`);
    await dismissCopied();
  }
  await notices();
  await page.clock.fastForward(1600); // the gesture of the selection is over

  // 2. A program's copy without a gesture: the bar with a one-line preview; nothing is written before Copy; later output cannot replace it.
  await setClipboard('before');
  await emit(osc('Remote program\nhello ✓ 中文'));
  await bar.waitFor({ state: 'visible' });
  assert.equal(await page.locator('#h5-clipboard-text').textContent(), 'Remote program hello ✓ 中文', `${mode}: one-line preview`);
  assert.equal(await page.locator('#h5-clipboard-copy').textContent(), 'Copy');
  assert.equal(await page.locator('#h5-clipboard-cancel').textContent(), 'Cancel');
  assert.equal(await page.locator('#h5-clipboard').count(), 0, `${mode}: no dialog any more`);
  await settled(page);
  // The look: a filled blue bar with white text, the copy icon and the title line, a white filled Copy, a text Cancel; it slides in and pulses once.
  const look = await page.evaluate(() => {
    const bar = document.querySelector('#h5-clipboard-bar');
    const style = getComputedStyle(bar);
    const after = getComputedStyle(bar, '::after');
    const copy = getComputedStyle(document.querySelector('#h5-clipboard-copy'));
    const cancel = getComputedStyle(document.querySelector('#h5-clipboard-cancel'));
    const title = document.querySelector('#h5-clipboard-title');
    const text = document.querySelector('#h5-clipboard-text');
    const icon = bar.querySelector('.h5-clipboard-icon svg path');
    const header = document.querySelector('.h5-header').getBoundingClientRect();
    const terminal = document.querySelector('#h5-terminal').getBoundingClientRect();
    const box = bar.getBoundingClientRect();
    return {
      background: style.backgroundColor, colour: style.color, image: style.backgroundImage,
      animation: style.animationName, animationCount: style.animationIterationCount, pulse: after.animationName, pulseCount: after.animationIterationCount,
      copyBackground: copy.backgroundColor, copyColour: copy.color, cancelBackground: cancel.backgroundColor, cancelColour: cancel.color,
      titleText: title.textContent, titleColour: getComputedStyle(title).color, titleSize: parseFloat(getComputedStyle(title).fontSize), previewTitle: text.getAttribute('title'),
      textColour: getComputedStyle(text).color, iconPath: icon ? icon.getAttribute('d').slice(0, 20) : null, iconHidden: bar.querySelector('.h5-clipboard-icon').getAttribute('aria-hidden'),
      inside: box.left >= terminal.left && box.right <= terminal.right && box.top >= terminal.top, belowHeader: box.top >= header.bottom,
    };
  });
  assert.equal(look.background, 'rgb(21, 101, 192)', `${mode}: the bar is filled with the notice blue`);
  assert.equal(look.image, 'none', `${mode}: no dark elevation overlay greys the blue`);
  assert.equal(look.colour, 'rgb(255, 255, 255)');
  for (const [name, colour] of [['text', look.colour], ['title', look.titleColour], ['preview', look.textColour], ['Cancel', look.cancelColour]]) {
    assert.ok(contrast(colour, look.background) >= 4.5, `${mode}: ${name} on the blue is WCAG AA (${contrast(colour, look.background).toFixed(2)})`);
  }
  assert.equal(look.copyBackground, 'rgb(255, 255, 255)', `${mode}: Copy is a white filled button`);
  assert.ok(contrast(look.copyColour, look.copyBackground) >= 4.5, `${mode}: Copy's text is readable (${contrast(look.copyColour, look.copyBackground).toFixed(2)})`);
  assert.equal(look.cancelBackground, 'rgba(0, 0, 0, 0)', `${mode}: Cancel is a text button`);
  assert.equal(look.titleText, 'Copy request from the terminal');
  assert.ok(look.titleSize < 13.5, `${mode}: the title is a small line`);
  assert.equal(look.previewTitle, 'Remote program\nhello ✓ 中文', `${mode}: the full text is the preview's title`);
  assert.equal(look.iconPath, 'M832 64H296c-4.4 0-8', `${mode}: the file-copy icon of the library`);
  assert.equal(look.iconHidden, 'true');
  assert.ok(look.inside && look.belowHeader, `${mode}: the bar sits inside the terminal, under the header`);
  assert.deepEqual([look.animation, look.animationCount, look.pulse, look.pulseCount], ['h5-clipboard-in', '1', 'h5-clipboard-pulse', '1'], `${mode}: one slide-in and one pulse`);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `copy-bar-${touch ? 390 : 1440}.png`) });
  await emit(osc('evil'));
  assert.equal(await page.locator('#h5-clipboard-text').textContent(), 'Remote program hello ✓ 中文');
  assert.equal(await clipboard(), 'before', `${mode}: nothing written before Copy`);
  const box = await bar.boundingBox();
  const viewport = page.viewportSize();
  assert.ok(box.x >= 0 && box.x + box.width <= viewport.width, `${mode}: the bar fits the width`);
  await press(page.locator('#h5-clipboard-copy'));
  await bar.waitFor({ state: 'hidden' });
  assert.equal(await clipboard(), 'Remote program\nhello ✓ 中文', `${mode}: Copy writes the full text`);
  await waitNotice('Copied 25 characters');
  await notices();
  // Cancel writes nothing.
  await emit(osc('cancelled text'));
  await bar.waitFor({ state: 'visible' });
  await press(page.locator('#h5-clipboard-cancel'));
  await bar.waitFor({ state: 'hidden' });
  assert.equal(await clipboard(), 'Remote program\nhello ✓ 中文', `${mode}: Cancel copies nothing`);
  // The bar hides by itself after 10 s, like Cancel; a thin countdown line along its bottom edge shrinks over those 10 s.
  await notices();
  // The mouse is still where Cancel was, and a bar that appears under it is held (that is the hover rule): move it off the bar first.
  const mouseAway = async () => {
    const off = await page.locator('.h5-xterm:not([hidden]) .xterm-screen').boundingBox();
    await page.mouse.move(off.x + off.width / 2, off.y + off.height - 20, { steps: 3 });
  };
  if (!touch) await mouseAway();
  await emit(osc('expires'));
  await bar.waitFor({ state: 'visible' });
  const shownAt = await page.evaluate(() => Date.now()); // the page clock runs on while the line is checked (and shot)
  await page.waitForTimeout(400);
  const line = await timerLine(page);
  assert.ok(line, `${mode}: the bar has a countdown line`);
  assert.equal(line.hidden, 'true', `${mode}: the countdown line is decorative (aria-hidden)`);
  assert.deepEqual([line.name, line.duration, line.easing, line.count, line.running, line.total], ['h5-clipboard-timer', '10s', 'linear', '1', 'running', 10000], `${mode}: the line runs once, linearly, over the bar's 10 s ${JSON.stringify(line)}`);
  assert.ok(line.time > 200 && line.time < 3000, `${mode}: the line is counting down (${line.time} ms)`);
  assert.ok(line.height === 3 && Math.abs(line.full - line.barWidth) <= 1 && line.bottomGap <= 1.5, `${mode}: a 3px line along the whole bottom edge ${JSON.stringify(line)}`);
  assert.match(line.background, /^rgba\(255, 255, 255, 0\.[2-6]\d*\)$/, `${mode}: a light translucent white line`);
  if (SHOTS) {
    // Half-way: the line covers half the bar (the bar at rest, the notice of the copy before out of the way).
    await settled(page);
    await page.evaluate(() => {
      for (const node of document.querySelectorAll('.h5-notice')) node.style.visibility = 'hidden';
      const [animation] = document.querySelector('.h5-clipboard-timer-line').getAnimations(); animation.pause(); animation.currentTime = 5000;
    });
    await page.screenshot({ path: path.join(SHOTS, `copy-bar-timer-${touch ? 390 : 1440}.png`) });
    const shown = await bar.boundingBox();
    await page.screenshot({ path: path.join(SHOTS, `copy-bar-timer-${touch ? 390 : 1440}-crop.png`), clip: { x: 0, y: Math.max(0, shown.y - 16), width: page.viewportSize().width, height: shown.height + 32 } });
    await page.evaluate(() => {
      for (const node of document.querySelectorAll('.h5-notice')) node.style.visibility = '';
      document.querySelector('.h5-clipboard-timer-line').getAnimations()[0].play();
    });
  }
  await page.clock.fastForward(Math.max(0, shownAt + 9000 - await page.evaluate(() => Date.now())));
  assert.equal(await bar.count(), 1, `${mode}: still shown before 10 s`);
  await page.clock.fastForward(1500);
  await bar.waitFor({ state: 'detached' });
  assert.equal(await clipboard(), 'Remote program\nhello ✓ 中文', `${mode}: a bar that hid by itself copies nothing`);
  assert.deepEqual(await notices(), [], `${mode}: hiding by itself gives no notice`);
  // The keyboard focus inside the bar holds it: the line stands still at full width; leaving starts the full 10 s and the line again.
  const holding = value => page.waitForFunction(on => (document.querySelector('#h5-clipboard-bar')?.dataset.holding === 'true') === on, value, { timeout: 3000 });
  await emit(osc('focused bar'));
  await bar.waitFor({ state: 'visible' });
  await page.locator('#h5-clipboard-cancel').focus();
  await holding(true);
  const still = await timerLine(page);
  assert.deepEqual([still.name, still.running, still.full === still.barWidth || Math.abs(still.full - still.barWidth) <= 1], ['none', null, true], `${mode}: a held bar's line stands still ${JSON.stringify(still)}`);
  await page.clock.fastForward(30000);
  assert.equal(await bar.count(), 1, `${mode}: the focus holds the bar past 10 s`);
  await page.evaluate(() => document.activeElement.blur());
  await holding(false);
  const again = await timerLine(page);
  assert.ok(again.running === 'running' && again.time < 1500, `${mode}: leaving restarts the line ${JSON.stringify(again)}`);
  await page.clock.fastForward(9000);
  assert.equal(await bar.count(), 1, `${mode}: the full 10 s start again after the focus leaves`);
  await page.clock.fastForward(1500);
  await bar.waitFor({ state: 'detached' });
  if (!touch) {
    // A mouse over the bar holds it too (pointer mode); moving off it starts the full 10 s again.
    await emit(osc('hovered bar'));
    await bar.waitFor({ state: 'visible' });
    await settled(page);
    const over = await bar.boundingBox();
    await page.mouse.move(over.x + 30, over.y + over.height / 2, { steps: 3 });
    await holding(true);
    await page.clock.fastForward(30000);
    assert.equal(await bar.count(), 1, `${mode}: the mouse over the bar holds it past 10 s`);
    await mouseAway();
    await holding(false);
    assert.ok((await timerLine(page)).time < 1500, `${mode}: leaving restarts the line`);
    await page.clock.fastForward(9000);
    assert.equal(await bar.count(), 1, `${mode}: the full 10 s start again after the mouse leaves`);
    await page.clock.fastForward(1500);
    await bar.waitFor({ state: 'detached' });
  }
  assert.equal(await clipboard(), 'Remote program\nhello ✓ 中文', `${mode}: held bars that hid copy nothing`);
  assert.deepEqual(await notices(), []);
  await page.clock.fastForward(1600); // a time window of the page: its clock jumps (the test clock is installed)

  // 3. Right after a gesture (Claude Code copies a selection on release): written at once with the identical notice, even split over two writes.
  await gesture();
  const payload = Buffer.from('selected in Claude Code').toString('base64');
  await emit(`\x1b]52;c;${payload.slice(0, 6)}`);
  await page.waitForTimeout(150);
  await emit(`${payload.slice(6)}\x07`);
  await waitCopied(23);
  assert.equal(await clipboard(), 'selected in Claude Code', `${mode}: user-initiated copy is written at once`);
  assert.deepEqual(await notices(), [], `${mode}: the bar is the notice for a program copy too`);
  assert.deepEqual((await barShape()).parts.map(part => part.replace(/\d+/g, 'N')), pageBar.parts.map(part => part.replace(/\d+/g, 'N')), `${mode}: the bar looks the same for both sources`);
  // The same text again at once (a pbcopy shim plus the program's own OSC 52) is merged: no second write, the same bar stays.
  await setClipboard('marker');
  const copiedId = await page.evaluate(() => document.querySelector('#h5-clipboard-bar').outerHTML);
  await emit(osc('selected in Claude Code'));
  await page.waitForTimeout(300);
  assert.equal(await bar.count(), 1, `${mode}: a duplicate shows no second bar`);
  assert.equal(await page.evaluate(() => document.querySelector('#h5-clipboard-bar').outerHTML), copiedId, `${mode}: the bar is untouched by a duplicate`);
  assert.equal(await clipboard(), 'marker', `${mode}: a duplicate is not written again`);
  await dismissCopied();
  await page.clock.fastForward(1600); // a time window of the page: its clock jumps (the test clock is installed)

  // 4. Duplicate merge across sources: the page copies a selection, the program sends the same text: one write, one notice.
  await select('pick a word', 'shell');
  await waitCopied(5);
  await setClipboard('marker');
  await emit(osc('shell'));
  await page.waitForTimeout(300);
  assert.equal(await clipboard(), 'marker', `${mode}: the program's copy of the page selection is merged`);
  assert.deepEqual(await notices(), [], `${mode}: one bar for both sources, no notice`);
  assert.equal(await bar.count(), 1);
  await dismissCopied();
  await page.clock.fastForward(2100);

  // 5. The browser refuses the write: the same bar ("Press Copy to finish copying") for a page selection and for a program's copy; the tap writes.
  await page.evaluate(() => {
    const real = navigator.clipboard.writeText.bind(navigator.clipboard);
    window.refuse = 0;
    navigator.clipboard.writeText = text => (window.refuse > 0 ? (window.refuse -= 1, Promise.reject(new DOMException('no activation', 'NotAllowedError'))) : real(text));
    const exec = document.execCommand.bind(document);
    document.execCommand = command => (command === 'copy' && window.refuseExec ? false : exec(command));
  });
  const refuse = (times = 1) => page.evaluate(count => { window.refuse = count; window.refuseExec = true; }, times);
  const allow = () => page.evaluate(() => { window.refuse = 0; window.refuseExec = false; });
  await setClipboard('before');
  await refuse();
  await select('pick a word', 'from');
  await bar.waitFor({ state: 'visible' });
  const refusedBar = await barShape();
  assert.equal(await page.locator('#h5-clipboard-copy').textContent(), 'Copy');
  assert.equal(await page.locator('#h5-clipboard-title').textContent(), 'Press Copy to finish copying');
  if (SHOTS) { await settled(page); await page.screenshot({ path: path.join(SHOTS, `copy-bar-tap-${touch ? 390 : 1440}.png`) }); }
  assert.equal(await clipboard(), 'before');
  await allow();
  await press(page.locator('#h5-clipboard-copy'));
  await bar.waitFor({ state: 'hidden' });
  assert.equal(await clipboard(), 'from', `${mode}: Copy on the bar writes the refused page selection`);
  await page.clock.fastForward(1600); // a time window of the page: its clock jumps (the test clock is installed)
  await refuse();
  await gesture();
  await emit(osc('needs its own tap'));
  await bar.waitFor({ state: 'visible' });
  assert.deepEqual(await barShape(), refusedBar, `${mode}: the same bar for a page selection and a program copy`);
  await allow();
  await press(page.locator('#h5-clipboard-copy'));
  await bar.waitFor({ state: 'hidden' });
  assert.equal(await clipboard(), 'needs its own tap', `${mode}: Copy on the bar writes the refused program copy`);
  await notices();
  // The tap fails too: the bar closes with one error notice.
  await page.clock.fastForward(2100);
  await refuse(2);
  await gesture();
  await emit(osc('nothing works'));
  await bar.waitFor({ state: 'visible' });
  await press(page.locator('#h5-clipboard-copy'));
  await bar.waitFor({ state: 'hidden' });
  const failed = 'Could not copy. Use More, then Copy text, in the terminal menu';
  await waitNotice(failed);
  assert.deepEqual(await notices(), [[failed, 'error']]);
  await allow();

  // Reduced motion: the bar appears without the slide and the pulse; Copy still writes only after the tap, Cancel still dismisses.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.fastForward(1600); // a time window of the page: its clock jumps (the test clock is installed)
  await emit(osc('calm bar'));
  await bar.waitFor({ state: 'visible' });
  const calm = await page.evaluate(() => { const node = document.querySelector('#h5-clipboard-bar'); return [getComputedStyle(node).animationName, getComputedStyle(node, '::after').animationName]; });
  assert.deepEqual(calm, ['none', 'none'], `${mode}: no animation with reduced motion`);
  assert.equal(await clipboard(), 'needs its own tap', `${mode}: nothing written before Copy (reduced motion)`);
  await press(page.locator('#h5-clipboard-cancel'));
  await bar.waitFor({ state: 'hidden' });
  assert.equal(await clipboard(), 'needs its own tap', `${mode}: Cancel copies nothing (reduced motion)`);
  // No countdown line with reduced motion, and the bar still hides after 10 s.
  if (!touch) await mouseAway();
  await emit(osc('calm expiry'));
  await bar.waitFor({ state: 'visible' });
  const calmLine = await timerLine(page);
  assert.deepEqual([calmLine.display, calmLine.running], ['none', null], `${mode}: no countdown line with reduced motion ${JSON.stringify(calmLine)}`);
  await page.clock.fastForward(9000);
  assert.equal(await bar.count(), 1);
  await page.clock.fastForward(1500);
  await bar.waitFor({ state: 'detached' });
  assert.equal(await clipboard(), 'needs its own tap', `${mode}: the calm bar hid on time and copied nothing`);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await notices();

  // 6. Replayed history never copies or asks, even right after a gesture.
  await gesture();
  await page.evaluate(data => window.sockets[0].emit(JSON.stringify({ type: 'history', data, cols: 60, rows: 20 })), `$ ${osc('replayed')}`);
  await page.waitForTimeout(500);
  assert.equal(await bar.count(), 0);
  assert.equal(await clipboard(), 'needs its own tap', `${mode}: replay copies nothing`);
  assert.deepEqual(errors, []);
  await context.close();
}

// A small phone (320 x 568) with a long single-line request and the terminal's on-screen keyboard open: the bar stays inside the screen and the
// terminal, under the header, the preview is cut with an ellipsis, the title is whole, the buttons wrap under the text at the right and are 44 px.
async function narrow(browser) {
  const { page, context, errors } = await openPage(browser, true, { width: 320, height: 568 });
  await page.evaluate(() => window.H5UI.actions.key({ action: 'keyboard' })); // what the keyboard button of the handle's floating window does; the keyboard floats over the terminal
  await page.locator('#h5-osk').waitFor({ state: 'visible' });
  await page.clock.fastForward(1600); // a time window of the page: its clock jumps (the test clock is installed)
  await page.evaluate(() => navigator.clipboard.writeText('before'));
  const long = `npm run build && ${'a-very-long-path/'.repeat(12)}end-of-the-request`;
  await page.evaluate(value => window.sockets[0].emit(value), osc(long));
  const bar = page.locator('#h5-clipboard-bar');
  await bar.waitFor({ state: 'visible' });
  await settled(page);
  const fit = await page.evaluate(() => {
    const box = node => node.getBoundingClientRect();
    const bar = box(document.querySelector('#h5-clipboard-bar'));
    const terminal = box(document.querySelector('#h5-terminal'));
    const header = box(document.querySelector('.h5-header'));
    const text = document.querySelector('#h5-clipboard-text');
    const title = document.querySelector('#h5-clipboard-title');
    const copy = box(document.querySelector('#h5-clipboard-copy'));
    const cancel = box(document.querySelector('#h5-clipboard-cancel'));
    const body = box(document.querySelector('.h5-clipboard-body'));
    return {
      bar: { left: bar.left, right: bar.right, top: bar.top, bottom: bar.bottom }, terminal: { left: terminal.left, right: terminal.right, top: terminal.top, bottom: terminal.bottom }, headerBottom: header.bottom,
      cut: text.scrollWidth > text.clientWidth + 1, titleWhole: title.scrollWidth <= title.clientWidth + 1,
      copy: { w: copy.width, h: copy.height, top: copy.top, right: copy.right }, cancel: { w: cancel.width, h: cancel.height, right: cancel.right }, bodyBottom: body.bottom,
      osk: window.H5UI.get().osk, row: document.getElementById('h5-bottom').dataset.block, oskTop: box(document.querySelector('#h5-osk')).top,
    };
  });
  assert.deepEqual([fit.osk, ['open', 'collapsed', 'none'].includes(fit.row)], [true, true], '320px: the on-screen keyboard is open over the terminal');
  assert.ok(fit.bar.bottom <= fit.oskTop, `320px: the bar is above the on-screen keyboard ${JSON.stringify(fit)}`);
  assert.ok(fit.bar.left >= 0 && fit.bar.right <= 320 && fit.bar.left >= fit.terminal.left && fit.bar.right <= fit.terminal.right, `320px: the bar fits the width ${JSON.stringify(fit)}`);
  assert.ok(fit.bar.top >= fit.headerBottom && fit.bar.bottom <= fit.terminal.bottom, `320px: the bar is inside the terminal, under the header ${JSON.stringify(fit)}`);
  assert.ok(fit.cut, '320px: the long preview is cut with an ellipsis');
  assert.ok(fit.titleWhole, '320px: the title line is shown whole');
  assert.ok(fit.copy.h >= 44 && fit.copy.w >= 44 && fit.cancel.h >= 44 && fit.cancel.w >= 44, `320px: Copy and Cancel are 44px targets ${JSON.stringify(fit)}`);
  assert.ok(fit.copy.top >= fit.bodyBottom - 0.5 && fit.cancel.right <= fit.bar.right, `320px: the buttons wrap under the text ${JSON.stringify(fit)}`);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'copy-bar-320-osk.png') });
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'before', '320px: nothing written before Copy');
  await page.locator('#h5-clipboard-copy').tap();
  await bar.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), long, '320px: Copy writes the whole text');
  assert.deepEqual(errors, []);
  await context.close();
}


// The Translate button of the bar (the stub answers POST /api/translate/zh; the page's real request is checked): the full text goes out once, the timer is
// held while it runs, the Chinese text replaces the preview (wrapped, at most 6 lines, translate="no"), Copy still writes the original text, Copy translation
// writes the Chinese, Cancel writes nothing, a failure shows the service's message and keeps the bar, a result that arrives after the bar was replaced is dropped.
async function translateFlow(browser, touch, size) {
  const mode = `${touch ? 'touch' : 'pointer'} ${size ? size.width : touch ? 390 : 1440}px`;
  const { page, context, errors } = await openPage(browser, touch, size);
  const press = locator => locator[touch ? 'tap' : 'click']();
  const bar = page.locator('#h5-clipboard-bar');
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  const original = `npm run build\nthen deploy ${'to-the-server/'.repeat(8)}done`;
  const chinese = Array.from({ length: 12 }, (_, index) => `第${index + 1}行：先构建，然后部署到服务器。`).join('\n');
  const calls = [];
  let release = null; // the pending answer of the stub, when a test holds it
  let next = () => ({ status: 200, body: { text: chinese, translated: true } });
  await page.route(`${ORIGIN}/api/translate/zh`, async route => {
    calls.push({ method: route.request().method(), body: route.request().postDataJSON() });
    if (release) await release.promise;
    const { status, body } = next();
    await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  });
  const hold = () => { let resolve; release = { promise: new Promise(done => { resolve = done; }), resolve: () => { resolve(); release = null; } }; return release; };
  const ask = async text => {
    await page.clock.fastForward(1600); // the gesture window of the taps that opened the terminal is over
    await page.evaluate(value => window.sockets[0].emit(value), osc(text));
    await bar.waitFor({ state: 'visible' });
    await settled(page);
  };
  const fits = async label => {
    const boxes = await page.evaluate(() => {
      const outer = document.querySelector('#h5-clipboard-bar').getBoundingClientRect();
      const terminal = document.querySelector('#h5-terminal').getBoundingClientRect();
      const buttons = [...document.querySelectorAll('#h5-clipboard-bar button')].map(node => { const box = node.getBoundingClientRect(); return { id: node.id, left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height }; });
      return { outer: { left: outer.left, right: outer.right, top: outer.top, bottom: outer.bottom }, terminal: { left: terminal.left, right: terminal.right, bottom: terminal.bottom }, buttons };
    });
    assert.ok(boxes.outer.left >= boxes.terminal.left && boxes.outer.right <= boxes.terminal.right && boxes.outer.bottom <= boxes.terminal.bottom, `${mode}: ${label}: the bar is inside the terminal ${JSON.stringify(boxes)}`);
    assert.ok(boxes.buttons.every(box => box.left >= boxes.outer.left - 0.5 && box.right <= boxes.outer.right + 0.5 && box.bottom <= boxes.outer.bottom + 0.5), `${mode}: ${label}: every button is inside the bar ${JSON.stringify(boxes)}`);
    if (touch) assert.ok(boxes.buttons.every(box => box.height >= 44 - 0.01 && box.width >= 44 - 0.01), `${mode}: ${label}: every button is a 44px target ${JSON.stringify(boxes.buttons)}`);
    return boxes;
  };
  const labels = () => page.evaluate(() => [...document.querySelectorAll('#h5-clipboard-bar button')].map(node => node.textContent.trim()));

  // 1. The button, then a held call: one request with the whole text, busy label, the timer held, a second press does nothing.
  await page.evaluate(() => navigator.clipboard.writeText('before'));
  await ask(original);
  assert.deepEqual(await labels(), ['Copy', 'Translate', 'Cancel'], `${mode}: Copy, Translate, Cancel`);
  await fits('before translating');
  const gate = hold();
  await press(page.locator('#h5-clipboard-translate'));
  await page.waitForFunction(() => document.querySelector('#h5-clipboard-translate')?.getAttribute('aria-busy') === 'true');
  assert.equal(await page.locator('#h5-clipboard-translate').innerText(), 'Translating…', `${mode}: the button shows the busy label`);
  await press(page.locator('#h5-clipboard-translate'));
  await page.waitForTimeout(150);
  assert.deepEqual(calls, [{ method: 'POST', body: { text: original } }], `${mode}: one request with the whole text, a second press does nothing`);
  assert.equal(await bar.getAttribute('data-holding'), 'true', `${mode}: the timer is held while translating`);
  await page.clock.fastForward(25000);
  assert.equal(await bar.count(), 1, `${mode}: the bar stays while the translation runs`);
  gate.resolve();
  const result = page.locator('#h5-clipboard-translation');
  await result.waitFor({ state: 'visible' });
  assert.equal(await page.locator('#h5-clipboard-text').count(), 0, `${mode}: the preview is replaced`);
  assert.equal(await result.innerText(), chinese, `${mode}: the Chinese text is shown whole`);
  assert.equal(await result.getAttribute('translate'), 'no');
  const shape = await result.evaluate(node => { const style = getComputedStyle(node); return { max: parseFloat(style.maxHeight), client: node.clientHeight, scroll: node.scrollHeight, wrap: style.whiteSpace, line: parseFloat(style.lineHeight) }; });
  assert.ok(shape.client <= shape.line * 6 + 1 && shape.scroll > shape.client, `${mode}: at most 6 lines, then it scrolls ${JSON.stringify(shape)}`);
  assert.equal(shape.wrap, 'pre-wrap');
  assert.deepEqual(await labels(), ['Copy', 'Copy translation', 'Cancel'], `${mode}: Copy translation takes the place of Translate`);
  await fits('with the result');
  const colours = await page.evaluate(() => { const node = document.querySelector('#h5-clipboard-translation'); return { text: getComputedStyle(node).color, back: getComputedStyle(document.querySelector('#h5-clipboard-bar')).backgroundColor }; });
  assert.ok(contrast(colours.text, colours.back) >= 4.5, `${mode}: the result is readable on the blue ${JSON.stringify(colours)}`);
  if (!touch) await page.mouse.move(5, 5); // the mouse that pressed the button is off the bar: the full time runs
  await page.waitForFunction(() => !document.querySelector('#h5-clipboard-bar').dataset.holding);
  const line = await timerLine(page);
  assert.equal(line.duration, '30s', `${mode}: after the result the bar stays 30 s`);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `copy-bar-translate-${touch ? 'touch' : 'pointer'}-${size ? size.width : ''}.png`) });
  await page.clock.fastForward(29000);
  assert.equal(await bar.count(), 1, `${mode}: still shown after 29 s`);
  await page.clock.fastForward(2000);
  await bar.waitFor({ state: 'detached' });
  assert.equal(await clipboard(), 'before', `${mode}: the timeout writes nothing`);

  // 2. Copy writes the ORIGINAL text, also after a translation.
  await ask(original);
  await press(page.locator('#h5-clipboard-translate'));
  await result.waitFor({ state: 'visible' });
  await press(page.locator('#h5-clipboard-copy'));
  await bar.waitFor({ state: 'detached' });
  assert.equal(await clipboard(), original, `${mode}: Copy writes the original text`);

  // 3. Copy translation writes the Chinese text.
  await ask(original);
  await press(page.locator('#h5-clipboard-translate'));
  await result.waitFor({ state: 'visible' });
  await press(page.locator('#h5-clipboard-copy-translation'));
  await bar.waitFor({ state: 'detached' });
  assert.equal(await clipboard(), chinese, `${mode}: Copy translation writes the translation`);

  // 4. Cancel after a translation writes nothing.
  await page.evaluate(() => navigator.clipboard.writeText('kept'));
  await ask(original);
  await press(page.locator('#h5-clipboard-translate'));
  await result.waitFor({ state: 'visible' });
  await press(page.locator('#h5-clipboard-cancel'));
  await bar.waitFor({ state: 'detached' });
  assert.equal(await clipboard(), 'kept', `${mode}: Cancel writes nothing`);

  // 5. A failure shows the service's message under the preview, keeps the bar and the buttons, and Translate works again.
  next = () => ({ status: 409, body: { error: 'Translation service not configured yet' } });
  await ask(original);
  await press(page.locator('#h5-clipboard-translate'));
  const error = page.locator('#h5-clipboard-error');
  await error.waitFor({ state: 'visible' });
  assert.equal(await error.innerText(), 'Translation service not configured yet', `${mode}: the service's message`);
  assert.equal(await page.locator('#h5-clipboard-text').count(), 1, `${mode}: the preview stays after a failure`);
  assert.deepEqual(await labels(), ['Copy', 'Translate', 'Cancel'], `${mode}: Translate can be pressed again`);
  if (!touch) await page.mouse.move(5, 5); // the mouse that pressed the button is off the bar
  await page.waitForFunction(() => !document.querySelector('#h5-clipboard-bar').dataset.holding);
  assert.equal(await bar.getAttribute('data-holding'), null, `${mode}: the timer runs again after a failure`);
  await fits('after a failure');
  next = () => ({ status: 200, body: { text: chinese, translated: true } });
  await press(page.locator('#h5-clipboard-translate'));
  await result.waitFor({ state: 'visible' });
  assert.equal(await error.count(), 0, `${mode}: the message goes away with a result`);
  await press(page.locator('#h5-clipboard-cancel'));
  await bar.waitFor({ state: 'detached' });

  // 6. A result that arrives after the bar was replaced is dropped: the new bar shows its own preview.
  const late = hold();
  await ask(original);
  await press(page.locator('#h5-clipboard-translate'));
  await page.waitForFunction(() => document.querySelector('#h5-clipboard-translate')?.getAttribute('aria-busy') === 'true');
  await press(page.locator('#h5-clipboard-cancel'));
  await bar.waitFor({ state: 'detached' });
  await ask('another request');
  late.resolve();
  await page.waitForTimeout(300);
  assert.equal(await page.locator('#h5-clipboard-text').innerText(), 'another request', `${mode}: the new bar shows its own preview`);
  assert.equal(await page.locator('#h5-clipboard-translation').count(), 0, `${mode}: the late result is dropped`);
  assert.deepEqual(await labels(), ['Copy', 'Translate', 'Cancel']);
  await press(page.locator('#h5-clipboard-cancel'));

  // 7. A copy right after the person's own gesture (the selection made inside Claude Code) is written at once and shows the bar copied:
  // Translate and Copy translation work from it, Dismiss writes nothing; text with no Latin letter gets only the notice.
  await page.clock.fastForward(1600);
  await page.evaluate(() => { window.notices.length = 0; });
  const tap = async () => {
    const box = await page.locator('.h5-xterm:not([hidden]) .xterm-screen').boundingBox();
    if (touch) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height - 20);
    else await page.mouse.click(box.x + box.width / 2, box.y + box.height - 20);
  };
  await page.evaluate(() => navigator.clipboard.writeText('before'));
  await tap();
  await page.evaluate(value => window.sockets[0].emit(value), osc('selected in Claude Code'));
  await bar.waitFor({ state: 'visible' });
  assert.equal(await page.locator('#h5-clipboard-title').textContent(), 'Copied 23 characters', `${mode}: the bar copied says what was copied`);
  assert.equal(await bar.getAttribute('data-kind'), 'copied');
  assert.equal(await clipboard(), 'selected in Claude Code', `${mode}: written at once`);
  assert.deepEqual(await labels(), ['Translate', 'Dismiss'], `${mode}: Translate and Dismiss`);
  await fits('the bar copied');
  next = () => ({ status: 200, body: { text: '在 Claude Code 中选中', translated: true } });
  await press(page.locator('#h5-clipboard-translate'));
  await result.waitFor({ state: 'visible' });
  assert.equal(await result.innerText(), '在 Claude Code 中选中');
  assert.deepEqual(await labels(), ['Copy translation', 'Dismiss'], `${mode}: Copy translation and Dismiss`);
  await press(page.locator('#h5-clipboard-copy-translation'));
  await bar.waitFor({ state: 'detached' });
  assert.equal(await clipboard(), '在 Claude Code 中选中', `${mode}: Copy translation writes the translation`);
  await page.clock.fastForward(2100);
  await tap();
  await page.evaluate(value => window.sockets[0].emit(value), osc('中文 12345'));
  await page.waitForFunction(() => window.notices.some(([m]) => m === 'Copied 8 characters'));
  assert.equal(await bar.count(), 0, `${mode}: no Latin letter, no bar: only the notice`);
  assert.deepEqual(errors, []);
  await context.close();
}

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    await run(browser, true);
    await run(browser, false);
    await narrow(browser);
    await translateFlow(browser, true);
    await translateFlow(browser, false);
    await translateFlow(browser, true, { width: 320, height: 568 });
    console.log('PASS: the Translate button (one request with the whole text, held timer, Chinese result in place of the preview, Copy writes the original, Copy translation, Cancel, failure message, late result dropped; 390, 1440 and 320 px); copy on select in touch (390 px) and pointer (1440 px) mode: double / triple tap and mouse drag / double click copy at once with the OSC 52 notice, Cmd+C no second notice, program copy after a gesture (split, duplicate merged), bar with preview without one (Copy / Cancel / hides after 10 s with a countdown line, held by hover and focus, immutable; blue, icon, title, one slide and pulse, none with reduced motion), the same refused-copy bar for both sources, 320 px with a long text and the on-screen keyboard, error notice, merge across sources, replay ignored.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });

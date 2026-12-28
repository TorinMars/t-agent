// The long-press fan of the mouse handle (scripts/h5-shell/HandleFan.jsx, fan-model.mjs, MouseBall.jsx; "The long-press fan" in docs/design/page-terminal-mouse-ball.md) in
// real headless Chromium at 390 x 844 with touch (real CDP touches) and at 1440 x 900 with the real mouse. The server is mocked (no data folder).
// Checked: a long press on the handle opens the fan (13 + 5 buttons on a computer's fan, one less on a phone, at the measured radii, 36 px buttons, the column 33 px from the left edge, the handle's own disc
// replaced by the open ring, the first three uses with a legend of every label); sliding highlights the nearest button (48 px, a tick, one pill with the name and
// where else the function lives); lifting on a button runs the page's own action (the actions are stubbed and recorded: switcher, needs, docs, commands, draft keyboard,
// voice, paste, copy, width, terminal keyboard, handle settings; Keys and tools shows and hides the window "Keys and tools"; Study mode, the handle's own button, opens the study bubble: the Learn setting "Study with the handle" is on in this mock; with it off the button is still in the fan, and it is left out only when the Learn app is off or an older server has no such setting); the lift on the ball or on empty space cancels with no action; Scroll, Mouse and Move are
// chosen by staying 300 ms (a lift earlier closes the fan) and the same touch carries on as that tool (the terminal scrolls, the ball comes out under the finger, the
// handle is carried and placed); Hide the handle hides it with an Undo capsule and its switch in Settings brings it back; the switch "Long press shows all actions" off
// keeps today's long press (the handle is picked up to move it); Handle settings opens the More menu where the options are; with the on-screen keyboard open
// (the visual viewport shrunk) every button stays inside the free box; the handle at the left edge mirrors the fan; a computer with a mouse (press, hold, slide, release)
// without the touch-only buttons; a resting handle that is lifted early opens nothing; no horizontal overflow. H5_SHOT_DIR=<dir> saves screenshots.
const { chromium } = require('playwright');
const { openMouseHandle, closeMouseHandle } = require('./settings-test-helper.cjs');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'https://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR;

async function openPage(browser, { touch = true, viewport = { width: 390, height: 844 }, storage = {}, studyOn = true, learnOn = true, noStudyField = false } = {}) {
  const context = await browser.newContext({ viewport, reducedMotion: 'no-preference', ...(touch ? { isMobile: true, hasTouch: true } : {}), deviceScaleFactor: SHOTS ? 3 : 1 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(items => {
    for (const [key, value] of Object.entries(items)) localStorage.setItem(key, value);
    window.sockets = [];
    window.WebSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; this.sent = []; window.sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send(data) { this.sent.push(typeof data === 'string' ? data : new TextDecoder().decode(data)); }
      close() { this.readyState = 3; }
      emit(data) { this.onmessage?.({ data }); }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
    window.__vibrations = [];
    Object.defineProperty(navigator, 'vibrate', { configurable: true, value: ms => { window.__vibrations.push(ms); return true; } });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.resolve(), readText: () => Promise.resolve('') } });
  }, storage);
  await page.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(url.pathname)) return route.fulfill({ contentType: TYPES[path.extname(url.pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', url.pathname)) });
    if (url.pathname === '/api/remote-servers') return json([]);
    if (url.pathname === '/api/tasks') return json([{ id: 1, title: 'Fix login', status: 'doing', work_dir: '/work/fix-login' }]);
    if (url.pathname === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (url.pathname === '/api/tasks/terminal-activity' || url.pathname === '/api/tasks/terminal-subagents') return json({});
    if (url.pathname === '/api/tasks/1/terminals') return json([{ terminal_id: 'h5-default', title: 'Terminal 1', agent: 'claude' }]);
    if (url.pathname === '/api/oss/config') return json({ enabled: false });
    // The Learn deck of the study bubble (the Study button of the column): the setting is on (`studyOn`), nothing is due.
    // The Learn app on or off (`learnOn`); an older server has no `study_with_handle` in its settings (`noStudyField`).
    if (url.pathname === '/api/learn/enabled') return json({ enabled: learnOn });
    if (url.pathname === '/api/learn/settings') return json(noStudyField ? { collect: true } : { study_with_handle: studyOn });
    if (url.pathname === '/api/learn/queue') return json({ cards: [] });
    if (url.pathname === '/api/learn/summary') return json({ due: 0, next_due_at: null, new_left: 0, words: 0 });
    if (url.pathname === '/api/system/check-update' || url.pathname === '/api/system/update-status') return json({ status: 'up_to_date', local_version: '1.0.0' });
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  return { context, page, errors };
}
async function openTerminal(page, { touch = true } = {}) {
  const press = locator => (touch ? locator.tap() : locator.click());
  await page.locator('#h5-tasks').waitFor({ state: 'visible' });
  await press(page.locator('.h5-task-item', { hasText: 'Fix login' }));
  await press(page.locator('#h5-tasks .h5-terminal-list[aria-label="Fix login"] .h5-terminal-main', { hasText: 'Terminal 1' }));
  if (touch) await page.locator('#h5-tasks').waitFor({ state: 'hidden' }); // a computer keeps its task list beside the terminal
  await page.waitForFunction(() => window.sockets.length > 0 && window.sockets.at(-1).readyState === 1 && document.querySelector('.h5-xterm:not([hidden]) .xterm-rows'));
  await page.waitForFunction(() => document.getElementById('h5-mouse-handle')?.style.display === 'block', null, { timeout: 5000 });
}

// What the page does when a button of the fan runs: every page action the fan uses is replaced by a recorder (the real ones open sheets and send keys), read at the
// lift. The voice button's click is recorded and swallowed (no microphone here).
const STUB = () => {
  window.__fan = [];
  const record = name => (...args) => { window.__fan.push([name, ...args]); };
  const actions = window.H5UI.actions;
  for (const name of ['openSwitcher', 'openNeeds', 'openDesign', 'openCommands', 'openCopy', 'toggleTerminalWidth', 'openSettings', 'addSession']) actions[name] = record(name);
  actions.key = record('key');
  const voice = document.getElementById('h5-voice');
  if (voice) voice.addEventListener('click', event => { window.__fan.push(['voice']); event.stopImmediatePropagation(); event.preventDefault(); }, true);
};

const LABELS = {
  scroll: 'Scroll', mouse: 'Mouse', sessions: 'Recent sessions', needs: 'Needs you', newSession: 'New session', docs: 'Docs and files', commands: 'Saved commands', customize: 'Customize buttons', draft: 'Draft keyboard', voice: 'Voice input',
  paste: 'Paste', copy: 'Copy text', width: 'Terminal width', esc: 'Esc', float: 'Keys and tools', hide: 'Hide the handle', move: 'Move the handle', settings: 'Handle settings', keyboard: 'Terminal keyboard',
};
const ARC_ORDER = ['scroll', 'mouse', 'sessions', 'needs', 'newSession', 'docs', 'commands', 'customize', 'voice', 'paste', 'copy', 'width', 'float'];
const COLUMN_ORDER = ['hide', 'move', 'study', 'settings', 'keyboard'];
// Touch input mode has no Recent sessions button (the row of recent sessions is there instead): the buttons after it move up, so the
// inner arc keeps five (needs in its middle) and the outer one has seven.
const PHONE_ARC = ARC_ORDER.filter(id => id !== 'sessions');
const EXPECTED = { // the action each lift runs: [name, ...args]
  sessions: ['openSwitcher'], needs: ['openNeeds'], newSession: null, docs: ['openDesign'], commands: ['openCommands'], draft: ['key', { action: 'draft' }], voice: ['voice'],
  paste: ['key', { action: 'paste' }], copy: ['openCopy'], width: ['toggleTerminalWidth'], esc: ['key', { key: 'Escape' }], keyboard: ['key', { action: 'keyboard' }], settings: ['openSettings', 'mouse-handle'],
};

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    // ════════ A phone: 390 x 844, real touches ════════
    const { context, page, errors } = await openPage(browser);
    await openTerminal(page);
    const cdp = await context.newCDPSession(page);
    const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' || type === 'touchCancel' ? [] : [{ x, y }] });
    const shot = async name => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `fan-${name}.png`) }); } };
    const emit = async data => { await page.evaluate(data => window.sockets.at(-1).emit(data), data); await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))); };
    const g0 = await page.evaluate(() => window.H5UI.get().terminalWidth.current);
    await emit(`${Array.from({ length: 300 }, (_, i) => `old ${i + 1}`).join('\r\n')}\r\n\x1b[2J\x1b[H\r\nFAN TEST\r\n${'x'.repeat(g0 - 1)}\r\n$ `);
    await page.evaluate(STUB);
    const calls = () => page.evaluate(() => window.__fan.splice(0));
    const handlePoint = () => page.evaluate(() => { const b = document.querySelector('#h5-mouse-handle .h5-mouse-handle-bar').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; });
    const handleState = () => page.evaluate(() => { const el = document.getElementById('h5-mouse-handle'); return { state: el.dataset.state, display: getComputedStyle(el).display, mouse: el.dataset.mouse || '' }; });
    const idle = () => page.waitForFunction(() => { const el = document.getElementById('h5-mouse-handle'); return el.dataset.state === 'idle' && !el.dataset.mouse && !document.getElementById('h5-handle-fan'); }, null, { timeout: 4000 });
    // The area the fan lives in: the terminal's box within the visual viewport, above the bottom bar where that grows over it.
    const area = () => page.evaluate(() => {
      const box = document.getElementById('h5-terminal').getBoundingClientRect();
      const vv = window.visualViewport;
      const bottom = document.getElementById('h5-bottom');
      const top = bottom && !bottom.hasAttribute('data-block') ? bottom.getBoundingClientRect().top : Infinity;
      return { left: Math.max(box.left, vv.offsetLeft), top: Math.max(box.top, vv.offsetTop), right: Math.min(box.right, vv.offsetLeft + vv.width), bottom: Math.min(box.bottom, vv.offsetTop + vv.height, top >= box.bottom ? Infinity : top) };
    });
    const openFan = async at => {
      await touch('touchStart', at.x, at.y);
      await page.locator('#h5-handle-fan').waitFor({ state: 'attached', timeout: 5000 });
      await page.waitForFunction(() => document.querySelectorAll('#h5-handle-fan .h5-fan-button').length > 0);
    };
    // The buttons now: id -> { x, y (the centre), w, h (drawn), hover }.
    const buttons = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#h5-handle-fan .h5-fan-button')].map(el => {
      const r = el.getBoundingClientRect();
      return [el.dataset.fanButton, { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, hover: el.hasAttribute('data-hover'), group: el.dataset.group, index: Number(el.dataset.index) }];
    })));
    const hoverOn = async (id, from) => {
      const b = (await buttons())[id];
      // A finger sliding across the screen: several moves, each more than the slop.
      // A button can lie where the finger pressed (a phone's lowest button of the inner arc): a finger picks nothing until it has left that place
      // (FAN.ARM, 8px), so there it ends 10px from the press, on the same button.
      const near = Math.hypot(b.x - from.x, b.y - from.y);
      const to = near > 8 ? b : { x: from.x + (b.x - from.x) * 10 / near, y: from.y + (b.y - from.y) * 10 / near };
      const steps = 6;
      for (let i = 1; i <= steps; i++) await touch('touchMove', from.x + (to.x - from.x) * i / steps, from.y + (to.y - from.y) * i / steps);
      // The button under the finger has grown to 48 px (a short transform transition).
      await page.waitForFunction(id => { const el = document.querySelector(`#h5-handle-fan .h5-fan-button[data-fan-button="${id}"]`); return el?.hasAttribute('data-hover') && el.getBoundingClientRect().width >= 47.5; }, id, { timeout: 5000 })
        .catch(async error => { throw new Error(`${id} never grew under the finger: ${JSON.stringify(await buttons())} at ${JSON.stringify(b)}: ${error.message}`); });
      return b;
    };
    // A reload: the page opens the session it showed last (or the task list, then the terminal is opened as at the start).
    const reopen = async (stub = true) => {
      await page.reload();
      await page.waitForFunction(() => document.getElementById('h5-mouse-handle')?.style.display === 'block' || document.getElementById('h5-tasks')?.checkVisibility?.(), null, { timeout: 10000 });
      if (!(await page.evaluate(() => document.getElementById('h5-mouse-handle')?.style.display === 'block'))) await openTerminal(page);
      await page.waitForFunction(() => document.querySelector('.h5-xterm:not([hidden]) .xterm-rows'));
      if (stub) await page.evaluate(STUB);
    };
    const fanGone = () => page.waitForFunction(() => !document.getElementById('h5-handle-fan'), null, { timeout: 4000 });
    const near = (a, b, eps, message) => assert.ok(Math.abs(a - b) <= eps, `${message}: ${a} vs ${b}`);

    // ── Not a long press: a short touch opens nothing ──
    const home = await handlePoint();
    assert.deepEqual(await handleState(), { state: 'idle', display: 'block', mouse: '' });
    await touch('touchStart', home.x, home.y);
    await touch('touchEnd');
    assert.equal(await page.locator('#h5-handle-fan').count(), 0, 'a tap opens no fan');
    await idle();

    // ── The long press opens the fan: 12 + 5 buttons on the measured arcs ──
    await page.evaluate(() => { window.__vibrations.length = 0; });
    await openFan(home);
    let all = await buttons();
    assert.deepEqual(Object.keys(all).sort(), [...PHONE_ARC, ...COLUMN_ORDER].sort(), 'every function of a phone is a button, Recent sessions is not one (12 + 5 with Study mode)');
    assert.ok((await page.evaluate(() => window.__vibrations.length)) >= 1, 'a tick plays when it opens');
    assert.equal((await handleState()).state, 'fan', 'the handle is in the fan state: its disc is replaced by the open ring');
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#h5-mouse-handle .h5-mouse-handle-bar')).visibility), 'hidden');
    assert.equal(await page.evaluate(() => document.getElementById('h5-handle-fan').getAttribute('aria-hidden')), 'true', 'the fan is aria-hidden');
    await page.waitForFunction(() => document.getAnimations().filter(animation => animation.id && animation.id.startsWith('h5-motion:fan-open')).length === 0, null, { timeout: 3000 }); // the short opening is over
    all = await buttons();
    const a = await area();
    const side = await page.evaluate(() => document.getElementById('h5-handle-fan').dataset.side);
    assert.equal(side, 'left', 'the handle is at the right edge: the fan opens to the left');
    assert.equal(await page.evaluate(() => document.getElementById('h5-handle-fan').hasAttribute('data-docked')), true, 'docked at the edge');
    for (const id of [...PHONE_ARC, ...COLUMN_ORDER]) { near(all[id].w, 36, 0.6, `${id} is 36 px`); near(all[id].h, 36, 0.6, `${id} is 36 px high`); }
    // The centre of the arcs: the screen edge at a height that makes the whole fan fit; the radii are the measured ones.
    const mid = all.needs; // the middle of the inner arc: level with the centre, 74.75 px from the edge
    near(mid.x, a.right - 74.75, 0.6, 'the middle of the inner arc is 74.75 px from the edge');
    for (const id of PHONE_ARC.slice(0, 5)) near(Math.hypot(all[id].x - a.right, all[id].y - mid.y), 74.75, 0.6, `${id} on the inner arc`);
    for (const id of PHONE_ARC.slice(5)) near(Math.hypot(all[id].x - a.right, all[id].y - mid.y), 120.45, 0.6, `${id} on the outer arc`);
    near(all.hide.x, a.left + 33, 0.6, 'the column is 33 px from the opposite edge');
    near(all.move.y - all.hide.y, 46.2, 0.6, 'the column is 46.2 px apart');
    // The free box: no button under the header or within 32 px of the key row.
    for (const id of PHONE_ARC) assert.ok(all[id].y >= a.top + 32 - 0.6 && all[id].y <= a.bottom - 32 + 0.6, `${id} is inside the free box (${all[id].y} in ${a.top + 32}..${a.bottom - 32})`);
    // Top to bottom in the fixed order.
    const ys = PHONE_ARC.map(id => all[id].y);
    assert.deepEqual(PHONE_ARC.slice(0, 5).map(id => Math.round(all[id].y)), PHONE_ARC.slice(0, 5).map(id => Math.round(all[id].y)).sort((x, y) => x - y), 'the inner arc runs top to bottom');
    assert.ok(ys[5] < ys[11], 'the outer arc runs top to bottom');
    assert.deepEqual(COLUMN_ORDER.map(id => all[id].y), [...COLUMN_ORDER.map(id => all[id].y)].sort((x, y) => x - y), 'the column runs top to bottom');
    // The colours of the five groups, from the theme.
    const hues = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#h5-handle-fan .h5-fan-button')].map(el => [el.dataset.fanButton, getComputedStyle(el).backgroundColor])));
    assert.deepEqual([hues.scroll, hues.copy, hues.paste, hues.needs, hues.hide], ['rgb(25, 118, 210)', 'rgb(56, 142, 60)', 'rgb(194, 138, 20)', 'rgb(0, 137, 123)', 'rgb(95, 107, 122)'], 'blue, green, amber, teal, slate');
    // The first three uses show every label for a moment.
    assert.equal(await page.locator('#h5-handle-fan .h5-fan-legend').count(), 1, 'the first use shows a legend of every button');
    assert.equal((await page.locator('#h5-handle-fan .h5-fan-legend div').allInnerTexts()).length, 17);
    assert.equal(await page.evaluate(() => localStorage.getItem('h5-handle-fan-opens')), '1', 'the use is counted per device');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no horizontal overflow with the fan open');
    await shot('open-390');

    // ── Sliding highlights the nearest button: 48 px, a tick, the pill with the name and where else it lives ──
    await page.evaluate(() => { window.__vibrations.length = 0; });
    let b = await hoverOn('commands', home);
    all = await buttons();
    near(all.commands.w, 48, 0.8, 'under the finger it is 48 px');
    assert.equal(Object.values(all).filter(item => item.hover).length, 1, 'one button at a time');
    assert.ok((await page.evaluate(() => window.__vibrations.length)) >= 1, 'a tick on entering a button');
    const pill = await page.evaluate(() => { const el = document.querySelector('#h5-handle-fan .h5-fan-pill'); const r = el.getBoundingClientRect(); return { text: el.innerText.replace(/\s+/g, ' '), top: r.top, right: r.right, left: r.left, bottom: r.bottom }; });
    assert.equal(pill.text, 'Saved commands Also in Keys and tools');
    assert.ok(pill.bottom <= Math.min(...PHONE_ARC.map(id => all[id].y)) - 24 + 1 && pill.right <= 390 - 8 + 1 && pill.left >= 8, `one pill above the fan, inside the screen (${JSON.stringify(pill)})`);
    assert.equal(await page.locator('#h5-handle-fan .h5-fan-legend[data-gone]').count() + (await page.locator('#h5-handle-fan .h5-fan-legend').count() === 0 ? 1 : 0) >= 1, true, 'the legend goes when the finger meets a button');
    await shot('over-commands');
    // Across the screen onto a column button, and back onto the arc: the nearest centre wins.
    await hoverOn('settings', b);
    assert.equal((await page.locator('#h5-handle-fan .h5-fan-pill').innerText()).replace(/\s+/g, ' '), 'Handle settings The handle’s options in Settings');
    await shot('over-settings');
    // Lifting on the button runs it; the fan goes; the handle is at rest again.
    await hoverOn('commands', (await buttons()).settings);
    await touch('touchEnd');
    await fanGone();
    await idle();
    assert.deepEqual(await calls(), [['openCommands']], 'the lift on Saved commands ran the page\'s saved commands action');

    // ── Every button runs its own page action (the lifts) ──
    // New session: the New session dialog of the shown task, asked once with its reference (`sourceKey|taskId`) and `replaceCurrent`: the session made replaces the shown one in Recent.
    EXPECTED.newSession = ['addSession', await page.evaluate(() => { const t = window.H5UI.get().shownTarget; return `${t.sourceKey}|${t.taskId}`; }), { replaceCurrent: true }];
    for (const id of [...PHONE_ARC, ...COLUMN_ORDER]) {
      if (id === 'scroll' || id === 'mouse' || id === 'move' || id === 'hide' || id === 'study' || id === 'customize') continue; // customize: its own block below
      const start = await handlePoint();
      await openFan(start);
      await hoverOn(id, start);
      await touch('touchEnd');
      await fanGone();
      await idle();
      if (id === 'float') {
        // The switch of the floating window "Keys and tools" (its own script: test-h5-float-keys-browser.cjs): no page action, the window comes; chosen again it goes.
        assert.deepEqual(await calls(), [], 'Keys and tools runs no page action');
        await page.locator('#h5-float-keys').waitFor({ state: 'visible', timeout: 5000 });
        assert.equal(await page.evaluate(() => localStorage.getItem('h5-float-keys-shown')), 'on');
        const again = await handlePoint();
        await openFan(again);
        assert.equal(await page.locator('#h5-handle-fan .h5-fan-button[data-fan-button="float"]').getAttribute('data-on'), '', 'the button shows that the window is shown');
        await hoverOn(id, again);
        assert.match(await page.locator('#h5-handle-fan .h5-fan-pill').innerText(), /Hide keys and tools\s+Shown\. Choose it again to hide it/);
        await touch('touchEnd');
        await fanGone();
        await idle();
        await page.locator('#h5-float-keys').waitFor({ state: 'detached', timeout: 5000 });
        assert.equal(await page.evaluate(() => localStorage.getItem('h5-float-keys-shown')), null);
        continue;
      }
      assert.deepEqual(await calls(), [EXPECTED[id]], `${LABELS[id]} runs ${EXPECTED[id][0]}`);
    }

    // ── Study mode, the handle's own button: the lift opens the study bubble (at its fixed place; nothing is due in this mock: the empty state) ──
    {
      const from = await handlePoint();
      await openFan(from);
      await hoverOn('study', from);
      await touch('touchEnd');
      await fanGone();
      await idle();
      await page.locator('#h5-study-bubble').waitFor({ state: 'visible', timeout: 5000 });
      await page.locator('#h5-study-empty').waitFor({ state: 'visible', timeout: 5000 });
      assert.deepEqual(await calls(), [], 'Study mode is not a page action');
      await page.locator('#h5-study-close').tap();
      await page.locator('#h5-study-bubble').waitFor({ state: 'detached', timeout: 3000 });
    }

    // ── Cancel: lifting on the ball or away from every button changes nothing ──
    let start = await handlePoint();
    await openFan(start);
    await touch('touchEnd'); // on the ball itself
    await fanGone();
    await idle();
    assert.deepEqual(await calls(), [], 'a lift on the ball cancels');
    await openFan(start);
    await touch('touchMove', 200, 300);
    await touch('touchMove', 190, 310);
    assert.equal(await page.locator('#h5-handle-fan .h5-fan-button[data-hover]').count(), 0, 'away from every button: none is hovered');
    assert.equal(await page.locator('#h5-handle-fan .h5-fan-pill').count(), 0, 'and no pill');
    await touch('touchEnd');
    await fanGone();
    await idle();
    assert.deepEqual(await calls(), [], 'a lift away from the buttons cancels');
    // Sliding over a button and away again, then lifting, runs nothing either.
    await openFan(start);
    await hoverOn('paste', start);
    await touch('touchMove', 200, 330);
    await touch('touchMove', 195, 335);
    await touch('touchEnd');
    await fanGone();
    assert.deepEqual(await calls(), [], 'slid away again: cancelled');
    // Escape (a keyboard beside the finger) and a cancelled touch close it too.
    await openFan(start);
    await page.keyboard.press('Escape');
    await fanGone();
    await touch('touchCancel');
    await idle();
    assert.deepEqual(await calls(), []);
    await openFan(start);
    await touch('touchCancel');
    await fanGone();
    await idle();
    assert.deepEqual(await calls(), [], 'a cancelled touch');
    const opens = await page.evaluate(() => localStorage.getItem('h5-handle-fan-opens'));
    assert.ok(Number(opens) >= 3, `the opens are counted (${opens})`);

    // ── After the first three uses only the label under the finger shows ──
    await openFan(start);
    assert.equal(await page.locator('#h5-handle-fan .h5-fan-legend').count(), 0, 'no legend after the first three uses');
    await touch('touchEnd');
    await fanGone();
    await idle();

    // ── The stay-down rule: Scroll, Mouse and Move are chosen by staying 300 ms; the same touch carries on as the tool ──
    // A lift before the 300 ms only closes the fan.
    await openFan(start);
    await hoverOn('scroll', start);
    await touch('touchEnd');
    await fanGone();
    await idle();
    assert.equal((await handleState()).state, 'idle', 'lifted early on Scroll: nothing started');
    // Scroll: the ring fills, a tick at the end, then the finger's drags scroll the terminal.
    const top = () => page.evaluate(() => document.querySelector('.h5-xterm:not([hidden]) .xterm-viewport').scrollTop);
    await page.evaluate(() => { document.querySelector('.h5-xterm:not([hidden]) .xterm-viewport').scrollTop = 1e9; });
    await page.waitForFunction(() => !window.__h5HandleScrolling());
    const before = await top();
    await openFan(start);
    await page.evaluate(() => { window.__vibrations.length = 0; });
    const onScroll = await hoverOn('scroll', start);
    assert.equal(await page.locator('#h5-handle-fan .h5-fan-stay').count(), 1, 'a ring around the stay-down button');
    await page.waitForFunction(() => document.getElementById('h5-mouse-handle').dataset.state === 'scroll', null, { timeout: 4000 });
    assert.equal(await page.locator('#h5-handle-fan').count(), 0, 'chosen: the fan is gone');
    assert.ok((await page.evaluate(() => window.__vibrations.length)) >= 1, 'ticks on entering and on choosing');
    for (let i = 1; i <= 8; i++) await touch('touchMove', onScroll.x, onScroll.y - 20 * i); // finger up = older lines (the terminal was at its end)
    await page.waitForFunction(({ before }) => document.querySelector('.h5-xterm:not([hidden]) .xterm-viewport').scrollTop < before - 50, { before }, { timeout: 4000 });
    await touch('touchEnd');
    await page.waitForFunction(() => !window.__h5HandleScrolling(), null, { timeout: 8000 });
    await idle();
    assert.ok(Math.abs((await top()) - before) > 50, 'the same touch scrolled the terminal');
    // Mouse: the ball comes out under the finger (the dwell starts) and the lift ends it.
    await openFan(start);
    const onMouse = await hoverOn('mouse', start);
    await page.waitForFunction(() => document.getElementById('h5-mouse-ball').dataset.state === 'drag', null, { timeout: 4000 });
    const ballAt = await page.evaluate(() => { const r = document.getElementById('h5-mouse-ball').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    near(ballAt.x, onMouse.x, 1.5, 'the ball is under the finger (x)');
    near(ballAt.y, onMouse.y, 1.5, 'the ball is under the finger (y)');
    assert.equal(await page.locator('#h5-handle-fan').count(), 0);
    await shot('mouse-out');
    await touch('touchEnd');
    await idle();
    assert.deepEqual(await calls(), [], 'no page action ran');
    // Move: the same touch carries the handle; the lift places it and keeps the place.
    await openFan(start);
    const onMove = await hoverOn('move', start);
    await page.waitForFunction(() => document.getElementById('h5-mouse-handle').dataset.state === 'move', null, { timeout: 4000 });
    assert.equal(await page.locator('#h5-mouse-handle-pill').isVisible(), true, 'the pill "Let go to place it here"');
    const carried = { x: 150, y: 400 };
    for (let i = 1; i <= 6; i++) await touch('touchMove', onMove.x + (carried.x - onMove.x) * i / 6, onMove.y + (carried.y - onMove.y) * i / 6);
    await page.waitForFunction(({ x, y }) => { const b = document.querySelector('#h5-mouse-handle .h5-mouse-handle-bar').getBoundingClientRect(); return Math.abs(b.left + b.width / 2 - x) < 3 && Math.abs(b.top + b.height / 2 - y) < 3; }, carried);
    await touch('touchEnd');
    await idle();
    const placed = await handlePoint();
    near(placed.x, carried.x, 3, 'it stays where the finger left it (x)');
    near(placed.y, carried.y, 3, 'it stays where the finger left it (y)');
    const stored = JSON.parse(await page.evaluate(() => localStorage.getItem('h5-mouse-handle')));
    assert.ok(stored.x > 0.3 && stored.x < 0.45, `the place is kept per device (${JSON.stringify(stored)})`);
    // From a handle that was moved off the edge the fan is centred on the handle itself and opens toward the side with more room.
    await openFan(placed);
    assert.equal(await page.evaluate(() => document.getElementById('h5-handle-fan').hasAttribute('data-docked')), false, 'not docked');
    assert.equal(await page.evaluate(() => document.getElementById('h5-handle-fan').dataset.side), 'right', 'the handle is in the left half: the fan opens to the right');
    all = await buttons();
    near(all.needs.x, placed.x + 74.75, 1, 'the inner arc is centred on the handle itself');
    near(all.hide.x, (await area()).right - 33, 0.6, 'and the column is 33 px from the right edge');
    await shot('moved-handle');
    await touch('touchEnd');
    await fanGone();
    await idle();
    // Back to the edge for the rest.
    await page.evaluate(() => localStorage.removeItem('h5-mouse-handle'));
    await reopen();
    start = await handlePoint();

    // ── The handle at the left edge: the fan opens to the right and the column is on the right edge ──
    await page.evaluate(() => localStorage.setItem('h5-mouse-handle', JSON.stringify({ x: 0, y: 0.4 })));
    await reopen();
    const leftStart = await handlePoint();
    await openFan(leftStart);
    assert.equal(await page.evaluate(() => document.getElementById('h5-handle-fan').dataset.side), 'right');
    all = await buttons();
    const la = await area();
    near(all.hide.x, la.right - 33, 0.6, 'the column is on the right edge');
    near(all.needs.x, la.left + 74.75, 0.6, 'the inner arc is 74.75 px from the left edge');
    await shot('left-edge');
    await touch('touchEnd');
    await fanGone();
    await page.evaluate(() => localStorage.removeItem('h5-mouse-handle'));
    await reopen();
    start = await handlePoint();

    // ── Hide the handle: it goes at once with an Undo capsule; Undo brings it back; the switch in Settings does too ──
    await openFan(start);
    await hoverOn('hide', start);
    await touch('touchEnd');
    await page.waitForFunction(() => getComputedStyle(document.getElementById('h5-mouse-handle')).display === 'none', null, { timeout: 4000 });
    assert.equal(await page.evaluate(() => localStorage.getItem('h5-mouse-handle-shown')), 'off', 'kept per device');
    const capsule = page.locator('.h5-notice-capsule', { hasText: 'Handle hidden. Bring it back in Settings › General › Touch, sound and vibration.' });
    await capsule.waitFor({ state: 'visible' });
    assert.equal(await capsule.locator('[data-action="Undo"]').count(), 1, 'the capsule offers Undo');
    await shot('hidden-undo');
    await capsule.locator('[data-action="Undo"]').click();
    await page.waitForFunction(() => getComputedStyle(document.getElementById('h5-mouse-handle')).display === 'block', null, { timeout: 4000 });
    assert.equal(await page.evaluate(() => localStorage.getItem('h5-mouse-handle-shown')), null, 'shown again: the key is gone');
    // Hidden again, then the switch in Settings brings it back, without a reload.
    await reopen(false); // the real page actions: openSettings is one of the recorded ones
    await page.evaluate(() => { localStorage.setItem('h5-mouse-handle-shown', 'off'); window.dispatchEvent(new Event('h5-handle-options')); });
    await page.waitForFunction(() => getComputedStyle(document.getElementById('h5-mouse-handle')).display === 'none');
    await openMouseHandle(page);
    assert.equal(await page.locator('#h5-mouse-handle-shown-input').isChecked(), false, 'the switch says it is hidden');
    await page.locator('#h5-mouse-handle-shown').tap();
    await page.waitForFunction(() => getComputedStyle(document.getElementById('h5-mouse-handle')).display === 'block', null, { timeout: 4000 });
    assert.equal(await page.locator('#h5-mouse-handle-shown-input').isChecked(), true);
    assert.equal(await page.evaluate(() => localStorage.getItem('h5-mouse-handle-shown')), null);
    // The other three switches write their option, and off again takes it back.
    for (const [id, key] of [['h5-mouse-ball-program', 'h5-mouse-ball-program'], ['h5-handle-fan-switch', 'h5-handle-fan'], ['h5-handle-fade-switch', 'h5-handle-fade']]) {
      await page.locator(`#${id}`).tap();
      await page.waitForFunction(name => localStorage.getItem(name) === 'off', key);
      await page.locator(`#${id}`).tap();
      await page.waitForFunction(name => localStorage.getItem(name) === null, key);
    }
    await closeMouseHandle(page);
    await page.waitForTimeout(400);
    start = await handlePoint();

    // ── Handle settings opens Settings, "Mouse handle" (the page action itself, not the stub) ──
    await reopen(false);
    start = await handlePoint();
    await openFan(start);
    await hoverOn('settings', start);
    await touch('touchEnd');
    await page.locator('#h5-sec-mouse-handle').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#h5-sec-mouse-handle .h5-switch-row').count(), 4, 'the four switches');
    await shot('mouse-handle-settings');

    // ── The switch off keeps today's long press: the handle is picked up to move it ──
    await page.locator('#h5-handle-fan-switch').tap();
    await page.waitForFunction(() => localStorage.getItem('h5-handle-fan') === 'off');
    assert.equal(await page.locator('#h5-handle-fan-switch-input').isChecked(), false);
    await closeMouseHandle(page);
    await page.waitForTimeout(400);
    start = await handlePoint();
    await touch('touchStart', start.x, start.y);
    await page.waitForFunction(() => document.getElementById('h5-mouse-handle').dataset.state === 'move', null, { timeout: 5000 });
    assert.equal(await page.locator('#h5-handle-fan').count(), 0, 'no fan with the switch off');
    assert.equal(await page.locator('#h5-mouse-handle-pill').isVisible(), true, 'the old "Let go to place it here"');
    await touch('touchEnd');
    await idle();
    await page.evaluate(() => localStorage.removeItem('h5-handle-fan'));

    // ── The keyboard open: the visible terminal is short; the fan stays inside the free box and the column goes with it ──
    await page.setViewportSize({ width: 390, height: 540 });
    await page.waitForFunction(() => { const b = document.querySelector('#h5-mouse-handle .h5-mouse-handle-bar').getBoundingClientRect(); return b.bottom < 540; });
    await page.waitForTimeout(600); // the handle is placed again on the next check
    start = await handlePoint();
    await openFan(start);
    all = await buttons();
    const ka = await area();
    for (const id of [...PHONE_ARC, ...COLUMN_ORDER]) assert.ok(all[id].y >= ka.top + 32 - 0.6 && all[id].y <= ka.bottom - 32 + 0.6, `keyboard open: ${id} inside the free box (${all[id].y} in ${ka.top + 32}..${ka.bottom - 32})`);
    assert.ok(Math.max(...PHONE_ARC.map(id => all[id].y)) <= ka.bottom - 32 + 0.6, 'no button below the visible terminal\'s bottom minus 32 px');
    assert.ok(all.keyboard.y <= ka.bottom - 32 + 0.6 && all.hide.y >= ka.top + 32 - 0.6, 'the column moved up with it');
    await shot('keyboard-open');
    await touch('touchEnd');
    await fanGone();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(400);

    assert.deepEqual(errors, [], 'no page errors on the phone');
    await context.close();

    // ════════ The Study button does not depend on the Learn setting ════════
    {
      // [options, whether the button is in the fan]: the setting off (the first choice switches it on), the Learn app off, a server without the setting.
      for (const [options, present, why] of [[{ studyOn: false }, true, 'the setting is off: the button is in the fan'], [{ studyOn: true }, true, 'the setting is on'], [{ learnOn: false }, false, 'the Learn app is off: no button'], [{ noStudyField: true }, false, 'a server without the setting: no button']]) {
        const phone = await openPage(browser, { storage: { 'h5-handle-fan-opens': '3' }, ...options });
        await openTerminal(phone.page);
        if (options.learnOn === false) await phone.page.waitForFunction(() => window.H5UI.get().learnEnabled === false);
        const c3 = await phone.context.newCDPSession(phone.page);
        const at = await phone.page.evaluate(() => { const b = document.querySelector('#h5-mouse-handle .h5-mouse-handle-bar').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; });
        await c3.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.x, y: at.y }] });
        await phone.page.locator('#h5-handle-fan').waitFor({ state: 'attached', timeout: 5000 });
        await phone.page.waitForFunction(() => document.querySelectorAll('#h5-handle-fan .h5-fan-button').length > 0);
        const ids = await phone.page.evaluate(() => [...document.querySelectorAll('#h5-handle-fan .h5-fan-button')].map(el => el.dataset.fanButton));
        assert.equal(ids.includes('study'), present, why);
        assert.equal(ids.length, present ? 17 : 16, `${why}: 12 + ${present ? 5 : 4} buttons`);
        assert.deepEqual(ids.filter(id => ['hide', 'move', 'settings', 'keyboard'].includes(id)).length, 4, 'the other four of the column stay');
        await c3.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        assert.deepEqual(phone.errors, []);
        await phone.context.close();
      }
    }

    // ════════ Customizable buttons: the dialog "Fan buttons" (a bottom sheet on a phone) changes what a slot does, and the fan shows it ════════
    {
      const cz = await openPage(browser, { storage: { 'h5-handle-fan-opens': '3' } });
      const czp = cz.page;
      await openTerminal(czp);
      const cdpz = await cz.context.newCDPSession(czp);
      const tz = (type, x, y) => cdpz.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' || type === 'touchCancel' ? [] : [{ x, y }] });
      const at = () => czp.evaluate(() => { const b = document.querySelector('#h5-mouse-handle .h5-mouse-handle-bar').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; });
      const spots = () => czp.evaluate(() => Object.fromEntries([...document.querySelectorAll('#h5-handle-fan .h5-fan-button')].map(el => { const r = el.getBoundingClientRect(); return [el.dataset.fanButton, { x: r.left + r.width / 2, y: r.top + r.height / 2, index: Number(el.dataset.index), group: el.dataset.group }]; })));
      const fanAt = async () => {
        const from = await at();
        await tz('touchStart', from.x, from.y);
        await czp.locator('#h5-handle-fan').waitFor({ state: 'attached', timeout: 5000 });
        await czp.waitForFunction(() => document.querySelectorAll('#h5-handle-fan .h5-fan-button').length > 0);
        return from;
      };
      const liftOn = async id => {
        const from = await fanAt();
        const b = (await spots())[id];
        for (let i = 1; i <= 6; i += 1) await tz('touchMove', from.x + (b.x - from.x) * i / 6, from.y + (b.y - from.y) * i / 6);
        await czp.waitForFunction(name => document.querySelector(`#h5-handle-fan .h5-fan-button[data-fan-button="${name}"]`)?.hasAttribute('data-hover'), id);
        await tz('touchEnd');
        await czp.waitForFunction(() => !document.getElementById('h5-handle-fan'), null, { timeout: 4000 });
        await czp.waitForFunction(() => document.getElementById('h5-mouse-handle').dataset.state === 'idle', null, { timeout: 4000 });
      };
      const stored = () => czp.evaluate(() => localStorage.getItem('h5-fan-layout'));
      assert.equal(await stored(), null, 'nothing is stored for the default fan');
      await liftOn('customize');
      const sheet = czp.locator('#h5-fan-buttons');
      await sheet.waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(await sheet.getAttribute('data-layout'), 'sheet', 'a bottom sheet on a phone');
      assert.equal(await czp.locator('#h5-fan-buttons-title').innerText(), 'Fan buttons');
      assert.equal(await czp.locator('#h5-fan-buttons [data-fan-slot]').count(), 13, 'the 13 slots, inner arc then outer arc');
      assert.equal(await czp.locator('#h5-fan-buttons-restore').isDisabled(), true, 'nothing to restore yet');
      const heights = await czp.evaluate(() => [...document.querySelectorAll('#h5-fan-buttons [data-fan-slot], #h5-fan-buttons-close')].map(el => el.getBoundingClientRect().height));
      assert.ok(heights.every(height => height >= 43.5), `touch targets of 44 px: ${heights}`);
      // Recent sessions stays a choice, and says why a phone's fan does not have it.
      await czp.locator('#h5-fan-buttons [data-fan-slot="0"]').click();
      assert.match(await czp.locator('li[data-fan-function="sessions"]').innerText(), /Recent sessions\s+Computer only: a phone has the Recent row/);
      await czp.keyboard.press('Escape');
      await czp.waitForFunction(() => !document.querySelector('[role="listbox"]'));
      // Slot 1 (inner arc 1) runs Keys and tools now: it swaps with the slot that function was in.
      await czp.locator('#h5-fan-buttons [data-fan-slot="0"]').click();
      await czp.locator('li[data-fan-function="float"]').click();
      await czp.waitForFunction(() => { try { return JSON.parse(localStorage.getItem('h5-fan-layout'))[0] === 'float'; } catch { return false; } });
      const layout = JSON.parse(await stored());
      assert.equal(layout.length, 13);
      assert.equal(layout[12], 'scroll', 'the other slot took what this one had');
      assert.equal(new Set(layout).size, 13);
      // In the slot of Customize buttons the functions that are in no slot cannot be chosen: the way back stays.
      await czp.locator('#h5-fan-buttons [data-fan-slot="7"]').click();
      assert.equal(await czp.locator('li[data-fan-function="draft"]').getAttribute('aria-disabled'), 'true');
      assert.equal(await czp.locator('li[data-fan-function="esc"]').getAttribute('aria-disabled'), 'true', 'Esc is a function in no slot of the default fan');
      await czp.keyboard.press('Escape');
      await czp.waitForFunction(() => !document.querySelector('[role="listbox"]'));
      // Draft keyboard (in no slot) takes the place of Mouse (slot 2).
      await czp.locator('#h5-fan-buttons [data-fan-slot="1"]').click();
      await czp.locator('li[data-fan-function="draft"]').click();
      await czp.waitForFunction(() => { try { return JSON.parse(localStorage.getItem('h5-fan-layout'))[1] === 'draft'; } catch { return false; } });
      await czp.locator('#h5-fan-buttons-close').click();
      await sheet.waitFor({ state: 'detached', timeout: 5000 });
      // The fan shows it: Keys and tools first (amber, its own group), Draft keyboard second, Scroll last (blue), no Mouse; the colours follow the function.
      await fanAt();
      const shown = await spots();
      assert.equal(shown.float.index, 0);
      assert.equal(shown.draft.index, 1);
      assert.equal(shown.scroll.index, 11); // the last of a phone's twelve (no Recent sessions)
      assert.equal(shown.mouse, undefined, 'Mouse is in no slot now');
      assert.equal(shown.customize.index > 0, true, 'Customize buttons is still in the fan');
      assert.deepEqual([shown.float.group, shown.draft.group, shown.scroll.group], ['input', 'input', 'tool']);
      await tz('touchEnd');
      await czp.waitForFunction(() => !document.getElementById('h5-handle-fan'));
      // Restore defaults clears it.
      await liftOn('customize');
      await sheet.waitFor({ state: 'visible', timeout: 5000 });
      await czp.locator('#h5-fan-buttons-restore').click();
      await czp.waitForFunction(() => localStorage.getItem('h5-fan-layout') === null);
      await czp.locator('#h5-fan-buttons-close').click();
      await sheet.waitFor({ state: 'detached', timeout: 5000 });
      await fanAt();
      const back = await spots();
      assert.deepEqual(Object.keys(back).filter(id => !COLUMN_ORDER.includes(id)).sort((x, y) => back[x].index - back[y].index), PHONE_ARC, 'the default fan again');
      await tz('touchEnd');
      assert.deepEqual(cz.errors, [], 'no page errors while customizing');
      await cz.context.close();
    }

    // ════════ A narrow phone: 320 px ════════
    {
      const narrow = await openPage(browser, { viewport: { width: 320, height: 640 }, storage: { 'h5-handle-fan-opens': '3' } });
      await openTerminal(narrow.page);
      const cdp2 = await narrow.context.newCDPSession(narrow.page);
      const handle = await narrow.page.evaluate(() => { const b = document.querySelector('#h5-mouse-handle .h5-mouse-handle-bar').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; });
      await cdp2.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: handle.x, y: handle.y }] });
      await narrow.page.locator('#h5-handle-fan').waitFor({ state: 'attached', timeout: 5000 });
      await narrow.page.waitForFunction(() => document.querySelectorAll('#h5-handle-fan .h5-fan-button').length === 17);
      const spots = await narrow.page.evaluate(() => [...document.querySelectorAll('#h5-handle-fan .h5-fan-button')].map(el => { const r = el.getBoundingClientRect(); return { id: el.dataset.fanButton, x: r.left + r.width / 2, y: r.top + r.height / 2 }; }));
      for (const s of spots) assert.ok(s.x >= 16 && s.x <= 320 - 14, `320 px: ${s.id} is on the screen (${s.x})`);
      const col = spots.filter(s => ['hide', 'move', 'study', 'settings', 'keyboard'].includes(s.id));
      const arcs = spots.filter(s => !['hide', 'move', 'study', 'settings', 'keyboard'].includes(s.id));
      assert.ok(Math.min(...arcs.map(s => s.x)) - 18 > Math.max(...col.map(s => s.x)) + 18, 'the arcs do not reach the column on a 320 px phone');
      assert.equal(await narrow.page.locator('#h5-handle-fan .h5-fan-legend').count(), 0, 'no legend after the first three uses');
      if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await narrow.page.screenshot({ path: path.join(SHOTS, 'fan-open-320.png') }); }
      await cdp2.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      assert.deepEqual(narrow.errors, []);
      await narrow.context.close();
    }

    // ════════ A computer: 1440 x 900, the real mouse ════════
    {
      const desk = await openPage(browser, { touch: false, viewport: { width: 1440, height: 900 }, storage: { 'h5-handle-fan-opens': '3' } });
      const dp = desk.page;
      await openTerminal(dp, { touch: false });
      await dp.evaluate(STUB);
      const dcalls = () => dp.evaluate(() => window.__fan.splice(0));
      const point = () => dp.evaluate(() => { const b = document.querySelector('#h5-mouse-handle .h5-mouse-handle-bar').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; });
      const dbuttons = () => dp.evaluate(() => Object.fromEntries([...document.querySelectorAll('#h5-handle-fan .h5-fan-button')].map(el => { const r = el.getBoundingClientRect(); return [el.dataset.fanButton, { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }]; })));
      const darea = () => dp.evaluate(() => { const box = document.getElementById('h5-terminal').getBoundingClientRect(); const bottom = document.getElementById('h5-bottom'); const top = bottom && !bottom.hasAttribute('data-block') ? bottom.getBoundingClientRect().top : Infinity; return { left: box.left, top: box.top, right: box.right, bottom: Math.min(box.bottom, top >= box.bottom ? Infinity : top) }; });
      const start1 = await point();
      await dp.mouse.move(start1.x, start1.y);
      await dp.mouse.down();
      await dp.locator('#h5-handle-fan').waitFor({ state: 'attached', timeout: 5000 });
      await dp.waitForFunction(() => document.querySelectorAll('#h5-handle-fan .h5-fan-button').length > 0);
      await dp.waitForFunction(() => document.getAnimations().filter(animation => animation.id && animation.id.startsWith('h5-motion:fan-open')).length === 0, null, { timeout: 3000 });
      const db = await dbuttons();
      const da = await darea();
      assert.equal(Object.keys(db).includes('draft'), false, 'a computer has no draft keyboard key');
      assert.equal(Object.keys(db).includes('keyboard'), false, 'and no terminal keyboard');
      for (const id of ['scroll', 'mouse', 'sessions', 'needs', 'newSession', 'docs', 'commands', 'customize', 'voice', 'paste', 'copy', 'width', 'float', 'hide', 'move', 'study', 'settings']) assert.ok(db[id], `${id} is there`);
      assert.equal(Object.keys(db).length, 17, '13 + 4 buttons');
      for (const id of Object.keys(db)) { near(db[id].w, 36, 0.6, `${id} keeps 36 px on a computer`); }
      near(db.sessions.x, da.right - 74.75, 0.8, 'the same radius on a wide window');
      near(db.hide.x, da.left + 33, 0.8, 'the column is 33 px from the far edge of the terminal pane');
      for (const id of Object.keys(db)) assert.ok(db[id].y >= da.top + 32 - 0.8 && db[id].y <= da.bottom - 32 + 0.8, `${id} inside the free box on a computer`);
      if (SHOTS) await dp.screenshot({ path: path.join(SHOTS, 'fan-open-1440.png') });
      // Slide with the button held onto Paste, release.
      const paste = db.paste;
      await dp.mouse.move((start1.x + paste.x) / 2, (start1.y + paste.y) / 2, { steps: 4 });
      await dp.mouse.move(paste.x, paste.y, { steps: 4 });
      await dp.waitForFunction(() => { const el = document.querySelector('#h5-handle-fan .h5-fan-button[data-fan-button="paste"]'); return el?.hasAttribute('data-hover') && el.getBoundingClientRect().width >= 47.5; });
      const grown = await dbuttons();
      near(grown.paste.w, 48, 0.8, 'under the mouse it is 48 px');
      if (SHOTS) await dp.screenshot({ path: path.join(SHOTS, 'fan-over-paste-1440.png') });
      await dp.mouse.up();
      await dp.waitForFunction(() => !document.getElementById('h5-handle-fan'));
      assert.deepEqual(await dcalls(), [['key', { action: 'paste' }]], 'release on Paste runs it');
      // Recent sessions is a computer's button: release on it opens the switcher.
      await dp.mouse.move(start1.x, start1.y);
      await dp.mouse.down();
      await dp.locator('#h5-handle-fan').waitFor({ state: 'attached', timeout: 5000 });
      await dp.waitForFunction(() => document.querySelector('#h5-handle-fan .h5-fan-button[data-fan-button="sessions"]'));
      await dp.waitForFunction(() => document.getAnimations().filter(animation => animation.id && animation.id.startsWith('h5-motion:fan-open')).length === 0, null, { timeout: 3000 });
      const sessions = (await dbuttons()).sessions;
      await dp.mouse.move((start1.x + sessions.x) / 2, (start1.y + sessions.y) / 2, { steps: 4 });
      await dp.mouse.move(sessions.x, sessions.y, { steps: 4 });
      await dp.waitForFunction(() => document.querySelector('#h5-handle-fan .h5-fan-button[data-fan-button="sessions"]')?.hasAttribute('data-hover'));
      await dp.mouse.up();
      await dp.waitForFunction(() => !document.getElementById('h5-handle-fan'));
      assert.deepEqual(await dcalls(), [['openSwitcher']], 'release on Recent sessions runs it');
      // Customize buttons opens the dialog "Fan buttons" as a centred dialog on a computer.
      await dp.mouse.move(start1.x, start1.y);
      await dp.mouse.down();
      await dp.locator('#h5-handle-fan').waitFor({ state: 'attached', timeout: 5000 });
      await dp.waitForFunction(() => document.querySelector('#h5-handle-fan .h5-fan-button[data-fan-button="customize"]'));
      const customize = (await dbuttons()).customize;
      await dp.mouse.move((start1.x + customize.x) / 2, (start1.y + customize.y) / 2, { steps: 4 });
      await dp.mouse.move(customize.x, customize.y, { steps: 4 });
      await dp.waitForFunction(() => document.querySelector('#h5-handle-fan .h5-fan-button[data-fan-button="customize"]')?.hasAttribute('data-hover'));
      await dp.mouse.up();
      await dp.locator('#h5-fan-buttons').waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(await dp.locator('#h5-fan-buttons').getAttribute('data-layout'), null, 'a centred dialog on a computer, not a sheet');
      assert.equal(await dp.locator('#h5-fan-buttons [data-fan-slot]').count(), 13);
      assert.doesNotMatch(await dp.locator('#h5-fan-buttons').innerText(), /Computer only/, 'a computer has the button: nothing to say');
      await dp.keyboard.press('Escape');
      await dp.locator('#h5-fan-buttons').waitFor({ state: 'detached', timeout: 5000 });
      assert.deepEqual(await dcalls(), []);
      // Cancel with the mouse: release on the ball.
      await dp.mouse.move(start1.x, start1.y);
      await dp.mouse.down();
      await dp.locator('#h5-handle-fan').waitFor({ state: 'attached', timeout: 5000 });
      await dp.mouse.up();
      await dp.waitForFunction(() => !document.getElementById('h5-handle-fan'));
      assert.deepEqual(await dcalls(), []);
      // Escape with the button held closes it.
      await dp.mouse.move(start1.x, start1.y);
      await dp.mouse.down();
      await dp.locator('#h5-handle-fan').waitFor({ state: 'attached', timeout: 5000 });
      await dp.keyboard.press('Escape');
      await dp.waitForFunction(() => !document.getElementById('h5-handle-fan'));
      await dp.mouse.up();
      assert.deepEqual(await dcalls(), []);
      // Stay on Mouse with the button held: the ball comes out under the mouse.
      await dp.mouse.move(start1.x, start1.y);
      await dp.mouse.down();
      await dp.locator('#h5-handle-fan').waitFor({ state: 'attached', timeout: 5000 });
      await dp.waitForFunction(() => document.querySelector('#h5-handle-fan .h5-fan-button[data-fan-button="mouse"]'));
      const mouse = (await dbuttons()).mouse;
      await dp.mouse.move((start1.x + mouse.x) / 2, (start1.y + mouse.y) / 2, { steps: 4 });
      await dp.mouse.move(mouse.x, mouse.y, { steps: 4 });
      await dp.waitForFunction(() => document.getElementById('h5-mouse-ball').dataset.state === 'drag', null, { timeout: 4000 });
      await dp.mouse.up();
      await dp.waitForFunction(() => { const el = document.getElementById('h5-mouse-handle'); return el.dataset.state === 'idle' && !el.dataset.mouse; }, null, { timeout: 4000 });
      assert.equal(await dp.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no horizontal overflow on a computer');
      assert.deepEqual(desk.errors, [], 'no page errors on the computer');
      await desk.context.close();
    }
    console.log('fan browser test: ok');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });

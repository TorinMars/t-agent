// A size change of the terminal's box must reach the PTY even when the page misses the moment ("Resizing in step with the PTY" in docs/design/terminals.md):
// the box grows while a history holds the page back (a fresh load, a reconnect, an older server without `resize_sync`, a restart of the service with the page
// in front or hidden), a `resized` answer is lost or comes after the pause, or no answer ever comes. The real server (its own data folder and port), a real shell and the real page in
// headless Chromium, on a computer and on a phone. In the end the xterm has the size that fits its box, the PTY has the same (`stty size`) and less than one
// row stays empty under the last row. The page's WebSocket is wrapped to lose frames; a style shrinks the box and is removed right after the page sent its
// size for a history, so the change lands inside the pause without any timing.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { serverEnv } = require('../test-support/agent-homes');

const ROOT = path.resolve(__dirname, '..');
const WAIT = { timeout: 30000 };
const LIMIT_MS = 240000;
const ASKS = 4; // one, and three more while no answer comes

async function startServer(temp, port = 0) {
  const data = path.join(temp, 'server-data');
  const home = path.join(temp, 'home');
  fs.mkdirSync(home, { recursive: true });
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: serverEnv({ HOST: '127.0.0.1', PORT: String(port), NODE_ENV: 'test', ACCESS_MODE: 'local', SESSION_SECRET: 'resize-recover-test-secret-'.repeat(3),
      T_AGENT_DATA_DIR: data, TAGENT_HOME: data, T_AGENT_DB_PATH: path.join(data, 'db.sqlite'), TASKS_BASE_DIR: path.join(temp, 'tasks'),
      SINGLE_USER_ID: 'local', HOME: home, ZDOTDIR: home }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const listening = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server startup timed out: ${output}`)), 30000);
    child.once('exit', () => { clearTimeout(timer); reject(new Error(`server exited: ${output}`)); });
    child.stderr.on('data', chunk => { output += chunk; });
    child.stdout.on('data', chunk => {
      output += chunk;
      const found = output.match(/Server running at http:\/\/localhost:(\d+)/);
      if (found) { clearTimeout(timer); resolve(Number(found[1])); }
    });
  });
  return { port: listening, base: `http://127.0.0.1:${listening}`, child };
}

async function stopServer(server) {
  if (server.child.exitCode !== null || server.child.signalCode !== null) return;
  const gone = new Promise(resolve => server.child.once('exit', resolve));
  server.child.kill('SIGTERM');
  const hard = setTimeout(() => server.child.kill('SIGKILL'), 10000);
  await gone;
  clearTimeout(hard);
}

// What the page gets from the test: its terminals and fit addons, its sockets, the sizes it sends, and the switches that lose frames.
function instrument() {
  const test = window.sizeTest = { sockets: [], sent: [], terms: [], fits: [], dropResized: 0, armed: false, late: 0 };
  const grab = (name, list) => {
    let Real;
    Object.defineProperty(window, name, {
      configurable: true,
      get: () => Real,
      set: value => { Real = name === 'Terminal' ? class extends value { constructor(...args) { super(...args); list.push(this); this.hook(); } } : { [name]: class extends value[name] { constructor(...args) { super(...args); list.push(this); } } }; },
    });
  };
  grab('Terminal', test.terms);
  grab('FitAddon', test.fits);
  const style = () => {
    const node = document.createElement('style');
    node.id = 'shrunk';
    node.textContent = '#h5-terminal { margin-bottom: 70px !important }';
    (document.head || document.documentElement).append(node);
  };
  test.shrink = style;
  // The page calls this (from `scrollToBottom`) right before it sends its size for a history; the microtask runs after the send, inside the pause.
  const afterHistory = () => {
    if (!test.armed) return;
    test.armed = false;
    queueMicrotask(() => { document.getElementById('shrunk')?.remove(); test.grown = true; });
  };
  window.addEventListener('DOMContentLoaded', () => {
    if (sessionStorage.getItem('shrunk')) { sessionStorage.removeItem('shrunk'); style(); test.armed = true; }
    // Small while the socket opens, full again as soon as the history is replayed, and every `resized` frame comes after the pause.
    if (sessionStorage.getItem('late')) { sessionStorage.removeItem('late'); style(); test.late = 1000; }
  });
  // `Terminal.prototype` is reached through the instance: the class above calls `hook` once it exists.
  Object.defineProperty(Object.prototype, 'hook', {
    configurable: true,
    enumerable: false,
    writable: true,
    value() {
      if (typeof this.scrollToBottom !== 'function') return;
      const reset = this.reset.bind(this);
      const scroll = this.scrollToBottom.bind(this);
      let replaying = false; // the replay of a history resets first; a fit before it scrolls too and must not count
      this.reset = () => { replaying = true; if (test.late) document.getElementById('shrunk')?.remove(); reset(); };
      this.scrollToBottom = () => { if (replaying) { replaying = false; afterHistory(); } scroll(); };
    },
  });
  const Real = window.WebSocket;
  const text = data => (typeof data === 'string' ? data : new TextDecoder().decode(data));
  const parsed = data => { try { const value = JSON.parse(text(data)); return value && typeof value.type === 'string' ? value : null; } catch { return null; } };
  window.WebSocket = class extends Real {
    constructor(...args) { super(...args); if (String(args[0]).includes('/terminal')) test.sockets.push(this); }
    send(data) {
      const message = typeof data === 'string' ? null : parsed(data);
      if (message && message.type === 'resize') test.sent.push(message);
      super.send(data);
    }
    set onmessage(handler) {
      this.handler = handler;
      super.onmessage = handler && (event => {
        const message = typeof event.data === 'string' ? null : parsed(event.data);
        if (message && sessionStorage.getItem('legacy')) {
          if (message.type === 'resized') return;
          if (message.type === 'history') { delete message.resize_sync; handler({ data: new TextEncoder().encode(JSON.stringify(message)).buffer }); return; }
        }
        if (message && message.type === 'resized' && test.dropResized > 0) { test.dropResized -= 1; return; }
        if (message && message.type === 'resized' && test.late) { test.answered = (test.answered || 0) + 1; setTimeout(() => handler(event), test.late); return; }
        handler(event);
      });
    }
    get onmessage() { return this.handler; }
  };
}

const state = page => page.evaluate(() => {
  const test = window.sizeTest;
  const el = document.querySelector('.h5-xterm:not([hidden])');
  const screen = el && el.querySelector('.xterm-screen');
  const index = test.terms.findIndex(term => term.element && el && el.contains(term.element));
  if (index < 0 || !screen) return null;
  const term = test.terms[index];
  const fit = TerminalViewport.propose(term, test.fits[index], el);
  return { cols: term.cols, rows: term.rows, fit, gap: el.getBoundingClientRect().bottom - screen.getBoundingClientRect().bottom, cell: screen.getBoundingClientRect().height / term.rows,
    box: document.getElementById('h5-terminal').clientHeight, shrunk: Boolean(document.getElementById('shrunk')) };
});

// The size the PTY has, asked of the shell itself.
async function ptySize(page) {
  const mark = `S${Date.now() % 1000000}`;
  await page.evaluate(value => {
    const socket = window.sizeTest.sockets.at(-1);
    socket.send(`clear; echo ${value}:$(stty size | tr ' ' x):\r`);
  }, mark);
  const found = await page.waitForFunction(value => {
    const rows = document.querySelector('.h5-xterm:not([hidden]) .xterm-rows');
    const match = rows && rows.textContent.match(new RegExp(`${value}:(\\d+)x(\\d+):`));
    return match ? { rows: Number(match[1]), cols: Number(match[2]) } : null;
  }, mark, WAIT);
  return found.jsonValue();
}

// Waits for the state, not for a time: the box, the xterm and the PTY agree in one look, with less than a row under the last row. A size can be on its way
// (a `resized` frame, or an ask made again after 2 s, at most three times: 6 s and the round trips), so a look that disagrees is taken again until then.
async function rightSize(page, label) {
  const agrees = now => Boolean(now && now.fit) && !now.shrunk && now.fit.cols === now.cols && now.fit.rows === now.rows && now.gap < now.cell;
  const end = Date.now() + 20000;
  for (;;) {
    const before = await state(page);
    if (agrees(before)) {
      const pty = await ptySize(page);
      const after = await state(page); // the box may have changed while the shell answered
      if (agrees(after) && pty.rows === after.rows && pty.cols === after.cols) return;
    }
    if (Date.now() > end) assert.fail(`${label}: the xterm, the PTY and the box do not agree: ${JSON.stringify(await state(page))}, PTY ${JSON.stringify(await ptySize(page))}`);
    await page.waitForTimeout(200);
  }
}

const connected = (page, count) => page.waitForFunction(n => window.sizeTest.sockets.length >= n && window.sizeTest.sockets.at(-1).readyState === 1 && window.sizeTest.terms.length > 0, count, WAIT);
const visibility = (page, value) => page.evaluate(next => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => next });
  document.dispatchEvent(new Event('visibilitychange'));
}, value);
const askedRows = page => page.evaluate(() => window.sizeTest.sent.length);

// Shrinks the box, waits until the PTY follows, and arms the growth for the next history.
async function shrinkAndArm(page, label) {
  await page.evaluate(() => window.sizeTest.shrink());
  await page.waitForFunction(() => {
    const test = window.sizeTest;
    const el = document.querySelector('.h5-xterm:not([hidden])');
    const index = test.terms.findIndex(term => term.element && el.contains(term.element));
    const fit = TerminalViewport.propose(test.terms[index], test.fits[index], el);
    return fit && fit.rows === test.terms[index].rows;
  }, null, WAIT).catch(error => { throw new Error(`${label}: the shrunk box was not followed: ${error.message}`); });
  await page.waitForTimeout(300);
  await page.evaluate(() => { window.sizeTest.armed = true; window.sizeTest.grown = false; });
}
const grown = page => page.waitForFunction(() => window.sizeTest.grown === true, null, WAIT);

async function run(browser, temp, name, options) {
  let server = await startServer(temp);
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const touch = Boolean(options.hasTouch);
  const press = locator => (touch ? locator.tap() : locator.click());
  try {
    const post = async (url, body) => (await fetch(`${server.base}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }, body: JSON.stringify(body) })).json();
    const task = await post('/api/tasks', { title: `Rows ${name}` });
    await post(`/api/tasks/${task.id}/terminals`, { title: `Shell ${name}` });
    await page.addInitScript(instrument);
    await page.goto(`${server.base}/h5`);
    await page.locator('#h5-tasks').waitFor(WAIT).catch(async () => press(page.locator('#h5-open-tasks')));
    const row = page.locator('#h5-tasks .h5-terminal-main', { hasText: `Shell ${name}` });
    if (!(await row.count())) await press(page.locator('.h5-task-item', { hasText: `Rows ${name}` }).first());
    await press(row.first());
    await connected(page, 1);
    await rightSize(page, `${name}: first open`);

    const reload = async label => {
      await page.evaluate(() => sessionStorage.setItem('shrunk', '1'));
      await page.reload();
      await connected(page, 1);
      await grown(page);
      await rightSize(page, label);
    };
    const reconnect = async label => {
      await shrinkAndArm(page, label);
      const count = await page.evaluate(() => window.sizeTest.sockets.length);
      await page.evaluate(() => window.sizeTest.sockets.at(-1).close());
      await connected(page, count + 1);
      await grown(page);
      await rightSize(page, label);
    };
    await reload(`${name}: the box grows during the history of a fresh load`);
    await reconnect(`${name}: the box grows during the history of a reconnect`);

    // An older server: no `resize_sync`, no `resized`.
    await page.evaluate(() => sessionStorage.setItem('legacy', '1'));
    await reload(`${name}: the same on a fresh load without resize_sync`);
    await reconnect(`${name}: the same on a reconnect without resize_sync`);
    await page.evaluate(() => sessionStorage.removeItem('legacy'));
    await page.reload();
    await connected(page, 1);
    await rightSize(page, `${name}: back to resize_sync`);

    // The size sent as the socket opens is answered after the pause: the history still has the size from before it, so it looked right.
    await page.evaluate(() => sessionStorage.setItem('late', '1'));
    await page.reload();
    await connected(page, 1);
    await page.waitForFunction(() => window.sizeTest.answered > 0 && !document.getElementById('shrunk'), null, WAIT);
    await page.waitForTimeout(1500); // the held frames are applied
    await rightSize(page, `${name}: the answer to the size sent at the socket's opening comes after the pause`);
    await page.reload();
    await connected(page, 1);
    await rightSize(page, `${name}: a reload after the late answer`);

    const { width, height } = options.viewport;
    // One answer is lost.
    await page.evaluate(() => { window.sizeTest.dropResized = 1; });
    await page.setViewportSize({ width, height: height - 120 });
    await page.waitForFunction(() => window.sizeTest.dropResized === 0, null, WAIT); // the change reached the page and its answer was lost
    await rightSize(page, `${name}: one resized frame lost`);

    // No answer ever comes: the page asks a few times and no more, and once again when it is shown again.
    await page.evaluate(() => { window.sizeTest.dropResized = 1000; });
    const before = await askedRows(page);
    await page.setViewportSize({ width, height: height - 240 }); // a size the page never had: its xterm cannot fit by chance
    await page.waitForTimeout(11000);
    assert.equal(await askedRows(page) - before, ASKS, `${name}: a size without an answer is asked ${ASKS} times`);
    await page.evaluate(() => { window.sizeTest.dropResized = 0; });
    await visibility(page, 'hidden');
    await visibility(page, 'visible');
    await rightSize(page, `${name}: shown again after the answers were lost`);
    const settledAsks = await askedRows(page);
    await visibility(page, 'hidden');
    await visibility(page, 'visible');
    await page.evaluate(() => window.dispatchEvent(new Event('pageshow')));
    await page.waitForTimeout(500);
    assert.equal(await askedRows(page), settledAsks, `${name}: shown again with the right size nothing is sent`);

    // The service restarts, with the page in front and with the page hidden.
    for (const hidden of [false, true]) {
      const label = `${name}: the service restarts, the page ${hidden ? 'hidden' : 'in front'}`;
      await shrinkAndArm(page, label);
      const count = await page.evaluate(() => window.sizeTest.sockets.length);
      if (hidden) await visibility(page, 'hidden');
      await stopServer(server);
      await page.waitForTimeout(500);
      server = await startServer(temp, server.port);
      if (hidden) { await page.waitForTimeout(1500); await visibility(page, 'visible'); }
      await page.waitForFunction(n => window.sizeTest.sockets.length > n && window.sizeTest.grown === true && window.sizeTest.sockets.at(-1).readyState === 1, count, WAIT);
      await rightSize(page, label);
    }
    assert.deepEqual(errors, [], 'no page error');
  } finally {
    await context.close();
    await stopServer(server);
  }
}

(async () => {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'h5-resize-recover-')));
  const limit = setTimeout(() => { console.error('test timed out'); process.exit(1); }, LIMIT_MS);
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    await run(browser, path.join(temp, 'pc'), 'computer', { viewport: { width: 1440, height: 900 } });
    await run(browser, path.join(temp, 'phone'), 'phone', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    console.log('ok');
  } finally {
    clearTimeout(limit);
    await browser.close();
    fs.rmSync(temp, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exit(1); });

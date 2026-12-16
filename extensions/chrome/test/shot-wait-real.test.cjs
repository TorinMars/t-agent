// shot with a region and a scale, wait --text / --selector and wait --idle, in local headless Chromium with the unpacked extension ("Pictures of a
// region, waiting, and scripts with an argument (1.5.0)" in docs/design/browser-extension.md). The page is editor-like (pages/wait.html): text in the
// body, in a same-origin iframe, in an open shadow root and in a hidden frame; it can keep a WebSocket, an event stream, a request that never ends
// and a poll. The browser runs at a device pixel ratio of 2, so a picture in CSS pixels differs from the default one. A small server stands in for
// T-Agent (the WebSocket the extension talks to) and for the site.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { WebSocketServer } = require('ws');
const { chromium } = require('playwright');

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

test('shot --clip / --scale / --selector, wait --text / --selector in frames and shadow DOM, wait --idle with connections that stay open', { timeout: 240000 }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tagent-shotwait-'));
  const held = new Set();
  const timers = new Set();
  const pages = { '/wait': 'wait.html', '/wait-frame.html': 'wait-frame.html' };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/hold') {
      // A request that never ends (a long poll): the response head only.
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.write('x');
      held.add(res);
      return;
    }
    if (url.pathname === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      const timer = setInterval(() => res.write('data: tick\n\n'), 100);
      timers.add(timer);
      held.add(res);
      return;
    }
    if (url.pathname === '/poll') {
      res.setHeader('Content-Type', 'text/plain');
      res.end('ok');
      return;
    }
    if (url.pathname === '/slow') {
      await delay(1500);
      res.setHeader('Content-Type', 'text/plain');
      res.end('slow');
      return;
    }
    const file = pages[url.pathname];
    if (!file) {
      res.statusCode = 404;
      res.end('no');
      return;
    }
    res.setHeader('Content-Type', 'text/html');
    res.end(await fs.readFile(path.join(__dirname, 'pages', file)));
  });
  // Two WebSockets on one server: the extension's (/api/browser-ext/ws) and the page's own chat (/chat, a frame every 50 ms).
  const wss = new WebSocketServer({ noServer: true });
  const chat = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    const pathname = new URL(req.url, 'http://x').pathname;
    if (pathname === '/api/browser-ext/ws') wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
    else if (pathname === '/chat') chat.handleUpgrade(req, socket, head, ws => chat.emit('connection', ws, req));
    else socket.destroy();
  });
  chat.on('connection', ws => {
    const timer = setInterval(() => { if (ws.readyState === 1) ws.send('frame'); }, 50);
    timers.add(timer);
    ws.on('close', () => clearInterval(timer));
    ws.on('error', () => {});
  });
  let socket, hello, seq = 0;
  const pending = new Map();
  wss.on('connection', ws => {
    socket = ws;
    ws.on('message', data => {
      const m = JSON.parse(data);
      if (m.type === 'hello') {
        hello = m;
        ws.send(JSON.stringify({ type: 'welcome', protocol: 1, server_name: 'Fixture', browser_id: 'fixture', features: ['ext.req'] }));
      }
      if (m.type === 'ping') ws.send('{"type":"pong"}');
      if (m.type === 'result') {
        pending.get(m.id)?.(m);
        pending.delete(m.id);
      }
    });
  });
  wss.on('error', () => {});
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const ext = path.resolve(__dirname, '..');
  let context;
  t.after(async () => {
    for (const timer of timers) clearInterval(timer);
    for (const res of held) res.destroy();
    await context?.close();
    for (const c of wss.clients) c.terminate();
    for (const c of chat.clients) c.terminate();
    await new Promise(resolve => wss.close(resolve));
    await new Promise(resolve => chat.close(resolve));
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  });
  context = await chromium.launchPersistentContext(dir, {
    headless: true,
    channel: 'chromium',
    viewport: null,
    args: ['--headless=new', '--force-device-scale-factor=2', '--window-size=1200,900', `--disable-extensions-except=${ext}`, `--load-extension=${ext}`]
  });
  const worker = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'));
  const extensionId = new URL(worker.url()).host;
  const setup = await context.newPage();
  await setup.goto(`chrome-extension://${extensionId}/options.html`);
  await setup.evaluate(async url => chrome.storage.local.set({ token: 'tab_local-fixture-only', server_url: url, name: 'Fixture' }), base);
  for (let n = 0; n < 100 && !hello; n++) await delay(50);
  assert.equal(hello?.protocol, 1);
  assert.equal(hello.version, '1.6.0');
  for (const feature of ['shot.zoom', 'shot.region', 'wait.idle_ignore']) assert(hello.features.includes(feature), `the hello lists ${feature}`);

  const cmd = (method, params, timeoutMs = 30000) => new Promise((resolve, reject) => {
    const id = `c_${++seq}`;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Timeout: ${method}`));
    }, timeoutMs);
    pending.set(id, m => {
      clearTimeout(timer);
      resolve(m);
    });
    socket.send(JSON.stringify({ type: 'cmd', id, method, params, timeout_ms: timeoutMs }));
  });
  const ok = async (method, params) => {
    const m = await cmd(method, params);
    assert.equal(m.ok, true, `${method}: ${JSON.stringify(m.error)}`);
    return m.result;
  };
  // A tab with a fresh page of the fixture, and the Playwright page of it.
  const used = new Set();
  const openTab = async () => {
    const opened = await ok('tabs.open', { url: `${base}/wait`, active: true });
    let page;
    for (let n = 0; n < 100 && !page; n++) {
      page = context.pages().find(p => !used.has(p) && p.url() === `${base}/wait`);
      if (!page) await delay(50);
    }
    assert(page, 'the page');
    used.add(page);
    await page.bringToFront();
    await page.waitForLoadState('load');
    let frame;
    for (let n = 0; n < 100 && !frame; n++) {
      frame = page.frames().find(f => f.url().endsWith('/wait-frame.html'));
      if (!frame) await delay(50);
    }
    return { tabId: opened.tab.tab_id, page, frame };
  };
  // The pixels of a picture, read by a page of the browser.
  const decoder = await context.newPage();
  await decoder.goto('about:blank');
  const pixels = async (b64, points) => decoder.evaluate(async ({ b64, points }) => {
    const image = new Image();
    image.src = `data:image/png;base64,${b64}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const g = canvas.getContext('2d');
    g.drawImage(image, 0, 0);
    return { width: image.width, height: image.height, at: points.map(([x, y]) => [...g.getImageData(x, y, 1, 1).data].slice(0, 3)) };
  }, { b64, points });
  // The page must start its connections after the command attached the debugger (a request from before is not seen): wait for the attach.
  const untilAttached = async id => {
    for (let n = 0; n < 200; n++) {
      if (await setup.evaluate(tab => new Promise(resolve => chrome.debugger.getTargets(list => resolve(list.some(x => x.tabId === tab && x.attached)))), id)) return delay(150); // Network.enable follows the attach
      await delay(25);
    }
    assert.fail('the debugger did not attach');
  };
  const isRed = rgb => rgb[0] > 200 && rgb[1] < 60 && rgb[2] < 60;

  const a = await openTab();
  const { tabId } = a;

  await t.test('a viewport shot is at the device pixel ratio; --scale 1 is in CSS pixels', async () => {
    // The first command attaches the debugger, and Chrome's yellow bar takes some of the page's height: measure after it.
    await ok('page.screenshot', { tab_id: tabId });
    const [w, h, dpr] = await a.page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio]);
    assert.equal(dpr, 2, 'the browser runs at a device pixel ratio of 2');
    const plain = await ok('page.screenshot', { tab_id: tabId });
    assert.deepEqual([plain.width, plain.height], [w * 2, h * 2]);
    assert.equal(plain.region, undefined, 'a plain shot answers as before');
    const one = await ok('page.screenshot', { tab_id: tabId, scale: 1 });
    assert.deepEqual([one.width, one.height], [w, h]);
    assert.deepEqual(one.region, { x: 0, y: 0, w, h });
    assert.equal(one.scale, 1);
    assert.equal((await pixels(one.data_base64, [[0, 0]])).width, w, 'the picture really has that width');
    const half = await ok('page.screenshot', { tab_id: tabId, scale: 0.5 });
    assert.deepEqual([half.width, half.height], [Math.round(w / 2), Math.round(h / 2)]);
    const full = await ok('page.screenshot', { tab_id: tabId, full_page: true, scale: 0.5 });
    const whole = await ok('page.screenshot', { tab_id: tabId, full_page: true });
    assert.equal(full.width, Math.round(whole.width / 2), 'the whole page at a scale');
    assert.equal(full.region, undefined, 'the whole page has no place in the viewport');
  });

  await t.test('--clip x,y,w,h at scale 1: a place in the picture is a place for click x,y', async () => {
    const clip = { x: 290, y: 250, w: 40, h: 40 };
    const shot = await ok('page.screenshot', { tab_id: tabId, zoom: clip, scale: 1 });
    assert.deepEqual([shot.width, shot.height], [40, 40]);
    assert.deepEqual(shot.region, clip);
    assert.equal(shot.scale, 1);
    const seen = await pixels(shot.data_base64, [[15, 15], [5, 5], [25, 25], [9, 15], [20, 15]]);
    assert.deepEqual([seen.width, seen.height], [40, 40]);
    assert(isRed(seen.at[0]), `(15,15) is the red box: ${seen.at[0]}`);
    assert(!isRed(seen.at[1]) && !isRed(seen.at[2]) && !isRed(seen.at[3]) && !isRed(seen.at[4]), 'around the box is not red');
    // The click at the place of the picture lands on the box.
    await a.page.evaluate(() => { window.__clicks.length = 0; });
    await ok('input.click', { tab_id: tabId, target: { x: clip.x + 15, y: clip.y + 15 } });
    assert.deepEqual(await a.page.evaluate(() => window.__clicks.slice()), [[305, 265]]);
    // Default scale 2 for a region, as before.
    const two = await ok('page.screenshot', { tab_id: tabId, zoom: clip });
    assert.deepEqual([two.width, two.height, two.scale], [80, 80, 2]);
  });

  await t.test('a region that is not inside the viewport is an error that names the viewport', async () => {
    const [w, h] = await a.page.evaluate(() => [innerWidth, innerHeight]);
    for (const zoom of [{ x: 0, y: 0, w: 99999, h: 10 }, { x: -5, y: 0, w: 10, h: 10 }, { x: 0, y: h - 5, w: 10, h: 10 }, { x: w, y: 0, w: 10, h: 10 }, { x: 5000, y: 5000, w: 10, h: 10 }]) {
      const m = await cmd('page.screenshot', { tab_id: tabId, zoom, scale: 1 });
      assert.equal(m.ok, false, JSON.stringify(zoom));
      assert.equal(m.error.code, 'BAD_PARAMS');
      assert.match(m.error.message, new RegExp(`outside the viewport \\(${w}x${h} CSS pixels\\)`), JSON.stringify(zoom));
    }
    const edge = await ok('page.screenshot', { tab_id: tabId, zoom: { x: w - 10, y: h - 10, w: 10, h: 10 }, scale: 1 });
    assert.deepEqual([edge.width, edge.height], [10, 10], 'a region that ends at the edge is inside');
  });

  await t.test('--selector: an element, in CSS pixels, with where it lies', async () => {
    const shot = await ok('page.screenshot', { tab_id: tabId, target: { selector: '#box' }, scale: 1 });
    assert.deepEqual([shot.width, shot.height], [10, 10]);
    assert.deepEqual(shot.region, { x: 300, y: 260, w: 10, h: 10 });
    const seen = await pixels(shot.data_base64, [[5, 5]]);
    assert(isRed(seen.at[0]));
    const snap = await ok('page.snapshot', { tab_id: tabId, mode: 'outline' });
    const top = snap.elements.find(e => e.text === 'Top level words');
    assert(top, 'a ref for the paragraph');
    const byRef = await ok('page.screenshot', { tab_id: tabId, target: { ref: top.ref }, scale: 1 });
    assert.equal(byRef.region.w, top.rect.w);
    assert.equal(byRef.scale, 1);
  });

  await t.test('wait --text finds what the snapshot lists in a same-origin iframe, whatever the spaces', async () => {
    // The text arrives while the command waits, as when a person or a script types into the editor.
    const added = (async () => {
      await delay(400);
      await a.frame.evaluate(() => window.set('<p><span id="typed">Hello from the frame</span></p>'));
    })();
    const waited = await ok('page.wait', { tab_id: tabId, text: 'Hello from the frame', timeout_ms: 5000 });
    assert.equal(waited.matched, 'text');
    await added;
    const snap = await ok('page.snapshot', { tab_id: tabId, mode: 'outline' });
    assert(snap.elements.some(e => e.frame === 1 && e.name === 'Hello from the frame'), 'the snapshot lists the span of the frame');
    // No-break spaces, a zero-width character, text over several inline nodes and a line break in the page, a plain space in the command.
    await a.frame.evaluate(() => window.set('<p>alpha&nbsp;beta​ gamma</p><p><span>spl</span><span>it text</span></p><p>line one<br>line two</p>'));
    for (const text of ['alpha beta gamma', 'split text', 'line one line two', '  alpha   beta gamma ']) assert.equal((await ok('page.wait', { tab_id: tabId, text, timeout_ms: 3000 })).matched, 'text', text);
  });

  await t.test('wait --text and --selector look into open shadow roots too, and not into a hidden frame', async () => {
    assert.equal((await ok('page.wait', { tab_id: tabId, text: 'Shadow words', timeout_ms: 3000 })).matched, 'text');
    assert.equal((await ok('page.wait', { tab_id: tabId, text: 'Top level words', timeout_ms: 3000 })).matched, 'text');
    await a.page.evaluate(() => window.shadowAdd('<span class="late">Later shadow text</span>'));
    assert.equal((await ok('page.wait', { tab_id: tabId, text: 'Later shadow text', timeout_ms: 3000 })).matched, 'text');
    assert.equal((await ok('page.wait', { tab_id: tabId, selector: '.late', timeout_ms: 3000 })).matched, 'selector', 'a selector inside the shadow root');
    assert.equal((await ok('page.wait', { tab_id: tabId, selector: '#typed, p', timeout_ms: 3000 })).matched, 'selector');
    await a.frame.evaluate(() => window.set('<p><span id="typed">x</span></p>'));
    assert.equal((await ok('page.wait', { tab_id: tabId, selector: '#typed', timeout_ms: 3000 })).matched, 'selector', 'a selector inside the iframe');
    // Nothing that is not rendered: a hidden frame, and a text that is nowhere.
    for (const text of ['Only in the hidden frame', 'Words nobody wrote']) {
      const m = await cmd('page.wait', { tab_id: tabId, text, timeout_ms: 700 });
      assert.equal(m.ok, false, text);
      assert.equal(m.error.code, 'TIMEOUT');
      assert.equal(m.error.message, 'Wait timed out');
    }
  });

  await t.test('wait --idle: a WebSocket, an event stream and a request that never ends do not keep the network busy', async () => {
    const b = await openTab();
    const waiting = cmd('page.wait', { tab_id: b.tabId, network_idle_ms: 800, idle_long_ms: 1500, timeout_ms: 10000 });
    await untilAttached(b.tabId);
    const requestedAt = Date.now();
    await b.page.evaluate(() => window.start('ws,sse,hold'));
    const m = await waiting;
    assert.equal(m.ok, true, JSON.stringify(m.error));
    assert.equal(m.result.matched, 'network_idle');
    assert.deepEqual(m.result.left_out, { long: 1, ignored: 1 }, 'the open request and the event stream were left out');
    assert(Date.now() - requestedAt >= 1450, 'the request that never ends counts until it has been open for idle_long_ms');
  });

  await t.test('wait --idle: WebSocket frames alone never were network activity', async () => {
    const b = await openTab();
    const waiting = cmd('page.wait', { tab_id: b.tabId, network_idle_ms: 800, timeout_ms: 8000 });
    await untilAttached(b.tabId);
    await b.page.evaluate(() => window.start('ws'));
    const m = await waiting;
    assert.equal(m.ok, true, JSON.stringify(m.error));
    assert.equal(m.result.matched, 'network_idle');
    assert.equal(m.result.left_out, undefined);
  });

  await t.test('wait --idle: by default a request open for more than 10 s is long-lived', { timeout: 60000 }, async () => {
    const b = await openTab();
    const started = Date.now();
    const waiting = cmd('page.wait', { tab_id: b.tabId, network_idle_ms: 800, timeout_ms: 30000 }, 40000);
    await untilAttached(b.tabId);
    await b.page.evaluate(() => window.start('hold'));
    const m = await waiting;
    assert.equal(m.ok, true, JSON.stringify(m.error));
    assert.equal(m.result.matched, 'network_idle');
    assert.equal(m.result.left_out.long, 1);
    const took = Date.now() - started;
    assert(took >= 10000 && took < 15000, `idle after the 10 s of the request: ${took} ms`);
    // --idle-long 0 counts every request as before: the same page never gets idle.
    const never = await cmd('page.wait', { tab_id: b.tabId, network_idle_ms: 500, idle_long_ms: 0, timeout_ms: 1500 });
    assert.equal(never.ok, false);
    assert.equal(never.error.code, 'TIMEOUT');
    assert.match(never.error.message, /^Wait timed out \(the network was not idle: 1 request was open, such as .*\/hold;/);
  });

  await t.test('wait --idle: a poll keeps it busy until --idle-ignore names it, and the timeout says which request', async () => {
    const b = await openTab();
    const polling = b.page.evaluate(() => window.start('poll'));
    await polling;
    const busy = await cmd('page.wait', { tab_id: b.tabId, network_idle_ms: 1000, timeout_ms: 2500 });
    assert.equal(busy.ok, false);
    assert.equal(busy.error.code, 'TIMEOUT');
    assert.match(busy.error.message, /^Wait timed out/);
    const started = Date.now();
    const ignored = await cmd('page.wait', { tab_id: b.tabId, network_idle_ms: 1000, idle_ignore: '/POLL$', timeout_ms: 8000 });
    assert.equal(ignored.ok, true, JSON.stringify(ignored.error));
    assert.equal(ignored.result.matched, 'network_idle');
    assert(Date.now() - started < 5000);
    const bad = await cmd('page.wait', { tab_id: b.tabId, network_idle_ms: 1000, idle_ignore: '(' });
    assert.equal(bad.error.code, 'BAD_PARAMS');
    assert.match(bad.error.message, /idle_ignore is not a regular expression/);
  });

  await t.test('wait --idle on a plain page is as before: a request that is slow but ends counts', async () => {
    const b = await openTab();
    const started = Date.now();
    const waiting = cmd('page.wait', { tab_id: b.tabId, network_idle_ms: 800, timeout_ms: 10000 });
    await untilAttached(b.tabId);
    const requestedAt = Date.now();
    await b.page.evaluate(() => window.start('slow'));
    const m = await waiting;
    assert.equal(m.ok, true, JSON.stringify(m.error));
    assert.equal(m.result.matched, 'network_idle');
    assert.equal(m.result.left_out, undefined, 'nothing was left out');
    assert(Date.now() - requestedAt >= 2200, `idle 800 ms after the end of the 1.5 s request: ${Date.now() - requestedAt} ms`);
    assert(Date.now() - started < 6000);
  });
});

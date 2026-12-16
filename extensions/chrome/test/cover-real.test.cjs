// The cover of a controlled page, in local headless Chromium with the unpacked extension ("Cover and Take control" in
// docs/design/browser-extension.md, extension 1.6.0). A small WebSocket server stands in for T-Agent and sends the commands the tcli commands send.
//
// The person's input: headless Chromium has no physical mouse or keyboard, so the person is simulated by Playwright's own DevTools session
// (`page.mouse`, `page.keyboard`: Input.dispatchMouseEvent and Input.dispatchKeyEvent, trusted events like a person's). That session is not the
// extension's: it never opens the cover's "agent window", so it is, for the cover, what a person is. T-Agent's input is the extension's own CDP
// Input calls (the commands run with net.start, which is the path that sends trusted events) and its script path (el.click()).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { PNG } = require('pngjs');
const { WebSocketServer } = require('ws');
const { chromium } = require('playwright');

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const waitFor = async (check, what, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end;) {
    let value = null;
    try { value = await check(); } catch { /* not yet */ }
    if (value) return value;
    await delay(40);
  }
  throw new Error(`Timed out waiting for ${what}`);
};

test('the cover: the person\'s input does not reach a controlled page, T-Agent\'s does, Take control lets the tab go', { timeout: 170000 }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tagent-cover-'));
  const PAGES = { '/cover': 'cover.html', '/cover-frame': 'cover-frame.html', '/cover-other': 'cover-other.html' };
  const server = http.createServer(async (req, res) => {
    const file = PAGES[req.url.split('?')[0]];
    if (!file) {
      res.statusCode = 404;
      res.end('no');
      return;
    }
    res.setHeader('Content-Type', 'text/html');
    res.end(await fs.readFile(path.join(__dirname, 'pages', file)));
  });
  const wss = new WebSocketServer({ server, path: '/api/browser-ext/ws' });
  let socket, hello, seq = 0;
  const pending = new Map(), events = [];
  wss.on('connection', ws => {
    socket = ws;
    ws.on('message', data => {
      const m = JSON.parse(data);
      if (m.type === 'hello') {
        hello = m;
        ws.send(JSON.stringify({ type: 'welcome', protocol: 1, server_name: 'Fixture', browser_id: 'fixture', features: ['ext.req'] }));
      }
      if (m.type === 'ping') ws.send('{"type":"pong"}');
      if (m.type === 'event') events.push(m);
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
    await context?.close();
    for (const c of wss.clients) c.terminate();
    await new Promise(resolve => wss.close(resolve));
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  });
  context = await chromium.launchPersistentContext(dir, {
    headless: true,
    channel: 'chromium',
    viewport: { width: 1000, height: 700 },
    args: ['--headless=new', `--disable-extensions-except=${ext}`, `--load-extension=${ext}`]
  });
  const worker = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'));
  const extensionId = new URL(worker.url()).host;
  const setup = await context.newPage();
  await setup.goto(`chrome-extension://${extensionId}/options.html`);
  await setup.evaluate(async url => chrome.storage.local.set({ token: 'tab_local-fixture-only', server_url: url, name: 'Fixture' }), base);
  for (let n = 0; n < 100 && !hello; n++) await delay(50);
  assert.equal(hello?.protocol, 1);
  assert.equal(hello.version, '1.6.0');
  assert(hello.features.includes('tab.cover'), 'the hello lists tab.cover');

  const cmd = (method, params) => new Promise((resolve, reject) => {
    const id = `c_${++seq}`;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Timeout: ${method}`));
    }, 30000);
    pending.set(id, m => {
      clearTimeout(timer);
      resolve(m);
    });
    socket.send(JSON.stringify({ type: 'cmd', id, method, params, timeout_ms: 30000 }));
  });
  const ok = async (method, params) => {
    const m = await cmd(method, params);
    assert.equal(m.ok, true, `${method}: ${JSON.stringify(m.error)}`);
    return m.result;
  };
  const used = () => events.filter(e => e.event === 'tab.used').map(e => e.data);

  // The cover's host is in the page's DOM (its shadow root is closed, so the page cannot look inside).
  const hasCover = page => page.evaluate(() => !!document.querySelector('[data-tagent-overlay="cover"]'));
  // What the page itself saw, in its own world (the fixture listens on the document in the capture phase).
  const trusted = page => page.evaluate(() => window.__seen.filter(e => e[1] === true));
  const counts = page => page.evaluate(() => ({ ...window.__counts, scrollY: window.scrollY, href: location.pathname }));
  // The centre of the "Take control" button: through DevTools (it pierces closed shadow roots), so the person can click it with a real pointer.
  const buttonCentre = async page => {
    const session = await context.newCDPSession(page);
    try {
      const { root } = await session.send('DOM.getDocument', { depth: -1, pierce: true });
      const find = node => {
        const attrs = node.attributes || [];
        if (node.nodeName === 'BUTTON' && attrs.includes('act')) return node;
        for (const child of [...(node.children || []), ...(node.shadowRoots || []), ...(node.contentDocument ? [node.contentDocument] : [])]) {
          const hit = find(child);
          if (hit) return hit;
        }
        return null;
      };
      const button = find(root);
      assert(button, 'the Take control button is in the page');
      const { model } = await session.send('DOM.getBoxModel', { nodeId: button.nodeId });
      const q = model.content;
      return { x: (q[0] + q[2]) / 2, y: (q[1] + q[5]) / 2, width: model.width, height: model.height };
    } finally {
      await session.detach().catch(() => {});
    }
  };
  const open = async url => {
    const tab = (await ok('tabs.open', { url })).tab;
    const page = await waitFor(() => context.pages().find(p => p.url() === url), 'the page');
    await waitFor(() => hasCover(page), 'the cover on the page');
    await page.evaluate(() => { window.__seen.length = 0; });
    return { tabId: tab.tab_id, page };
  };

  const A = await open(`${base}/cover`);
  await waitFor(() => A.page.frames().find(f => f.url().endsWith('/cover-frame')), 'the frame');
  const frameOf = page => page.frames().find(f => f.url().endsWith('/cover-frame'));

  await t.test('the cover is on a controlled page, is not in what the agent reads, and the page and its hit tests are as before', async () => {
    const snapshot = await ok('page.snapshot', { tab_id: A.tabId, mode: 'text' });
    assert(!JSON.stringify(snapshot).includes('Take control') && !JSON.stringify(snapshot).includes('working in this tab'), 'not in the page text');
    assert(!(await A.page.evaluate(() => document.documentElement.innerText + document.body.innerText)).includes('Take control'));
    const elements = (await ok('page.snapshot', { tab_id: A.tabId, mode: 'outline' })).elements.map(e => e.selector || e.name || '');
    assert(!elements.some(e => /Take control/.test(e)), 'not an element of the snapshot');
    // The page is not covered by an element: a hit test at a point of the page returns the page's own element.
    assert.equal((await ok('page.eval', { tab_id: A.tabId, expression: 'document.elementFromPoint(60, 60).id' })).value, 'b');
    const host = await A.page.evaluate(() => {
      const el = document.querySelector('[data-tagent-overlay="cover"]');
      return { closed: el.shadowRoot === null, z: el.style.zIndex, children: el.childElementCount, text: el.textContent };
    });
    assert.deepEqual(host, { closed: true, z: '2147483647', children: 0, text: '' }, 'closed shadow root, highest z-index, nothing in the page\'s DOM tree');
    const pill = await buttonCentre(A.page);
    assert(pill.height >= 36 && pill.width >= 44, `the button is sized for a finger and a pointer (${pill.width}x${pill.height})`);
  });

  await t.test('the person\'s mouse, keys, wheel and a click inside a frame do not reach the page', async () => {
    const before = await counts(A.page);
    await A.page.mouse.click(60, 70); // the button
    await A.page.mouse.click(60, 160); // the field
    await A.page.keyboard.type('hello');
    await A.page.keyboard.press('Enter');
    await A.page.mouse.click(50, 230); // the link
    await A.page.mouse.click(60, 70, { button: 'right' });
    await A.page.mouse.click(60, 70, { clickCount: 2 });
    await A.page.mouse.move(100, 300);
    await A.page.mouse.wheel(0, 900);
    await A.page.keyboard.press('PageDown');
    await A.page.keyboard.press('Space');
    await A.page.keyboard.press('End');
    await A.page.mouse.click(520, 100); // the button inside the frame
    await delay(300);
    assert.deepEqual(await trusted(A.page), [], 'no trusted event of the person reached the page');
    assert.deepEqual(await counts(A.page), before, 'nothing changed: no click, no text, no scrolling, no navigation');
    assert.equal((await frameOf(A.page).evaluate(() => window.__inner)).clicks, 0, 'the frame did not see the click either');
    // A page script's own events are the page's life: they are not touched.
    await A.page.evaluate(() => document.getElementById('b').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    assert.equal((await counts(A.page)).b, before.b + 1, 'a script\'s click still works');
    await A.page.evaluate(() => { window.__counts.b = 0; });
    // The browser's own shortcuts are not the page's: they are let through (Chrome handles them after the page).
    await A.page.keyboard.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f');
    assert((await trusted(A.page)).every(e => e[0] === 'keydown' || e[0] === 'keyup'), 'only the shortcut key events, left for the browser');
    await A.page.evaluate(() => { window.__seen.length = 0; });
  });

  await t.test('T-Agent\'s own input works through the cover: script path, then trusted input over DevTools (click, type, keys, scroll, a point under the pill, a frame)', async () => {
    // The script path (no debugger): el.click() and the page's own input handling.
    await ok('input.click', { tab_id: A.tabId, target: { selector: '#b' } });
    await ok('input.type', { tab_id: A.tabId, target: { selector: '#t' }, text: 'abc', clear: true });
    assert.deepEqual([(await counts(A.page)).b, (await counts(A.page)).text], [1, 'abc']);
    // The trusted path: with a capture running, click, type, press and scroll go through the debugger as real input events.
    await ok('net.start', { tab_id: A.tabId });
    await A.page.evaluate(() => { window.__seen.length = 0; window.__counts.b = 0; });
    await ok('input.click', { tab_id: A.tabId, target: { selector: '#b' } });
    assert.equal((await counts(A.page)).b, 1, 'the agent\'s trusted click reached the button');
    assert((await trusted(A.page)).some(e => e[0] === 'click' && e[2] === 'b'), 'it was a trusted click, the kind the cover stops for the person');
    await ok('input.type', { tab_id: A.tabId, target: { selector: '#t' }, text: 'Zed', clear: true, keys: true });
    assert.equal((await counts(A.page)).text, 'Zed', 'trusted key events typed');
    await ok('input.press', { tab_id: A.tabId, key: 'Backspace' });
    assert.equal((await counts(A.page)).text, 'Ze');
    await ok('input.scroll', { tab_id: A.tabId, dy: 500 });
    await waitFor(async () => (await counts(A.page)).scrollY > 0, 'the page to scroll');
    await ok('input.scroll', { tab_id: A.tabId, dy: -2000 });
    await waitFor(async () => (await counts(A.page)).scrollY === 0, 'the page to scroll back');
    // A click at x,y on a button that sits under the pill: the pill steps aside and the page's own button gets it.
    const under = await A.page.evaluate(() => { const r = document.getElementById('under').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; });
    await ok('input.click', { tab_id: A.tabId, target: under });
    assert.equal((await counts(A.page)).under, 1, 'a point under the pill is reached');
    // A click at x,y inside the frame (every frame has its own agent window).
    await ok('input.click', { tab_id: A.tabId, target: { x: 520, y: 100 } });
    assert.deepEqual(await frameOf(A.page).evaluate(() => window.__inner), { clicks: 1, trusted: 1 }, 'the click inside the frame');
    // And between the agent's calls the person is stopped again (the window closed a moment after the last call).
    await delay(250);
    const mark = await counts(A.page);
    await A.page.evaluate(() => { window.__seen.length = 0; });
    await A.page.mouse.click(60, 70);
    await A.page.keyboard.type('q');
    await A.page.mouse.click(520, 100);
    await delay(200);
    assert.deepEqual(await trusted(A.page), []);
    assert.deepEqual(await counts(A.page), mark);
    assert.equal((await frameOf(A.page).evaluate(() => window.__inner)).clicks, 1);
    // A hit test is the page's, also while the cover is on.
    assert.equal((await ok('page.eval', { tab_id: A.tabId, expression: 'document.elementFromPoint(60, 60).id' })).value, 'b');
    await ok('net.stop', { tab_id: A.tabId });
  });

  await t.test('a screenshot does not show the pill, a synthetic click does not take control, and a click on the pill is not a click on the page', async () => {
    await A.page.evaluate(() => { window.__host.length = 0; });
    const agent = await ok('page.screenshot', { tab_id: A.tabId });
    const hostStates = await A.page.evaluate(() => window.__host.slice());
    assert(hostStates.includes('none'), 'the pill was hidden for the picture');
    assert.equal(hostStates.at(-1), 'block', 'and shown again after it');
    // The pixel where the pill is: dark in a picture the person's own tools take, not in the agent's.
    const pill = await buttonCentre(A.page);
    const at = (png, x, y) => { const i = (png.width * Math.round(y) + Math.round(x)) << 2; return [png.data[i], png.data[i + 1], png.data[i + 2]]; };
    const theirs = PNG.sync.read(await A.page.screenshot());
    const mine = PNG.sync.read(Buffer.from(agent.data_base64, 'base64'));
    const probe = { x: pill.x - pill.width / 2 - 8, y: pill.y };
    const dark = ([r, g, b]) => r < 80 && g < 80 && b < 90;
    assert(dark(at(theirs, probe.x, probe.y)), `the pill is drawn in an ordinary picture (${at(theirs, probe.x, probe.y)})`);
    assert(!dark(at(mine, probe.x, probe.y)), `but not in the agent's (${at(mine, probe.x, probe.y)})`);
    // The page cannot press the button: its clicks (a script's) are not a person's, and the cover stays.
    const before = used().length;
    await A.page.evaluate(() => {
      const host = document.querySelector('[data-tagent-overlay="cover"]');
      host.click();
      host.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
      host.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true }));
    });
    await delay(300);
    assert.equal(used().length, before, 'no tab.used');
    assert(await hasCover(A.page));
    assert.equal((await ok('page.snapshot', { tab_id: A.tabId })).title, 'Cover fixture', 'the tab is still T-Agent\'s');
    // A person's click on the pill's label (not its button) is nothing to the page and does not take control.
    await A.page.evaluate(() => { window.__seen.length = 0; });
    await A.page.mouse.click(probe.x, probe.y);
    await A.page.mouse.move(pill.x, pill.y);
    await delay(150);
    assert.deepEqual(await trusted(A.page), [], 'the page saw nothing of the pill');
    assert.equal(used().length, before);
  });

  await t.test('a new document gets the cover before the page\'s own scripts; the person cannot use it', async () => {
    await ok('tabs.navigate', { tab_id: A.tabId, url: `${base}/cover-other` });
    await waitFor(() => A.page.url() === `${base}/cover-other` && hasCover(A.page), 'the cover on the next page');
    await A.page.mouse.click(60, 70);
    await A.page.keyboard.press('Enter');
    await delay(200);
    assert.deepEqual(await A.page.evaluate(() => window.__seen.filter(e => e[1])), [], 'the person\'s click on the new document did not reach it');
    await ok('tabs.navigate', { tab_id: A.tabId, url: `${base}/cover` });
    await waitFor(() => A.page.url() === `${base}/cover` && hasCover(A.page), 'the cover is back');
  });

  await t.test('a recorded tab has no cover and the recording does not hold it; the cover comes back after the recording', async () => {
    const started = await ok('record.start', { tab_id: A.tabId });
    await waitFor(async () => !(await hasCover(A.page)), 'the cover to go');
    await A.page.evaluate(() => { window.__seen.length = 0; });
    await A.page.mouse.click(60, 70);
    await waitFor(async () => (await trusted(A.page)).some(e => e[0] === 'click'), 'the person\'s click to reach the page');
    const stopped = await ok('record.stop', { recording_id: started.recording_id });
    await waitFor(() => hasCover(A.page), 'the cover after the recording');
    assert(!JSON.stringify(stopped).includes('Take control') && !JSON.stringify(stopped).includes('tagent-overlay="cover"'), 'the recording holds no cover');
  });

  await t.test('Take control by a real click on the button: the tab is let go of, the cover goes, the next command says why, the page is the person\'s', async () => {
    const pill = await buttonCentre(A.page);
    await A.page.evaluate(() => { window.__seen.length = 0; });
    await A.page.mouse.click(pill.x, pill.y);
    await waitFor(() => used().find(e => e.tab_id === A.tabId), 'tab.used');
    const event = used().find(e => e.tab_id === A.tabId);
    assert.equal(event.how, 'take-control');
    assert.equal(event.host, '127.0.0.1');
    assert.deepEqual(await trusted(A.page), [], 'the page saw nothing of the click on the pill');
    await waitFor(async () => !(await hasCover(A.page)), 'the cover to go');
    const refused = await cmd('page.snapshot', { tab_id: A.tabId });
    assert.equal(refused.ok, false);
    assert.equal(refused.error.code, 'TAB_RELEASED');
    assert.equal(refused.error.message, 'The person took control of this tab, so T-Agent let go of it');
    const listed = (await ok('tabs.list', {})).released;
    assert.deepEqual(listed.map(e => [e.tab_id, e.how]), [[A.tabId, 'take-control']]);
    // The page is the person's now.
    await A.page.mouse.click(60, 70);
    await waitFor(async () => (await counts(A.page)).b >= 1, 'the person\'s click to reach the page');
  });

  await t.test('Take control from the keyboard: Tab goes to the button, Enter takes control', async () => {
    const B = await open(`${base}/cover?keyboard`);
    await B.page.bringToFront();
    await B.page.keyboard.press('Tab');
    assert(await B.page.evaluate(() => document.activeElement === document.querySelector('[data-tagent-overlay="cover"]')), 'the focus is on the cover\'s button (seen as its host from the page)');
    assert.deepEqual(await trusted(B.page), [], 'the page saw no key');
    await B.page.keyboard.press('Enter');
    await waitFor(() => used().find(e => e.tab_id === B.tabId), 'tab.used');
    assert.equal(used().find(e => e.tab_id === B.tabId).how, 'take-control');
    assert.equal((await cmd('page.snapshot', { tab_id: B.tabId })).error.code, 'TAB_RELEASED');
    assert(!(await trusted(B.page)).some(e => e[0] === 'keydown' && e[2] === 'b'), 'Enter did not press a page button');
  });
});

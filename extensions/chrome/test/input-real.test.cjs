// Keys, typing, pasting and focus in local headless Chromium, with the unpacked extension ("Keys, typing, pasting and focus" in
// docs/design/browser-extension.md, extension 1.3.0). The fixture is a custom editor: its input target is a contentEditable body inside a
// same-origin iframe (pages/input.html and pages/input-frame.html). A small WebSocket server stands in for T-Agent and sends the commands
// the tcli commands send; the answers are what the extension returns.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { WebSocketServer } = require('ws');
const { chromium } = require('playwright');

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

test('an editor in a same-origin iframe: press, type --keys, type --focused, paste, the focus in a snapshot, a click at x,y', { timeout: 170000 }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tagent-input-'));
  const server = http.createServer(async (req, res) => {
    const file = { '/editor': 'input.html', '/input-frame.html': 'input-frame.html' }[req.url];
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
    await context?.close();
    for (const c of wss.clients) c.terminate();
    await new Promise(resolve => wss.close(resolve));
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  });
  context = await chromium.launchPersistentContext(dir, {
    headless: true,
    channel: 'chromium',
    args: ['--headless=new', `--disable-extensions-except=${ext}`, `--load-extension=${ext}`]
  });
  const worker = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'));
  const extensionId = new URL(worker.url()).host;
  const setup = await context.newPage();
  await setup.goto(`chrome-extension://${extensionId}/options.html`);
  await setup.evaluate(async url => chrome.storage.local.set({ token: 'tab_local-fixture-only', server_url: url, name: 'Fixture' }), base);
  for (let n = 0; n < 100 && !hello; n++) await delay(50);
  assert.equal(hello?.protocol, 1);
  for (const feature of ['input.keys', 'input.focused', 'input.paste', 'snapshot.focus', 'click.expect']) assert(hello.features.includes(feature), `the hello lists ${feature}`);
  assert(hello.methods.includes('input.paste'));
  assert.equal(hello.version, '1.5.0');
  const mac = /mac/i.test(await setup.evaluate(() => navigator.platform));
  const primary = mac ? 'Meta' : 'Control';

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

  const opened = await ok('tabs.open', { url: `${base}/editor`, active: true });
  const tabId = opened.tab.tab_id;
  const page = context.pages().find(p => p.url() === `${base}/editor`);
  assert(page, 'the editor page');
  await page.bringToFront();
  const frame = page.frames().find(f => f.url().endsWith('/input-frame.html'));
  assert(frame, 'the editor frame');
  const html = () => frame.evaluate(() => document.body.innerHTML);
  const text = () => frame.evaluate(() => document.body.innerText);
  const log = () => frame.evaluate(() => window.__log.slice());
  const clearLog = () => frame.evaluate(() => { window.__log.length = 0; });
  // The tab's own snapshot call, as `tcli browser snapshot` sends it.
  const snapshot = params => ok('page.snapshot', { tab_id: tabId, ...params });

  await t.test('a snapshot of a page that nothing has the focus on has no focus marks', async () => {
    await page.evaluate(() => { document.activeElement.blur?.(); });
    await frame.evaluate(() => document.activeElement.blur?.());
    const snap = await snapshot({ mode: 'outline' });
    assert.equal(snap.elements.some(e => 'focused' in e), false);
    assert.equal('caret' in snap || 'focus' in snap, false);
    assert.equal(JSON.stringify(snap).includes('focused'), false);
  });

  await t.test('type --focused with nothing focused is refused', async () => {
    const m = await cmd('input.type', { tab_id: tabId, focused: true, text: 'x' });
    assert.equal(m.ok, false);
    assert.equal(m.error.code, 'ELEMENT_NOT_FOUND');
    assert.equal(await text(), 'Start');
  });

  await t.test('a snapshot marks the focused element inside the iframe and names the caret', async () => {
    await frame.evaluate(() => {
      const range = document.createRange();
      range.setStart(document.body.firstElementChild.firstChild, 5);
      range.collapse(true);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      document.body.focus();
    });
    const snap = await snapshot({ mode: 'outline' });
    const focused = snap.elements.filter(e => e.focused);
    assert.equal(focused.length, 1, JSON.stringify(focused));
    assert.equal(focused[0].tag, 'body');
    assert.equal(focused[0].frame, 1, 'the element is in the frame');
    assert.equal(snap.caret.text, 'Start');
    assert.equal(snap.caret.offset, 5);
    assert.match(snap.caret.ref, /^e\d+$/);
    // --filter interactive and --diff keep working; the diff reports the focus move.
    const filtered = await snapshot({ mode: 'outline', filter: 'interactive' });
    assert(filtered.elements.some(e => e.focused), 'the editor is interactive and marked');
    const first = await snapshot({ mode: 'outline', diff: true });
    assert(first.diff);
    await page.evaluate(() => document.getElementById('plain').focus());
    const moved = await snapshot({ mode: 'outline', diff: true });
    assert.equal(moved.diff.base, true);
    assert(moved.diff.changed.some(e => e.was && e.was.focused === true), 'the editor lost the focus');
    assert(moved.diff.changed.some(e => e.focused === true && e.tag === 'input'), 'the field got it');
    assert.equal(moved.caret.offset, 0);
    await frame.evaluate(() => document.body.focus());
    await page.evaluate(() => { document.getElementById('plain').blur(); });
  });

  await t.test('type --focused --keys writes key by key, Chinese as a composition, a line break as Enter', async () => {
    await frame.evaluate(() => document.body.focus());
    await clearLog();
    await ok('input.type', { tab_id: tabId, focused: true, keys: true, text: 'Hi A!' });
    assert.equal(await text(), 'StartHi A!');
    const events = await log();
    assert.deepEqual(events.slice(0, 6), ['keydown:H/KeyH', 'keypress:H/KeyH', 'beforeinput:H', 'input:H', 'keyup:H/KeyH', 'keydown:i/KeyI'], 'one trusted key per character, with its code');
    assert.equal(events.filter(e => e.startsWith('keypress:')).length, 5, 'each character once');
    assert(events.includes('keydown:!/Digit1'), 'a shifted symbol');
    assert(events.includes('keydown:A/KeyA'));
    await clearLog();
    await ok('input.type', { tab_id: tabId, focused: true, keys: true, text: '\u4f60\u597d\nBye' });
    assert.match(await html(), /\u4f60\u597d/);
    assert.equal((await html()).split('\u4f60\u597d').length, 2, 'the Chinese text once');
    const composed = await log();
    assert(composed.some(e => e.startsWith('compositionstart')) && composed.some(e => e.startsWith('compositionend')), composed.join(' '));
    assert(composed.includes('keydown:Enter/Enter'), 'the line break is Enter');
    assert.equal(await frame.evaluate(() => document.body.querySelectorAll('p').length), 2, 'Enter started a new paragraph');
    assert.match(await text(), /Bye$/);
  });

  await t.test('press: printable keys carry text, Enter starts a paragraph, select all and undo work', async () => {
    await frame.evaluate(() => { document.body.focus(); });
    const before = await frame.evaluate(() => document.body.querySelectorAll('p,div').length);
    await clearLog();
    await ok('input.press', { tab_id: tabId, key: 'x' });
    assert.match(await text(), /x/);
    assert.deepEqual((await log()).filter(e => e.startsWith('keydown') || e.startsWith('keypress') || e.startsWith('keyup')), ['keydown:x/KeyX', 'keypress:x/KeyX', 'keyup:x/KeyX']);
    await ok('input.press', { tab_id: tabId, key: 'Enter' });
    assert.equal(await frame.evaluate(() => document.body.querySelectorAll('p,div').length), before + 1, 'Enter makes a new paragraph in a plain contentEditable');
    await ok('input.press', { tab_id: tabId, key: 'a', modifiers: [primary] });
    assert.equal(await frame.evaluate(() => String(getSelection()).length > 5), true, 'select all took the whole text');
    await ok('input.press', { tab_id: tabId, key: 'Backspace' });
    assert.equal((await text()).trim(), '');
    await ok('input.press', { tab_id: tabId, key: 'z', modifiers: [primary] });
    assert.notEqual((await text()).trim(), '', 'undo brought the text back');
  });

  await t.test('type --focused without --keys inserts the text at once, --clear empties first', async () => {
    await frame.evaluate(() => document.body.focus());
    await ok('input.type', { tab_id: tabId, focused: true, clear: true, text: 'Fresh text' });
    assert.equal((await text()).trim(), 'Fresh text');
  });

  await t.test('type --keys into a target focuses it and types key by key', async () => {
    await ok('input.type', { tab_id: tabId, target: { selector: '#plain' }, keys: true, text: 'Ab-1' });
    assert.equal(await page.inputValue('#plain'), 'Ab-1');
  });

  await t.test('paste: the page that handles it gets the text and the html; one that does not says handled false', async () => {
    await frame.evaluate(() => document.body.focus());
    const unhandled = await ok('input.paste', { tab_id: tabId, text: 'plain words' });
    assert.equal(unhandled.handled, false);
    assert.deepEqual(unhandled.types, ['text/plain']);
    await frame.evaluate(() => { window.__handlePaste = true; });
    const handled = await ok('input.paste', { tab_id: tabId, text: 'plain words', html: '<b>bold</b>' });
    assert.equal(handled.handled, true);
    assert.deepEqual(handled.types.sort(), ['text/html', 'text/plain']);
    assert.equal(handled.target.tag, 'body');
    assert.deepEqual(await frame.evaluate(() => window.__pasted), [{ text: 'plain words', html: '<b>bold</b>' }]);
    // A target: found, focused, and pasted into.
    await page.evaluate(() => {
      window.__fieldPaste = null;
      document.getElementById('plain').addEventListener('paste', event => { event.preventDefault(); window.__fieldPaste = event.clipboardData.getData('text/html'); });
    });
    const field = await ok('input.paste', { tab_id: tabId, target: { selector: '#plain' }, html: '<i>x</i>' });
    assert.equal(field.handled, true);
    assert.equal(await page.evaluate(() => window.__fieldPaste), '<i>x</i>');
    assert.equal((await cmd('input.paste', { tab_id: tabId })).error.code, 'BAD_PARAMS');
  });

  await t.test('a click at x,y reports what is there when the mouse goes down and does not scroll the page', async () => {
    const run = async label => {
      await page.evaluate(() => { window.__clicks.length = 0; window.scrollTo(0, 0); });
      const height = await page.evaluate(() => innerHeight);
      const y = height - 40;
      const index = await page.evaluate(([x, y]) => Number(document.elementFromPoint(x, y).id.slice(1)), [300, y]);
      assert(index >= 3, 'the point is on a block below the editor');
      const clicked = (await ok('input.click', { tab_id: tabId, target: { x: 300, y } })).clicked;
      assert.match(clicked.name, new RegExp(`Block ${index}$`), `${label}: the line names the block at the point`);
      assert.deepEqual(await page.evaluate(() => window.__clicks), [index], `${label}: that block got the click`);
      assert.equal(await page.evaluate(() => scrollY), 0, `${label}: nothing scrolled`);
      return { index, y };
    };
    await run('page path');
    // --expect-text: a match clicks, another text refuses without clicking.
    const { index, y } = await run('page path again');
    await page.evaluate(() => { window.__clicks.length = 0; });
    assert.equal((await cmd('input.click', { tab_id: tabId, target: { x: 300, y }, expect_text: `block ${index}` })).ok, true, 'any case matches');
    assert.deepEqual(await page.evaluate(() => window.__clicks), [index]);
    const refused = await cmd('input.click', { tab_id: tabId, target: { x: 300, y }, expect_text: 'Send invoice' });
    assert.equal(refused.ok, false);
    assert.equal(refused.error.code, 'EXPECT_MISMATCH');
    assert.match(refused.error.message, new RegExp(`Block ${index}`));
    assert.match(refused.error.message, /nothing was clicked/);
    assert.deepEqual(await page.evaluate(() => window.__clicks), [index], 'the refused click did not happen');
    assert.equal((await cmd('input.click', { tab_id: tabId, target: { selector: '#b5' }, expect_text: 'Block 5' })).error.code, 'BAD_PARAMS', 'expect_text goes with x,y');
    // The same through the debugger (a running capture takes the input path with trusted mouse events).
    await ok('net.start', { tab_id: tabId });
    try {
      const { index: second, y: y2 } = await run('debugger path');
      await page.evaluate(() => { window.__clicks.length = 0; });
      const mismatch = await cmd('input.click', { tab_id: tabId, target: { x: 300, y: y2 }, expect_text: 'Send invoice' });
      assert.equal(mismatch.error.code, 'EXPECT_MISMATCH');
      assert.deepEqual(await page.evaluate(() => window.__clicks), [], 'nothing was clicked');
      assert.equal((await cmd('input.click', { tab_id: tabId, target: { x: 300, y: y2 }, expect_text: `Block ${second}` })).ok, true);
      assert.deepEqual(await page.evaluate(() => window.__clicks), [second]);
    } finally {
      await ok('net.stop', { tab_id: tabId });
    }
  });
});

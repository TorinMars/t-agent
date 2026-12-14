// What a recording keeps of the person's keyboard input ("Recording keyboard input" in docs/design/browser-extension.md, extension 1.4.0), in
// local headless Chromium with the unpacked extension. The page is an online editor: its input target is a contentEditable body inside a
// same-origin iframe (pages/record-editor.html), one there from the start and one added later. The person is real input (Playwright's keyboard and
// mouse go through the DevTools protocol, so the events are trusted; an input-method composition is Input.imeSetComposition and Input.insertText);
// nothing here is a tcli command. A small WebSocket server stands in for T-Agent and takes the record.items events.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { WebSocketServer } = require('ws');
const { chromium } = require('playwright');

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const PAGES = { '/editor': 'record-editor.html', '/record-editor-frame.html': 'record-editor-frame.html', '/record-editor-fields.html': 'record-editor-fields.html' };

test('keyboard input in same-origin iframes is recorded; marks; pictures when a menu appears', { timeout: 170000 }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tagent-record-input-'));
  const server = http.createServer(async (req, res) => {
    const file = PAGES[new URL(req.url, 'http://x').pathname];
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
  const events = [];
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
    args: ['--headless=new', `--disable-extensions-except=${ext}`, `--load-extension=${ext}`]
  });
  const worker = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'));
  const extensionId = new URL(worker.url()).host;
  const setup = await context.newPage();
  await setup.goto(`chrome-extension://${extensionId}/options.html`);
  await setup.evaluate(async url => chrome.storage.local.set({ token: 'tab_local-fixture-only', server_url: url, name: 'Fixture' }), base);
  for (let n = 0; n < 100 && !hello; n++) await delay(50);
  assert.equal(hello?.protocol, 1);
  for (const feature of ['record.input', 'record.mark', 'record.menu_frames']) assert(hello.features.includes(feature), `the hello lists ${feature}`);
  assert(hello.methods.includes('record.mark'));
  assert.equal(hello.version, '1.4.0');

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
  const editor = page.frames().find(f => f.url().endsWith('/record-editor-frame.html'));
  const fields = page.frames().find(f => f.url().endsWith('/record-editor-fields.html'));
  assert(editor && fields, 'the frames are there');
  const cdp = await context.newCDPSession(page);

  const recording = await ok('record.start', { tab_id: tabId, frames: true, max_frames: 10 });
  const all = () => events.filter(e => e.event === 'record.items' && e.data.recording_id === recording.recording_id).flatMap(e => e.data.items);
  // The page recorder reports every second; wait until an item that satisfies `want` is there.
  const until = async (want, label) => {
    for (let n = 0; n < 100; n++) {
      const found = all().filter(want);
      if (found.length) return found;
      await delay(100);
    }
    assert.fail(`no item: ${label}; kinds: ${all().map(i => i.kind).join(',')}`);
  };
  const flush = async () => {
    // Typed text goes out 400 ms after the last character, the batch a second after that.
    await delay(1700);
  };
  await until(i => i.kind === 'recorder', 'recorder');

  await t.test('typing into a contentEditable body of an iframe is one input item with the typed text', async () => {
    await page.locator('#editor').click({ position: { x: 300, y: 70 } });
    await page.keyboard.type('Hello world');
    await flush();
    const typed = all().filter(i => i.kind === 'input' && i.editable === true);
    assert.equal(typed.length, 1, JSON.stringify(typed.map(i => i.text)));
    assert.equal(typed[0].text, 'Hello world');
    assert.equal(typed[0].source, 'user');
    assert.equal(typed[0].target.tag, 'body');
    assert.equal(typeof typed[0].target.frame.url, 'string');
    assert(typed[0].target.frame.url.endsWith('/record-editor-frame.html'), JSON.stringify(typed[0].target.frame));
    assert.equal(typed[0].target.frame.selector, '#editor');
    assert.equal(typed[0].value, undefined, 'the text of the whole document is not the value');
    // The click that put the caret in the frame is in the recording too.
    assert(all().some(i => i.kind === 'click' && i.target.frame && i.target.frame.url.endsWith('/record-editor-frame.html')), 'a click inside the frame');
  });

  await t.test('keys carry key, code and modifiers; a printable key is not a key item', async () => {
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Control+b');
    await page.keyboard.press('Shift+ArrowLeft');
    await flush();
    const keys = all().filter(i => i.kind === 'key' && i.source === 'user');
    const named = name => keys.find(i => i.key === name);
    assert.equal(named('Backspace').code, 'Backspace');
    assert.deepEqual(named('Backspace').modifiers, []);
    assert.equal(named('Enter').code, 'Enter');
    assert.deepEqual(keys.find(i => i.key === 'b').modifiers, ['Control']);
    assert.equal(keys.find(i => i.key === 'b').code, 'KeyB');
    assert.deepEqual(named('ArrowLeft').modifiers, ['Shift']);
    assert.equal(keys.some(i => i.key === 'Control' || i.key === 'Shift'), false, 'a modifier alone is not a key item');
    assert.equal(keys.some(i => i.key === 'H' || i.key === 'e'), false, 'typed letters are in the input item');
    assert(named('Backspace').target.frame, 'the key says in which frame it went');
  });

  await t.test('text an input method commits is recorded at compositionend', async () => {
    await editor.evaluate(() => document.body.focus());
    await cdp.send('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 });
    await cdp.send('Input.imeSetComposition', { text: '\u4f60', selectionStart: 1, selectionEnd: 1 });
    await cdp.send('Input.insertText', { text: '\u4f60' });
    await flush();
    const composed = all().filter(i => i.kind === 'input' && i.composition === true);
    assert.equal(composed.length, 1, JSON.stringify(composed.map(i => i.text)));
    assert.equal(composed[0].text, '\u4f60');
    assert.equal(composed[0].editable, true);
    assert.equal(composed[0].source, 'user');
    assert.match(await editor.evaluate(() => document.body.textContent), /\u4f60/);
  });

  await t.test('a paste is recorded with its text', async () => {
    await editor.evaluate(() => {
      const data = new DataTransfer();
      data.setData('text/plain', 'pasted words');
      data.setData('text/html', '<b>pasted words</b>');
      document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await flush();
    const pastes = all().filter(i => i.kind === 'paste');
    assert.equal(pastes.length, 1);
    assert.equal(pastes[0].text, 'pasted words');
    assert.equal(pastes[0].chars, 12);
    assert.equal(pastes[0].html, true);
    assert.equal(pastes[0].source, 'user');
    assert.equal(pastes[0].synthetic, true, 'a script-made paste says so');
    assert.equal(pastes[0].target.tag, 'body');
  });

  await t.test('an iframe added later is listened to, also an editor that cancels beforeinput', async () => {
    await page.click('#add-editor');
    let late;
    for (let n = 0; n < 50 && !late; n++) {
      late = page.frames().find(f => f.url().includes('draw=1'));
      if (!late) await delay(100);
    }
    assert(late, 'the late frame loaded');
    await page.locator('#late').click({ position: { x: 300, y: 70 } });
    await page.keyboard.type('Late text');
    await flush();
    assert.deepEqual(await late.evaluate(() => window.__drawn.join('')), 'Late text', 'the editor took the text itself');
    const typed = all().filter(i => i.kind === 'input' && i.editable === true && i.text === 'Late text');
    assert.equal(typed.length, 1, 'the typing of the late frame is recorded once');
    assert.equal(typed[0].target.frame.selector, '#late');
    assert(typed[0].target.frame.url.includes('draw=1'));
  });

  await t.test('secret fields in a frame stay hidden', async () => {
    await page.locator('#fields').scrollIntoViewIfNeeded();
    await fields.locator('#pw').click();
    await page.keyboard.type('hunter2-secret');
    await fields.locator('#tok').click();
    await page.keyboard.type('abcd1234');
    await fields.locator('#plain').click();
    await page.keyboard.type('visible');
    await page.keyboard.press('Enter');
    await flush();
    const text = JSON.stringify(all());
    assert.equal(text.includes('hunter2-secret'), false, 'the password never appears');
    assert.equal(text.includes('abcd1234'), false, 'a field named like a secret is redacted');
    const inputs = all().filter(i => i.kind === 'input' && i.target && i.target.frame && /fields/.test(i.target.frame.url));
    assert(inputs.some(i => i.value === '<redacted:8>'), 'the token field shows its length only');
    assert(inputs.some(i => i.value === 'visible'), 'a plain field of the frame is recorded with its value');
    assert.equal(inputs.some(i => i.target.type === 'password'), false, 'no item at all for a password field');
  });

  await t.test('a mark is an item of kind mark; text is limited; the side panel adds one too', async () => {
    const marked = await ok('record.mark', { tab_id: tabId, text: '  Open the\n menu  ' });
    assert.equal(marked.recording_id, recording.recording_id);
    assert.equal(marked.text, 'Open the menu');
    assert.equal(typeof marked.seq, 'number');
    for (const bad of [undefined, '', '   ', 'x'.repeat(201), 5]) {
      const m = await cmd('record.mark', { tab_id: tabId, text: bad });
      assert.equal(m.ok, false);
      assert.equal(m.error.code, 'BAD_PARAMS');
    }
    assert.equal((await ok('record.mark', { tab_id: tabId, text: 'x'.repeat(200) })).text.length, 200);
    // The panel's message, from the extension's own page.
    const panel = await setup.evaluate(([id, text]) => chrome.runtime.sendMessage({ type: 'panel.mark', tab_id: id, text }), [tabId, 'Step from the panel']);
    assert.equal(panel.ok, true, JSON.stringify(panel));
    await flush();
    const marks = all().filter(i => i.kind === 'mark');
    assert.deepEqual(marks.map(i => i.text).slice(0, 2), ['Open the menu', 'x'.repeat(200)]);
    assert.equal(marks[0].source, 'agent');
    assert.equal(marks.at(-1).text, 'Step from the panel');
    assert.equal(marks.at(-1).source, 'user');
    assert.equal(typeof marks[0].at, 'number');
    // The panel shows the button while the tab records.
    const state = await setup.evaluate(id => chrome.runtime.sendMessage({ type: 'panel.tab', tab_id: id }), tabId);
    assert.equal(state.tab.recording, true);
  });

  await t.test('a picture is taken when a menu appears, at most one per 400 ms, and counts against --max-frames', async () => {
    const before = all().filter(i => i.kind === 'frame' && !i.skipped).length;
    await page.evaluate(() => window.openMenu());
    const dom = await until(i => i.kind === 'dom' && (i.appeared || []).some(a => a.type === 'menu'), 'a dom item with a menu');
    const appeared = dom.at(-1).appeared.filter(a => a.type === 'menu');
    assert(appeared.some(a => a.role === 'menu') && appeared.some(a => a.role === 'menuitem'), JSON.stringify(appeared));
    const frame = await until(i => i.kind === 'frame' && i.for_seq === dom.at(-1).seq, 'a picture for the dom item');
    assert.equal(frame[0].skipped, undefined, 'the picture was taken');
    assert.equal(all().filter(i => i.kind === 'frame' && !i.skipped).length >= before + 1, true);
    // Never more than the limit of the recording.
    const taken = all().filter(i => i.kind === 'frame' && !i.skipped);
    assert(taken.length <= 10, `${taken.length} pictures`);
    const stopped = await ok('record.stop', { tab_id: tabId });
    assert.equal(stopped.recording_id, recording.recording_id);
  });

  await t.test('a mark with no recording running is refused', async () => {
    const m = await cmd('record.mark', { tab_id: tabId, text: 'late' });
    assert.equal(m.ok, false);
    assert.equal(m.error.code, 'NOT_CAPTURING');
    const panel = await setup.evaluate(id => chrome.runtime.sendMessage({ type: 'panel.mark', tab_id: id, text: 'late' }), tabId);
    assert.equal(panel.ok === true, false);
  });
});

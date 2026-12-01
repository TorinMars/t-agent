// Shared by recording-gap*.test.cjs ("Early actions" in docs/design/browser-recording.md): a real headless Chromium with the unpacked
// extension, a local HTTP server whose pages are slow on purpose, and a person who acts as soon as the page shows something.
//
// The slow page (`/slow?m=script|img&case=x`) paints a heading, a button #b and a field #f at once, then holds one subresource for HOLD_MS:
// mode `img` holds an image at the end of the body (DOMContentLoaded comes early, the load event late), mode `script` holds a classic
// script there (DOMContentLoaded and the load event both come late). The person's actions are real input (Playwright's mouse and keyboard
// go through CDP Input.dispatch*, so the events are trusted and the items have `source: 'user'`), never tcli commands.
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { WebSocketServer } = require('ws');
const { chromium } = require('playwright');
const delay = ms => new Promise(r => setTimeout(r, ms));
const HOLD_MS = 3500;
const SLOW = (m, c) => `/slow?m=${m}&case=${c}`;
async function launch(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tagent-gap-'));
  const holds = new Set();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/hold') {
      // Held until HOLD_MS passed or the test ends.
      const js = url.searchParams.get('t') === 'js';
      res.setHeader('Content-Type', js ? 'text/javascript' : 'image/svg+xml');
      const finish = () => res.end(js ? '' : '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>');
      const timer = setTimeout(finish, HOLD_MS);
      holds.add(() => {
        clearTimeout(timer);
        finish();
      });
      return;
    }
    res.setHeader('Content-Type', 'text/html');
    if (url.pathname === '/slow') {
      const m = url.searchParams.get('m') || 'script';
      res.write(`<!doctype html><title>Slow ${url.searchParams.get('case')}</title><h1>Slow page</h1><button id="b" type="button">Early button</button> <input id="f" name="q" type="text" autocomplete="off"><p>text</p>`);
      res.end(m === 'img' ? `<img src="/hold?t=img&n=${Math.random()}" width="1" height="1">` : `<script src="/hold?t=js&n=${Math.random()}"></script>`);
      return;
    }
    // A page of links and forms that lead to the slow page.
    if (url.pathname === '/start') {
      const m = url.searchParams.get('m') || 'script', c = url.searchParams.get('case');
      const to = SLOW(m, c);
      res.end(`<!doctype html><title>Start</title><h1>Start</h1><a id="blank" target="_blank" href="${to}">blank</a> <a id="go" href="${to}">go</a> <a id="chain" href="/r1?to=${encodeURIComponent(to)}">chain</a>
<button id="assign" onclick="location.assign('${to}')">assign</button> <button id="pop" onclick="window.open('${to}', 'w', 'popup,width=500,height=400')">pop</button>
<form action="/slow" method="get"><input type="hidden" name="m" value="${m}"><input type="hidden" name="case" value="${c}"><button id="sub" type="submit">submit</button></form>`);
      return;
    }
    if (url.pathname === '/r1' || url.pathname === '/r2') {
      res.statusCode = 302;
      res.setHeader('Location', url.pathname === '/r1' ? `/r2?to=${encodeURIComponent(url.searchParams.get('to'))}` : url.searchParams.get('to'));
      res.end();
      return;
    }
    res.end('<!doctype html><title>Plain</title><h1>Plain</h1>');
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
        ws.send(JSON.stringify({ type: 'welcome', protocol: 1, server_name: 'Fixture', browser_id: 'fixture' }));
      }
      if (m.type === 'ping') ws.send('{"type":"pong"}');
      if (m.type === 'req') ws.send(JSON.stringify({ type: 'res', id: m.id, ok: true, result: m.method === 'sessions.list' ? { sessions: [], total: 0 } : {} }));
      if (m.type === 'result') {
        pending.get(m.id)?.(m);
        pending.delete(m.id);
      }
      if (m.type === 'event') events.push(m);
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
    for (const release of holds) release();
    await context?.close();
    for (const c of wss.clients) c.terminate();
    await new Promise(r => wss.close(r));
    await new Promise(r => server.close(r));
    await fs.rm(dir, { recursive: true, force: true });
  });
  context = await chromium.launchPersistentContext(dir, { headless: true, channel: 'chromium', args: ['--headless=new', `--disable-extensions-except=${ext}`, `--load-extension=${ext}`] });
  const worker = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'));
  const extensionId = new URL(worker.url()).host;
  const setup = await context.newPage();
  await setup.goto(`chrome-extension://${extensionId}/options.html`);
  await setup.evaluate(async base => chrome.storage.local.set({ token: 'tab_local-fixture-only', server_url: base, name: 'Fixture' }), base);
  for (let n = 0; n < 100 && !hello; n++) await delay(50);
  if (!hello) throw new Error('the extension did not connect');
  const cmd = async (method, params = {}) => {
    const id = `c_${++seq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timeout: ${method}`));
      }, 20000);
      pending.set(id, m => {
        clearTimeout(timer);
        resolve(m);
      });
      socket.send(JSON.stringify({ type: 'cmd', id, method, params, timeout_ms: 15000 }));
    });
  };
  const ok = async (method, params = {}) => {
    const r = await cmd(method, params);
    if (!r.ok) throw new Error(`${method}: ${JSON.stringify(r)}`);
    return r.result;
  };
  const itemsOf = recordingId => events.filter(e => e.event === 'record.items' && e.data.recording_id === recordingId).flatMap(e => e.data.items);
  // The person: waits for a page whose address starts with `match`, then, as soon as #b and #f exist, clicks the button and types into the
  // field with real input. Returns the times it acted at (Date.now()), or null when no such page showed up.
  async function person(match, { within = 12000, reaction = 300 } = {}) {
    const end = Date.now() + within;
    let page;
    while (Date.now() < end && !page) {
      page = context.pages().find(p => p.url().startsWith(match));
      if (!page) await delay(2);
    }
    if (!page) return null;
    let spot;
    while (Date.now() < end && !spot) {
      try {
        spot = await page.evaluate(() => {
          const b = document.getElementById('b'), f = document.getElementById('f');
          if (!b || !f) return null;
          const rb = b.getBoundingClientRect(), rf = f.getBoundingClientRect();
          if (!rb.width || !rf.width) return null;
          return { b: [rb.x + rb.width / 2, rb.y + rb.height / 2], f: [rf.x + rf.width / 2, rf.y + rf.height / 2], state: document.readyState };
        });
      } catch {/* The document is going away. */}
    }
    if (!spot) return null;
    const out = { seen_at: Date.now(), ready_state: spot.state };
    try {
      out.clicked_from = Date.now();
      await page.mouse.click(...spot.b);
      out.clicked_at = Date.now();
      // A person needs a moment between two actions; the first click is the fastest a person could be (as soon as the button exists).
      await delay(reaction);
      await page.mouse.click(...spot.f);
      out.typed_at = Date.now();
      await page.keyboard.type('hello', { delay: 5 });
    } catch (error) {
      out.error = String(error.message || error).slice(0, 120);
    }
    return out;
  }
  return { base, ok, cmd, events, context, setup, hello, itemsOf, person, delay, release: () => { for (const r of holds) r(); holds.clear(); } };
}
// What a recording kept of the person's early actions on tab `tab` in the document at `match`: the click on #b, the typed values, and the
// first recorder item of that document (when the page recorder was listening, and how long after the document's response started).
function early(items, tab, acted, match) {
  const mine = items.filter(i => i.tab === tab && String(i.url || '').includes(match));
  const click = mine.find(i => i.kind === 'click' && i.source === 'user' && i.target?.selector === '#b');
  const values = mine.filter(i => i.kind === 'input' && i.source === 'user').map(i => i.value);
  const recorder = mine.find(i => i.kind === 'recorder') || null;
  return {
    click: !!click,
    typed: values.includes('hello'),
    first_char: values.includes('h'),
    recorder: recorder && {
      at_ms: recorder.at,
      ready_state: recorder.ready_state,
      delay_ms: recorder.document_at ? recorder.at - recorder.document_at : null,
      before_click_ms: acted?.clicked_from ? acted.clicked_from - recorder.at : null,
      via: recorder.via || null
    }
  };
}
module.exports = { launch, early, delay, SLOW, HOLD_MS };

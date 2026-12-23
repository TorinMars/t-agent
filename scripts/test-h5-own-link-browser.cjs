// Links to this T-Agent's own pages open in place ("Links to this T-Agent's own pages open in place" in docs/design/open-links.md; lib/own-link.js, h5.js
// activateLink / offerLink), on the real built page in Chromium with the real prototype routes. A terminal prints OSC 8 links to a prototype:
// - computer (1440 x 900, click) and phone (390 x 844, tap): each form (loopback, the private network's address, /open?to=, the page's own origin with a
//   screen) opens Prototypes at that prototype in the same page: no question, no window.open, no new page, no navigation; Back returns to the terminal;
// - the same address written as plain text in a Chinese sentence: a tap or click opens it; a foreign plain address stays text; where the program has
//   the mouse it gets the tap, the page opens it, and the same address coming back from the program is taken without a second opening;
// - a linked engine's terminal: a prototype this page's Prototypes has opens in place, one it lacks asks as before;
// - a prototype that does not exist: the page's "not there any more" with the list, and Back closes it;
// - a foreign host with the same path asks and opens outside; a browser's Ctrl click opens a new tab;
// - the link bar (a link a program opened): Open shows the prototype in place; a loopback link that is not an own page is refused (the engine opens it);
// - the Mac app (stub `tagentOpen`): an own link is not handed to the app, tapped or offered; a foreign one is.
// H5_SHOT_DIR=<dir> saves screenshots.
const { chromium } = require('playwright');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const express = require('express');
const { createPrototypeService } = require('../services/prototype');
const { createPrototypeBackend } = require('../services/prototype-home');
const { createPrototypeRouter } = require('../routes/prototype');

const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const SAMPLE = path.join(root, 'test-support', 'prototype-sample');
const FOREIGN = 'https://elsewhere.example.com';

async function startApi() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'own-link-'));
  const app = express();
  app.use('/api/prototypes', createPrototypeRouter({ backend: createPrototypeBackend({ service: createPrototypeService({ dataDir: dir, log: () => {} }) }) }));
  const server = await new Promise(resolve => { const s = http.createServer(app); s.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/prototypes`;
  const send = async (method, url, body) => (await fetch(`${base}${url}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  const made = await send('POST', '', { title: 'Corner Coffee', device: 'phone' });
  const screens = JSON.parse(fs.readFileSync(path.join(SAMPLE, 'screens.json'), 'utf8')).screens.map(item => ({ id: item.id, name: item.name, html: fs.readFileSync(path.join(SAMPLE, `${item.id}.html`), 'utf8') }));
  await send('PUT', `/${made.id}`, { screens, css: fs.readFileSync(path.join(SAMPLE, 'style.css'), 'utf8'), start: 'home', message: 'first' });
  return { server, dir, id: made.id, screen: screens[1], host: `http://127.0.0.1:${server.address().port}` };
}

async function openPage(browser, api, { touch = false, macApp = false, linked = false } = {}) {
  const viewport = touch ? { width: 390, height: 844 } : { width: 1440, height: 900 };
  const context = await browser.newContext({ viewport, ...(touch ? { isMobile: true, hasTouch: true } : {}), ...(SHOTS ? { deviceScaleFactor: touch ? 3 : 1 } : {}) });
  const page = await context.newPage();
  const errors = [];
  const popups = [];
  page.on('pageerror', error => errors.push(error.message));
  context.on('page', other => { if (other !== page) popups.push(other.url()); });
  await page.addInitScript(mac => {
    if (window.top !== window) return;
    window.sockets = [];
    window.WebSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; this.sent = []; window.sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send(data) { this.sent.push(typeof data === 'string' ? data : new TextDecoder().decode(data)); }
      close() { this.readyState = 3; }
      emit(data) { this.onmessage?.({ data }); }
      control(message) { this.emit(new TextEncoder().encode(JSON.stringify(message)).buffer); }
      results() { return this.sent.filter(text => text.includes('open-link-result')).map(text => JSON.parse(text)); }
    };
    window.WebSocket.OPEN = 1; window.WebSocket.CONNECTING = 0;
    window.opened = [];
    window.open = (...args) => { window.opened.push(args[0]); return null; };
    if (mac) { window.appOpened = []; window.webkit = { messageHandlers: { tagentOpen: { postMessage: value => window.appOpened.push(value) } } }; }
  }, macApp);
  await page.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const method = route.request().method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (p === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(p)) {
      const file = path.join(root, 'public', p);
      return fs.existsSync(file) ? route.fulfill({ contentType: TYPES[path.extname(p)] || 'text/plain', body: fs.readFileSync(file) }) : route.fulfill({ status: 404, body: '' });
    }
    if (p.startsWith('/api/prototypes')) {
      const res = await fetch(`${api.host}${p}${url.search}`, { method });
      return route.fulfill({ status: res.status, contentType: 'application/json', body: await res.text() });
    }
    if (p === '/api/system/own-addresses') return json({ port: 3000, urls: ['http://127.0.0.1:3000', 'http://10.8.8.10:3000'], linked: [] });
    if (p === '/api/remote-servers') return json(linked ? [{ id: 2, name: 'K01', base_url: 'https://k01.example.com', instance_id: 'k', enabled: true, status: 'online' }] : []);
    if (p === '/api/remote-servers/2/tasks') return json([{ id: 5, title: 'Linked job', status: 'doing', work_dir: '/work/linked' }]);
    if (p === '/api/remote-servers/2/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (p === '/api/remote-servers/2/tasks/5/terminals') return json([{ terminal_id: 'claude-9', title: 'Claude: linked', agent: 'claude' }]);
    if (p === '/api/remote-servers/2/info') return json({ capabilities: [] });
    if (p === '/api/tasks' && method === 'GET') return json([{ id: 1, title: 'Fix login', status: 'doing', work_dir: '/work/fix-login' }]);
    if (p === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (p === '/api/tasks/1/terminals') return json([{ terminal_id: 'claude-1', title: 'Claude: login fix', agent: 'claude' }]);
    return json({ error: 'not mocked' }, 404);
  });
  const addresses = page.waitForResponse(response => response.url().includes('/api/system/own-addresses'), { timeout: 30000 });
  await page.goto(`${ORIGIN}/h5`);
  const how = touch ? 'tap' : 'click';
  const title = linked ? 'Linked job' : 'Fix login';
  await page.locator('.h5-task-item', { hasText: title }).waitFor({ state: 'attached' });
  if (!touch && !(await page.locator('.h5-task-item', { hasText: title }).isVisible())) await page.locator('#h5-open-tasks')[how]();
  await page.locator('.h5-task-item', { hasText: title })[how]();
  await page.locator(`#h5-tasks .h5-terminal-list[aria-label="${title}"] .h5-terminal-main`).first()[how]();
  await page.waitForFunction(() => window.sockets.length === 1 && window.sockets[0].readyState === 1);
  await page.evaluate(() => window.sockets[0].control({ type: 'history', data: '$ ', cols: 80, rows: 24 }));
  await addresses;
  await page.waitForTimeout(600); // the replay pause ends, the drawer of a phone is closed
  return { page, context, errors, popups, how };
}

let lines = 0;
// Prints an OSC 8 link with its own label, then clicks or taps it.
async function tapLink(page, url, { touch = false, modifiers = null } = {}) {
  const label = `LINK${++lines}X`;
  await page.evaluate(([text, href]) => window.sockets[0].emit(`\x1b[2J\x1b[H\r\n\x1b]8;;${href}\x07${text}\x1b]8;;\x07\r\n\r\n\r\n$ `), [label, url]);
  await page.waitForFunction(text => document.querySelector('.h5-xterm:not([hidden]) .xterm-rows')?.textContent.includes(text), label);
  await page.waitForTimeout(150);
  const point = await page.evaluate(text => {
    const row = [...document.querySelectorAll('.h5-xterm:not([hidden]) .xterm-rows > div')].find(item => item.textContent.includes(text));
    const range = document.createRange();
    range.selectNodeContents(row.querySelector('span') || row);
    const box = range.getBoundingClientRect();
    return { x: box.left + Math.min(30, box.width / 2), y: box.top + box.height / 2 };
  }, label);
  if (touch) { await page.touchscreen.tap(point.x, point.y); return; }
  await page.mouse.move(point.x, point.y);
  await page.mouse.move(point.x + 2, point.y);
  await page.waitForTimeout(150);
  if (modifiers) await page.keyboard.down(modifiers);
  await page.mouse.click(point.x + 2, point.y);
  if (modifiers) await page.keyboard.up(modifiers);
}

const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.waitForTimeout(600); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };
const closed = page => page.waitForFunction(() => !document.querySelector('#h5-protos') && window.H5UI.get().app === null);
const viewerOn = async (page, screen) => {
  await page.locator('#h5-proto-viewer #h5-proto-back').waitFor();
  await page.locator('iframe.h5-proto-screen').first().waitFor();
  if (screen) await page.waitForFunction(name => document.querySelector('iframe.h5-proto-screen')?.title.includes(name), screen);
  assert.equal(await page.locator('#h5-confirm-accept').count(), 0, 'no question');
};
const stayed = async (page, popups, navigations) => {
  assert.deepEqual(await page.evaluate(() => window.opened), [], 'nothing opens outside');
  assert.deepEqual(popups, [], 'no new page');
  assert.equal(await page.evaluate(() => window.sockets.length), 1, 'the same page and terminal (no reload)');
  assert.equal(page.url(), `${ORIGIN}/h5`);
  assert.equal(await page.evaluate(() => performance.getEntriesByType('navigation').length), 1, 'no navigation');
};

async function run(browser, api, touch) {
  const mode = touch ? 'phone' : 'computer';
  const { page, context, errors, popups, how } = await openPage(browser, api, { touch });
  const forms = [
    [`http://127.0.0.1:3000/h5?proto=${api.id}`, ''],
    [`http://10.8.8.10:3000/h5?proto=${api.id}`, ''],
    [`http://127.0.0.1:3000/open?to=%2Fh5%3Fproto%3D${api.id}`, ''],
    [`${ORIGIN}/h5?proto=${api.id}&screen=${api.screen.id}`, api.screen.name],
  ];
  for (const [index, [url, screen]] of forms.entries()) {
    await tapLink(page, url, { touch });
    await viewerOn(page, screen);
    if (index === 0) await shot(page, `prototype-in-place-${mode}`);
    // Back, by the browser's back (Android's button) and by the viewer's own arrow: both return to the terminal.
    await page.waitForTimeout(400);
    if (index % 2) await page.locator('#h5-proto-back')[how](); else await page.evaluate(() => history.back());
    await closed(page);
    await stayed(page, popups);
    if (index === 0) await shot(page, `terminal-with-link-${mode}`);
  }

  // A prototype that is not there: the page's own answer over the list; Back closes it.
  await tapLink(page, 'http://127.0.0.1:3000/h5?proto=pr-zzzzzzzzzz', { touch });
  await page.getByText('That prototype is not there any more').waitFor();
  await page.locator('#h5-protos').waitFor();
  await page.waitForTimeout(500);
  await page.evaluate(() => history.back());
  await closed(page);

  // A foreign host with a look-alike path asks, and opens outside.
  await tapLink(page, `${FOREIGN}/h5?proto=${api.id}`, { touch });
  await page.locator('#h5-confirm-accept')[how]();
  await page.waitForFunction(() => window.opened.length === 1);
  assert.deepEqual(await page.evaluate(() => window.opened.splice(0)), [`${FOREIGN}/h5?proto=${api.id}`]);
  await page.locator('#h5-confirm-accept').waitFor({ state: 'detached' });

  // A browser's Ctrl click keeps opening a new tab.
  if (!touch) {
    await tapLink(page, `http://10.8.8.10:3000/h5?proto=${api.id}`, { modifiers: 'Control' });
    await page.waitForFunction(() => window.opened.length === 1);
    assert.equal(await page.locator('#h5-protos').count(), 0);
    await page.evaluate(() => window.opened.splice(0));
  }

  // The link bar: Open shows the prototype in place. A loopback link that is no own page is refused, so the engine opens it.
  await page.evaluate(url => window.sockets[0].control({ type: 'open-link', id: 'own', url, agent: 'claude' }), `http://127.0.0.1:3000/h5?proto=${api.id}`);
  await page.locator('#h5-open-link-open')[how]();
  await viewerOn(page);
  await page.waitForTimeout(400);
  await page.locator('#h5-proto-back')[how]();
  await closed(page);
  await page.evaluate(() => window.sockets[0].control({ type: 'open-link', id: 'dev', url: 'http://127.0.0.1:5173/', agent: 'claude' }));
  await page.waitForFunction(() => window.sockets[0].results().length === 2);
  assert.deepEqual((await page.evaluate(() => window.sockets[0].results())).map(item => [item.id, item.shown]), [['own', true], ['dev', false]]);
  await stayed(page, popups);
  assert.deepEqual(errors, [], `${mode}: no page errors`);
  await context.close();
}

// Writes `text` on the second row and clicks or taps inside the part `target` of it.
async function tapText(page, text, target, { touch = false } = {}) {
  await page.evaluate(value => window.sockets[0].emit(`\x1b[2J\x1b[H\r\n${value}\r\n\r\n\r\n$ `), text);
  await page.waitForFunction(value => document.querySelector('.h5-xterm:not([hidden]) .xterm-rows')?.textContent.replace(/\s/g, '').includes(value), target);
  await page.waitForTimeout(150);
  const point = await page.evaluate(part => {
    for (const row of document.querySelectorAll('.h5-xterm:not([hidden]) .xterm-rows > div')) {
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      for (let node; (node = walker.nextNode());) {
        const at = node.textContent.indexOf(part.slice(0, 4));
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + 4);
        const box = range.getBoundingClientRect();
        return { x: box.right, y: box.top + box.height / 2 };
      }
    }
    return null;
  }, target);
  if (touch) { await page.touchscreen.tap(200, 500); await page.waitForTimeout(500); await page.touchscreen.tap(point.x, point.y); return; } // another line first: xterm keeps a line's links while the pointer stays on it
  await page.mouse.move(600, 600); // xterm asks for a line's links again only after the pointer was on another line
  await page.mouse.move(point.x, point.y);
  await page.mouse.move(point.x + 2, point.y);
  await page.waitForTimeout(150);
  await page.mouse.click(point.x + 2, point.y);
}
const underlined = page => page.evaluate(() => [...document.querySelectorAll('.h5-xterm:not([hidden]) .xterm-rows span')].filter(node => node.style.textDecoration.includes('underline')).map(node => node.textContent).join(''));

async function plain(browser, api, touch) {
  const mode = touch ? 'phone' : 'computer';
  const { page, context, errors, popups, how } = await openPage(browser, api, { touch });
  const link = `http://10.8.8.10:3000/h5?proto=${api.id}`;
  const sentence = `\u539f\u578b\u5728 ${link}\uff0c\u8bf7\u770b\u3002`; // Chinese text around the address
  await tapText(page, sentence, 'http', { touch });
  await viewerOn(page);
  await page.waitForTimeout(400);
  await page.locator('#h5-proto-back')[how]();
  await closed(page);
  if (!touch) { // hovered: the own address is underlined, a foreign one is not and a click on it does nothing
    await tapText(page, sentence, 'http', {});
    await viewerOn(page);
    await page.locator('#h5-proto-back').click();
    await closed(page);
    await tapText(page, `see ${FOREIGN}/h5?proto=${api.id} now`, 'http', {});
    await page.waitForTimeout(700);
    assert.equal(await underlined(page), '', 'a foreign plain address is no link');
    assert.equal(await page.locator('#h5-confirm-accept').count(), 0);
    assert.equal(await page.locator('#h5-protos').count(), 0);
  } else {
    await tapText(page, `see ${FOREIGN}/h5?proto=${api.id} now`, 'http', { touch });
    await page.waitForTimeout(700);
    assert.equal(await page.locator('#h5-confirm-accept').count(), 0, 'a foreign plain address is no link');
    assert.equal(await page.locator('#h5-protos').count(), 0);
  }
  // The program has the mouse: it gets the tap (a mouse report), the page opens the address, and the program's own "open" of it is taken quietly.
  await page.evaluate(() => { window.sockets[0].sent.length = 0; window.sockets[0].emit('\x1b[?1000h\x1b[?1006h'); });
  await tapText(page, sentence, 'http', { touch });
  await viewerOn(page);
  assert.ok(await page.evaluate(() => window.sockets[0].sent.some(data => data.includes('\x1b[<0;'))), `${mode}: the program gets the tap`);
  await page.evaluate(url => window.sockets[0].control({ type: 'open-link', id: 'echo', url, agent: 'claude' }), link);
  await page.waitForFunction(() => window.sockets[0].results().some(item => item.id === 'echo'));
  assert.equal((await page.evaluate(() => window.sockets[0].results())).find(item => item.id === 'echo').shown, true);
  await page.waitForTimeout(400);
  await page.locator('#h5-proto-back')[how]();
  await closed(page);
  assert.equal(await page.locator('#h5-open-link-bar').count(), 0, 'no second offer');
  await stayed(page, popups);
  assert.deepEqual(errors, [], `${mode}: no page errors`);
  await context.close();
}

// A terminal of a linked engine that prints its own address.
async function linkedEngine(browser, api) {
  const { page, context, errors, popups } = await openPage(browser, api, { linked: true });
  await tapLink(page, `https://k01.example.com/h5?proto=${api.id}`);
  await viewerOn(page);
  await page.waitForTimeout(400);
  await page.locator('#h5-proto-back').click();
  await closed(page);
  const lacking = 'https://k01.example.com/h5?proto=pr-yyyyyyyyyy';
  await tapLink(page, lacking);
  await page.locator('#h5-confirm-accept').click();
  await page.waitForFunction(() => window.opened.length === 1);
  assert.deepEqual(await page.evaluate(() => window.opened.splice(0)), [lacking]);
  assert.equal(await page.locator('#h5-protos').count(), 0);
  assert.deepEqual(popups, []);
  assert.deepEqual(errors, []);
  await context.close();
}

async function macApp(browser, api) {
  const { page, context, errors } = await openPage(browser, api, { macApp: true });
  await tapLink(page, `http://10.8.8.10:3000/h5?proto=${api.id}`);
  await viewerOn(page);
  await page.waitForTimeout(400);
  await page.locator('#h5-proto-back').click();
  await closed(page);
  await page.evaluate(url => window.sockets[0].control({ type: 'open-link', id: 'own', url, agent: 'claude' }), `http://127.0.0.1:3000/h5?proto=${api.id}`);
  await viewerOn(page);
  assert.deepEqual(await page.evaluate(() => window.appOpened), [], 'an own link is not handed to the app');
  await page.evaluate(() => window.sockets[0].control({ type: 'open-link', id: 'other', url: 'https://elsewhere.example.com/x', agent: 'claude' }));
  await page.waitForFunction(() => window.appOpened.length === 1);
  assert.deepEqual(errors, []);
  await context.close();
}

(async () => {
  const api = await startApi();
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    await run(browser, api, false);
    await run(browser, api, true);
    await plain(browser, api, false);
    await plain(browser, api, true);
    await linkedEngine(browser, api);
    await macApp(browser, api);
    console.log('PASS: links to own pages open in place (computer click, phone tap, link bar, Mac app): no question, no new page, Back to the terminal; a missing prototype says so; a foreign link asks and opens outside; Ctrl click opens a tab; a loopback link to nothing of ours is refused; plain addresses in the output, also under mouse reporting; a linked engine\'s prototype.');
  } finally {
    await browser.close();
    api.server.close();
    fs.rmSync(api.dir, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

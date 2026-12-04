// `paintOverlay` (overlay.js) in a fixture page in headless Chromium ("The pill and the frame" in docs/design/browser-side-panel.md). The function is
// handed to `page.evaluate`, which serialises it the way chrome.scripting.executeScript does, so the test also proves it is self-contained.
// The shadow root is closed; an init script records the roots (and keeps them closed for the page) so the test can look inside.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const delay = ms => new Promise(r => setTimeout(r, ms));

test('paintOverlay: states, positions, print, button messages, trusted clicks only, in-place updates, removal', { timeout: 60000 }, async t => {
  let chromium;
  try { ({ chromium } = require('playwright')); } catch { t.skip('playwright is not installed'); return; }
  const { paintOverlay } = await import(pathToFileURL(path.join(__dirname, '..', 'overlay.js')).href);
  let browser;
  try {
    browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  } catch (error) { t.skip(`no Chromium to run (set CHROME_PATH): ${String(error.message).split('\n')[0]}`); return; }
  t.after(() => browser.close());

  async function fixture(html = '<main style="height:2000px"><p>Page</p></main>') {
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
    t.after(() => page.close());
    await page.addInitScript(() => {
      window.__roots = []; window.__msgs = [];
      const attach = Element.prototype.attachShadow;
      Element.prototype.attachShadow = function (init) { const root = attach.call(this, init); window.__roots.push(root); return root; };
      window.chrome = { runtime: { sendMessage: m => { window.__msgs.push(m); return Promise.resolve({ ok: true }); } } };
    });
    // A real navigation (the init script runs on it): the fixture is answered by a route, so no server is needed.
    await page.route('http://fixture.test/', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><title>Fixture</title><body style="margin:0">${html}</body>` }));
    await page.goto('http://fixture.test/');
    await page.bringToFront(); // pages of earlier frames stay open: keys and focus must go to this one
    return page;
  }
  const shot = (page, name) => (process.env.TA_PANEL_SHOTS ? page.screenshot({ path: path.join(process.env.TA_PANEL_SHOTS, `pill-${name}.png`) }) : null);
  const paint = (page, state) => page.evaluate(paintOverlay, state);
  const WORK = { mode: 'work', session_name: 'claude-1', shortcut: 'Alt+Shift+S', avoid: null, ring: null };
  // What the pill looks like right now: its box, its texts and the frame, read from the closed root the init script recorded.
  const look = page => page.evaluate(() => {
    const root = window.__roots[window.__roots.length - 1], pill = root.querySelector('.pill'), frame = root.querySelector('.frame'), act = root.querySelector('.act');
    const r = pill.getBoundingClientRect(), a = act.getBoundingClientRect();
    return {
      x: r.x, y: r.y, w: r.width, h: r.height, bottomGap: innerHeight - r.bottom, classes: pill.className, text: pill.querySelector('.label').textContent, live: root.querySelector('.live').textContent,
      button: act.textContent, buttonBox: { x: a.x + a.width / 2, y: a.y + a.height / 2 }, tip: root.querySelector('.tip').textContent, frameShown: getComputedStyle(frame).display !== 'none',
      frameColor: getComputedStyle(frame).borderTopColor, frameWidth: getComputedStyle(frame).borderTopWidth, bg: getComputedStyle(pill).backgroundColor, region: pill.getAttribute('role'),
      liveRole: root.querySelector('.live').getAttribute('role'), liveAria: root.querySelector('.live').getAttribute('aria-live'), buttonType: act.tagName, buttonPointer: getComputedStyle(act).pointerEvents, pillPointer: getComputedStyle(pill).pointerEvents,
    };
  });
  const hostInfo = page => page.evaluate(() => {
    const hosts = document.querySelectorAll('[data-tagent-overlay]');
    const h = hosts[0];
    return { count: hosts.length, parent: h && h.parentElement === document.documentElement, shadowRoot: h ? h.shadowRoot : 'none', position: h && getComputedStyle(h).position, z: h && getComputedStyle(h).zIndex, pointer: h && getComputedStyle(h).pointerEvents,
      inset: h && [getComputedStyle(h).top, getComputedStyle(h).left, getComputedStyle(h).right, getComputedStyle(h).bottom], display: h && getComputedStyle(h).display };
  });

  await t.test('working: one host with a closed root, the blue 3px frame, the pill 36px high 14px above the bottom edge, centred, one real button', async () => {
    const page = await fixture();
    await paint(page, WORK);
    const host = await hostInfo(page);
    assert.deepEqual(host, { count: 1, parent: true, shadowRoot: null, position: 'fixed', z: '2147483647', pointer: 'none', inset: ['0px', '0px', '0px', '0px'], display: 'block' });
    const v = await look(page);
    await shot(page, 'working');
    assert.equal(v.frameShown, true);
    assert.equal(v.frameColor, 'rgb(30, 136, 229)');
    assert.equal(v.frameWidth, '3px');
    assert.equal(v.h, 36);
    assert.equal(v.bottomGap, 14);
    assert.ok(Math.abs(v.x + v.w / 2 - 500) < 1, 'centred');
    assert.equal(v.text, 'T-Agent · claude-1 is working here');
    assert.equal(v.button, 'Stop');
    assert.equal(v.bg, 'rgb(36, 52, 68)');
    assert.equal(v.tip, 'Stop this session (Alt+Shift+S)');
    assert.equal(v.region, 'region');
    assert.equal(v.live, 'T-Agent: claude-1 is working in this page');
    assert.equal(v.liveRole, 'status');
    assert.equal(v.liveAria, 'polite');
    assert.equal(v.buttonType, 'BUTTON');
    assert.equal(v.buttonPointer, 'auto');
    assert.equal(v.pillPointer, 'none', 'the pill takes no clicks outside its button');
    assert.equal(await page.evaluate(() => document.elementFromPoint(500, 300).tagName), 'MAIN', 'the page below the frame still gets the pointer');
  });

  await t.test('waiting and stopped: orange frame and Review; red frame for 2 seconds then none and Resume', async () => {
    const page = await fixture();
    await paint(page, { ...WORK, mode: 'wait' });
    let v = await look(page);
    assert.equal(v.frameColor, 'rgb(239, 108, 0)');
    assert.equal(v.button, 'Review');
    assert.equal(v.live, 'T-Agent: claude-1 is waiting for you');
    assert.equal(v.bg, 'rgb(138, 75, 0)');
    await shot(page, 'waiting');
    await paint(page, { ...WORK, mode: 'stopped' });
    v = await look(page);
    assert.equal(v.frameShown, true);
    assert.equal(v.frameColor, 'rgb(198, 40, 40)');
    assert.equal(v.button, 'Resume');
    assert.equal(v.text, 'T-Agent · claude-1 is stopped');
    assert.equal(v.bg, 'rgb(127, 29, 29)');
    await shot(page, 'stopped');
    await delay(1000);
    await paint(page, { ...WORK, mode: 'stopped' });
    assert.equal((await look(page)).frameShown, true, 'a repeated paint does not restart the 2 seconds');
    await delay(1300);
    assert.equal((await look(page)).frameShown, false, 'the frame is gone 2 seconds after the Stop');
    assert.equal((await look(page)).button, 'Resume', 'the pill stays');
    await paint(page, { ...WORK, mode: 'stopped' });
    assert.equal((await look(page)).frameShown, false, 'a repaint does not bring the frame back');
    await paint(page, WORK);
    assert.equal((await look(page)).frameShown, true);
  });

  await t.test('position: centred; bottom-left when a control of the page is under the centred place; centred again when it goes', async () => {
    const page = await fixture('<main style="height:2000px"></main><button id="cookie" style="position:fixed;left:440px;bottom:10px;width:120px;height:40px">Accept</button>');
    await paint(page, WORK);
    let v = await look(page);
    assert.match(v.classes, /left/);
    assert.equal(Math.round(v.x), 14);
    assert.equal(v.bottomGap, 14);
    await page.evaluate(() => document.getElementById('cookie').remove());
    await paint(page, WORK);
    v = await look(page);
    assert.doesNotMatch(v.classes, /left/);
    assert.ok(Math.abs(v.x + v.w / 2 - 500) < 1);
    // a link, a field and a clickable style count as controls; plain text does not
    await page.evaluate(() => { const a = document.createElement('div'); a.id = 'p'; a.style.cssText = 'position:fixed;left:300px;right:300px;bottom:0;height:60px;cursor:pointer'; document.body.append(a); });
    await paint(page, WORK);
    assert.match((await look(page)).classes, /left/, 'a pointer cursor marks a control');
    await page.evaluate(() => { document.getElementById('p').style.cursor = 'default'; });
    await paint(page, WORK);
    assert.doesNotMatch((await look(page)).classes, /left/, 'plain content is not a control');
  });

  await t.test('the pill moves away from a control that scrolls under it, and stays put for the pointer (the pointer on it is the person reaching for its button)', async () => {
    const page = await fixture();
    await paint(page, WORK);
    await page.mouse.move(500, 700 - 14 - 18);
    await delay(100);
    assert.doesNotMatch((await look(page)).classes, /left/);
    // a control that scrolls into view under the pill
    await page.evaluate(() => { const b = document.createElement('button'); b.id = 'late'; b.textContent = 'Late'; b.style.cssText = 'position:absolute;left:420px;top:1500px;width:160px;height:40px'; document.body.append(b); });
    await page.evaluate(() => scrollTo(0, 1500 - (innerHeight - 14 - 36) + 4));
    await page.waitForFunction(() => window.__roots[0].querySelector('.pill').classList.contains('left'));
  });

  await t.test('avoid: 80px higher while the target of the next click would be under the pill, back when it is not', async () => {
    const page = await fixture();
    await paint(page, WORK);
    assert.equal((await look(page)).bottomGap, 14);
    await paint(page, { ...WORK, avoid: { x: 450, y: 640, w: 100, h: 30 } });
    let v = await look(page);
    assert.match(v.classes, /high/);
    assert.equal(v.bottomGap, 94);
    await paint(page, { ...WORK, avoid: { x: 10, y: 10, w: 100, h: 30 } });
    assert.equal((await look(page)).bottomGap, 14, 'a target elsewhere changes nothing');
    await paint(page, { ...WORK, avoid: { left: 450, top: 640, width: 100, height: 30 } });
    assert.equal((await look(page)).bottomGap, 94, 'a DOMRect-like rectangle works too');
    await paint(page, { ...WORK, avoid: null });
    assert.equal((await look(page)).bottomGap, 14);
  });

  await t.test('print: the overlay is hidden in the page’s print view; hidden: true hides it for a screenshot', async () => {
    const page = await fixture();
    await paint(page, WORK);
    const shown = () => page.evaluate(() => { const r = window.__roots[0].querySelector('.pill').getBoundingClientRect(); return r.width > 0 && r.height > 0; });
    assert.equal(await shown(), true);
    await page.emulateMedia({ media: 'print' });
    assert.equal(await shown(), false);
    assert.equal((await hostInfo(page)).display, 'none');
    await page.emulateMedia({ media: 'screen' });
    assert.equal(await shown(), true);
    await paint(page, { ...WORK, hidden: true });
    assert.equal(await shown(), false);
    assert.equal(await page.screenshot().then(b => b.length > 0), true);
    await paint(page, WORK);
    assert.equal(await shown(), true);
  });

  await t.test('the button sends pill.stop, pill.review or pill.resume for a real click and for the keyboard', async () => {
    const page = await fixture();
    const msgs = () => page.evaluate(() => window.__msgs.splice(0));
    await paint(page, WORK);
    let v = await look(page);
    await page.mouse.click(v.buttonBox.x, v.buttonBox.y);
    assert.deepEqual(await msgs(), [{ type: 'pill.stop' }]);
    await paint(page, { ...WORK, mode: 'wait' });
    v = await look(page);
    await page.mouse.click(v.buttonBox.x, v.buttonBox.y);
    assert.deepEqual(await msgs(), [{ type: 'pill.review' }]);
    await paint(page, { ...WORK, mode: 'stopped' });
    v = await look(page);
    await page.mouse.click(v.buttonBox.x, v.buttonBox.y);
    assert.deepEqual(await msgs(), [{ type: 'pill.resume' }]);
    // keyboard: the button is a real button in the tab order, Enter acts on it
    const keys = await fixture();
    await paint(keys, WORK);
    await keys.keyboard.press('Tab');
    await keys.keyboard.press('Enter');
    assert.deepEqual(await keys.evaluate(() => window.__msgs), [{ type: 'pill.stop' }]);
  });

  await t.test('a click the page made up (not trusted) is ignored, and the page cannot reach the closed root', async () => {
    const page = await fixture();
    await paint(page, WORK);
    const result = await page.evaluate(() => {
      const root = window.__roots[0], act = root.querySelector('.act'), out = {};
      act.click(); // dispatched by a script: not trusted
      act.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
      out.host = document.querySelector('[data-tagent-overlay]').shadowRoot;
      document.querySelector('[data-tagent-overlay]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
      out.messages = window.__msgs.length;
      return out;
    });
    assert.equal(result.host, null);
    assert.equal(result.messages, 0);
  });

  await t.test('a second call updates in place: same elements, no change a screen reader could notice, new texts when the state changes', async () => {
    const page = await fixture();
    await paint(page, WORK);
    await page.evaluate(() => {
      const root = window.__roots[0];
      window.__same = { host: document.querySelector('[data-tagent-overlay]'), pill: root.querySelector('.pill'), act: root.querySelector('.act'), live: root.querySelector('.live'), rootCount: window.__roots.length };
      window.__records = [];
      new MutationObserver(r => window.__records.push(...r)).observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
    });
    await paint(page, WORK);
    await paint(page, { ...WORK });
    await delay(50);
    assert.equal(await page.evaluate(() => window.__records.length), 0, 'the same state touches nothing');
    assert.equal(await page.evaluate(() => document.querySelectorAll('[data-tagent-overlay]').length), 1);
    await paint(page, { ...WORK, session_name: 'build-2' });
    await paint(page, { ...WORK, mode: 'wait', session_name: 'build-2' });
    const same = await page.evaluate(() => {
      const root = window.__roots[0], s = window.__same;
      return { host: s.host === document.querySelector('[data-tagent-overlay]'), pill: s.pill === root.querySelector('.pill'), act: s.act === root.querySelector('.act'), roots: window.__roots.length === s.rootCount, text: root.querySelector('.label').textContent, button: s.act.textContent };
    });
    assert.deepEqual(same, { host: true, pill: true, act: true, roots: true, text: 'T-Agent · build-2 is waiting for you', button: 'Review' });
  });

  await t.test('mode none removes the host and everything it listened to; a later paint builds it again', async () => {
    const page = await fixture();
    await paint(page, WORK);
    assert.equal((await hostInfo(page)).count, 1);
    await paint(page, { mode: 'none' });
    assert.equal((await hostInfo(page)).count, 0);
    assert.equal(await page.evaluate(() => window.__tagentOverlay), undefined);
    await paint(page, { mode: 'none' }); // nothing to remove
    await page.mouse.move(100, 100);
    await page.evaluate(() => scrollTo(0, 100));
    await delay(50);
    assert.equal((await hostInfo(page)).count, 0, 'no listener paints it back');
    await paint(page, WORK);
    assert.equal((await hostInfo(page)).count, 1);
    await paint(page, undefined);
    assert.equal((await hostInfo(page)).count, 0, 'an unknown state is none');
  });

  await t.test('the page cannot hide it with its own style, and it is drawn again when the page replaces its document element', async () => {
    const page = await fixture('<style>[data-tagent-overlay], div { display: none !important; position: static !important }</style><main style="height:2000px"></main>');
    await paint(page, WORK);
    assert.equal((await hostInfo(page)).display, 'block');
    assert.equal((await look(page)).h, 36);
    await page.evaluate(() => { document.documentElement.replaceChildren(document.createElement('head'), document.createElement('body')); });
    assert.equal((await hostInfo(page)).count, 0);
    await paint(page, WORK);
    assert.equal((await hostInfo(page)).count, 1);
    await paint(page, { ...WORK, mode: 'none' });
    assert.equal((await hostInfo(page)).count, 0);
  });

  await t.test('ring: around the node of its ref, orange 3px with the tag; follows a scroll; falls back to the rect; only while waiting', async () => {
    const page = await fixture('<main style="height:2000px"><button id="send" style="position:absolute;left:300px;top:200px;width:120px;height:40px">Send invoice</button></main>');
    await page.evaluate(() => { window.__tagentPage = { refs: new Map([['e1', document.getElementById('send')]]) }; });
    const ringLook = () => page.evaluate(() => {
      const root = window.__roots[window.__roots.length - 1], el = root.querySelector('.ring'), tag = root.querySelector('.ring .tag');
      const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
      return { x: r.x, y: r.y, w: r.width, h: r.height, display: cs.display, border: cs.borderTopColor, width: cs.borderTopWidth, radius: cs.borderTopLeftRadius, pointer: cs.pointerEvents, text: tag.textContent };
    });
    const RING = { ...WORK, mode: 'wait', ring: { ref: 'e1', rect: { x: 0, y: 0, w: 10, h: 10 }, label: 'Waiting for you' } };
    await paint(page, RING);
    const btn = await page.evaluate(() => { const r = document.getElementById('send').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
    let v = await ringLook();
    assert.equal(v.display, 'block');
    assert.ok(Math.abs(v.x - btn.x) < 1 && Math.abs(v.y - btn.y) < 1 && Math.abs(v.w - btn.w) < 1 && Math.abs(v.h - btn.h) < 1, 'around the node, not its fallback rectangle');
    assert.equal(v.border, 'rgb(239, 108, 0)');
    assert.equal(v.width, '3px');
    assert.equal(v.radius, '8px');
    assert.equal(v.pointer, 'none', 'the ring takes no clicks');
    assert.equal(v.text, 'Waiting for you');
    await shot(page, 'ring');
    // it follows the node after a scroll
    await page.evaluate(() => scrollTo(0, 100));
    await page.waitForFunction(() => {
      const r = document.getElementById('send').getBoundingClientRect(), ring = window.__roots[window.__roots.length - 1].querySelector('.ring').getBoundingClientRect();
      return Math.abs(ring.top - r.top) < 1 && Math.abs(ring.left - r.left) < 1;
    });
    // an unknown ref falls back to the rectangle
    await paint(page, { ...RING, ring: { ref: 'gone', rect: { x: 10, y: 20, w: 30, h: 40 } } });
    v = await ringLook();
    assert.ok(Math.abs(v.x - 10) < 1 && Math.abs(v.y - 20) < 1 && Math.abs(v.w - 30) < 1 && Math.abs(v.h - 40) < 1, 'the fallback rectangle');
    // only in the wait mode and only with a ring
    await paint(page, { ...WORK, ring: RING.ring });
    assert.equal((await ringLook()).display, 'none', 'work');
    await paint(page, { ...WORK, mode: 'stopped', ring: RING.ring });
    assert.equal((await ringLook()).display, 'none', 'stopped');
    await paint(page, { ...WORK, mode: 'wait', ring: null });
    assert.equal((await ringLook()).display, 'none', 'ring null');
    await paint(page, RING);
    assert.equal((await ringLook()).display, 'block');
    // hidden for print and for the moment of a screenshot
    await page.emulateMedia({ media: 'print' });
    assert.equal((await hostInfo(page)).display, 'none');
    assert.equal((await ringLook()).w, 0);
    await page.emulateMedia({ media: 'screen' });
    await paint(page, { ...RING, hidden: true });
    assert.equal((await hostInfo(page)).display, 'none');
    assert.equal((await ringLook()).w, 0);
    await paint(page, RING);
    assert.equal((await ringLook()).display, 'block');
    // a repeated call changes nothing
    await page.evaluate(() => { window.__ringRecords = []; new MutationObserver(r => window.__ringRecords.push(...r)).observe(window.__roots[0], { subtree: true, childList: true, attributes: true, characterData: true }); });
    await paint(page, RING);
    await paint(page, { ...RING });
    await delay(50);
    assert.equal(await page.evaluate(() => window.__ringRecords.length), 0, 'the same ring touches nothing');
    // the page's own element receives the pointer at the ring's border
    const hit = await page.evaluate(() => {
      const ring = window.__roots[0].querySelector('.ring').getBoundingClientRect();
      const el = document.elementFromPoint(ring.left + 1, ring.top + ring.height / 2);
      return el ? el.id || el.tagName : null;
    });
    assert.equal(hit, 'send');
  });

  await t.test('a long session name is cut and shown as text', async () => {
    const page = await fixture();
    const evil = '<img src=x onerror="window.__pwned=1">'.repeat(5);
    await paint(page, { ...WORK, session_name: evil });
    const v = await look(page);
    assert.ok(v.text.startsWith('T-Agent · <img src=x'));
    assert.ok(v.text.length < 100);
    assert.equal(await page.evaluate(() => window.__pwned), undefined);
    assert.equal(await page.evaluate(() => window.__roots[0].querySelectorAll('img').length), 0);
  });
});

// Phone touch targets across the page's screens ("Phone touch targets" in docs/design/page-bundles-and-tests.md), in real Chromium at 390x844 in touch
// input mode, every route mocked here (no server, no data folder). It walks the screens of the phone audit of 2026-12-10: the task list and its menus,
// the New session and New task dialogs, the terminal with its key rows, its keyboard, the header's More menu, the saved commands and the Recent
// sessions sheet, the design document, the file tree, a file and the image viewer, the Update dialog, T-Attention (list, a task, its runs, the calendar
// and New event), Mind maps (the list and a map), Settings (the group list and seven groups of different kinds), Learn (home, an English chat,
// Listen, a review with its keyboard), a banner and a capsule, and the sign-in page.
// On each screen every interactive element (a button, a link, a field, a role of button / tab / menuitem / switch / checkbox / radio / option, any
// element with a click or pointer handler) that is not covered by something else is measured from its centre: the browser is asked what a tap at each
// point would hit (`elementFromPoint`), pixel by pixel outwards along the horizontal and the vertical line through the centre. So the
// hit box counts the element's own box, an enclosing label, a `::before` / `::after` that enlarges it, and it is cut by a neighbour or an overlay
// that lies over it. A hit box under 44px in either direction fails, unless the element is in the allow-list below.
// What it cannot see: a target a script makes larger (a handler on a parent that forwards taps), the touch adjustment of a real phone, a thumb.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { activityStreamMock } = require('./h5-activity-stream-mock.cjs');
const { settled } = require('./browser-test-wait.cjs');
const { openGroup } = require('./settings-test-helper.cjs');
const { phoneGo, openAttention } = require('./h5-phone-nav.cjs');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html', '.png': 'image/png', '.svg': 'image/svg+xml' };
const MIN = 44;
const pageErrors = [];
const ONLY = process.env.PHONE_TARGETS_ONLY ? new RegExp(process.env.PHONE_TARGETS_ONLY) : null; // PHONE_TARGETS_ONLY=<regexp> walks only the screens it names

// The allow-list: elements that may stay under 44px, each with its reason. `test` runs in the page on the element.
const ALLOWED = [
  // Ten letter keys share a row of a phone keyboard (the terminal's and Learn's, Osk.jsx): 390px leave about 36px each, as on the phone's own keyboard.
  // The gaps between them belong to the keys (half a gap to each side), so each key has the most it can have.
  { why: 'a letter key of a ten-key row', test: el => Boolean(el.closest('.h5-osk-row')) && el.hasAttribute('data-char') },
  // The topics of a mind map and their expand buttons are the map's content: their size follows the map and the zoom (a pinch makes them larger).
  { why: 'a topic of the mind map', test: el => Boolean(el.closest('.mm-canvas')) },
  // The buttons of the handle's long-press fan are 36px (48px under the finger), the size of the owner's reference picture (2026-12-13): they are chosen by sliding and
  // lifting, and the nearest button wins, so a finger never has to hit one ("The long-press fan" in docs/design/page-terminal-mouse-ball.md).
  { why: 'a button of the handle radial menu', test: el => Boolean(el.closest('#h5-handle-fan')) },
];

const AT = new Date(Date.now() - 3600000).toISOString();
const TODAY = new Date().toISOString().slice(0, 10);
const TASKS = [{ id: 1, title: 'Fix login', status: 'doing', work_dir: '/work/fix-login' }, { id: 2, title: 'Write docs', status: 'doing', work_dir: '/work/docs' }];
const TERMINALS = { 1: [{ terminal_id: 'h5-default', title: 'Terminal 1' }, { terminal_id: 'c1', title: 'Claude: login fix', agent: 'claude' }], 2: [{ terminal_id: 'd1', title: 'Docs shell' }] };
const item = (id, title, extra = {}) => ({ id, title, status: 'todo', parent_id: null, sort_order: 100 - id, custom_status: null, result: null, priority: 'none', source: 'user', updated_at: AT, created_at: AT, schedule: null, then_action: null, next_at: null, schedule_state: null, runs: 0, last_fired_at: null, last_done_at: null, due_date: null, ...extra });
const ITEMS = [
  item(1, 'Call the dentist', { schedule: { kind: 'once', at: `${TODAY}T18:00`, tz: 'UTC' }, schedule_state: 'waiting', next_at: `${TODAY}T18:00:00.000Z` }),
  item(6, 'Send the invoice', { due_date: TODAY }),
  item(8, 'Release 2.0', { priority: 'high', status: 'doing' }),
  item(9, 'Allow Bash', { status: 'waiting_user', source: 'claude', attention_reason: 'Claude needs your permission' }),
  item(11, 'Nightly backup', { schedule: { kind: 'repeat', rule: { freq: 'daily', time: '03:00' }, tz: 'UTC' }, schedule_state: 'waiting', next_at: new Date(Date.now() + 86400000).toISOString(), runs: 3, then_action: { kind: 'script', task_id: '1', script: './backup.sh', timeout_min: 30 } }),
  item(12, 'Review the PR', { parent_id: 8 }),
];
const run = (id, minutesAgo, extra = {}) => ({ id, kind: 'script', trigger: 'schedule', started_at: new Date(Date.now() - minutesAgo * 60000).toISOString(), finished_at: new Date(Date.now() - minutesAgo * 60000 + 12000).toISOString(), outcome: 'ok', exit_code: 0, duration_ms: 12000, summary: 'Backed up 12 files', terminal_id: 't9', has_log: true, log_truncated: false, ...extra });
const RUNS = [run(124, 60), run(123, 120, { outcome: 'failed', exit_code: 2, summary: 'rsync failed (code 12)' })];
const MAP = { id: 'm1', title: 'Release plan', revision: 1, created_at: AT, updated_at: AT, data: { nodeData: { id: 'root', topic: 'Release plan', children: [{ id: 'a', topic: 'Tests', children: [{ id: 'a1', topic: 'Unit' }] }, { id: 'b', topic: 'Docs' }] } } };
const msg = (uid, role, text, extra = {}) => ({ uid, role, text, at: AT, cards: [], mistakes: [], ...extra });
const CHAT = { chat: { uid: 'c1', title: 'Plural verbs', journal: false, journal_by: '', created_at: AT, updated_at: AT, count: 2 }, messages: [msg('q1', 'user', 'Why "the tests are"?'), msg('a1', 'assistant', 'Because **the tests** is plural.', { cards: [{ kind: 'word', en: 'plural', zh: 'z', added: false }] })] };
const SET = { id: 's1', created_at: AT, days: 7, words: [{ id: 1, word: 'deploy', zh: 'z', wrong: 0 }], tracks: [{ id: 't1', kind: 'story', title: 'The long night', zh_gist: 'gist', lines: [{ text: 'She deployed at midnight.' }, { text: 'Nothing broke.' }], words_used: [1] }] };
const CARD = (id, en) => ({ id, kind: 'word', en, zh: 'z', source: 'lookup', context: '', due_at: AT, interval_days: 0, ease: 2.5, reps: 0, lapses: 0, last_result: null, last_at: null, suspended: false, created_at: AT });
const WAV = (() => {
  const head = Buffer.alloc(44);
  head.write('RIFF', 0, 'latin1'); head.writeUInt32LE(40, 4); head.write('WAVE', 8, 'latin1'); head.write('fmt ', 12, 'latin1'); head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(24000, 24); head.writeUInt32LE(48000, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
  head.write('data', 36, 'latin1'); head.writeUInt32LE(4, 40);
  return Buffer.concat([head, Buffer.alloc(4)]);
})();
const PNG = fs.readFileSync(path.join(root, 'public/favicon.png'));

function answer(p, method, url) {
  if (p === '/api/learn/coach') return [404, { error: 'not found' }];
  if (p === '/api/learn/enabled') return { enabled: true };
  if (p === '/api/apps' && method === 'GET') {
    const apps = [['maps', 'Mind maps', 'mindmap', true, true], ['protos', 'Prototypes', 'prototypes', true, true], ['learn', 'Learn', 'learn', true, true], ['mail', 'Mail', 'mail', true, true], ['browser', 'Browser extension', 'globe', true, false], ['usage-time', 'Usage time', 'clockCircle', false, false], ['memories', 'Memories', 'designDoc', true, false]];
    return { platform: 'web', apps: apps.map(([id, title, icon, on, pinnable]) => ({ id, title, summary: `${title} summary`, icon, kind: 'app', platforms: ['web'], default: 'on', on, can_disable: true, pinnable, pinned: id === 'learn' })), pins: { order: ['learn'], bar: 'learn', rail: ['learn'], max_bar: 1, max_rail: 3 } };
  }
  if (p === '/api/learn/summary') return { due: 18, new_today: 2, done_today: 7, goal: 20, streak: 5, words: 42, sentences: 26, mistakes: 3, chats: 1, collecting: true, starter: 'dev' };
  if (p === '/api/learn/settings') return { collect: true, daily_goal: 20, starter: 'dev', audio_words: false, audio_sentences: false, audio_speed: 'normal', voice_engine: 'system' };
  if (p === '/api/learn/queue') return { cards: [CARD(1, 'expire'), CARD(2, 'deploy')] };
  if (p === '/api/learn/cards') return { cards: [CARD(1, 'expire')], total: 1 };
  if (p === '/api/learn/mistakes') return { mistakes: [], more: false };
  if (p === '/api/learn/meaning') return { zh: 'z' };
  if (p === '/api/learn/chats') return { chats: [CHAT.chat], translator: true };
  if (p === '/api/learn/chats/c1') return { chat: CHAT.chat, messages: CHAT.messages };
  if (p === '/api/learn/listen/words') return { words: SET.words, days: '7', ready: { voice: true, model: true } };
  if (p === '/api/learn/listen/sets') return { sets: [] };
  if (p === '/api/learn/listen/make') return { set: SET, missing: [] };
  if (p === '/api/learn/listen/cues') return { duration: 4, cues: [0, 1].map(i => ({ i, start: i * 2, end: i * 2 + 1.8 })) };
  if (p === '/api/attention' && method === 'GET') return { items: ITEMS, host: 'T01', instance_id: 'inst-local' };
  if (p === '/api/attention/11/runs') return { runs: RUNS, has_more: false };
  if (/^\/api\/attention\/\d+\/runs$/.test(p)) return { runs: [], has_more: false };
  if (p === '/api/attention/schedule/preview') return { next: [new Date(Date.now() + 86400000).toISOString()], text: 'Every day at 03:00' };
  const one = p.match(/^\/api\/attention\/(\d+)$/);
  if (one) return { item: ITEMS.find(entry => entry.id === Number(one[1])), events: [] };
  if (p === '/api/system/version') return { instance_id: '6c1d1c1e-0000-4000-8000-00000000000a', engine_name: 'T01', app_version: '1.0.0' };
  if (p === '/api/system/update-status' || p === '/api/system/check-update') return { status: 'available', local_version: '1.0.0', remote_version: '1.0.1', install_type: 'git', is_update_admin: true, log: [], remote_manifest: { release_url: 'https://example.test/releases', published_at: AT }, last_checked_at: AT, version_url: 'https://example.test/VERSION.json' };
  if (p === '/api/remote-servers') return [];
  if (p === '/api/task-order') return { order: [], updated_at: 0 };
  if (p === '/api/tasks/terminal-activity') return { 1: { 'h5-default': 'running' } };
  if (p === '/api/tasks/terminal-subagents') return {};
  if (p === '/api/tasks' && method === 'GET') return TASKS;
  if (p === '/api/task-groups') return [{ key: 'doing', name: 'In progress', sort_order: 1 }, { key: 'todo', name: 'To do', sort_order: 2 }];
  const terminals = p.match(/^\/api\/tasks\/(\d+)\/terminals$/);
  if (terminals) return TERMINALS[terminals[1]] || [];
  if (/\/terminal\/(ack|control)$/.test(p)) return { success: true };
  if (p === '/api/tasks/1/files') {
    const names = url.searchParams.get('path') ? [] : ['docs', 'README.md', 'photo.png', 'package.json'];
    return { entries: names.map(name => ({ name, path: name, type: name.includes('.') ? 'file' : 'directory' })), nextOffset: null, root: '/work/fix-login', writable: false };
  }
  if (p === '/api/tasks/1/files/content') {
    const file = url.searchParams.get('path') || 'DESIGN.md';
    return { path: file, content: file === 'package.json' ? '{\n  "name": "demo"\n}\n' : '# Design\n\nA [web link](https://example.test/doc) in a sentence.\n\n```js\nconst a = 1;\n```\n', revision: 'r1', eol: '\n', bom: false };
  }
  if (p === '/api/mindmaps') return { maps: [{ ...MAP, data: undefined, size: 200 }] };
  if (p === '/api/mindmaps/m1') return MAP;
  if (p === '/api/oss/config') return { enabled: false };
  if (p === '/api/translate/config') return { provider: 'deepseek', providers: { deepseek: { baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat', hasApiKey: true } }, instructions: '', review_before_send: false };
  if (p === '/api/access/devices') return { mode: 'code', can_sign_out: true, current_device: 'abcdef123456', alerts: { enabled: true }, ip_note: null, devices: [] };
  if (p === '/login/status') return { mode: 'totp', bound: true, authenticated: false, passkeys: { count: 1, usable: true } };
  return [404, { error: 'not mocked' }];
}

async function openPage(browser, url = '/h5') {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark' });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('h5-input-block', 'off'); // this script tests the classic bottom bar, not the input row ("The input row over the prompt" in docs/design/page-terminal-and-bottom-bar.md)
    window.sockets = [];
    window.WebSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; window.sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send() {}
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1; window.WebSocket.CONNECTING = 0;
    window.EventSource = class extends EventTarget {
      constructor(url) { super(); this.url = url; this.readyState = 0; setTimeout(() => { if (this.readyState !== 2) { this.readyState = 1; this.dispatchEvent(new Event('open')); } }, 0); }
      close() { this.readyState = 2; }
    };
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { speak(u) { setTimeout(() => u.onend && u.onend(), 30); }, cancel() {}, getVoices: () => [{ lang: 'en-US', name: 'Test', localService: true }], addEventListener() {}, removeEventListener() {} } });
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
  });
  await page.addInitScript(activityStreamMock);
  await page.route(`${ORIGIN}/**`, async route => {
    const request = route.request();
    const url = new URL(request.url());
    const p = url.pathname;
    if (p === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (p === '/login') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/login.html'), 'utf8') });
    if (/^\/(js|css|vendor|icons)\//.test(p)) {
      const file = path.join(root, 'public', p);
      if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
      return route.fulfill({ contentType: TYPES[path.extname(p)] || 'text/plain', body: fs.readFileSync(file) });
    }
    if (p === '/api/tasks/1/files/image') return route.fulfill({ contentType: 'image/png', body: PNG });
    if (p === '/api/learn/listen/audio') return route.fulfill({ contentType: 'audio/wav', body: WAV });
    const out = answer(p, request.method(), url);
    const [status, body] = Array.isArray(out) && typeof out[0] === 'number' ? out : [200, out];
    return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  });
  await page.addInitScript(() => { if (!localStorage.getItem('h5-attention-view')) localStorage.setItem('h5-attention-view', 'all'); }); // the List view, not the Desk
  await page.goto(`${ORIGIN}${url}`);
  return { context, page };
}

// In the page: the hit box of every interactive element that is not covered (see the header). Returns the ones under `min` that are not allowed.
function measure({ min, allowed }) {
  const allow = allowed.map(source => ({ why: source.why, test: eval(`(${source.test})`) })); // eslint-disable-line no-eval
  const SEL = 'button, a[href], input:not([type=hidden]), textarea, select, summary, [role=button], [role=link], [role=tab], [role=menuitem], [role=menuitemradio], [role=menuitemcheckbox], [role=switch], [role=checkbox], [role=radio], [role=option], [role=slider], .MuiButtonBase-root, me-tpc, me-epd, #h5-mouse-handle';
  const handles = el => { const key = Object.keys(el).find(name => name.startsWith('__reactProps$')); const props = key && el[key]; return Boolean(props && (props.onClick || props.onPointerDown || props.onTouchStart || props.onMouseDown)); };
  const candidates = new Set(document.querySelectorAll(SEL));
  for (const el of document.querySelectorAll('div, span, li, p, svg, img, label, td, tr, h1, h2, h3, h4, h5, h6')) if (handles(el)) candidates.add(el);
  const seen = new Set();
  const out = [];
  for (const el of candidates) {
    if (el.closest('.xterm, [inert], [aria-hidden="true"], [hidden], .MuiBackdrop-root')) continue; // the terminal's own input; what lies behind a modal
    if (el.matches('label.MuiFormLabel-root') || (el.matches('label[for]') && !el.querySelector('input, textarea, select'))) continue; // a field's caption: the field is measured
    let control = el.closest('.h5-switch-row') || el.closest('label') || el.closest('.MuiInputBase-root') || el;
    const outer = control.parentElement && control.parentElement.closest('button, a[href], [role=button], [role=menuitem], [role=tab], .MuiButtonBase-root, label');
    if (outer) control = outer;
    if (seen.has(control)) continue;
    seen.add(control);
    const style = getComputedStyle(control);
    if (style.visibility === 'hidden' || style.pointerEvents === 'none' || Number(style.opacity) === 0) continue;
    const box = control.getBoundingClientRect();
    if (box.width < 1 || box.height < 1 || (box.width >= innerWidth * 0.98 && box.height >= innerHeight * 0.5)) continue; // nothing drawn, or a whole panel
    let clip = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    for (let node = control.parentElement; node; node = node.parentElement) {
      const cs = getComputedStyle(node);
      if (/(auto|scroll|hidden|clip)/.test(cs.overflowX + cs.overflowY)) {
        const r = node.getBoundingClientRect();
        clip = { left: Math.max(clip.left, r.left), top: Math.max(clip.top, r.top), right: Math.min(clip.right, r.right), bottom: Math.min(clip.bottom, r.bottom) };
      }
    }
    const vis = { left: Math.max(box.left, clip.left), top: Math.max(box.top, clip.top), right: Math.min(box.right, clip.right), bottom: Math.min(box.bottom, clip.bottom) };
    if (vis.right - vis.left < 1 || vis.bottom - vis.top < 1) continue;
    // Scrolled partly out of its list: the part that is shown is not the target's size (the target was measured where the list shows it whole).
    if (vis.left > box.left + 0.5 || vis.right < box.right - 0.5 || vis.top > box.top + 0.5 || vis.bottom < box.bottom - 0.5) continue;
    const cx = (vis.left + vis.right) / 2;
    const cy = (vis.top + vis.bottom) / 2;
    const owns = node => Boolean(node) && (node === control || control.contains(node));
    if (!owns(document.elementFromPoint(cx, cy))) continue; // covered
    // Scrolled partly under a bar that stays in place (a player, a bottom bar, a sticky header), its box or the 44px around its centre: what is shown
    // of it there is not its size (scrolled a little further, it has its whole target).
    const pinned = node => { for (let n = node; n; n = n.parentElement) { const position = getComputedStyle(n).position; if (position === 'fixed' || position === 'sticky') return n; } return null; };
    const home = pinned(control);
    const under = [[cx, box.top + 1], [cx, box.bottom - 1], [box.left + 1, cy], [box.right - 1, cy], [cx, cy - min / 2 + 1], [cx, cy + min / 2 - 1]].map(([x, y]) => document.elementFromPoint(x, y)).filter(node => node && !owns(node));
    if (under.some(node => pinned(node) && pinned(node) !== home && !pinned(node).contains(control))) continue;
    if (control.tagName === 'A' && !control.classList.contains('MuiButtonBase-root') && control.parentElement.textContent.trim().length > control.textContent.trim().length + 8) continue; // inline link in a sentence (WCAG 2.5.8)
    const on = (x, y) => x >= 0 && y >= 0 && x < innerWidth && y < innerHeight && owns(document.elementFromPoint(x, y));
    // Whole CSS pixels only. Between two pixels `elementFromPoint` is not exact: at the edge between two boxes the same static layout answered either one
    // from run to run, which measured a 44px row as 43px. A box of 44px has 44 whole pixel positions in it wherever it starts.
    const px = Math.floor(cx);
    const py = Math.floor(cy);
    const walk = (dx, dy) => {
      let steps = 0;
      while (steps < min && on(px + dx * (steps + 1), py + dy * (steps + 1))) steps += 1;
      return steps;
    };
    const w = walk(-1, 0) + 1 + walk(1, 0);
    const h = walk(0, -1) + 1 + walk(0, 1);
    if (w >= min && h >= min) continue;
    // Icon buttons side by side may be 32px wide, their height kept (SIDE_BY_SIDE in theme.mjs; the owner's decision, 2026-12-27): the same rule as
    // test-support/touch-measure.js. Plan usage and Links of the header are icon buttons in all but their class.
    const icon = node => Boolean(node) && node.matches('.MuiIconButton-root, #h5-usage, #h5-header-links');
    const touches = step => {
      let node = control[step];
      while (node && !node.getBoundingClientRect().width) node = node[step];
      const other = icon(node) && node.getBoundingClientRect();
      return Boolean(other) && Math.min(Math.abs(other.left - box.right), Math.abs(box.left - other.right)) < 0.5;
    };
    if (w >= 32 && h >= min && icon(control) && (touches('previousElementSibling') || touches('nextElementSibling'))) continue;
    if (allow.some(entry => entry.test(control))) continue;
    const name = control.getAttribute('aria-label') || control.getAttribute('title') || control.textContent.trim().replace(/\s+/g, ' ').slice(0, 40) || control.id || control.className.toString().split(' ')[0];
    out.push(`"${name}"${control.id ? ` #${control.id}` : ''} ${w}x${h}`);
  }
  return { count: seen.size, small: out };
}

const tap = async (page, selector) => { await page.locator(selector).first().tap(); };
async function closeTasks(page) {
  await page.locator('#h5-tasks').waitFor({ state: 'visible' });
  await page.evaluate(() => window.H5UI.actions.closeTasks());
  await page.waitForFunction(() => !document.body.classList.contains('h5-tasks-open'));
  await settled(page);
}
async function openTerminal(page, title = 'Terminal 1') {
  await page.locator('#h5-tasks').waitFor({ state: 'visible' });
  const row = page.locator('#h5-tasks .h5-terminal-main', { hasText: title });
  if (!(await row.first().isVisible())) await page.locator('.h5-task-item', { hasText: 'Fix login' }).first().tap();
  await row.first().tap();
  await page.waitForFunction(() => !document.body.classList.contains('h5-tasks-open'));
  await settled(page);
}
async function toSettings(page) { await closeTasks(page); await phoneGo(page, 'settings'); await page.locator('#h5-settings').waitFor(); await settled(page); }
async function toAttention(page) { await closeTasks(page); await openAttention(page, 'tap'); await page.locator('#h5-attention-sheet .h5-attention-row').first().waitFor(); await settled(page); }
// The bar shows the first pin only ("Built in step 6" in docs/design/apps-built-steps-6-11.md): a screen pins the app it taps.
const pinApp = (page, id) => page.evaluate(app => window.H5UI.set({ appPins: [app] }), id);
async function toLearn(page) { await closeTasks(page); await pinApp(page, 'learn'); await phoneGo(page, 'learn'); await page.locator('#h5-learn-due').waitFor(); await settled(page); }

// Each screen starts on a fresh page and brings it to the state to measure.
const SCREENS = [
  ['task list', async page => { await page.locator('#h5-tasks').waitFor({ state: 'visible' }); await tap(page, '.h5-task-item'); }],
  ['task menu', async page => { await page.locator('#h5-tasks').waitFor({ state: 'visible' }); await tap(page, '#h5-tasks .h5-task-more'); await page.locator('#h5-session-menu-actions').waitFor(); }],
  ['New session', async page => { await page.locator('#h5-tasks').waitFor({ state: 'visible' }); await tap(page, '#h5-tasks .h5-task-more'); await page.locator('#h5-session-menu-actions [role="menuitem"]', { hasText: 'New session' }).tap(); await page.locator('#h5-new-name-input').waitFor(); }],
  ['New task', async page => { await page.locator('#h5-tasks').waitFor({ state: 'visible' }); await tap(page, '#h5-add-task'); await page.locator('#h5-new-task-title').waitFor(); }],
  ['terminal', async page => openTerminal(page)],
  ['terminal keyboard', async page => { await openTerminal(page); await tap(page, '[data-action="keyboard"]'); await page.locator('#h5-osk').waitFor(); }],
  ['header More', async page => { await openTerminal(page); await tap(page, '#h5-header-more'); await page.locator('#h5-header-more-menu [role="menuitem"]').first().waitFor(); }],
  ['saved commands', async page => { await openTerminal(page); await tap(page, '#h5-commands'); await page.locator('.h5-add-menu').waitFor(); }],
  ['Recent sessions', async page => { await openTerminal(page, 'Claude: login fix'); await page.evaluate(() => window.H5UI.actions.openTasks()); await openTerminal(page); await page.evaluate(() => window.H5UI.actions.openSwitcher()); await page.locator('.h5-switcher-sheet').waitFor(); }],
  ['design document', async page => { await openTerminal(page); await tap(page, '#h5-design'); await page.locator('#h5-design-body .md-code-toolbar button').waitFor(); }],
  ['file tree', async page => { await openTerminal(page); await tap(page, '#h5-design'); await tap(page, '#h5-design-files'); await page.locator('#h5-files-tree [data-path="README.md"]').waitFor(); }],
  ['a file', async page => { await openTerminal(page); await tap(page, '#h5-design'); await tap(page, '#h5-design-files'); await tap(page, '#h5-files-tree [data-path="package.json"]'); await page.locator('#h5-file-modes').waitFor(); }],
  ['image viewer', async page => { await openTerminal(page); await tap(page, '#h5-design'); await tap(page, '#h5-design-files'); await tap(page, '#h5-files-tree [data-path="photo.png"]'); await tap(page, '#h5-file-image-open'); await page.locator('#h5-viewer-content').waitFor(); }],
  ['Update dialog', async page => { await openTerminal(page); await tap(page, '#h5-header-more'); await tap(page, '#h5-header-update'); await page.locator('#h5-update-notes').waitFor(); }],
  ['T-Attention list', async page => toAttention(page)],
  ['a T-Attention task', async page => { await toAttention(page); await tap(page, '#h5-attention-body .h5-attention-row[data-key="local:8"] .h5-attention-open'); await page.locator('#h5-attention-edit-close').waitFor(); }],
  ['runs of a task', async page => { await toAttention(page); await tap(page, '#h5-attention-body .h5-attention-row[data-key="local:11"] .h5-attention-open'); await page.locator('#h5-attention-runs-failed').scrollIntoViewIfNeeded(); }],
  ['calendar', async page => { await toAttention(page); await tap(page, '#h5-attention-view [data-value="calendar"]'); await page.locator('#h5-attention-calendar').waitFor(); }],
  ['New event', async page => { await toAttention(page); await tap(page, '#h5-attention-view [data-value="calendar"]'); await page.locator('#h5-attention-calendar').waitFor(); await tap(page, '[aria-label="New event"]'); await page.locator('#h5-cal-new-close').waitFor(); }],
  ['mind map list', async page => { await closeTasks(page); await pinApp(page, 'maps'); await phoneGo(page, 'maps'); await page.locator('#mm-new').waitFor(); }],
  ['a mind map', async page => { await closeTasks(page); await pinApp(page, 'maps'); await phoneGo(page, 'maps'); await page.locator('#mm-new').waitFor(); await page.getByText('Release plan').first().tap(); await page.locator('.mm-canvas .me-tpc').first().waitFor(); }],
  ['Settings', async page => toSettings(page)],
  ...['info', 'connection', 'translation', 'sound-vibration', 'alibaba-cloud', 'plugins', 'usage-data'].map(group => [`Settings ${group}`, async page => { await toSettings(page); await openGroup(page, group); }]),
  ['All apps', async page => { await closeTasks(page); await page.evaluate(() => window.H5UI.actions.openAllApps()); await page.locator('#h5-all-apps-grid .h5-all-apps-tile').first().waitFor(); await settled(page); }],
  ['Apps and plugins', async page => { await closeTasks(page); await page.evaluate(() => window.H5UI.actions.openAllApps()); await tap(page, '#h5-all-apps-add'); await page.locator('#h5-market-list, #h5-catalog-empty').first().waitFor(); await settled(page); }],
  ['Usage time', async page => { await closeTasks(page); await page.evaluate(() => window.H5UI.actions.openUsageTime()); await page.locator('#h5-usage-time-page #h5-usage-tiles').waitFor(); await settled(page); }],
  ['Memories', async page => { await closeTasks(page); await page.evaluate(() => window.H5UI.actions.openMemories()); await page.locator('#h5-memories-page #h5-memories-search').waitFor(); await settled(page); }],
  ['search and command bar', async page => { await closeTasks(page); await tap(page, '#h5-search'); await page.locator('#h5-command-list .h5-command-tile').first().waitFor(); await settled(page); }],
  ['Learn', async page => toLearn(page)],
  ['an English chat', async page => { await toLearn(page); await tap(page, '#h5-learn-mode-chat'); await tap(page, '#h5-learn-chat-history'); await page.getByText('Plural verbs').first().tap(); await page.getByText('Because').first().waitFor(); }],
  ['Listen', async page => { await toLearn(page); await tap(page, '#h5-learn-mode-listen'); await tap(page, '#h5-learn-listen-make'); await page.locator('#h5-learn-listen-tracks .h5-learn-listen-track').first().waitFor(); }],
  ['a review', async page => { await toLearn(page); await tap(page, '#h5-learn-start'); await page.locator('#h5-learn-back').waitFor(); }],
  ['a banner', async page => { await openTerminal(page); await page.evaluate(() => window.H5UI.notifyEvent({ title: 'Claude: login fix', message: 'Claude needs your permission', kind: 'attention', open: () => {} })); await page.locator('.h5-notice').first().waitFor(); }],
  ['a capsule', async page => { await openTerminal(page); await page.evaluate(() => window.H5UI.notify('Session closed', 'info', { action: { label: 'Undo', run: () => {} } })); await page.locator('.h5-notice').first().waitFor(); }],
  ['sign-in', async page => { await page.locator('#auth-content input').first().waitFor(); }, '/login'],
];

(async () => {
  const browser = await chromium.launch({ headless: true });
  const failures = [];
  try {
    for (const [name, go, url] of SCREENS) {
      if (ONLY && !ONLY.test(name)) continue;
      const { context, page } = await openPage(browser, url);
      try {
        await go(page);
        await settled(page);
        const result = await page.evaluate(measure, { min: MIN, allowed: ALLOWED.map(entry => ({ why: entry.why, test: entry.test.toString() })) });
        assert.ok(result.count > 0, `${name}: some controls were measured`);
        for (const line of result.small) failures.push(`${name}: ${line}`);
      } catch (error) {
        failures.push(`${name}: could not be reached: ${String(error.message).split('\n')[0]}`);
      }
      await context.close();
    }
  } finally {
    await browser.close();
  }
  assert.deepEqual(failures, [], `phone targets under ${MIN}px (390x844, touch):\n${failures.join('\n')}`);
  assert.deepEqual(pageErrors, [], 'no page errors');
  console.log(`h5 phone targets: ok (${SCREENS.length} screens at 390x844, every target at least ${MIN}px)`);
})().catch(error => { console.error(error); process.exit(1); });

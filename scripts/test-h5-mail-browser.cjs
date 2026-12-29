// The Mail inbox page (scripts/h5-shell/Mail.jsx) and the Mail plugin page (MailSettings.jsx) in real Chromium, against a mocked /api/mail (nothing reaches a
// mail server; "Tests" in docs/design/mail.md):
// - phone 390x844 (touch): the inbox lists the messages of two accounts merged (account chips, unread in bold, snippets, a clip for attachments); a message opens in
//   a second full-screen dialog; its HTML is in a sandboxed iframe (`allow-popups` only, no scripts, no same origin) with a content security policy: a script
//   and an onerror handler in the message do nothing, the remote image is not requested until "Show images" (then the frame's policy allows it), links open in a
//   new tab; a message opened for a second is marked read (not when left sooner), "Mark as unread" stays; Archive with Undo, search words, All / Unread with
//   the count, Mark all as read with Undo, Load more with the cursor, date headings.
// - the link ?mail=<id> opens the inbox on that message; ?mail=1 opens the list.
// - the plugin page: the provider list with its hints (Outlook listed as not supported, with the reason), an add with a wrong code shows the server's message and
//   stores nothing, an add that passes lists the mailbox, no code is ever drawn, Edit and Remove, the switch, Open inbox.
// - computer 1440x900 (mouse): the list and the reading pane side by side, no message open by itself; rows of 48px, hover buttons to mark and archive.
// - phone in Chinese: the page's texts are translated.
// H5_SHOT_DIR=<dir> saves screenshots (phones at 3x).
const { chromium } = require('playwright');
const { openPluginPage } = require('./settings-test-helper.cjs');
const { opensFromTop, closesToTop } = require('./h5-layer-motion.cjs');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { closesWithExit } = require('./h5-exit-helper.cjs');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const SANDBOX = 'allow-popups allow-popups-to-escape-sandbox';

const QQ = { id: 'ma-aaaaaaa1', label: 'QQ', address: 'ann@qq.test', preset: 'qq', host: 'imap.qq.com', port: 993, security: 'ssl', color: '#1e88e5', password: { set: true } };
const WORK = { id: 'ma-bbbbbbb2', label: 'Work', address: 'ann@work.test', preset: 'custom', host: 'mail.work.test', port: 993, security: 'ssl', color: '#43a047', password: { set: true } };
const idOf = (account, uid) => `${account.id}.SU5CT1g.1000.${uid}`;
const person = (name, address) => ({ name, address });
const summary = (account, uid, fields) => ({ id: idOf(account, uid), account: account.id, accountLabel: account.label, accountColor: account.color, folder: 'INBOX', uid, to: [person('', account.address)], unread: true, hasAttachments: false, ...fields });
const MESSAGES = [
  summary(QQ, 4, { from: person('Dan', 'dan@x.test'), subject: 'Quarterly report', date: '2026-12-10T09:30:00.000Z', hasAttachments: true, snippet: 'The numbers for the quarter are attached. Please read them before the meeting.' }),
  summary(WORK, 2, { from: person('Carol', 'carol@work.test'), subject: 'Lunch on Friday?', date: '2026-12-09T11:00:00.000Z', snippet: 'Are you free for lunch on Friday? There is a new place near the office.' }),
  summary(QQ, 3, { from: person('Bob', 'bob@x.test'), subject: 'Hello \u4f60\u597d', date: '2026-12-08T08:00:00.000Z', unread: false, snippet: 'Plain text with an address https://example.test/a in it.' }),
  summary(WORK, 1, { from: person('', 'news@shop.test'), subject: 'Your order', date: '2025-11-01T08:00:00.000Z', snippet: 'Your order has shipped.' }),
];
const PAGE_ONE = MESSAGES.slice(0, 3);
const HTML_BODY = '<p>Hello <b>Ann</b>, see the <a href="https://example.test/page">report page</a>.</p><script>window.parent.__pwned = 1; document.title = "pwned";</script><img src="x" onerror="window.parent.__pwned = 2"><img src="https://tracker.test/p.png" width="20" height="20" alt="tracker"><form action="https://tracker.test/f"><input name="q"></form>';
const detailOf = id => {
  const base = MESSAGES.find(item => item.id === id);
  if (!base) return null;
  if (base.uid === 4 && base.account === QQ.id) {
    return { ...base, cc: [person('Eve', 'eve@x.test')], text: 'The numbers for the quarter are attached.', html: HTML_BODY, remoteImages: 1, truncated: false, attachments: [{ index: 1, filename: 'report.pdf', contentType: 'application/pdf', size: 20480, inline: false }, { index: 2, filename: 'logo.png', contentType: 'image/png', size: 900, inline: true }] };
  }
  return { ...base, cc: [], text: `${base.snippet}\n\nSee you soon.`, html: null, remoteImages: 0, truncated: false, attachments: [] };
};

async function openPage(browser, { wide = false, chinese = false, model, query = '' }) {
  const context = await browser.newContext({ reducedMotion: 'no-preference', viewport: wide ? { width: 1440, height: 900 } : { width: 390, height: 844 }, ...(wide ? {} : { isMobile: true, hasTouch: true }), ...(SHOTS && !wide ? { deviceScaleFactor: 3 } : {}) });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(language => {
    if (language) localStorage.setItem('ta-lang', language);
    window.WebSocket = class { constructor() { this.readyState = 0; } send() {} close() { this.readyState = 3; } };
    window.WebSocket.OPEN = 1;
    window.EventSource = class extends EventTarget { constructor(url) { super(); this.url = url; } close() {} };
  }, chinese ? 'zh' : null);
  // The host of a remote image: any request to it is recorded (and refused).
  await page.route('https://tracker.test/**', route => { model.remote.push(route.request().url()); return route.abort(); });
  await page.route(`${ORIGIN}/**`, async route => {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    const method = request.method();
    const body = () => { try { return JSON.parse(request.postData() || '{}'); } catch { return {}; } };
    const json = (data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
    if (pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(pathname)) return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
    if (pathname === '/api/remote-servers') return json([]);
    if (pathname === '/api/service-links') return json({ links: [], supported: true });
    if (pathname === '/api/tasks') return json([{ id: 1, title: 'Alpha', status: 'doing' }]);
    if (pathname === '/api/task-groups') return json([{ key: 'doing', name: 'Doing', sort_order: 1 }]);
    if (/^\/api\/tasks\/\d+\/terminals$/.test(pathname)) return json([]);
    if (pathname === '/auth/me') return json({ work_dir: null, effective_work_dir: '/Users/me/tasks' });
    if (pathname === '/api/attention' && method === 'GET') return json({ items: [], host: 'mac' });
    if (pathname === '/api/attention/plugins') return json({ listeners: [], notifiers: [] });
    if (pathname === '/api/attention/market') return json({ plugins: [] });
    if (pathname === '/api/learn/enabled') return json({ enabled: true });
    if (pathname.startsWith('/api/mail')) {
      model.calls.push(`${method} ${pathname}${searchParams.toString() ? `?${searchParams}` : ''}${method === 'POST' || method === 'PUT' || method === 'PATCH' ? ` ${request.postData() || ''}` : ''}`);
      if (pathname === '/api/mail/presets') return json(model.presets);
      if (pathname === '/api/mail/status') return json({ enabled: model.enabled, accounts: model.accounts, where: { mode: 'through', main: { name: 'T01', self: false, online: true }, local: false } });
      if (pathname === '/api/mail/enabled' && method === 'PUT') { model.enabled = body().enabled; return json({ enabled: model.enabled }); }
      if (pathname === '/api/mail/accounts' && method === 'POST') {
        const input = body();
        if (input.password === 'wrong-code') return json({ error: 'MAIL_AUTH_FAILED', message: 'The mailbox refused the login. On mail.qq.com open Settings, then Account, turn on IMAP/SMTP and generate an authorization code.' }, 424);
        model.accounts.push({ id: 'ma-ccccccc3', label: input.label || input.address, address: input.address, preset: input.preset, host: input.host || 'imap.qq.com', port: 993, security: 'ssl', color: '#e53935', password: { set: true } });
        return json({ account: model.accounts[model.accounts.length - 1], test: { folders: 3, messages: 9 } }, 201);
      }
      const edit = /^\/api\/mail\/accounts\/([^/]+)$/.exec(pathname);
      if (edit && method === 'PATCH') { const found = model.accounts.find(item => item.id === edit[1]); if (body().label) found.label = body().label; return json({ account: found, test: null }); }
      if (edit && method === 'DELETE') { model.accounts = model.accounts.filter(item => item.id !== edit[1]); return route.fulfill({ status: 204 }); }
      if (pathname === '/api/mail/folders') return json({ account: searchParams.get('account'), folders: [{ path: 'INBOX', name: 'INBOX', kind: 'inbox' }, { path: 'Archive', name: 'Archive', kind: 'archive' }] });
      if (pathname === '/api/mail/messages' && method === 'GET') {
        if (model.listError) return json({ error: 'MAIL_UNREACHABLE', message: 'The mail server did not answer in time' }, 504);
        let list = model.messages.filter(item => !searchParams.get('account') || item.account === searchParams.get('account'));
        if (searchParams.get('unread')) list = list.filter(item => item.unread);
        if (searchParams.get('from')) list = list.filter(item => `${item.from.name} ${item.from.address}`.toLowerCase().includes(searchParams.get('from').toLowerCase()));
        if (searchParams.get('q')) list = list.filter(item => `${item.subject} ${item.snippet}`.toLowerCase().includes(searchParams.get('q').toLowerCase()));
        const cursor = searchParams.get('cursor');
        const limit = Number(searchParams.get('limit')) || 30;
        const start = cursor ? Number(cursor) : 0;
        const page = list.slice(start, start + Math.min(limit, model.pageSize || 30));
        const unread = model.messages.filter(item => (!searchParams.get('account') || item.account === searchParams.get('account')) && item.unread).length;
        return json({ messages: page, nextCursor: start + page.length < list.length ? String(start + page.length) : null, errors: model.accountErrors || [], ...(cursor ? {} : { unread }) });
      }
      if (pathname === '/api/mail/messages/mark-all') {
        const changed = model.messages.filter(item => item.unread && (!body().account || item.account === body().account));
        for (const item of changed) item.unread = false;
        return json({ ids: changed.map(item => item.id), limit: 500, capped: false, errors: [] });
      }
      if (pathname === '/api/mail/messages/mark-many') {
        const input = body();
        for (const item of model.messages) if (input.ids.includes(item.id)) item.unread = !input.read;
        return json({ ids: input.ids, errors: [] });
      }
      const one = /^\/api\/mail\/messages\/([^/]+)(?:\/(mark|archive|unarchive))?$/.exec(pathname);
      if (one) {
        const id = decodeURIComponent(one[1]);
        if (!one[2] && method === 'GET') { const found = detailOf(id); return found ? json({ ...found, unread: model.messages.find(item => item.id === id).unread }) : json({ error: 'MAIL_NOT_FOUND', message: 'The message was not found: it may have been moved or deleted' }, 404); }
        if (one[2] === 'mark') { const found = model.messages.find(item => item.id === id); found.unread = !body().read; return json({ id, unread: found.unread }); }
        if (one[2] === 'archive') { const found = model.messages.find(item => item.id === id); model.messages = model.messages.filter(item => item !== found); model.archived = found; return json({ id: `${found.account}.QXJjaGl2ZQ.1000.77`, folder: 'Archive', from: 'INBOX', archived: true }); }
        if (one[2] === 'unarchive') { model.messages.unshift(model.archived); return json({ id: model.archived.id, folder: 'INBOX', from: 'Archive', archived: false }); }
      }
    }
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5${query}`);
  await page.waitForFunction(() => window.H5UI && window.H5UI.get().sources.length > 0);
  const press = locator => (wide ? locator.click() : locator.tap());
  const settled = () => page.waitForFunction(() => !document.getAnimations().some(animation => animation.playState === 'running' && animation.effect.getComputedTiming().iterations !== Infinity));
  const shot = async name => { if (SHOTS) { await settled(); await page.screenshot({ path: path.join(SHOTS, `mail-${name}.png`) }); } };
  return { context, page, errors, press, settled, shot };
}

const freshModel = () => ({
  calls: [], remote: [], enabled: true, accounts: [{ ...QQ }, { ...WORK }], messages: MESSAGES.map(item => ({ ...item })), archived: null,
  presets: {
    presets: [
      { id: 'qq', label: 'QQ Mail', host: 'imap.qq.com', port: 993, security: 'ssl', hint: 'On mail.qq.com open Settings, then Account, turn on IMAP/SMTP and generate an authorization code. Enter that code, not your QQ password.', custom: false },
      { id: 'gmail', label: 'Gmail', host: 'imap.gmail.com', port: 993, security: 'ssl', hint: 'Turn on 2-Step Verification for the Google account, then create an app password at https://myaccount.google.com/apppasswords and enter it here. Your Google password does not work.', custom: false },
      { id: 'custom', label: 'Other', host: '', port: 993, security: 'ssl', hint: 'Enter the IMAP server, port and encryption from your provider\'s help page.', custom: true },
    ],
    unsupported: [{ id: 'outlook', label: 'Outlook.com and Hotmail', reason: 'Microsoft no longer allows a password over IMAP for Outlook.com and Hotmail: it needs a sign-in with OAuth, which is not supported yet.' }],
  },
});

const frameOf = page => page.frames().find(frame => frame.parentFrame() && frame.url() === 'about:srcdoc');
async function assertFits(page, label, scope = '.h5-mail-page, .h5-mail-reader') {
  const result = await page.evaluate(selector => {
    const inner = document.documentElement.clientWidth;
    const nodes = [...document.querySelectorAll(selector)].flatMap(node => [node, ...node.querySelectorAll('*')]);
    const outside = nodes.filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && el.tagName !== 'IFRAME' && !/Ripple/.test(String(el.className)) && (r.right > inner + 0.5 || r.left < -0.5); }).map(el => el.id || String(el.className).slice(0, 50) || el.tagName);
    return { outside, scroll: document.documentElement.scrollWidth - innerWidth };
  }, scope);
  assert.deepEqual(result.outside, [], `${label}: nothing is wider than the screen`);
  assert.ok(result.scroll <= 0, `${label}: no horizontal page scroll`);
}
const calls = (model, prefix) => model.calls.filter(call => call.startsWith(prefix));

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    // ── Phone: the inbox, a message, the sandbox, images, mark, archive and undo, search, paging ──
    {
      const model = freshModel();
      model.pageSize = 3;
      const { page, errors, press, shot, settled } = await openPage(browser, { model });
      assert.equal(calls(model, 'GET /api/mail').length, 0, 'nothing is read until the inbox opens');
      await opensFromTop(page, '#h5-mail-page .h5-layer', () => page.evaluate(() => window.H5UI.actions.openMail()), 'the inbox');
      await page.locator('.h5-mail-row').first().waitFor();
      await settled();
      const layer = await page.locator('#h5-mail-page .h5-layer').boundingBox();
      assert.ok(layer.y === 0 && layer.width === 390 && Math.abs(layer.height - 844 * 0.88) <= 2, `the inbox is a layer of 88dvh (${JSON.stringify(layer)})`);
      assert.equal(await page.locator('#h5-mail-page .h5-design-handle').isVisible(), true, 'the grip');
      assert.equal(await page.locator('#h5-mail-menu').isVisible(), true, 'the menu button');
      assert.equal(await page.locator('.h5-mail-row').count(), 3, 'a page of three messages');
      const first = page.locator('.h5-mail-row').first();
      assert.equal(await first.getAttribute('data-unread'), 'true');
      assert.equal(await first.locator('.h5-mail-sender').textContent(), 'Dan');
      assert.equal(await first.locator('.h5-mail-subject').textContent(), 'Quarterly report');
      assert.match(await first.locator('.h5-mail-snippet').textContent(), /numbers for the quarter/);
      assert.equal(await first.locator('.h5-mail-clip').count(), 1, 'a clip for a message with an attachment');
      assert.equal(await first.locator('.h5-mail-chip').getAttribute('data-color'), QQ.color, 'the colour of its account');
      assert.equal(await page.locator('.h5-mail-row').nth(1).locator('.h5-mail-chip').getAttribute('data-color'), WORK.color);
      assert.equal(await first.locator('.h5-mail-dot').count(), 1, 'a dot for an unread message');
      assert.equal(await page.locator('.h5-mail-row').nth(2).locator('.h5-mail-dot').count(), 0);
      assert.equal(await page.locator('.h5-mail-group').count() >= 1, true, 'date headings');
      assert.equal(await page.locator('#h5-mail-unread-only').textContent(), 'Unread (3)');
      assert.equal(await first.evaluate(row => row.getBoundingClientRect().height), 60, 'a row under a finger');
      assert.equal(await page.locator('.h5-mail-acts').first().isVisible(), false, 'no hover buttons on a phone');
      assert.equal(await page.locator('.h5-mail-row').nth(2).getAttribute('data-unread'), 'false');
      const weights = await page.evaluate(() => [...document.querySelectorAll('.h5-mail-row')].map(row => Number(getComputedStyle(row.querySelector('.h5-mail-subject')).fontWeight)));
      assert.ok(weights[0] >= 700 && weights[2] <= 400, `unread is bold, read is not: ${weights}`);
      assert.equal(await page.locator('#h5-mail-account option').count(), 3, 'all mailboxes + two accounts');
      await assertFits(page, 'inbox');
      await shot('inbox-390');

      // Load more: the cursor of the server.
      await page.locator('#h5-mail-more').scrollIntoViewIfNeeded();
      await press(page.locator('#h5-mail-more'));
      await page.waitForFunction(() => document.querySelectorAll('.h5-mail-row').length === 4);
      assert.ok(calls(model, 'GET /api/mail/messages?').some(call => /cursor=3/.test(call)), 'the next page asks with the cursor');
      assert.equal(await page.locator('#h5-mail-more').count(), 0);

      // Search words and the unread filter.
      await page.locator('#h5-mail-search').fill('from:carol');
      await page.locator('#h5-mail-search').press('Enter');
      await page.waitForFunction(() => document.querySelectorAll('.h5-mail-row').length === 1);
      assert.ok(calls(model, 'GET /api/mail/messages?').some(call => /from=carol/.test(call)));
      await press(page.locator('.h5-mail-search-clear'));
      await page.waitForFunction(() => document.querySelectorAll('.h5-mail-row').length === 3);
      await press(page.locator('#h5-mail-unread-only'));
      await page.waitForFunction(() => [...document.querySelectorAll('.h5-mail-row')].length === 3 && [...document.querySelectorAll('.h5-mail-row')].every(row => row.dataset.unread === 'true'));
      assert.ok(calls(model, 'GET /api/mail/messages?').some(call => /unread=1/.test(call)));
      await press(page.locator('#h5-mail-all'));
      await page.waitForFunction(() => [...document.querySelectorAll('.h5-mail-row')].some(row => row.dataset.unread === 'false'));
      await page.locator('#h5-mail-account').selectOption(QQ.id);
      await page.waitForFunction(() => document.querySelectorAll('.h5-mail-row').length === 2);
      await page.locator('#h5-mail-folder').waitFor();
      await page.locator('#h5-mail-account').selectOption('');
      await page.waitForFunction(() => document.querySelectorAll('.h5-mail-row').length === 3);

      // A message: a sub-page inside the layer, the headers, the attachment.
      await press(page.locator('.h5-mail-row').first());
      await page.locator('.h5-mail-reader .h5-mail-title').waitFor();
      await page.waitForFunction(() => document.querySelector('.h5-mail-frame'));
      assert.equal(await page.locator('.h5-mail-title').textContent(), 'Quarterly report');
      assert.match(await page.locator('.h5-mail-to').textContent(), /ann@qq\.test/);
      assert.match(await page.locator('.h5-mail-cc').textContent(), /eve@x\.test/);
      assert.equal(await page.locator('.h5-mail-attachment').count(), 1, 'the inline logo is not listed');
      assert.match(await page.locator('.h5-mail-attachment').textContent(), /report\.pdf \(20 KB\)/);
      assert.equal(await page.locator('.h5-mail-attachment').getAttribute('href'), `/api/mail/messages/${encodeURIComponent(idOf(QQ, 4))}/attachments/1`);
      assert.equal(calls(model, 'POST /api/mail/messages').length, 0, 'not marked at once');
      await page.waitForFunction(() => /unread/i.test(document.querySelector('.h5-mail-toggle-read').textContent));
      assert.equal(model.messages[0].unread, false, 'read after about a second');
      assert.ok(calls(model, 'POST /api/mail/messages').some(call => /\/mark \{"read":true\}$/.test(call)));

      // The sandbox: the attributes, the policy, nothing from the message runs, the remote image is not asked for.
      const attributes = await page.locator('.h5-mail-frame').evaluate(frame => ({ sandbox: frame.getAttribute('sandbox'), referrer: frame.getAttribute('referrerpolicy'), srcdoc: frame.getAttribute('srcdoc'), images: frame.dataset.images }));
      assert.equal(attributes.sandbox, SANDBOX);
      assert.equal(attributes.referrer, 'no-referrer');
      assert.equal(attributes.images, 'blocked');
      assert.match(attributes.srcdoc, /Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:; media-src 'none'; script-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'; img-src data:"/);
      assert.match(attributes.srcdoc, /<base target="_blank">/);
      await page.waitForTimeout(400);
      assert.equal(await page.evaluate(() => window.__pwned), undefined, 'the script of the message did not run');
      assert.equal(await page.title().then(title => title === 'pwned'), false);
      assert.deepEqual(model.remote, [], 'the remote image is not requested before "Show images"');
      const frame = frameOf(page);
      assert.ok(frame, 'the message is in a frame');
      assert.match(await frame.locator('body').innerText(), /Hello Ann/);
      assert.equal(await frame.evaluate(() => document.querySelector('base').target), '_blank');
      assert.match(await page.locator('.h5-mail-images-note').textContent(), /Remote images are not loaded\./);
      await assertFits(page, 'message');
      await shot('message-390');
      await press(page.locator('.h5-mail-images'));
      await page.waitForFunction(() => document.querySelector('.h5-mail-frame').dataset.images === 'allowed');
      assert.match(await page.locator('.h5-mail-frame').getAttribute('srcdoc'), /img-src data: https: http:/);
      await page.waitForFunction(() => true);
      await page.waitForTimeout(500);
      assert.ok(model.remote.length >= 1, `after "Show images" the image is asked for: ${model.remote.length}`);
      assert.equal(await page.locator('.h5-mail-images').count(), 0, 'the button is gone');

      // Mark as unread takes it back and stays.
      await press(page.locator('.h5-mail-toggle-read'));
      await page.waitForFunction(() => /as read/i.test(document.querySelector('.h5-mail-toggle-read').textContent));
      assert.ok(calls(model, 'POST /api/mail/messages').some(call => /\/mark \{"read":false\}$/.test(call)));
      await page.waitForTimeout(1300);
      assert.equal(model.messages[0].unread, true, 'not marked again by itself');

      // Archive with Undo.
      await press(page.locator('.h5-mail-archive'));
      await page.waitForFunction(() => !document.querySelector('.h5-mail-reader .h5-mail-title'));
      await page.waitForFunction(() => document.querySelectorAll('.h5-mail-row').length === 2);
      assert.ok(calls(model, 'POST /api/mail/messages').some(call => /\/archive \{\}$/.test(call)));
      await page.locator('.h5-notice-action-button[data-action="Undo"]').waitFor();
      await shot('archived-390');
      await press(page.locator('.h5-notice-action-button[data-action="Undo"]'));
      await page.waitForFunction(() => document.querySelectorAll('.h5-mail-row').length === 3);
      assert.ok(calls(model, 'POST /api/mail/messages').some(call => /\/unarchive \{"folder":"INBOX"\}$/.test(call)));

      // Left before the second is over: nothing is marked.
      const marks = () => calls(model, 'POST /api/mail/messages').filter(call => /\/mark /.test(call)).length;
      const marked = marks();
      await press(page.locator('.h5-mail-row').nth(1));
      await page.locator('.h5-mail-reader .h5-mail-title').waitFor();
      await press(page.locator('.h5-mail-reader-back'));
      await page.waitForTimeout(1300);
      assert.equal(marks(), marked, 'closed sooner: not marked');
      // A row read while Unread is on stays until the filter is chosen again.
      await press(page.locator('#h5-mail-unread-only'));
      await page.waitForFunction(() => [...document.querySelectorAll('.h5-mail-row')].every(row => row.dataset.unread === 'true'));
      const unreadRows = await page.locator('.h5-mail-row').count();
      await press(page.locator('.h5-mail-row').first());
      await page.waitForFunction(() => /unread/i.test((document.querySelector('.h5-mail-toggle-read') || {}).textContent || ''));
      await press(page.locator('.h5-mail-reader-back'));
      assert.equal(await page.locator('.h5-mail-row').count(), unreadRows, 'the read row stays');
      assert.equal(await page.locator('.h5-mail-row').first().getAttribute('data-unread'), 'false');
      await press(page.locator('#h5-mail-unread-only'));
      await page.waitForFunction(count => document.querySelectorAll('.h5-mail-row').length === count - 1, unreadRows);
      await press(page.locator('#h5-mail-all'));
      await page.waitForFunction(() => document.querySelectorAll('.h5-mail-row').length === 3);
      // Mark all as read, with Undo of exactly those.
      const unreadNow = model.messages.filter(item => item.unread).length;
      await press(page.locator('#h5-mail-mark-all'));
      await page.waitForFunction(() => document.querySelector('#h5-mail-unread-only').textContent === 'Unread (0)');
      assert.equal(await page.locator('.h5-mail-dot').count(), 0);
      assert.equal(await page.locator('#h5-mail-mark-all').isDisabled(), true);
      await shot('marked-390');
      await press(page.locator('.h5-notice-action-button[data-action="Undo"]').last());
      await page.waitForFunction(count => document.querySelector('#h5-mail-unread-only').textContent === `Unread (${count})`, unreadNow);
      assert.ok(calls(model, 'POST /api/mail/messages/mark-many').length === 1);
      // Refresh reads again; a failing server is said, with Try again.
      const before = calls(model, 'GET /api/mail/messages?').length;
      await press(page.locator('#h5-mail-refresh'));
      await page.waitForFunction(count => document.querySelectorAll('.h5-mail-row').length > 0 && count > 0, before);
      assert.ok(calls(model, 'GET /api/mail/messages?').length > before);
      model.listError = true;
      await press(page.locator('#h5-mail-refresh'));
      await page.locator('.h5-mail-error').waitFor();
      assert.match(await page.locator('.h5-mail-error').textContent(), /did not answer in time/);
      model.listError = false;
      await press(page.locator('.h5-mail-error button'));
      await page.waitForFunction(() => document.querySelectorAll('.h5-mail-row').length === 3);
      // The reader is a sub-page of the layer: Escape and Back go from the message to the inbox, then close the layer, which goes back up.
      const reader = page.locator('#h5-mail-reader .h5-mail-title');
      for (const step of [() => page.keyboard.press('Escape'), () => page.evaluate(() => history.back())]) {
        await press(page.locator('.h5-mail-row').first());
        await reader.waitFor();
        await settled();
        const sub = await page.locator('#h5-mail-reader').boundingBox();
        const paper = await page.locator('#h5-mail-page .h5-layer').boundingBox();
        assert.ok(sub.y >= paper.y && sub.y + sub.height <= paper.y + paper.height + 1 && sub.width === paper.width, `the reader lies inside the layer (${JSON.stringify(sub)})`);
        await step();
        await page.waitForFunction(() => !document.getElementById('h5-mail-reader'));
        assert.equal(await page.locator('#h5-mail-page .h5-mail-row').count(), 3, 'one step: the inbox is still open');
      }
      await closesToTop(page, '#h5-mail-page .h5-layer', () => page.evaluate(() => history.back()), 'the inbox');
      await page.waitForFunction(() => !document.getElementById('h5-mail-page'));
      assert.deepEqual(errors, [], 'no script error');
      await page.context().close();
    }

    // ── A link to a message, and to the list ──
    {
      const model = freshModel();
      const target = idOf(WORK, 2);
      const { page, errors, settled } = await openPage(browser, { model, query: `?mail=${encodeURIComponent(target)}` });
      await page.locator('.h5-mail-reader .h5-mail-title').waitFor();
      assert.equal(await page.locator('.h5-mail-title').textContent(), 'Lunch on Friday?');
      assert.equal(await page.evaluate(() => location.search), '', 'the link is taken out of the address');
      await settled();
      assert.ok(calls(model, 'GET /api/mail/messages/').some(call => call.includes(encodeURIComponent(target))));
      assert.deepEqual(errors, []);
      await page.context().close();
      const other = await openPage(browser, { model: freshModel(), query: '?mail=1' });
      await other.page.locator('.h5-mail-row').first().waitFor();
      assert.equal(await other.page.locator('.h5-mail-reader .h5-mail-title').count(), 0, '?mail=1 opens the list');
      await other.page.context().close();
    }

    // ── No mailbox, and Mail turned off ──
    {
      const model = freshModel();
      model.accounts = [];
      const { page, press } = await openPage(browser, { model });
      await page.evaluate(() => window.H5UI.actions.openMail());
      await page.locator('#h5-mail-add').waitFor();
      assert.match(await page.locator('.h5-mail-empty').first().textContent(), /No mailbox is added yet/);
      await press(page.locator('#h5-mail-add'));
      await page.locator('#h5-settings').waitFor({ state: 'visible' });
      assert.equal(await page.locator('.h5-mail-page').count(), 0, 'the inbox closed');
      await page.context().close();
      const off = freshModel();
      off.enabled = false;
      const second = await openPage(browser, { model: off });
      await second.page.evaluate(() => window.H5UI.actions.openMail());
      await second.page.locator('.h5-mail-empty').first().waitFor();
      assert.match(await second.page.locator('.h5-mail-empty').first().textContent(), /Mail is turned off/);
      assert.equal(calls(off, 'GET /api/mail/messages').length, 0, 'a list is not asked for while Mail is off');
      await second.page.context().close();
    }

    // ── The plugin page: providers, a refused code, an added mailbox, edit, remove, the switch ──
    {
      const model = freshModel();
      model.accounts = [{ ...QQ }];
      const { page, errors, press, settled, shot } = await openPage(browser, { model });
      await page.evaluate(() => window.H5UI.set({ settingsOpen: true }));
      await page.locator('#h5-settings').waitFor({ state: 'visible' });
      await settled();
      await openPluginPage(page, 'feature:mail');
      await page.locator('#h5-mail-accounts .h5-mail-account').waitFor();
      assert.equal(await page.locator('.h5-mail-account').count(), 1);
      assert.match(await page.locator('.h5-mail-account').textContent(), /ann@qq\.test/);
      assert.match(await page.locator('#h5-mail-where').textContent(), /Mailboxes are kept on T01, the main engine/);
      assert.equal(await page.locator('#h5-mail-enabled').isChecked(), true);
      assert.equal(await page.locator('#h5-mail-preset option').count(), 4, 'three providers and Outlook');
      assert.equal(await page.locator('#h5-mail-preset option[value="outlook"]').isDisabled(), true, 'Outlook is listed and cannot be chosen');
      assert.match(await page.locator('#h5-mail-preset option[value="outlook"]').textContent(), /not supported yet/);
      assert.match(await page.locator('#h5-mail-unsupported-outlook').textContent(), /needs a sign-in with OAuth/);
      assert.match(await page.locator('#h5-mail-hint').textContent(), /generate an authorization code/);
      await page.locator('#h5-mail-preset').selectOption('gmail');
      assert.match(await page.locator('#h5-mail-hint').textContent(), /app password/);
      await page.locator('#h5-mail-preset').selectOption('custom');
      await page.locator('#h5-mail-host').waitFor();
      await page.locator('#h5-mail-preset').selectOption('qq');
      assert.equal(await page.locator('#h5-mail-host').count(), 0, 'the server fields are for "Other" only');
      assert.equal(await page.locator('#h5-mail-add-save').isDisabled(), true, 'no address and code yet');
      await page.locator('#h5-mail-address').scrollIntoViewIfNeeded();
      await shot('settings-390');

      await page.locator('#h5-mail-address').fill('new@qq.test');
      await page.locator('#h5-mail-code').fill('wrong-code');
      assert.equal(await page.locator('#h5-mail-code').getAttribute('type'), 'password');
      await press(page.locator('#h5-mail-add-save'));
      await page.waitForFunction(() => /refused the login/.test(document.getElementById('h5-mail-add-feedback').textContent));
      assert.equal(await page.locator('.h5-mail-account').count(), 1, 'a refused login adds nothing');
      await page.locator('#h5-mail-code').fill('good-code');
      await press(page.locator('#h5-mail-add-save'));
      await page.waitForFunction(() => document.querySelectorAll('.h5-mail-account').length === 2);
      assert.equal(await page.locator('#h5-mail-code').inputValue(), '', 'the form is cleared');
      assert.match(await page.locator('#h5-mail-feedback').textContent(), /The mailbox was added/);
      const body = await page.evaluate(() => document.body.innerHTML);
      assert.equal(body.includes('good-code') || body.includes('wrong-code'), false, 'no code is drawn in the page');
      const added = calls(model, 'POST /api/mail/accounts')[1];
      assert.match(added, /"preset":"qq","address":"new@qq.test","password":"good-code"/);

      await press(page.locator('.h5-mail-account').nth(1).locator('.h5-mail-account-edit'));
      await page.locator('#h5-mail-edit-label').fill('Spare');
      await press(page.locator('#h5-mail-edit-save'));
      await page.waitForFunction(() => document.querySelectorAll('.h5-mail-account')[1].textContent.includes('Spare'));
      assert.match(calls(model, 'PATCH /api/mail/accounts/')[0], /\{"label":"Spare"\}$/, 'an empty code is not sent');
      await page.locator('#h5-mail-edit').waitFor({ state: 'detached' });
      await press(page.locator('.h5-mail-account').nth(1).locator('.h5-mail-account-edit'));
      await page.locator('#h5-mail-edit-label').waitFor();
      await closesWithExit(page, '#h5-mail-edit .MuiDialogActions-root button:first-child', '#h5-mail-edit');

      await press(page.locator('.h5-mail-account').nth(1).locator('.h5-mail-account-remove'));
      await page.locator('.MuiDialog-paper:has-text("Remove this mailbox?")').waitFor();
      await press(page.locator('.MuiDialog-paper:has-text("Remove this mailbox?") button', { hasText: /^Remove$/ }));
      await page.waitForFunction(() => document.querySelectorAll('.h5-mail-account').length === 1);
      assert.equal(calls(model, 'DELETE /api/mail/accounts/').length, 1);

      await press(page.locator('#h5-mail-open'));
      await page.locator('.h5-mail-row').first().waitFor();
      assert.equal(await page.locator('#h5-settings').isVisible().catch(() => false), false, 'Open inbox closes Settings');
      await page.evaluate(() => window.H5UI.actions.closeMail());
      await page.evaluate(() => window.H5UI.set({ settingsOpen: true }));
      await page.locator('#h5-settings').waitFor({ state: 'visible' });
      await openPluginPage(page, 'feature:mail');
      await page.locator('#h5-mail-enabled').click();
      await page.waitForFunction(() => document.getElementById('h5-mail-enabled') && !document.getElementById('h5-mail-enabled').checked);
      assert.ok(calls(model, 'PUT /api/mail/enabled')[0].endsWith('{"enabled":false}'));
      assert.equal(await page.locator('#h5-mail-open').isDisabled(), true);
      assert.deepEqual(errors, []);
      await page.context().close();
    }

    // ── Computer: the list and the reading pane side by side ──
    {
      const model = freshModel();
      const { page, errors, settled, shot } = await openPage(browser, { model, wide: true });
      await page.evaluate(() => window.H5UI.actions.openMail());
      await page.locator('.h5-mail-row').first().waitFor();
      await settled();
      assert.equal(await page.locator('.h5-mail-right .h5-mail-title').count(), 0, 'no message opens by itself');
      assert.match(await page.locator('.h5-mail-none').textContent(), /^3 unread\. Select a message to read it\./);
      assert.equal(await page.locator('.h5-mail-row').first().evaluate(row => row.getBoundingClientRect().height), 48);
      await shot('list-1440');
      // The hover buttons: mark as read, without opening.
      await page.locator('.h5-mail-item').nth(1).hover();
      await page.locator('.h5-mail-item').nth(1).locator('.h5-mail-row-toggle').click();
      await page.waitForFunction(() => document.querySelectorAll('.h5-mail-row')[1].dataset.unread === 'false');
      assert.equal(await page.locator('.h5-mail-right .h5-mail-title').count(), 0);
      await page.locator('.h5-mail-item').nth(1).locator('.h5-mail-row-toggle').click();
      await page.waitForFunction(() => document.querySelectorAll('.h5-mail-row')[1].dataset.unread === 'true');
      await shot('hover-1440');
      await page.locator('.h5-mail-row').first().click();
      await page.waitForFunction(() => document.querySelector('.h5-mail-right .h5-mail-title'));
      await settled();
      assert.equal(await page.locator('.h5-mail-right .h5-mail-title').textContent(), 'Quarterly report');
      const boxes = await page.evaluate(() => ({ left: document.querySelector('.h5-mail-left').getBoundingClientRect().toJSON(), right: document.querySelector('.h5-mail-right').getBoundingClientRect().toJSON() }));
      assert.ok(boxes.left.right <= boxes.right.left + 1 && boxes.left.width >= 380 && boxes.right.width > 600, `side by side: ${JSON.stringify(boxes)}`);
      assert.equal(await page.locator('.h5-mail-reader').count(), 0, 'no second dialog on a computer');
      assert.equal(await page.locator('.h5-mail-page .h5-mail-frame').count(), 1);
      await shot('inbox-1440');
      await page.locator('.h5-mail-row').nth(1).click();
      await page.waitForFunction(() => document.querySelector('.h5-mail-right .h5-mail-title').textContent === 'Lunch on Friday?');
      assert.equal(await page.locator('.h5-mail-right .h5-mail-frame').getAttribute('sandbox'), SANDBOX);
      // A text-only message: the page's own background and text colour, not a white sheet.
      const textFrame = page.locator('.h5-mail-right .h5-mail-frame');
      assert.equal(await textFrame.getAttribute('data-text'), 'true');
      const pageBackground = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
      await page.waitForTimeout(400);
      const drawn = await frameOf(page).evaluate(() => [getComputedStyle(document.body).backgroundColor, getComputedStyle(document.body).color, document.body.innerText]);
      assert.deepEqual(drawn.slice(0, 2), [pageBackground, 'rgb(255, 255, 255)']);
      assert.match(drawn[2], /See you soon/);
      assert.equal(await page.locator('.h5-mail-row').nth(1).evaluate(row => row.classList.contains('Mui-selected')), true);
      await page.waitForFunction(() => document.querySelectorAll('.h5-mail-row')[1].dataset.unread === 'false');
      await shot('message-1440');
      // Archive on a computer moves to the next message.
      await page.locator('.h5-mail-archive').click();
      await page.waitForFunction(() => document.querySelectorAll('.h5-mail-row').length === 3);
      await page.waitForFunction(() => document.querySelector('.h5-mail-right .h5-mail-title').textContent === 'Hello \u4f60\u597d');
      await page.locator('#h5-mail-search').focus();
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.h5-mail-page'));
      assert.deepEqual(errors, []);
      await page.context().close();
    }

    // ── Chinese ──
    {
      const model = freshModel();
      const { page, press, settled } = await openPage(browser, { model, chinese: true });
      await page.evaluate(() => window.H5UI.actions.openMail());
      await page.locator('.h5-mail-row').first().waitFor();
      assert.equal(await page.locator('#h5-mail-title').textContent(), '\u90ae\u4ef6');
      assert.equal(await page.locator('#h5-mail-search').getAttribute('placeholder'), '\u641c\u7d22\u90ae\u4ef6');
      assert.equal(await page.locator('#h5-mail-unread-only').textContent(), '\u672a\u8bfb\uff083\uff09');
      await press(page.locator('.h5-mail-row').first());
      await page.locator('.h5-mail-images').waitFor();
      assert.equal(await page.locator('.h5-mail-images').textContent(), '\u663e\u793a\u56fe\u7247');
      assert.equal(await page.locator('.h5-mail-archive').textContent(), '\u5f52\u6863');
      assert.match(await page.locator('.h5-mail-toggle-read').textContent(), /^\u6807\u4e3a(\u5df2|\u672a)\u8bfb$/);
      await press(page.locator('.h5-mail-archive'));
      await page.locator('.h5-notice-capsule').waitFor();
      assert.match(await page.locator('.h5-notice-capsule').first().textContent(), /\u5df2\u5f52\u6863/);
      await settled();
      await page.context().close();
    }
    console.log('mail browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });

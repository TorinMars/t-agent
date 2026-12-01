// Files, upload setup and sign-in ("Files, upload, offline and sign-in" of the interaction pass) on the page in real Chromium, a phone (390 x 844, touch),
// the server mocked (no data folder is used): the not-set-up notice with Set up (it opens Settings at the upload card), the More menu of the file viewer
// (Copy path, Insert path into terminal without sending, Download, the disabled reason), Copy in the Uploaded link dialog, and the passkey hint after a
// sign-in with a code (once, not after a passkey sign-in, not when a passkey exists; its action opens the Passkeys card).
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const pageErrors = [];

const TASKS = [{ id: 1, title: 'Fix login', status: 'doing', work_dir: '/work/fix-login' }];
const TERMINALS = { 1: [{ terminal_id: 'h5-default', title: 'Terminal 1' }] };
const PLAN = '# Plan\n\nFirst the mockups.\n';

async function openPage(browser, { code = false, passkeys = [] } = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, acceptDownloads: true });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(({ code }) => {
    Object.defineProperty(window, 'isSecureContext', { value: true });
    window.sockets = [];
    window.WebSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; this.sent = []; window.sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send(data) { this.sent.push(typeof data === 'string' ? data : new TextDecoder().decode(data)); }
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
    window.copied = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { window.copied.push(text); }, readText: async () => '' } });
    // WebAuthn is there (the hint needs a browser that can use passkeys); nothing here asks the authenticator.
    window.PublicKeyCredential = window.PublicKeyCredential || function PublicKeyCredential() {};
    Object.defineProperty(navigator, 'credentials', { configurable: true, value: { get: async () => null, create: async () => null } });
    // The login page leaves this marker after a sign-in with a code; only the first load of the tab has it.
    if (code && !sessionStorage.getItem('test-marker-set')) { sessionStorage.setItem('ta-code-login', '1'); sessionStorage.setItem('test-marker-set', '1'); }
  }, { code });
  await page.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(url.pathname)) return route.fulfill({ contentType: TYPES[path.extname(url.pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', url.pathname)) });
    if (url.pathname === '/api/remote-servers') return json([]);
    if (url.pathname === '/api/tasks' && method === 'GET') return json(TASKS);
    if (url.pathname === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (url.pathname === '/api/tasks/terminal-activity' || url.pathname === '/api/tasks/terminal-subagents') return json({});
    const terminals = url.pathname.match(/^\/api\/tasks\/(\d+)\/terminals$/);
    if (terminals && method === 'GET') return json(TERMINALS[terminals[1]] || []);
    if (/^\/api\/tasks\/\d+\/agent\/conversations$/.test(url.pathname)) return json([]);
    if (url.pathname === '/api/agent-chat/summary') return json({ running: 0, queued: 0, submitted: 0 });
    if (url.pathname === '/api/oss/config') return json({ enabled: false });
    if (url.pathname === '/auth/me') return json({ work_dir: null, effective_work_dir: '/work', access_mode: 'remote', authenticator_bound: true, listen_host: '0.0.0.0' });
    if (url.pathname === '/api/access/devices') return json({ mode: 'remote', can_sign_out: true, current_device: 'abcdef123456', alerts: { enabled: true }, ip_note: null, devices: [] });
    if (url.pathname === '/api/access/events') return json({ events: [], more: false });
    if (url.pathname === '/auth/passkeys') return json({ passkeys, usable: true });
    if (url.pathname === '/api/tasks/1/files/content') return json({ path: url.searchParams.get('path'), content: PLAN });
    if (url.pathname === '/api/system/check-update' || url.pathname === '/api/system/update-status') return json({ status: 'up_to_date', local_version: '1.0.0' });
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  await page.locator('#h5-tasks').waitFor({ state: 'visible' });
  await page.locator('.h5-task-item', { hasText: 'Fix login' }).tap();
  await page.locator('#h5-tasks .h5-terminal-list[aria-label="Fix login"] .h5-terminal-main', { hasText: 'Terminal 1' }).tap();
  await page.locator('#h5-tasks').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => window.sockets.length > 0 && window.sockets.at(-1).readyState === 1 && document.querySelector('.h5-xterm:not([hidden]) .xterm-rows'));
  return { context, page };
}

const noticeAction = (page, label) => page.locator(`.h5-notice-action-button[data-action="${label}"]`);

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    // The marker and the hint: no marker (a passkey or hand-over sign-in), no notice.
    {
      const { context, page } = await openPage(browser);
      await page.waitForTimeout(2500);
      assert.equal(await page.locator('.h5-notice-action-button[data-action="Add a passkey"]').count(), 0, 'no hint without a sign-in with a code');

      // Upload that is not set up: the notice names it and its Set up opens Settings at the upload card.
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('#h5-image-picker').dispatchEvent('click')]);
      await chooser.setFiles({ name: 'a.png', mimeType: 'image/png', buffer: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]) });
      await noticeAction(page, 'Set up').waitFor();
      assert.match(await page.locator('body').textContent(), /Image and file upload is not set up/);
      await noticeAction(page, 'Set up').tap();
      await page.locator('#h5-sec-oss').waitFor();
      assert.equal(await page.locator('#h5-sec-oss h2, #h5-sec-oss h3, #h5-sec-oss').first().isVisible(), true);
      assert.ok(await page.locator('#h5-oss-enabled').count() > 0, 'the upload card is shown');
      await page.evaluate(() => window.H5UI.actions.closeSettings());

      // The More menu of the file viewer.
      await page.evaluate(() => window.H5UI.actions.openTreeFile('docs/plan.md'));
      await page.locator('#h5-design-more').waitFor();
      await page.locator('#h5-design-body').getByText('First the mockups.').waitFor();
      await page.locator('#h5-design-more').tap();
      assert.deepEqual(await page.locator('.h5-design-more-item').allTextContents(), ['Copy path', 'Insert path into terminal', 'Download']);
      await page.locator('.h5-design-more-item[data-item="copy"]').tap();
      assert.deepEqual(await page.evaluate(() => window.copied), ['/work/fix-login/docs/plan.md'], 'the path the agent would use');
      await page.waitForFunction(() => /Copied/.test(document.body.textContent));
      // Insert into the draft box: at the caret, nothing sent, the viewer stays open.
      await page.evaluate(() => { const input = document.getElementById('h5-translate-input'); input.value = 'read  and summarize'; input.setSelectionRange(5, 5); window.sockets.at(-1).sent.length = 0; });
      await page.locator('#h5-design-more').tap();
      await page.locator('.h5-design-more-item[data-item="insert"]').tap();
      assert.equal(await page.evaluate(() => document.getElementById('h5-translate-input').value), 'read /work/fix-login/docs/plan.md and summarize');
      assert.equal(await page.evaluate(() => window.sockets.at(-1).sent.filter(item => item.includes('plan.md')).length), 0, 'nothing is sent to the terminal');
      assert.equal(await page.locator('#h5-design-sheet').isVisible(), true, 'the viewer stays open');
      // Download: the file itself, from the text the viewer read.
      await page.locator('#h5-design-more').tap();
      const [download] = await Promise.all([page.waitForEvent('download'), page.locator('.h5-design-more-item[data-item="download"]').tap()]);
      assert.equal(download.suggestedFilename(), 'plan.md');
      assert.equal(fs.readFileSync(await download.path(), 'utf8'), PLAN);
      // No session shown: Insert is disabled with its reason.
      await page.evaluate(() => window.H5UI.set({ shownTarget: null }));
      await page.locator('#h5-design-more').tap();
      const insert = page.locator('.h5-design-more-item[data-item="insert"]');
      assert.equal(await insert.getAttribute('aria-disabled'), 'true');
      assert.match(await insert.textContent(), /No session is shown to insert into/);
      assert.equal(await page.locator('.h5-design-more-item[data-item="copy"]').getAttribute('aria-disabled'), null);
      await page.keyboard.press('Escape');
      await page.evaluate(() => window.H5UI.actions.closeDesign());

      // The Uploaded link dialog: Copy after Close puts the link on the clipboard.
      await page.evaluate(() => window.H5UI.set({ retainUrl: 'https://team-uploads-2.oss-cn-hangzhou.aliyuncs.com/t-agent/uploads/shot-1.png?x=1' }));
      await page.locator('#h5-retain-copy').waitFor();
      assert.deepEqual(await page.locator('.h5-upload-overlay .MuiDialogActions-root button').allTextContents(), ['Close', 'Copy']);
      await page.locator('#h5-retain-copy').tap();
      assert.equal(await page.evaluate(() => window.copied.at(-1)), 'https://team-uploads-2.oss-cn-hangzhou.aliyuncs.com/t-agent/uploads/shot-1.png?x=1');
      await context.close();
    }

    // After a sign-in with a code, on a browser that can use passkeys and has none: the hint once, and its action opens the Passkeys card.
    {
      const { context, page } = await openPage(browser, { code: true });
      await noticeAction(page, 'Add a passkey').waitFor({ timeout: 8000 });
      assert.match(await page.locator('body').textContent(), /Sign in faster next time/);
      assert.equal(await page.evaluate(() => sessionStorage.getItem('ta-code-login')), null, 'the marker is used up');
      assert.equal(await page.evaluate(() => localStorage.getItem('ta-passkey-hint-shown')), '1');
      await noticeAction(page, 'Add a passkey').tap();
      await page.locator('#h5-sec-passkeys').waitFor({ timeout: 8000 });
      await page.evaluate(() => window.H5UI.actions.closeSettings());
      // Once per device: another visit with the marker shows nothing more.
      await page.evaluate(() => sessionStorage.setItem('ta-code-login', '1'));
      await page.reload();
      await page.waitForTimeout(3000);
      assert.equal(await page.locator('.h5-notice-action-button[data-action="Add a passkey"]').count(), 0, 'not shown again on this browser');
      await context.close();
    }
    // A passkey exists for this address: no hint.
    {
      const { context, page } = await openPage(browser, { code: true, passkeys: [{ id: 'p1', name: 'Mac', created_at: Date.now() }] });
      await page.waitForTimeout(3500);
      assert.equal(await page.locator('.h5-notice-action-button[data-action="Add a passkey"]').count(), 0, 'no hint when a passkey exists');
      assert.equal(await page.evaluate(() => localStorage.getItem('ta-passkey-hint-shown')), null);
      await context.close();
    }
    assert.deepEqual(pageErrors, [], 'no page error');
    console.log('files, upload and sign-in hints: ok');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });

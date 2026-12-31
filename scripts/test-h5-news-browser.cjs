// The News app (scripts/h5-shell/NewsApp.jsx, NewsSettings.jsx) in real Chromium against a mocked /api/news (no network; docs/design/news.md):
// - phone 390x844 (touch) and computer 1440x900: the link ?news=1 opens the app; the cached list shows, then a refresh is asked for; the failed feed is
//   named; a source (a column with counts on a computer, chips on a phone) and "Unread only" filter; a link-only item shows its link, discussion and points; opening an article marks it read and shows it in a sandboxed frame whose script does not run; "Open
//   original" opens a new tab; "Mark all read" and its Undo; "Load more"; nothing is wider than the page.
// - "News settings" in the panel (the gear): the feeds with their switches, a switch takes effect at once, a removed feed comes back with Undo, adding a feed shows the
//   server's refusal and then adds it.
// H5_SHOT_DIR=<dir> saves screenshots (phones at 3x).
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const SANDBOX = 'allow-popups allow-popups-to-escape-sandbox';

const feed = (id, name, extra = {}) => ({ id, name, url: `https://${id}.example/feed`, builtin: false, enabled: true, error: '', fetchedAt: 1, unread: 0, ...extra });
const freshModel = () => {
  const feeds = [feed('nf-aaaaaaa1', 'Alpha Blog'), feed('nf-bbbbbbb2', 'Beta News'), feed('nf-ccccccc3', 'Gamma', { error: 'The address answered 500' })];
  const articles = Array.from({ length: 60 }, (_, i) => {
    const source = feeds[i % 2];
    return { id: i + 1, feed: source.id, source: source.name, builtin: false, title: `Article number ${i + 1} with a title that is long enough to take two lines on a phone screen`, url: `https://example.test/${i + 1}`, publishedAt: Date.now() - (i + 1) * 3600_000, read: false };
  });
  return { calls: [], feeds, articles, removed: null };
};

async function openPage(browser, { wide = false, model, query = '?news=1' }) {
  const context = await browser.newContext({ reducedMotion: 'no-preference', viewport: wide ? { width: 1440, height: 900 } : { width: 390, height: 844 }, ...(wide ? {} : { isMobile: true, hasTouch: true }), ...(SHOTS && !wide ? { deviceScaleFactor: 3 } : {}) });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.WebSocket = class { constructor() { this.readyState = 0; } send() {} close() { this.readyState = 3; } };
    window.WebSocket.OPEN = 1;
    window.EventSource = class extends EventTarget { constructor(url) { super(); this.url = url; } close() {} };
  });
  await page.route(`${ORIGIN}/**`, async route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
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
    if (pathname.startsWith('/api/news')) {
      model.calls.push(`${method} ${pathname} ${request.postData() || ''}`.trim());
      const shown = () => model.articles.filter(item => model.feeds.some(one => one.id === item.feed && one.enabled));
      const counted = () => model.feeds.map(one => ({ ...one, unread: model.articles.filter(item => item.feed === one.id && !item.read).length }));
      if (pathname === '/api/news/feeds' && method === 'GET') return json({ feeds: counted() });
      if (pathname === '/api/news/feeds' && method === 'POST') {
        if (body().url.includes('bad')) return json({ error: 'NEWS_FEED_UNREADABLE', message: 'This address did not answer with an RSS or Atom feed' }, 422);
        model.feeds.push(feed('nf-ddddddd4', body().name || 'Delta'));
        return json(model.feeds[model.feeds.length - 1], 201);
      }
      const one = /^\/api\/news\/feeds\/([^/]+)(\/restore)?$/.exec(pathname);
      if (one) {
        if (method === 'PATCH') { const found = model.feeds.find(item => item.id === one[1]); Object.assign(found, body()); return json(found); }
        if (method === 'DELETE') { model.removed = { item: model.feeds.find(item => item.id === one[1]), index: model.feeds.findIndex(item => item.id === one[1]) }; model.feeds = model.feeds.filter(item => item.id !== one[1]); return route.fulfill({ status: 204 }); }
        if (one[2]) { model.feeds.splice(model.removed.index, 0, model.removed.item); return json(model.removed.item); }
      }
      if (pathname === '/api/news/refresh') return json({ added: 0, pending: false });
      if (pathname === '/api/news/articles/list') {
        const input = body();
        let list = shown().filter(item => !input.feed || item.feed === input.feed);
        const unread = list.filter(item => !item.read).length;
        if (input.unread) list = list.filter(item => !item.read);
        const start = Number(input.cursor || 0);
        const rows = list.slice(start, start + 25);
        return json({ articles: rows, nextCursor: start + rows.length < list.length ? String(start + rows.length) : null, unread });
      }
      if (pathname === '/api/news/articles/mark-all') {
        const changed = shown().filter(item => !item.read && (!body().feed || item.feed === body().feed));
        changed.forEach(item => { item.read = true; });
        return json({ ids: changed.map(item => item.id) });
      }
      if (pathname === '/api/news/articles/mark-many') { const input = body(); model.articles.forEach(item => { if (input.ids.includes(item.id)) item.read = input.read; }); return json(input); }
      const article = /^\/api\/news\/articles\/(\d+)(\/mark)?$/.exec(pathname);
      if (article) {
        const found = model.articles.find(item => item.id === Number(article[1]));
        if (article[2]) { found.read = body().read; return json({ id: found.id, read: found.read }); }
        const html = found.id === 3 ? '' : '<p>Body of the article with a <a href="https://example.test/more">link</a>.</p><img src="x" onerror="window.parent.__pwned = 1">';
        const link = found.id === 4 ? { comments: 'https://news.example/item?id=4', points: 141, count: 27 } : null;
        return json({ ...found, author: 'Ada Writer', html: link ? '' : html, link });
      }
    }
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5${query}`);
  await page.waitForFunction(() => window.H5UI && window.H5UI.get().sources.length > 0);
  const press = locator => (wide ? locator.click() : locator.tap());
  const settled = () => page.waitForFunction(() => !document.getAnimations().some(animation => animation.playState === 'running' && animation.effect.getComputedTiming().iterations !== Infinity));
  const shot = async name => { if (SHOTS) { await settled(); await page.screenshot({ path: path.join(SHOTS, `news-${name}.png`) }); } };
  return { context, page, errors, press, settled, shot };
}

async function assertFits(page, label) {
  const wide = await page.evaluate(() => [...document.querySelectorAll('.h5-news-page *, .h5-news-reader *')].filter(node => node.getBoundingClientRect().right > window.innerWidth + 1 && !node.closest('.h5-news-sources')).map(node => node.className).slice(0, 3));
  assert.deepEqual(wide, [], `${label}: nothing is wider than the page`);
}

async function run(browser, wide) {
  const label = wide ? 'computer' : 'phone';
  const model = freshModel();
  const { context, page, errors, press, settled, shot } = await openPage(browser, { wide, model });
  await page.locator('.h5-news-row').first().waitFor();
  assert.equal(await page.locator('.h5-news-row').count(), 25, `${label}: the first page`);
  assert.equal(new URL(page.url()).search, '', `${label}: the link is taken out of the address`);
  await page.waitForFunction(() => document.querySelector('#h5-news-refresh') && !document.querySelector('#h5-news-refresh').disabled);
  assert.ok(model.calls.includes('POST /api/news/refresh {"force":false}'), `${label}: a refresh is asked for`);
  assert.match(await page.locator('.h5-news-failed').textContent(), /Gamma/);
  assert.equal(await page.locator('.h5-news-row').first().getAttribute('data-unread'), 'true');
  assert.equal(await page.locator('.h5-news-source-all .h5-news-count').textContent(), '60', `${label}: the unread of every source`);
  assert.equal(await page.locator('.h5-news-source-chip[data-feed="nf-ccccccc3"] .h5-news-source-warning').count(), 1, `${label}: the failed source is marked`);
  assert.match(await page.locator('.h5-news-failed').textContent(), /1 source could not be loaded: Gamma/);
  const column = await page.locator('.h5-news-sources').boundingBox();
  const list = await page.locator('.h5-news-left').boundingBox();
  if (wide) assert.ok(column.width === 192 && list.width === 440 && column.x < list.x, 'three columns: sources, list, reader');
  else assert.ok(column.height < 60 && column.y < (await page.locator('.h5-news-tools').boundingBox()).y, 'one row of chips over the tools');
  await press(page.locator('#h5-news-retry'));
  await page.getByText('Still could not be loaded').first().waitFor();
  assert.ok(model.calls.includes('POST /api/news/refresh {"force":true}'));
  await assertFits(page, label);
  await shot(`${label}-list`);

  // Load more, a source chip, unread only.
  await press(page.locator('#h5-news-more'));
  await page.waitForFunction(() => document.querySelectorAll('.h5-news-row').length === 50);
  await press(page.locator('.h5-news-source-chip[data-feed="nf-bbbbbbb2"]'));
  await page.waitForFunction(() => document.querySelectorAll('.h5-news-row').length === 25 && [...document.querySelectorAll('.h5-news-source')].every(node => node.textContent === 'Beta News'));
  await press(page.locator('.h5-news-source-all'));

  // Open an article: read, the frame, the original.
  await press(page.locator('.h5-news-row[data-id="1"]'));
  await page.locator('.h5-news-reading[data-id="1"] .h5-news-frame').waitFor();
  assert.equal(await page.locator('.h5-news-frame').getAttribute('sandbox'), SANDBOX);
  assert.match(await page.locator('.h5-news-meta').textContent(), /Beta News|Alpha Blog/);
  assert.match(await page.locator('.h5-news-meta').textContent(), /Ada Writer/);
  assert.equal(await page.locator('.h5-news-original').getAttribute('target'), '_blank');
  await page.waitForFunction(() => document.querySelector('.h5-news-row[data-id="1"]').dataset.unread === 'false');
  assert.ok(model.calls.includes('POST /api/news/articles/1/mark {"read":true}'));
  assert.equal(await page.evaluate(() => window.__pwned), undefined, 'no script of the article runs');
  await settled();
  await assertFits(page, `${label} reader`);
  await shot(`${label}-reader`);
  if (!wide) {
    await press(page.locator('.h5-news-reader-back'));
    await page.locator('#h5-news-reader').waitFor({ state: 'hidden' });
  }
  await press(page.locator('.h5-news-row[data-id="3"]'));
  await page.locator('.h5-news-no-text').waitFor();
  assert.equal(await page.locator('.h5-news-frame').count(), 0, 'no text: the title, the original and the link');
  assert.equal(await page.locator('.h5-news-reading a[href="https://example.test/3"]').count(), 2);
  if (!wide) { await press(page.locator('.h5-news-reader-back')); await page.locator('#h5-news-reader').waitFor({ state: 'hidden' }); }
  await press(page.locator('.h5-news-row[data-id="4"]'));
  await page.locator('.h5-news-reading[data-id="4"] .h5-news-comments').waitFor();
  assert.match(await page.locator('.h5-news-reading').textContent(), /This feed item is only a link.*Discussion.*141 points · 27 comments when fetched/);
  if (!wide) { await settled(); await shot('phone-link-only'); await press(page.locator('.h5-news-reader-back')); await page.locator('#h5-news-reader').waitFor({ state: 'hidden' }); }

  // Mark all read and Undo.
  await press(page.locator('#h5-news-mark-all'));
  await page.waitForFunction(() => [...document.querySelectorAll('.h5-news-row')].every(node => node.dataset.unread === 'false'));
  await press(page.getByRole('button', { name: 'Undo' }));
  await page.waitForFunction(() => document.querySelector('.h5-news-row[data-id="2"]').dataset.unread === 'true');
  await press(page.locator('#h5-news-unread'));
  await page.waitForFunction(() => !document.querySelector('.h5-news-row[data-id="1"]') && document.querySelector('.h5-news-row[data-id="2"]'));

  // Settings: switch, remove with Undo, add with a refusal and then for good.
  await press(page.locator('#h5-news-settings'));
  await page.locator('.h5-news-feed').first().waitFor();
  assert.equal(await page.locator('.h5-news-feed').count(), 3);
  assert.match(await page.locator('.h5-news-feed-error').textContent(), /Last fetch: .*500/);
  await settled();
  await press(page.locator('.h5-news-feed[data-feed="nf-aaaaaaa1"] .h5-news-feed-switch'));
  await page.waitForFunction(() => !document.querySelector('.h5-news-feed[data-feed="nf-aaaaaaa1"] input').checked);
  assert.ok(model.calls.includes('PATCH /api/news/feeds/nf-aaaaaaa1 {"enabled":false}'));
  await press(page.locator('.h5-news-feed[data-feed="nf-bbbbbbb2"] .h5-news-feed-remove'));
  await page.waitForFunction(() => document.querySelectorAll('.h5-news-feed').length === 2);
  await press(page.getByRole('button', { name: 'Undo' }));
  await page.waitForFunction(() => document.querySelectorAll('.h5-news-feed').length === 3);
  await page.locator('#h5-news-url').fill('https://bad.example/');
  await press(page.locator('#h5-news-feed-add'));
  await page.waitForFunction(() => /RSS or Atom/.test(document.querySelector('#h5-news-feedback').textContent));
  await page.locator('#h5-news-url').fill('https://delta.example/feed');
  await press(page.locator('#h5-news-feed-add'));
  await page.waitForFunction(() => document.querySelectorAll('.h5-news-feed').length === 4);
  await settled();
  await shot(`${label}-settings`);
  // Back to the news, which read the sources again; then the same part as the app's own page in Settings.
  await press(page.locator('.h5-news-settings-back'));
  await page.waitForFunction(() => !document.querySelector('.h5-news-settings') && document.querySelector('.h5-news-source-chip[data-feed="nf-ddddddd4"]') && !document.querySelector('.h5-news-source-chip[data-feed="nf-aaaaaaa1"]'));
  await page.evaluate(() => { window.H5UI.actions.closeNews(); window.H5UI.actions.openSettings('app:news'); });
  await page.locator('.h5-plugin-page .h5-news-feed').first().waitFor();
  await settled();
  await shot(`${label}-app-page`);
  assert.deepEqual(errors, [], `${label}: no page error`);
  await context.close();
}

(async () => {
  const browser = await chromium.launch();
  try {
    await run(browser, false);
    await run(browser, true);
    console.log('News: ok');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });

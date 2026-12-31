// The webview of the VS Code plugin's Git view (plugins/vscode/t-agent-vscode/media/git.{js,css}, page of git/html.js) in real Chromium with a
// stubbed acquireVsCodeApi and invented data, in a dark theme at 2000x460 and 1100x400. Checks: the three columns and dense rows, the tree
// (current branch, main, counts), the graph, filters and their chips, the context menus by mouse and keyboard, double-click checkout, the files of
// a commit and a comparison, load more, and no script or CSP error. H5_SHOT_DIR=<dir> saves screenshots (default: $TMPDIR/vscode-git-shots).
const { chromium } = require('playwright');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { settled } = require('./browser-test-wait.cjs');

const EXTENSION = path.resolve(__dirname, '..', 'plugins', 'vscode', 't-agent-vscode');
const { createGraphLayout } = require(path.join(EXTENSION, 'git', 'graph.js'));
const { pageHtml } = require(path.join(EXTENSION, 'git', 'html.js'));
const ORIGIN = 'http://vg.test';
const SHOTS = process.env.H5_SHOT_DIR || path.join(os.tmpdir(), 'vscode-git-shots');
const THEME = `:root { --vscode-foreground: #cccccc; --vscode-panel-background: #1e1f22; --vscode-editor-background: #1e1f22; --vscode-panel-border: #393b40;
  --vscode-font-size: 13px; --vscode-list-hoverBackground: #2b2d30; --vscode-list-activeSelectionBackground: #2e436e; --vscode-list-activeSelectionForeground: #ffffff;
  --vscode-list-inactiveSelectionBackground: #37393e; --vscode-editor-inactiveSelectionBackground: #232a3a; --vscode-input-background: #1e1f22; --vscode-input-border: #4e5157; }`;

const hash = n => `${n}`.padStart(4, '0').repeat(10);
const AUTHORS = ['dana', 'lee', 'priya', 'omar'];
const HISTORY = [
  [1, [2, 9], 'release 4.2 merge into main by dana', 0],
  [2, [3], "Merge branch 'feature/card-check' into 'release/4.2'", 1],
  [3, [4], "Merge branch 'fix/log-mask' into 'release/4.2'", 1],
  [4, [5], 'Simplify the parsing of the log mask switch', 2],
  [5, [6], 'Cards: check the reply text on the server before it is shown', 3],
  [6, [7], 'Cards: put back the four counters the hook had changed', 3],
  [7, [10], 'Cards: use the callback values that came with the card', 3],
  [8, [10, 11], 'main merge into release/4.2 by dana', 0],
  [9, [12], 'release 4.1 hotfix 1 merge into main', 1],
  [10, [12], 'main merge into release/4.2', 0],
  [11, [12], 'Smaller pages for the welcome screen', 2],
  [12, [13, 14], "Merge branch 'feature/limit-by-id' into 'release/4.1'", 0],
  [13, [15], 'release 4.0 merge into main by dana', 0],
  [14, [15], 'Limit messages by the id of the company', 2],
  [15, [16], 'Initial import of the service', 3],
  ...Array.from({ length: 20 }, (_, i) => [16 + i, i === 19 ? [] : [17 + i], `Older commit number ${i + 1}`, i % 4]),
];
function rows() {
  const layout = createGraphLayout();
  const out = HISTORY.map(([id, parents, subject, author], i) => {
    const graph = layout.add({ hash: hash(id), parents: parents.map(hash) });
    return { hash: hash(id), subject, author: AUTHORS[author], time: 1798000000 - i * 4000, merge: parents.length > 1, own: author === 3, head: id !== 9, graph };
  });
  return { out, width: layout.width() };
}
const branch = (name, tip, extra = {}) => ({ ref: `refs/heads/${name}`, name, hash: hash(tip), upstream: `refs/remotes/origin/${name}`, ahead: 0, behind: 0, ...extra });
const remoteBranch = (name, tip) => ({ ref: `refs/remotes/origin/${name}`, name: `origin/${name}`, remote: 'origin', branch: name, hash: hash(tip) });
const STATE = {
  type: 'state', repos: [{ root: '/w/shop', name: 'shop' }, { root: '/w/billing', name: 'billing' }], repo: '/w/shop', busy: false, operation: null,
  head: { branch: 'feature/card-check', ref: 'refs/heads/feature/card-check', hash: hash(2), detached: false, empty: false },
  refs: {
    local: [branch('feature/card-check', 2), branch('main', 1, { behind: 3 }), branch('feature/down-codes', 14, { behind: 120, ahead: 1 }), branch('feature/search-end', 11), branch('feature/pre-card', 5, { behind: 5 }), branch('release/4.1', 9)],
    remote: [remoteBranch('main', 1), remoteBranch('release/4.2', 2), remoteBranch('fix/log-mask', 4)],
    tags: [{ ref: 'refs/tags/v4.1', name: 'v4.1', hash: hash(13) }],
  },
};
const filters = { text: '', regex: false, matchCase: false, branch: 'refs/heads/main', user: '', date: {}, path: '' };
const DETAILS = {
  type: 'details', parentIndex: 0,
  commit: { hash: hash(1), short: hash(1).slice(0, 8), parents: [hash(2), hash(9)], author: 'dana', email: 'dana@example.test', time: 1798000000, committer: 'dana', committerEmail: 'dana@example.test', committed: 1798000000, subject: 'release 4.2 merge into main by dana', body: 'Ships the card checks.', branches: ['main', 'origin/main'] },
  files: [{ status: 'M', path: 'src/cards/check.js', oldPath: 'src/cards/check.js' }, { status: 'A', path: 'src/cards/rules.js', oldPath: 'src/cards/rules.js' }, { status: 'D', path: 'src/old/mask.js', oldPath: 'src/old/mask.js' }, { status: 'R', path: 'docs/limits.md', oldPath: 'docs/quota.md' }],
};

async function openPage(browser, viewport) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' || /Content Security Policy/.test(message.text())) errors.push(message.text()); });
  await page.addInitScript(() => {
    window.sent = [];
    window.acquireVsCodeApi = () => ({ postMessage: message => window.sent.push(message), getState: () => undefined, setState: () => {} });
  });
  await page.route(`${ORIGIN}/**`, route => {
    const name = new URL(route.request().url()).pathname.slice(1);
    if (!name) {
      const html = pageHtml({ cspSource: ORIGIN, script: `${ORIGIN}/git.js`, style: `${ORIGIN}/git.css` }).replace('<title>', `<link rel="stylesheet" href="${ORIGIN}/theme.css"><title>`);
      return route.fulfill({ contentType: 'text/html', body: html });
    }
    if (name === 'theme.css') return route.fulfill({ contentType: 'text/css', body: THEME });
    if (name === 'favicon.ico') return route.fulfill({ status: 204, body: '' });
    return route.fulfill({ contentType: name.endsWith('.js') ? 'application/javascript' : 'text/css', body: fs.readFileSync(path.join(EXTENSION, 'media', name)) });
  });
  await page.goto(ORIGIN);
  const post = message => page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), message);
  const sent = () => page.evaluate(() => window.sent.splice(0));
  const history = rows();
  await post(STATE);
  await post({ type: 'log', append: false, rows: history.out, more: true, graph: true, graphWidth: history.width, filters });
  return { page, context, post, sent, errors };
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch();
  try {
    for (const viewport of [{ width: 2000, height: 460 }, { width: 1100, height: 400 }]) {
      const { page, context, post, sent, errors } = await openPage(browser, viewport);
      await page.locator('.row').first().click();
      assert.ok((await sent()).some(m => m.type === 'select' && m.hash === hash(1)));
      await post(DETAILS);
      await settled(page);
      await page.screenshot({ path: path.join(SHOTS, `git-${viewport.width}x${viewport.height}.png`) });

      // Three columns side by side, nothing sideways, dense rows.
      const boxes = await page.evaluate(() => ['.left', '.mid', '.right'].map(s => { const b = document.querySelector(s).getBoundingClientRect(); return [b.left, b.right, b.width]; }));
      assert.ok(boxes[0][1] <= boxes[1][0] && boxes[1][1] <= boxes[2][0] && boxes[2][1] <= viewport.width + 0.5, JSON.stringify(boxes));
      assert.ok(boxes[1][2] >= 300, `the log keeps room: ${boxes[1][2]}`);
      assert.equal(await page.evaluate(() => document.querySelector('.row').getBoundingClientRect().height), 24);
      assert.equal(await page.evaluate(() => document.querySelector('.log').scrollWidth <= document.querySelector('.log').clientWidth), true);

      const cut = await page.$$eval('.row .date', nodes => nodes.filter(n => n.offsetParent && n.scrollWidth > n.clientWidth).length);
      assert.equal(cut, 0, 'no date is cut off');

      // The tree: current branch first with its tag, main with a star, counts, Remote and Tags closed.
      const local = await page.$$eval('.node.ref', nodes => nodes.map(n => n.textContent));
      assert.equal(local[0], 'feature/card-check');
      assert.ok(local[1].startsWith('main') && local[1].includes('\u2199 3'));
      assert.ok(local.some(text => text.includes('\u2199 99+') && text.includes('\u2197 1')));
      assert.equal(local.length, 6, 'remotes and tags are closed');
      assert.equal(await page.locator('.node.ref').nth(1).locator('.icon.star').count(), 1);
      assert.match(await page.locator('.row').first().locator('.labels').textContent(), /origin & main/);
      assert.equal(await page.locator('.row.own').count() > 0 && await page.locator('.row.merge').count() > 0, true);
      assert.ok(await page.locator('.row .graph path').count() > 20);
      assert.match(await page.locator('.chips').textContent(), /Branch: main/);
      assert.doesNotMatch(await page.locator('.right').textContent(), /null|undefined/);
      assert.match(await page.locator('.right').textContent(), /Show changes to parents:.*check\.js.*release 4\.2 merge into main/s);

      // Clicking a branch filters; a double click checks it out; the menus of a local and of a remote branch.
      await page.locator('.node.ref', { hasText: 'release/4.1' }).click();
      assert.equal((await sent()).find(m => m.type === 'filters').filters.branch, 'refs/heads/release/4.1');
      await page.locator('.node.ref', { hasText: 'release/4.1' }).dblclick();
      assert.ok((await sent()).some(m => m.type === 'action' && m.name === 'checkout' && m.ref === 'refs/heads/release/4.1'));
      await page.locator('.node.ref', { hasText: 'release/4.1' }).click({ button: 'right' });
      assert.deepEqual(await page.locator('.menu .item').allTextContents(), ['Checkout', 'Update', 'Compare with Current']);
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('.menu').isVisible(), false);
      await page.getByTitle('Update', { exact: true }).click();
      assert.ok((await sent()).some(m => m.type === 'update' && m.ref === 'refs/heads/release/4.1'));
      await page.locator('[data-group="remote"]').click();
      await page.locator('.node.ref', { hasText: 'log-mask' }).focus();
      await page.keyboard.press('Shift+F10');
      assert.deepEqual(await page.locator('.menu .item').allTextContents(), ['Checkout', 'Pull into Current (Merge)', 'Compare with Current']);
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      assert.ok((await sent()).some(m => m.type === 'action' && m.name === 'pull' && m.ref === 'refs/remotes/origin/fix/log-mask'));

      // Filters: chip, clearing it, the text toggles and the date and user pickers.
      await page.getByLabel('Clear the Branch filter').click();
      assert.equal((await sent()).find(m => m.type === 'filters').filters.branch, '');
      await page.getByLabel('Regular expression').click();
      await page.getByPlaceholder('Text or hash').fill('card');
      await page.waitForFunction(() => window.sent.some(m => m.type === 'filters' && m.filters.text === 'card' && m.filters.regex));
      await sent();
      await page.locator('[data-filter="Date"]').click();
      await page.locator('.menu .item', { hasText: 'Last 7 days' }).click();
      assert.equal((await sent()).find(m => m.type === 'filters').filters.date.preset, '7d');
      await page.locator('[data-filter="User"]').click();
      await post({ type: 'users', users: [{ name: 'Dana', email: 'dana@example.test' }] });
      await page.locator('.menu .item', { hasText: 'Dana' }).click();
      assert.equal((await sent()).find(m => m.type === 'filters').filters.user, 'dana@example.test');

      // Scrolling to the end asks for more.
      await sent();
      await page.locator('.log').evaluate(node => { node.scrollTop = node.scrollHeight; });
      // The answer to the page asked for at the start; at the end of the list the next one is asked for.
      await post({ type: 'log', append: true, rows: [], more: true, graph: true, graphWidth: rows().width, filters });
      await page.waitForFunction(() => window.sent.some(m => m.type === 'more'));
      await sent();

      // A file opens its diff; a comparison replaces the right column and closes.
      await page.locator('.file', { hasText: 'rules.js' }).click();
      assert.ok((await sent()).some(m => m.type === 'openDiff' && m.path === 'src/cards/rules.js'));
      await post({ type: 'compare', ref: 'release/4.1', current: 'feature/card-check', files: DETAILS.files });
      assert.match(await page.locator('.pane-head').textContent(), /release\/4\.1 \u2194 feature\/card-check \(current\)/);
      await page.locator('.file', { hasText: 'check.js' }).click();
      assert.ok((await sent()).some(m => m.type === 'compareOpen'));
      await page.getByLabel('Close the comparison').click();
      assert.equal(await page.locator('.pane-head').count(), 0);

      await post({ type: 'state', ...STATE, operation: 'merge' });
      assert.match(await page.locator('.banner').textContent(), /A merge is in progress.*Abort Merge/);
      await post({ type: 'empty', message: 'No Git repository was found.' });
      assert.equal(await page.locator('.cols').isVisible(), false);
      assert.deepEqual(errors, []);
      await context.close();
    }
    console.log(`PASS  Git view webview (screenshots in ${SHOTS})`);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });

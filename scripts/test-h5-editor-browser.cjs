// The Editor app (scripts/h5-shell/EditorApp.jsx; docs/design/file-editor.md) in real Chromium, the file API and the shared page state mocked over a
// small file system in memory: the ways in, typing and composition, find and replace, go to line, saving and the conflict dialog, auto save, changes on
// disk, tabs and preview tabs, the question before unsaved text is given up, the Files panel, delete with Undo and the confirmation fallback, quick open,
// Back and forward, state restored and shared between two pages, another session's task, an engine without the new capabilities, the phone layout;
// search and replace in the folder (matched by the server's own rule), the changes panel with its diff, and Java Go to Definition, computer and phone.
// H5_SHOT_DIR=<dir> saves screenshots.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const merge = require('../services/page-state-merge');
const fileSearch = require('../services/file-search');
const { settled } = require('./browser-test-wait.cjs');
const { phoneGo } = require('./h5-phone-nav.cjs');

const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const HOME_ID = '11111111-1111-4111-8111-111111111111';
const LAB_ID = '22222222-2222-4222-8222-222222222222';
const WAIT = { timeout: 15000 };

const APP_JS = `// The entry of the sample.
import { greet } from './greet.js';

const names = ['Ada', 'Grace', 'Linus'];

export function main() {
  for (const name of names) {
    console.log(greet(name, { loud: false }));
  }
  return names.length;
}
`;

// ---- The files of every task, the shared state ----
function makeWorld() {
  const tasks = {
    'local:1': new Map(Object.entries({ 'README.md': '# Sample\n\nA sample folder.\n', 'src/app.js': APP_JS, 'src/greet.js': 'export const greet = name => `Hello ${name}`;\n', 'src/util/text.py': 'def shout(text):\n    return text.upper()\n', 'notes.txt': 'one\ntwo\nthree\n', '.env.sample': 'KEY=\n' })),
    'local:2': new Map(Object.entries({ 'other.md': 'other task\n' })),
    'lab:5': new Map(Object.entries({ 'remote.sh': 'echo remote\n' })),
  };
  const folders = { 'local:1': new Set(), 'local:2': new Set(), 'lab:5': new Set() };
  const trash = new Map();
  let shared = { recent: {}, keys: {} };
  let version = 1;
  const world = {
    tasks, requests: [], trashTooLarge: false, denied: new Set(), head: null, definitions: [], asked: [],
    write(task, file, content) { tasks[task].set(file, content); },
    remove(task, file) { tasks[task].delete(file); },
    // As services/task-files.js: the revision is of the content, so it stays across a rename.
    revision: (task, file) => crypto.createHash('sha256').update(tasks[task].get(file)).digest('hex'),
    keys: () => merge.pageView(shared).keys,
    state: () => ({ instance_id: HOME_ID, version, ...merge.pageView(shared), peers: [] }),
    change(body) { shared = merge.merge(shared, merge.changeState(body, { at: Date.now(), by: HOME_ID }), Date.now()).state; version += 1; },
  };
  const isDir = (task, dir) => dir === '' || folders[task].has(dir) || [...tasks[task].keys()].some(name => name.startsWith(`${dir}/`));
  world.handle = (task, route, method, url, body, caps) => {
    const files = tasks[task];
    const file = url.searchParams.get('path');
    const answer = (data, status = 200) => ({ status, data });
    const fail = (code, status) => answer({ error: code }, status);
    if (route === '' && method === 'GET') {
      const dir = file && file !== '.' && file !== '/' ? file : '';
      const hidden = url.searchParams.get('hidden') === 'true';
      const names = new Map();
      for (const name of [...files.keys(), ...folders[task]]) {
        if (dir && !name.startsWith(`${dir}/`)) continue;
        const rest = dir ? name.slice(dir.length + 1) : name;
        if (!rest) continue;
        const first = rest.split('/')[0];
        if (!hidden && first.startsWith('.')) continue;
        const full = dir ? `${dir}/${first}` : first;
        names.set(first, { name: first, path: full, type: rest.includes('/') || folders[task].has(full) ? 'directory' : 'file' });
      }
      const entries = [...names.values()].sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'directory' ? -1 : 1));
      return answer({ entries, nextOffset: null, root: '/work', writable: true });
    }
    if (route === 'content' && method === 'GET') return files.has(file) ? answer({ path: file, content: files.get(file), revision: world.revision(task, file), eol: '\n', bom: false }) : fail('FILE_NOT_FOUND', 404);
    if (route === 'content') {
      if (world.denied.has(body.path)) return fail('FILE_FORBIDDEN', 403);
      if (!files.has(body.path)) return fail('FILE_NOT_FOUND', 404);
      if (!body.force && body.revision !== world.revision(task, body.path)) return fail('FILE_CONFLICT', 409);
      world.write(task, body.path, body.content);
      return answer({ revision: world.revision(task, body.path) });
    }
    if (route === 'stat') {
      if (!caps.includes('files:stat')) return { status: 404, data: null };
      return answer({ files: body.paths.map(name => (files.has(name) ? { path: name, exists: true, type: 'file', revision: world.revision(task, name) } : { path: name, exists: false })) });
    }
    if (route === 'names') {
      if (!caps.includes('files:names')) return { status: 404, data: null };
      const q = (url.searchParams.get('q') || '').toLowerCase();
      const hit = name => { let at = 0; return [...q].every(char => { at = name.toLowerCase().indexOf(char, at) + 1; return at > 0; }); };
      return answer({ files: [...files.keys()].filter(name => !name.startsWith('.') && hit(name)).map(name => ({ path: name })), truncated: false });
    }
    if (route === 'search') {
      const q = url.searchParams;
      let pattern;
      try { pattern = fileSearch.compile({ q: q.get('q'), regex: q.get('regex') === '1', matchCase: q.get('case') === '1', word: q.get('word') === '1' }); } catch { return fail('SEARCH_PATTERN_INVALID', 400); }
      const include = fileSearch.globsOf(q.get('include'));
      const exclude = fileSearch.globsOf(q.get('exclude'));
      const matches = [...files.keys()].sort().filter(name => fileSearch.passes(name, include, exclude))
        .flatMap(name => [...fileSearch.matchLines(files.get(name), pattern)].map(match => ({ path: name, ...match })));
      return answer({ matches, files: new Set(matches.map(match => match.path)).size, truncated: false, limited_by: null });
    }
    // The last commit is `world.head` (path -> content); the status is the difference to it.
    if (route === 'git/status') {
      if (!world.head) return answer({ repo: false, branch: null, detached: false, files: [], truncated: false });
      const changed = [];
      for (const [name, content] of files) if (!world.head.has(name)) changed.push({ path: name, status: 'untracked' }); else if (world.head.get(name) !== content) changed.push({ path: name, status: 'modified' });
      for (const name of world.head.keys()) if (!files.has(name)) changed.push({ path: name, status: 'deleted' });
      return answer({ repo: true, branch: 'main', detached: false, files: changed.sort((a, b) => (a.path < b.path ? -1 : 1)), truncated: false });
    }
    if (route === 'git/base') return answer({ path: file, exists: world.head.has(file), content: world.head.get(file) ?? null, binary: false, too_large: false });
    if (route === 'definition') { world.asked.push(body); return answer({ definitions: world.definitions }); }
    if (route === 'restore') {
      const item = trash.get(body.trash_id);
      if (!item) return fail('TRASH_NOT_FOUND', 404);
      for (const [name, content] of item.entries) files.set(name, content);
      return answer({ path: item.path });
    }
    if (route === '' && method === 'POST') {
      if (files.has(body.path) || folders[task].has(body.path)) return fail('FILE_EXISTS', 409);
      if (body.type === 'directory') folders[task].add(body.path); else world.write(task, body.path, '');
      return answer({}, 201);
    }
    const under = name => [...files.keys()].filter(item => item === name || item.startsWith(`${name}/`));
    if (route === '' && method === 'PATCH') {
      if (files.has(body.newPath) || isDir(task, body.newPath)) return fail('FILE_EXISTS', 409);
      for (const name of under(body.path)) { files.set(body.newPath + name.slice(body.path.length), files.get(name)); files.delete(name); }
      if (folders[task].delete(body.path)) folders[task].add(body.newPath);
      return answer({});
    }
    if (route === '' && method === 'DELETE') {
      if (body.trash && world.trashTooLarge) return fail('TRASH_TOO_LARGE', 413);
      const entries = under(body.path).map(name => [name, files.get(name)]);
      for (const [name] of entries) files.delete(name);
      folders[task].delete(body.path);
      if (!body.trash) return answer({ success: true });
      const id = `t${trash.size + 1}`;
      trash.set(id, { path: body.path, entries });
      return answer({ success: true, trash_id: id });
    }
    return fail('not mocked', 404);
  };
  return world;
}

const ALL = ['files:stat', 'files:names', 'files:trash', 'files:search', 'files:git', 'files:java-definition', 'files:raw', 'fs:read-any'];
async function openPage(browser, world, { phone = false } = {}) {
  const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, ...(SHOTS ? { deviceScaleFactor: 3 } : {}) } : { viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  const chunks = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (/screen-editor|editor-lang/.test(request.url())) chunks.push(request.url()); });
  await page.addInitScript(() => {
    window.sockets = [];
    window.WebSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; window.sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send() {}
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
  });
  await page.route(`${ORIGIN}/**`, async route => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    const p = url.pathname;
    if (p === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(p)) return route.fulfill({ contentType: TYPES[path.extname(p)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', p)) });
    if (p === '/api/page-state' && method === 'GET') return json(world.state());
    if (p === '/api/page-state' && method === 'PUT') { world.change(JSON.parse(request.postData() || '{}')); return json(world.state()); }
    if (p === '/api/system/version') return json({ engine_name: 'Home', instance_id: HOME_ID });
    if (p === '/api/remote-servers') return json([{ id: 7, name: 'Lab', status: 'online', instance_id: LAB_ID }]);
    if (p === '/api/tasks' && method === 'GET') return json([{ id: 1, title: 'Sample', status: 'doing', work_dir: '/work/sample' }, { id: 2, title: 'Second', status: 'doing', work_dir: '/work/second' }]);
    if (p === '/api/remote-servers/7/tasks') return json([{ id: 5, title: 'Remote job', status: 'doing', work_dir: '/srv/job' }]);
    if (/task-groups$/.test(p)) return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    const terms = p.match(/tasks\/(\d+)\/terminals$/);
    if (terms) return json([{ terminal_id: `t${terms[1]}`, title: 'Terminal 1' }]);
    if (/terminal-activity$|terminal-subagents$/.test(p)) return json({});
    if (p === '/api/remote-servers/7/info') return json({ capabilities: ['files:raw'] }); // an Engine without the new capabilities
    const files = p.match(/^\/api(\/remote-servers\/7)?\/tasks\/(\d+)\/files(?:\/(content|stat|names|restore|image|raw|search|definition|git\/status|git\/base))?$/);
    if (!files) return json({ error: 'not mocked' }, 404);
    const task = `${files[1] ? 'lab' : 'local'}:${files[2]}`;
    const body = request.postData() ? JSON.parse(request.postData()) : null;
    world.requests.push(`${method} ${task} ${files[3] || ''} ${url.searchParams.get('path') || (body && body.path) || ''}`);
    const answer = world.handle(task, files[3] || '', method, url, body, files[1] ? ['files:raw'] : ALL);
    if (answer.data === null) return route.fulfill({ status: answer.status, contentType: 'text/plain', body: 'Not found' });
    return json(answer.data, answer.status);
  });
  await page.goto(`${ORIGIN}/h5`);
  return { context, page, errors, chunks };
}

async function showSession(page, title, phone = false, covered = false) {
  const press = locator => (covered ? locator.dispatchEvent('click') : phone ? locator.tap() : locator.click());
  const row = page.locator('#h5-tasks .h5-task', { has: page.locator('.h5-task-item', { hasText: title }) }).locator('.h5-terminal-list .h5-terminal-main').first();
  if (phone && !(await page.locator('#h5-tasks').isVisible())) await page.locator('#h5-open-tasks').tap();
  await page.locator('.h5-task-item', { hasText: title }).first().waitFor(WAIT);
  // A fresh load opens the session last looked at: nothing to choose then.
  if (!phone && await page.evaluate(name => document.getElementById('h5-task-name')?.textContent === name, title)) return;
  // The open lists are shared state: a second page may have this one open already, or still be drawing it.
  for (let tries = 0; !(await row.isVisible()); tries += 1) {
    if (tries % 20 === 0) await press(page.locator('.h5-task-item', { hasText: title }));
    assert.ok(tries < 200, `the sessions of ${title} are listed`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  await press(row);
  await page.waitForFunction(name => document.getElementById('h5-task-name')?.textContent === name, title, WAIT);
}
const row = (page, file) => page.locator(`#h5-editor-tree .h5-editor-row[data-path="${file}"]`);
const tab = (page, file) => page.locator(`#h5-editor-tabs .h5-editor-tab[data-path="${file}"]`);
const tabs = page => page.locator('#h5-editor-tabs .h5-editor-tab').evaluateAll(nodes => nodes.map(node => node.dataset.path));
const textOf = page => page.locator('#h5-editor-text .cm-content').evaluate(node => [...node.querySelectorAll('.cm-line')].map(line => line.textContent).join('\n'));
const shown = (page, file) => page.waitForFunction(name => document.getElementById('h5-editor-text')?.dataset.path === name, file, WAIT);
const state = page => page.locator('#h5-editor-state').textContent();
const until = async (check, label, ms = 15000) => {
  const end = Date.now() + ms;
  for (;;) {
    if (await check()) return;
    if (Date.now() > end) throw new Error(`timed out: ${label}`);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
};
const atEnd = async page => { await page.locator('#h5-editor-text .cm-content').click(); await page.keyboard.press('Control+End'); await page.keyboard.press('Meta+ArrowDown'); };
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
const shot = async (page, name) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); await settled(page); await page.screenshot({ path: path.join(SHOTS, name) }); };

async function computer(browser) {
  const world = makeWorld();
  const { context, page, errors, chunks } = await openPage(browser, world);
  await showSession(page, 'Sample');
  assert.deepEqual(chunks, [], 'the Editor chunk is not loaded before the app opens');

  // Ways in: the rail.
  await page.locator('#h5-nav-editor').click();
  await page.locator('#h5-editor-empty').waitFor(WAIT);
  assert.match(await page.locator('#h5-editor-folder').textContent(), /\/work\/sample · Home/);

  // The tree: preview tabs, then kept ones.
  await row(page, 'src').click();
  await row(page, 'src/app.js').click();
  await shown(page, 'src/app.js');
  await page.waitForFunction(() => document.querySelectorAll('#h5-editor-text .cm-line span').length > 5, null, WAIT); // highlighted
  assert.equal(await tab(page, 'src/app.js').getAttribute('data-preview'), 'true');
  await row(page, 'README.md').click();
  await shown(page, 'README.md');
  assert.deepEqual(await tabs(page), ['README.md'], 'the preview tab is replaced');
  await row(page, 'README.md').dblclick();
  await row(page, 'src/app.js').dblclick();
  await shown(page, 'src/app.js');
  await row(page, 'src/greet.js').dblclick();
  await shown(page, 'src/greet.js');
  assert.deepEqual(await tabs(page), ['README.md', 'src/app.js', 'src/greet.js']);

  // Typing, a composition, save.
  await atEnd(page);
  await page.keyboard.type('// typed');
  await page.locator('.h5-editor-tab[data-path="src/greet.js"] .h5-editor-dirty').waitFor(WAIT);
  const client = await context.newCDPSession(page);
  await client.send('Input.imeSetComposition', { text: 'zhong', selectionStart: 5, selectionEnd: 5 });
  await client.send('Input.insertText', { text: '\u4e2d\u6587' });
  assert.match(await textOf(page), /\/\/ typed\u4e2d\u6587/);
  assert.equal(await state(page), 'Unsaved changes');
  await tab(page, 'src/app.js').locator('[role="tab"]').click();
  await shown(page, 'src/app.js');
  await shot(page, 'editor-desktop.png');
  await tab(page, 'src/greet.js').locator('[role="tab"]').click();
  await shown(page, 'src/greet.js');
  await page.keyboard.press(`${mod}+s`);
  await until(() => /typed\u4e2d\u6587/.test(world.tasks['local:1'].get('src/greet.js')), 'saved');
  await page.locator('#h5-editor-state', { hasText: 'Saved' }).waitFor(WAIT);
  // Undo history survives showing another file.
  await tab(page, 'src/app.js').locator('[role="tab"]').click();
  await shown(page, 'src/app.js');
  await tab(page, 'src/greet.js').locator('[role="tab"]').click();
  await shown(page, 'src/greet.js');
  await page.locator('#h5-editor-text .cm-content').click();
  await page.keyboard.press(`${mod}+z`);
  assert.doesNotMatch(await textOf(page), /\u4e2d\u6587/);
  await page.keyboard.press(`${mod}+Shift+z`);

  // Find and replace, go to line.
  await tab(page, 'src/app.js').locator('[role="tab"]').click();
  await shown(page, 'src/app.js');
  await page.locator('#h5-editor-text .cm-content').click();
  await page.keyboard.press(`${mod}+f`);
  await page.locator('.cm-search input[name="search"]').fill('name');
  await page.locator('.cm-search input[name="replace"]').fill('item');
  await page.locator('.cm-search button[name="next"]').click();
  await shot(page, 'editor-find.png');
  await page.locator('.cm-search button[name="replaceAll"]').click();
  assert.match(await textOf(page), /const items = \[/);
  await page.keyboard.press('Escape');
  await page.locator('.cm-search').waitFor({ state: 'detached', ...WAIT });
  assert.equal(await page.locator('#h5-editor-page .h5-layer').count(), 1, 'Escape closed the find panel, not the app');
  await page.locator('#h5-editor-text .cm-content').click();
  await page.keyboard.press('Control+g');
  await page.locator('.cm-gotoLine input, .cm-dialog input').fill('6');
  await page.keyboard.press('Enter');
  await page.locator('#h5-editor-position', { hasText: 'Ln 6' }).waitFor(WAIT);

  // The tab menu and a close with unsaved text.
  await tab(page, 'src/app.js').click({ button: 'right' });
  await page.locator('#h5-editor-tab-menu [data-action="close"]').click();
  await page.locator('#h5-confirm').waitFor(WAIT);
  assert.match(await page.locator('#h5-confirm').textContent(), /Save the changes to this file\?.*src\/app\.js/);
  await page.locator('#h5-confirm button', { hasText: 'Cancel' }).click();
  await page.locator('#h5-confirm').waitFor({ state: 'hidden', ...WAIT });
  assert.equal(await tab(page, 'src/app.js').count(), 1);
  await tab(page, 'src/app.js').locator('.h5-editor-tab-close').click();
  await page.locator('#h5-confirm button', { hasText: "Don't save" }).click();
  await until(async () => (await tab(page, 'src/app.js').count()) === 0, 'closed without saving');
  assert.equal(world.tasks['local:1'].get('src/app.js'), APP_JS);
  await tab(page, 'README.md').click({ button: 'middle' });
  await until(async () => (await tabs(page)).length === 1, 'a middle click closes');

  // Changes on disk: a clean file is read again, an edited one asks.
  await shown(page, 'src/greet.js');
  world.write('local:1', 'src/greet.js', 'export const greet = 1;\n');
  await until(async () => (await textOf(page)).includes('greet = 1'), 'reloaded in place');
  await page.locator('.h5-editor-reloaded').waitFor(WAIT);
  await atEnd(page);
  await page.keyboard.type('mine');
  world.write('local:1', 'src/greet.js', 'export const greet = 2;\n');
  await page.locator('#h5-editor-disk[data-disk="changed"]').waitFor(WAIT);
  await shot(page, 'editor-disk-change.png');
  assert.match(await textOf(page), /mine/);

  // The conflict dialog: Cancel, Compare, Reload, Overwrite.
  await page.keyboard.press(`${mod}+s`);
  await page.locator('#h5-editor-conflict').waitFor(WAIT);
  await shot(page, 'editor-conflict.png');
  await page.locator('#h5-editor-conflict-cancel').click();
  await page.locator('#h5-editor-conflict').waitFor({ state: 'hidden', ...WAIT });
  await page.keyboard.press(`${mod}+s`);
  assert.ok((await page.locator('#h5-editor-conflict-overwrite').getAttribute('class')).includes('MuiButton-colorError'), 'Overwrite in the error colour');
  await page.locator('#h5-editor-conflict-compare').click();
  await page.locator('#h5-editor-compare .cm-mergeView').waitFor(WAIT);
  await shot(page, 'editor-compare.png');
  // The compare view takes the focus, Escape closes it (not the app) and the focus goes back to the editor.
  const focusOn = expression => page.waitForFunction(expression, null, WAIT);
  await focusOn(() => document.activeElement && document.activeElement.id === 'h5-editor-compare-close');
  await page.keyboard.press('Escape');
  await page.locator('#h5-editor-compare').waitFor({ state: 'detached', ...WAIT });
  await focusOn(() => Boolean(document.activeElement && document.activeElement.closest('#h5-editor-text .cm-content')));
  assert.equal(await page.locator('#h5-editor-page .h5-layer').count(), 1, 'Escape closed the compare view, not the app');
  await page.keyboard.press(`${mod}+s`);
  await page.locator('#h5-editor-conflict-compare').click();
  await page.locator('#h5-editor-compare .cm-mergeView').waitFor(WAIT);
  await page.locator('#h5-editor-compare-overwrite').click();
  await until(() => /greet = 1;\nmine/.test(world.tasks['local:1'].get('src/greet.js')), 'Overwrite wrote mine');
  await atEnd(page);
  await page.keyboard.type('again');
  world.write('local:1', 'src/greet.js', 'theirs\n');
  await page.keyboard.press(`${mod}+s`);
  await page.locator('#h5-editor-conflict-reload').click();
  await until(async () => (await textOf(page)).trim() === 'theirs', 'Reload from disk');
  assert.equal(world.tasks['local:1'].get('src/greet.js'), 'theirs\n');
  // Deleted on disk: the text stays and saving creates the file again.
  world.remove('local:1', 'src/greet.js');
  await page.locator('#h5-editor-disk[data-disk="deleted"]').waitFor(WAIT);
  await page.keyboard.press(`${mod}+s`);
  await until(() => world.tasks['local:1'].get('src/greet.js') === 'theirs\n', 'saved again');
  // Read only.
  world.denied.add('src/greet.js');
  await atEnd(page);
  await page.keyboard.type('x');
  await page.keyboard.press(`${mod}+s`);
  await page.getByText('You have no permission to write this file. Your text is kept.').waitFor(WAIT);
  assert.match(await textOf(page), /x$/);
  world.denied.clear();
  await page.keyboard.press(`${mod}+s`);
  await until(() => world.tasks['local:1'].get('src/greet.js').endsWith('x'), 'saved after all');

  // Auto save: off by default, on by the shared choice.
  await atEnd(page);
  await page.keyboard.type('y');
  assert.equal(await state(page), 'Unsaved changes');
  await page.evaluate(() => window.TAPageState.set('h5-editor-autosave', true));
  await page.keyboard.type('z');
  await until(() => world.tasks['local:1'].get('src/greet.js').endsWith('xyz'), 'auto saved one second after the last change').catch(async error => {
    console.log(JSON.stringify({ file: world.tasks['local:1'].get('src/greet.js'), text: await textOf(page), state: await state(page), disk: await page.locator('#h5-editor-disk').count(), auto: await page.evaluate(() => window.TAPageState.get('h5-editor-autosave')), requests: world.requests.slice(-8) }));
    throw error;
  });
  await page.evaluate(() => window.TAPageState.set('h5-editor-autosave', false));

  // The Files panel: new file and folder, names checked, rename, move, drag, delete with Undo and the confirmation.
  await page.locator('#h5-editor-new-file').click();
  await page.locator('#h5-editor-name').fill('README.md');
  assert.equal(await page.locator('.h5-editor-name-error').textContent(), 'This name is already taken');
  await page.locator('#h5-editor-name').fill('a/b');
  assert.equal(await page.locator('.h5-editor-name-error').textContent(), 'A name cannot contain /');
  await page.locator('#h5-editor-name').fill('new.js');
  await page.keyboard.press('Enter');
  await shown(page, 'new.js');
  await page.locator('#h5-editor-new-folder').click();
  await page.locator('#h5-editor-name').fill('docs');
  await page.keyboard.press('Enter');
  await row(page, 'docs').waitFor(WAIT);
  await atEnd(page);
  await page.keyboard.type('unsaved');
  await row(page, 'new.js').click();
  await page.keyboard.press('F2');
  await page.locator('#h5-editor-name').fill('renamed.js');
  await page.keyboard.press('Enter');
  await shown(page, 'renamed.js');
  assert.match(await textOf(page), /unsaved/, 'the unsaved text moved with the file');
  await row(page, 'renamed.js').dragTo(row(page, 'docs'));
  await shown(page, 'docs/renamed.js');
  assert.ok(world.tasks['local:1'].has('docs/renamed.js'));
  await row(page, 'docs/renamed.js').click({ button: 'right' });
  await shot(page, 'editor-tree-menu.png');
  await page.locator('#h5-editor-tree-menu [data-action="move"]').click();
  await page.locator('#h5-editor-move .h5-editor-folder[data-path="src"]').click();
  await page.locator('#h5-editor-move-confirm').click();
  await shown(page, 'src/renamed.js');
  await page.locator('#h5-editor-move').waitFor({ state: 'detached', ...WAIT });
  await page.keyboard.press(`${mod}+s`);
  await until(() => world.tasks['local:1'].get('src/renamed.js') === 'unsaved', 'saved under the new name');
  await row(page, 'src/renamed.js').click({ button: 'right' });
  await page.locator('#h5-editor-tree-menu [data-action="delete"]').click();
  await until(() => !world.tasks['local:1'].has('src/renamed.js'), 'deleted to the trash');
  await page.locator('#h5-editor-disk[data-disk="deleted"]').waitFor(WAIT);
  await page.getByRole('button', { name: 'Undo' }).last().click();
  await until(() => world.tasks['local:1'].has('src/renamed.js'), 'restored');
  await page.locator('#h5-editor-disk').waitFor({ state: 'detached', ...WAIT });
  world.trashTooLarge = true;
  await row(page, 'src/renamed.js').click();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Backspace' : 'Delete');
  await page.locator('#h5-confirm').waitFor(WAIT);
  assert.match(await page.locator('#h5-confirm').textContent(), /Delete this file for good\?/);
  await page.locator('#h5-confirm button', { hasText: 'Delete' }).click();
  await until(() => !world.tasks['local:1'].has('src/renamed.js'), 'deleted for good');
  world.trashTooLarge = false;
  // Hidden files.
  assert.equal(await row(page, '.env.sample').count(), 0);
  await page.locator('#h5-editor-hidden').check();
  await row(page, '.env.sample').waitFor(WAIT);
  await page.locator('#h5-editor-tree-collapse').click();
  await until(async () => (await row(page, 'src/app.js').count()) === 0, 'collapsed');

  // Quick open with a line, Back and forward.
  // Notices of the steps above would cover the field in the screenshot.
  for (const close of await page.locator('.h5-notice-close').all()) await close.click().catch(() => {});
  await page.locator('.h5-notice').first().waitFor({ state: 'detached', ...WAIT }).catch(() => {});
  await page.keyboard.press(`${mod}+p`);
  await page.locator('#h5-editor-quick-input').fill('apjs:7');
  await page.locator('#h5-editor-quick-list [data-path="src/app.js"]').waitFor(WAIT);
  await shot(page, 'editor-quick-open.png');
  await page.keyboard.press('Enter');
  await shown(page, 'src/app.js');
  await page.locator('#h5-editor-position', { hasText: 'Ln 7' }).waitFor(WAIT);
  await page.keyboard.press(`${mod}+p`);
  // Enter right after typing, while the search still runs and the list still shows the earlier answer (which lists the wanted file too): it opens
  // the first result of what was typed. The answer is held back so that this is so on every machine.
  const slow = url => url.pathname.endsWith('/names') && url.searchParams.get('q') === 'text';
  await page.route(slow, async route => { await new Promise(resolve => setTimeout(resolve, 800)); await route.fallback(); });
  await page.locator('#h5-editor-quick-list [role="option"]').first().waitFor(WAIT);
  await page.locator('#h5-editor-quick-input').fill('text:2');
  await page.keyboard.press('Enter');
  await shown(page, 'src/util/text.py');
  await page.locator('#h5-editor-quick').waitFor({ state: 'detached', ...WAIT });
  await page.unroute(slow);
  await page.keyboard.press('Alt+ArrowLeft');
  await shown(page, 'src/app.js');
  await page.locator('#h5-editor-position', { hasText: 'Ln 7' }).waitFor(WAIT);
  await page.keyboard.press('Alt+ArrowRight');
  await shown(page, 'src/util/text.py');

  // The side bar: hidden with Mod+B, resized with the keyboard, kept in the shared state.
  await page.keyboard.press(`${mod}+b`);
  await page.locator('#h5-editor-side').waitFor({ state: 'detached', ...WAIT });
  await page.keyboard.press(`${mod}+b`);
  await page.locator('#h5-editor-resize').focus();
  await page.keyboard.press('ArrowRight');
  await until(() => world.keys()['h5-editor-layout'] && world.keys()['h5-editor-layout'].w === 276, 'the width is kept');
  await page.locator('#h5-editor-wrap').click();
  await until(() => world.keys()['h5-editor-wrap'] === true, 'word wrap is kept');

  // State restored after a reload and the same on a second page.
  const open = await tabs(page);
  await until(() => open.every(file => { const value = world.keys()[`h5-editor:${HOME_ID}:1`]; return value && value.t[file] && value.t[file][0] > 0; }), 'the tabs are on the server');
  const second = await openPage(browser, world);
  await showSession(second.page, 'Sample');
  await second.page.locator('#h5-nav-editor').click();
  await until(async () => (await tabs(second.page)).join() === open.join(), 'the other page has the same tabs');
  await shown(second.page, 'src/util/text.py');
  assert.deepEqual(second.errors, []);
  await second.context.close();
  await page.reload();
  await showSession(page, 'Sample');
  await page.locator('#h5-nav-editor').click();
  await until(async () => (await tabs(page)).join() === open.join(), 'restored after a reload');

  // Another session: unsaved text asks, then the other task has its own tabs.
  await shown(page, 'src/util/text.py');
  await atEnd(page);
  await page.keyboard.type('# keep');
  // The panel covers the whole page on a computer, so the session is chosen underneath it, as a notice or another part of the page would.
  await showSession(page, 'Second', false, true);
  await page.locator('#h5-confirm').waitFor(WAIT);
  await page.locator('#h5-confirm button', { hasText: 'Save' }).last().click();
  await until(() => /# keep/.test(world.tasks['local:1'].get('src/util/text.py')), 'saved on the way out');
  await page.locator('#h5-editor-empty').waitFor(WAIT);
  assert.match(await page.locator('#h5-editor-folder').textContent(), /\/work\/second/);

  // An engine without the new capabilities: a note in quick open, permanent delete only, a check on focus.
  await showSession(page, 'Remote job', false, true);
  await page.locator('#h5-editor-folder', { hasText: '/srv/job · Lab' }).waitFor(WAIT);
  await row(page, 'remote.sh').click();
  await shown(page, 'remote.sh');
  world.write('lab:5', 'remote.sh', 'echo changed\n');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await until(async () => (await textOf(page)).includes('changed'), 'read again on focus');
  await page.keyboard.press(`${mod}+p`);
  await page.locator('#h5-editor-quick-note').waitFor(WAIT);
  await page.keyboard.press('Escape');
  assert.ok(!world.requests.some(line => /lab:5 (stat|names)/.test(line)), 'the new routes are not asked of it');
  await row(page, 'remote.sh').click({ button: 'right' });
  await page.locator('#h5-editor-tree-menu [data-action="delete"]').click();
  await page.locator('#h5-confirm').waitFor(WAIT);
  await page.locator('#h5-confirm button', { hasText: 'Cancel' }).click();

  // The other ways in: the viewer's Edit button, and the header's More menu.
  await page.locator('#h5-editor-close').click();
  await page.locator('#h5-editor-page .h5-layer').waitFor({ state: 'detached', ...WAIT });
  await showSession(page, 'Sample');
  await page.evaluate(() => window.H5UI.actions.openTreeFile('notes.txt'));
  await page.locator('#h5-design-edit').click();
  await shown(page, 'notes.txt');
  await page.locator('#h5-editor-close').click();
  await page.locator('#h5-editor-page .h5-layer').waitFor({ state: 'detached', ...WAIT });
  await page.locator('#h5-header-more').click();
  await page.locator('#h5-header-editor').click();
  await page.locator('#h5-editor-page .h5-layer').waitFor(WAIT);
  assert.deepEqual(errors, []);
  await context.close();
}

async function phone(browser) {
  const world = makeWorld();
  const { context, page, errors } = await openPage(browser, world, { phone: true });
  await showSession(page, 'Sample', true);
  await phoneGo(page, 'apps');
  await page.locator('.h5-all-apps-tile[data-id="editor"] button').first().tap();
  await page.locator('#h5-editor-empty').waitFor(WAIT);
  await page.locator('#h5-editor-drawer-button').tap();
  await row(page, 'src').tap();
  await row(page, 'src/app.js').waitFor(WAIT);
  await shot(page, 'editor-phone-drawer.png');
  await row(page, 'src/app.js').tap();
  await shown(page, 'src/app.js');
  await page.locator('#h5-editor-drawer').waitFor({ state: 'detached', ...WAIT });
  await page.locator('#h5-editor-text .cm-content').tap();
  // Headless Chromium has no on-screen keyboard: the page's own state says it is up.
  await page.evaluate(() => { document.documentElement.style.setProperty('--h5-height', '500px'); window.H5UI.set({ softKeyboard: true }); });
  await page.setViewportSize({ width: 390, height: 500 });
  await page.evaluate(() => window.H5UI.set({ softKeyboard: true }));
  await page.locator('#h5-editor-keys').waitFor(WAIT);
  const before = await textOf(page);
  await page.locator('#h5-editor-key-123').tap();
  await until(async () => (await textOf(page)) !== before, 'a bracket key types');
  await page.locator('#h5-editor-key-undo').tap();
  await until(async () => (await textOf(page)) === before, 'undo');
  await page.locator('#h5-editor-key-redo').tap();
  for (const id of ['h5-editor-key-tab', 'h5-editor-key-undo']) {
    const box = await page.locator(`#${id}`).boundingBox();
    assert.ok(box.width >= 44 && box.height >= 44, `${id} is a touch target`);
  }
  assert.equal(await page.locator('#h5-editor-key-tab').getAttribute('aria-label'), 'Tab key', 'named as the key, not as a browser tab');
  await shot(page, 'editor-phone.png');
  await page.locator('#h5-editor-save').tap();
  await until(() => world.tasks['local:1'].get('src/app.js') !== APP_JS, 'saved with the title row button');
  await page.locator('#h5-editor-file-name').tap();
  await page.locator('#h5-editor-files-menu [data-path="src/app.js"]').waitFor(WAIT);
  await page.keyboard.press('Escape');
  assert.deepEqual(errors, []);
  await context.close();
}

// The editor's inner views (quick open, a diff, the compare view) are steps of their own: the system's Back closes the view and the editor stays.
async function phoneBack(browser) {
  const open = async () => {
    const world = panelWorld();
    const opened = await openPage(browser, world, { phone: true });
    const { page } = opened;
    await showSession(page, 'Sample', true);
    await phoneGo(page, 'apps');
    await page.locator('.h5-all-apps-tile[data-id="editor"] button').first().tap();
    await page.locator('#h5-editor-empty').waitFor(WAIT);
    await page.locator('#h5-editor-drawer-button').tap();
    await row(page, 'src').tap();
    await row(page, 'src/app.js').tap();
    await shown(page, 'src/app.js');
    await page.locator('#h5-editor-drawer').waitFor({ state: 'detached', ...WAIT });
    return { ...opened, world };
  };
  const menu = async (page, action) => {
    await page.locator('#h5-editor-more').tap();
    await page.locator(`#h5-editor-more-menu [data-action="${action}"]`).tap();
  };
  const views = {
    quick: async ({ page }) => { await menu(page, 'quick'); },
    diff: async ({ page }) => {
      await menu(page, 'changes');
      await page.locator('.h5-editor-change[data-path="src/demo/Greeter.java"]').tap();
    },
    compare: async ({ page, world }) => {
      await page.locator('#h5-editor-text .cm-content').tap();
      await page.keyboard.type('mine');
      world.write('local:1', 'src/app.js', 'theirs\n');
      await page.locator('#h5-editor-disk[data-disk="changed"]').waitFor(WAIT);
      await page.locator('#h5-editor-disk-compare').tap();
    },
  };
  for (const [name, show] of Object.entries(views)) {
    const run = await open();
    const { context, page, errors } = run;
    await show(run);
    await page.locator(`#h5-editor-${name}`).waitFor(WAIT);
    await new Promise(resolve => setTimeout(resolve, 500)); // the history entry of the step is pushed
    await page.goBack();
    await new Promise(resolve => setTimeout(resolve, 800));
    assert.equal(await page.locator(`#h5-editor-${name}`).count(), 0, `${name}: Back closes the view`);
    assert.ok(await page.locator('#h5-editor-page .h5-layer').isVisible(), `${name}: the editor stays`);
    // The next Back is the editor's.
    if (name !== 'compare') {
      await page.goBack();
      await page.locator('#h5-editor-page .h5-layer').waitFor({ state: 'hidden', ...WAIT });
    }
    assert.deepEqual(errors, []);
    await context.close();
  }
}

async function chinese(browser) {
  const world = makeWorld();
  const { context, page, errors } = await openPage(browser, world);
  await context.addCookies([{ name: 'ta-lang', value: 'zh', url: ORIGIN }]);
  await page.evaluate(() => localStorage.setItem('ta-lang', 'zh'));
  await page.reload();
  await showSession(page, 'Sample');
  await page.locator('#h5-nav-editor').click();
  await row(page, 'README.md').click();
  await shown(page, 'README.md');
  await page.locator('#h5-editor-title', { hasText: '\u7f16\u8f91\u5668' }).waitFor(WAIT);
  await page.locator('#h5-editor-text .cm-content').click();
  await page.keyboard.press(`${mod}+f`);
  await page.locator('.cm-search button[name="next"]', { hasText: '\u4e0b\u4e00\u4e2a' }).waitFor(WAIT);
  await shot(page, 'editor-zh.png');
  assert.deepEqual(errors, []);
  await context.close();
}

const MAIN_JAVA = `package demo;

public class Main {
    public static void main(String[] args) {
        Greeter greeter = new Greeter("Ada");
        System.out.println(greeter.greet());
    }
}
`;
const GREETER_JAVA = `package demo;

public class Greeter {
    private final String name;

    public Greeter(String name) {
        this.name = name;
    }

    public String greet() {
        return "Hello " + name;
    }
}
`;
function panelWorld() {
  const world = makeWorld();
  world.write('local:1', 'src/demo/Main.java', MAIN_JAVA);
  world.write('local:1', 'src/demo/Greeter.java', GREETER_JAVA);
  world.head = new Map(world.tasks['local:1']);
  world.head.set('src/demo/Greeter.java', GREETER_JAVA.replace('Hello ', 'Hi '));
  world.head.set('gone.txt', 'removed\n');
  world.write('local:1', 'fresh.md', '# fresh\n');
  world.definitions = [{ path: 'src/demo/Greeter.java', line: 10, column: 19, end_column: 24, kind: 'method', name: 'greet' }];
  return world;
}
const panelTab = (page, id) => page.locator(`.h5-editor [data-panel="${id}"], #h5-editor-drawer [data-panel="${id}"]`);
const selected = async page => (await page.locator('#h5-editor-position').textContent()).match(/\((\d+) selected\)/)?.[1] || '0';

async function panels(browser) {
  const world = panelWorld();
  const { context, page, errors } = await openPage(browser, world);
  const files = world.tasks['local:1'];
  await showSession(page, 'Sample');
  await page.locator('#h5-nav-editor').click();
  await page.locator('#h5-editor-empty').waitFor(WAIT);
  // The count of changed files is on the tab before the panel is opened.
  await until(async () => (await panelTab(page, 'changes').locator('.h5-editor-badge').textContent().catch(() => '')) === '3', 'the count');

  // Search, from the keyboard.
  await page.keyboard.press(`${mod}+Shift+f`);
  await page.locator('#h5-editor-search-input').waitFor(WAIT);
  await until(() => page.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Search in files'), 'the field has the focus');
  await page.keyboard.type('name');
  await page.locator('#h5-editor-search-summary', { hasText: /Results: \d+\. Files: \d+\./ }).waitFor(WAIT).catch(async () => { throw new Error(await page.locator('#h5-editor-search-summary').textContent()); });
  await page.locator('#h5-editor-search-case').click();
  await page.locator('.h5-editor-search-file[data-path="src/app.js"] .h5-editor-search-match').first().click();
  await shown(page, 'src/app.js');
  await until(async () => (await selected(page)) === '4', 'the match is selected');
  await page.locator('#h5-editor-search-filters').click();
  await page.locator('#h5-editor-search-include').fill('src/**');
  await page.locator('#h5-editor-search-replace-toggle').click();
  await page.locator('#h5-editor-search-replace').fill('label');
  await page.locator('.h5-editor-search-match ins').first().waitFor(WAIT);
  await shot(page, 'computer-search.png');
  await page.locator('#h5-editor-search-regex').click();
  await page.locator('#h5-editor-search-input').fill('(');
  await page.locator('#h5-editor-search-summary', { hasText: 'This is not a valid regular expression' }).waitFor(WAIT);
  await page.locator('#h5-editor-search-input').fill('name');
  await page.locator('#h5-editor-search-results .h5-editor-search-file').first().waitFor(WAIT);
  await page.locator('#h5-editor-search-regex').click();

  // Replace in all: confirmed, then undone.
  const before = new Map(files);
  await page.locator('#h5-editor-search-replace-all:not([disabled])').click();
  await page.locator('#h5-confirm').waitFor(WAIT);
  assert.match(await page.locator('#h5-confirm').textContent(), /Replace in all these files\?Matches to replace: \d+\. Files: 3\./);
  await shot(page, 'computer-replace-confirm.png');
  await page.locator('#h5-confirm button', { hasText: 'Replace' }).click();
  await until(() => /label/.test(files.get('src/demo/Greeter.java')) && /label/.test(files.get('src/app.js')), 'replaced');
  await page.locator('#h5-editor-search-summary', { hasText: 'No results' }).waitFor(WAIT);
  await until(async () => /label/.test(await textOf(page)), 'the open file was read again');
  await page.getByRole('button', { name: 'Undo' }).last().click();
  await until(() => files.get('src/app.js') === before.get('src/app.js') && files.get('src/demo/Greeter.java') === before.get('src/demo/Greeter.java'), 'undone');

  // Replace in one file, with unsaved text in it: asked first.
  await page.locator('.h5-editor-search-file[data-path="src/app.js"] .h5-editor-search-replace-file:not([disabled])').waitFor(WAIT);
  await atEnd(page);
  await page.keyboard.type('// name');
  await page.locator('.h5-editor-search-file[data-path="src/app.js"] .h5-editor-search-replace-file').click();
  await page.locator('#h5-confirm button', { hasText: 'Replace' }).click();
  await page.locator('#h5-confirm', { hasText: 'Save the changes' }).waitFor(WAIT);
  await page.locator('#h5-confirm button', { hasText: 'Cancel' }).click();
  await page.locator('#h5-confirm').waitFor({ state: 'hidden', ...WAIT });
  assert.equal(files.get('src/app.js'), before.get('src/app.js'), 'nothing was written');
  await page.locator('.h5-editor-search-file[data-path="src/app.js"] .h5-editor-search-replace-file').click();
  await page.locator('#h5-confirm button', { hasText: 'Replace' }).click();
  await page.locator('#h5-confirm button', { hasText: 'Save' }).last().click();
  await until(() => /\/\/ label/.test(files.get('src/app.js')), 'saved, then replaced');
  assert.equal(files.get('src/demo/Greeter.java'), before.get('src/demo/Greeter.java'));

  // Changes and a diff.
  await panelTab(page, 'changes').click();
  await page.locator('#h5-editor-branch', { hasText: 'main' }).waitFor(WAIT);
  await until(async () => (await page.locator('.h5-editor-change').count()) === 4, 'the changed files');
  assert.deepEqual(await page.locator('.h5-editor-change').evaluateAll(nodes => nodes.map(node => `${node.dataset.status} ${node.dataset.path}`)),
    ['untracked fresh.md', 'deleted gone.txt', 'modified src/app.js', 'modified src/demo/Greeter.java']);
  await page.locator('.h5-editor-change[data-path="src/demo/Greeter.java"]').click();
  await page.locator('#h5-editor-diff .cm-mergeView').waitFor(WAIT);
  await page.waitForFunction(() => document.querySelectorAll('#h5-editor-diff .cm-line span').length > 3, null, WAIT);
  assert.match(await page.locator('#h5-editor-diff .cm-mergeView').textContent(), /Hi .*Hello /s);
  await shot(page, 'computer-changes-diff.png');
  await page.keyboard.press('Escape');
  await page.locator('#h5-editor-diff').waitFor({ state: 'detached', ...WAIT });
  assert.equal(await page.locator('#h5-editor-page .h5-layer').count(), 1, 'Escape closed the diff, not the app');
  await page.locator('.h5-editor-change[data-path="gone.txt"]').click();
  await page.locator('#h5-editor-diff', { hasText: 'Deleted' }).waitFor(WAIT);
  assert.equal(await page.locator('#h5-editor-diff-open').count(), 0);
  await page.locator('.h5-editor-change[data-path="fresh.md"]').click();
  await page.locator('#h5-editor-diff-open').click();
  await shown(page, 'fresh.md');

  // Go to Definition: the menu, F12, Mod+click; Back returns.
  await page.keyboard.press(`${mod}+p`);
  await page.locator('#h5-editor-quick-input').fill('Main.java');
  await page.locator('#h5-editor-quick-list [data-path="src/demo/Main.java"]').click();
  await shown(page, 'src/demo/Main.java');
  await page.locator('#h5-editor-definition').waitFor(WAIT);
  const call = page.locator('#h5-editor-text .cm-line', { hasText: 'greeter.greet()' });
  await call.getByText('greet', { exact: true }).click().catch(() => call.click());
  await shot(page, 'computer-java-before.png');
  await page.keyboard.press('F12');
  await shown(page, 'src/demo/Greeter.java');
  await until(async () => (await selected(page)) === '5', 'the name is selected');
  assert.equal(world.asked[0].path, 'src/demo/Main.java');
  assert.equal(world.asked[0].line, 6);
  await shot(page, 'computer-java-jump.png');
  await page.locator('#h5-editor-back').click();
  await shown(page, 'src/demo/Main.java');
  await page.locator('#h5-editor-position', { hasText: 'Ln 6' }).waitFor(WAIT);
  await page.locator('#h5-editor-text .cm-line', { hasText: 'new Greeter' }).click({ modifiers: [mod] });
  await shown(page, 'src/demo/Greeter.java');
  assert.equal(world.asked[1].line, 5);
  // Several definitions are offered; none is said.
  world.definitions = [world.definitions[0], { path: 'src/demo/Main.java', line: 3, column: 14, end_column: 18, kind: 'class', name: 'Main' }];
  await page.keyboard.press('Alt+ArrowLeft');
  await shown(page, 'src/demo/Main.java');
  await page.locator('#h5-editor-definition').click();
  await page.locator('#h5-editor-definitions [data-line="3"]').click();
  await page.locator('#h5-editor-position', { hasText: 'Ln 3' }).waitFor(WAIT);
  world.definitions = [];
  await page.locator('#h5-editor-more').click();
  await page.locator('#h5-editor-more-menu [data-action="definition"]').click();
  await page.getByText('No definition found in the sources of this folder').waitFor(WAIT);
  assert.deepEqual(errors, []);
  await context.close();
}

async function panelsPhone(browser) {
  const world = panelWorld();
  const { context, page, errors } = await openPage(browser, world, { phone: true });
  await showSession(page, 'Sample', true);
  await phoneGo(page, 'apps');
  await page.locator('.h5-all-apps-tile[data-id="editor"] button').first().tap();
  await page.locator('#h5-editor-empty').waitFor(WAIT);
  const menu = async action => {
    await page.locator('#h5-editor-more').tap();
    await page.locator(`#h5-editor-more-menu [data-action="${action}"]`).tap();
  };
  await menu('search-files');
  await page.locator('#h5-editor-drawer #h5-editor-search-input').fill('name');
  await page.locator('#h5-editor-search-replace-toggle').tap();
  await page.locator('#h5-editor-search-replace').fill('label');
  await page.locator('.h5-editor-search-match ins').first().waitFor(WAIT);
  await shot(page, 'phone-search.png');
  await page.locator('#h5-editor-search-replace-all:not([disabled])').tap();
  await page.locator('#h5-confirm').waitFor(WAIT);
  await shot(page, 'phone-replace-confirm.png');
  await page.locator('#h5-confirm button', { hasText: 'Cancel' }).tap();
  await page.locator('#h5-confirm').waitFor({ state: 'hidden', ...WAIT });
  await page.locator('.h5-editor-search-file[data-path="src/demo/Greeter.java"] .h5-editor-search-match').first().tap();
  await shown(page, 'src/demo/Greeter.java');
  await page.locator('#h5-editor-drawer').waitFor({ state: 'detached', ...WAIT });

  await menu('changes');
  await page.locator('#h5-editor-drawer .h5-editor-change').first().waitFor(WAIT);
  await shot(page, 'phone-changes.png');
  await page.locator('.h5-editor-change[data-path="src/demo/Greeter.java"]').tap();
  await page.locator('#h5-editor-diff .cm-deletedChunk').waitFor(WAIT);
  await shot(page, 'phone-diff.png');
  await page.locator('#h5-editor-diff-close').tap();

  await page.locator('#h5-editor-drawer-button').tap();
  await panelTab(page, 'files').tap();
  // The tree may have opened the folders of the active file by itself.
  await row(page, 'src').waitFor(WAIT);
  await new Promise(resolve => setTimeout(resolve, 500));
  if (!await row(page, 'src/demo').isVisible()) await row(page, 'src').tap();
  if (!await row(page, 'src/demo/Main.java').isVisible()) await row(page, 'src/demo').tap();
  await row(page, 'src/demo/Main.java').tap();
  await shown(page, 'src/demo/Main.java');
  await page.locator('#h5-editor-text .cm-line', { hasText: 'greeter.greet()' }).tap();
  await shot(page, 'phone-java-before.png');
  await page.locator('#h5-editor-definition').tap();
  await shown(page, 'src/demo/Greeter.java');
  await page.waitForFunction(() => /Ln 10/.test(document.getElementById('h5-editor-position')?.textContent), null, WAIT);
  await shot(page, 'phone-java-jump.png');
  await page.locator('#h5-editor-back').tap();
  await shown(page, 'src/demo/Main.java');
  assert.deepEqual(errors, []);
  await context.close();
}

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    const only = process.env.EDITOR_PART;
    for (const [name, run] of [['computer', computer], ['phone', phone], ['phone-back', phoneBack], ['chinese', chinese], ['panels', panels], ['panels-phone', panelsPhone]]) {
      if (only && only !== name) continue;
      await run(browser);
      console.log(`ok ${name}`);
    }
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

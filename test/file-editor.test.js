// The pure parts of the Editor app (scripts/h5-shell/editor-*.mjs; docs/design/file-editor.md): tabs, names, quick open, indentation, changes on disk,
// Back and forward, the language of a file, the state kept on the server with its merge, and the workspace against a small file server in memory.
const test = require('node:test');
const assert = require('node:assert/strict');
const merge = require('../services/page-state-merge');

const load = name => import(`../scripts/h5-shell/${name}`);
const NONE = { stat: false, names: false, trash: false, search: false, git: false, java: false };
const paths = model => model.tabs.map(tab => tab.path);

test('tabs: a preview tab is replaced until it is edited or kept', async () => {
  const { emptyTabs, openTab, keepTab, closeTabs, othersOf, savedOf, renameTabs, MAX_TABS } = await load('editor-model.mjs');
  let model = openTab(emptyTabs(), 'a.js', { preview: true });
  model = openTab(model, 'b.js', { preview: true });
  assert.deepEqual(paths(model), ['b.js'], 'the next preview takes its place');
  model = openTab(keepTab(model, 'b.js'), 'c.js', { preview: true });
  assert.deepEqual(paths(model), ['b.js', 'c.js']);
  model = openTab(model, 'd.js', { preview: true, dirty: path => path === 'c.js' });
  assert.deepEqual(paths(model), ['b.js', 'c.js', 'd.js'], 'a preview with unsaved text stays');
  assert.equal(model.active, 'd.js');
  assert.deepEqual(othersOf(model, 'b.js'), ['c.js', 'd.js']);
  assert.deepEqual(savedOf(model, path => path === 'c.js'), ['b.js', 'd.js']);
  model = closeTabs(model, ['d.js']);
  assert.ok(paths(model).includes(model.active));
  assert.deepEqual(paths(renameTabs(model, 'c.js', 'dir/c.js')), ['b.js', 'dir/c.js']);
  for (let i = 0; i < MAX_TABS + 5; i += 1) model = openTab(model, `f${i}.js`);
  assert.equal(model.tabs.length, MAX_TABS);
});

test('names, paths, quick open text, indentation and the changed range', async () => {
  const util = await load('editor-util.mjs');
  assert.equal(util.parentOf('a/b/c.js'), 'a/b');
  assert.equal(util.joinPath('', 'x'), 'x');
  assert.equal(util.movedPath('a/b/c', 'a/b', 'z'), 'z/c');
  assert.equal(util.isInside('ab/c', 'a'), false);
  assert.equal(util.nameProblem('  ', []), 'Enter a name');
  assert.equal(util.nameProblem('a/b', []), 'A name cannot contain /');
  assert.equal(util.nameProblem('..', []), 'This name is not allowed');
  assert.equal(util.nameProblem('a.js', ['a.js']), 'This name is already taken');
  assert.equal(util.nameProblem('\u4e2d\u6587.md', ['a.js']), '');
  assert.deepEqual(util.parseQuery('app.js:12:3'), { query: 'app.js', line: 12, column: 3 });
  assert.deepEqual(util.parseQuery('app'), { query: 'app', line: null, column: null });
  assert.deepEqual(util.fuzzyFilter(['src/app.js', 'docs/a.md'], 'apjs', 5), ['src/app.js']);
  assert.deepEqual(util.detectIndent('a\n\tb\n\tc\n'), { tabs: true, width: util.detectIndent('\tb').width });
  assert.deepEqual(util.detectIndent('a {\n    b\n        c\n    d\n}\n'), { tabs: false, width: 4 });
  assert.deepEqual(util.textChange('hello world', 'hello there world'), { from: 6, to: 6, insert: 'there ' });
  assert.equal(util.textChange('same', 'same'), null);
});

test('changes on disk: reload a clean file, warn about an edited one, keep a deleted one', async () => {
  const { diffStat } = await load('editor-util.mjs');
  const doc = (path, more) => ({ path, revision: 'r1', dirty: false, disk: null, seen: null, ...more });
  const file = (path, revision, exists = true) => ({ path, exists, type: 'file', revision });
  assert.deepEqual(diffStat([doc('a')], [file('a', 'r1')]), []);
  assert.deepEqual(diffStat([doc('a')], [file('a', 'r2')]).map(c => c.action), ['reload']);
  assert.deepEqual(diffStat([doc('a', { dirty: true })], [file('a', 'r2')]).map(c => c.action), ['changed']);
  assert.deepEqual(diffStat([doc('a')], [file('a', null, false)]).map(c => c.action), ['deleted']);
});

test('Back and forward between the places jumped to', async () => {
  const { createHistory } = await load('editor-model.mjs');
  const history = createHistory();
  const at = (path, line = 1) => ({ path, line, column: 1 });
  history.go(at('a'), at('b'));
  history.go(at('b', 5), at('c'));
  assert.equal(history.canForward(), false);
  assert.equal(history.back(at('c', 9)).path, 'b');
  assert.equal(history.back(at('b', 5)).path, 'a');
  assert.equal(history.canBack(), false);
  assert.equal(history.forward(at('a')).line, 5);
  history.rename('c', 'd');
  assert.equal(history.forward(at('b')).path, 'd');
});

test('the language of a file comes from the page table of file kinds, and every one has a loader or is plain', async () => {
  const { editorLanguageOf } = await load('file-kinds.mjs');
  const { hasLanguage } = await load('editor-languages.mjs');
  const expected = {
    'a.ts': 'typescript', 'a.tsx': 'tsx', 'a.jsx': 'jsx', 'a.proto': 'protobuf', 'a.toml': 'toml', 'a.py': 'python', 'a.java': 'java', 'a.go': 'go',
    'a.rs': 'rust', 'Dockerfile': 'dockerfile', 'a.sh': 'bash', 'a.kt': 'kotlin', 'a.swift': 'swift', 'a.json': 'json', 'a.md': 'markdown', 'a.yml': 'yaml', 'a.sql': 'sql',
  };
  for (const [file, language] of Object.entries(expected)) {
    assert.equal(editorLanguageOf(file), language, file);
    assert.equal(hasLanguage(language), true, language);
  }
});

test('the shared open files: what a page changed is written, and two devices lose nothing', async () => {
  const { decodeTabs, encodeTabs, taskKey, decodeLayout, SIDE_DEFAULT } = await load('editor-shared.mjs');
  const { emptyTabs, openTab, closeTabs } = await load('editor-model.mjs');
  const key = taskKey('ABCD-1', 7);
  assert.equal(key, 'h5-editor:abcd-1:7');
  assert.equal(taskKey(null, 7), null);
  const one = openTab(openTab(emptyTabs(), 'a.js'), 'b.js', { preview: true });
  const first = encodeTabs(undefined, emptyTabs(), one, 1000);
  assert.deepEqual(decodeTabs(first), { tabs: [{ path: 'a.js', preview: false }, { path: 'b.js', preview: true }], active: 'b.js' });
  assert.equal(encodeTabs(first, one, one, 2000), null, 'nothing changed');
  // Device 1 opens c.js while device 2, from the same start, closes a.js.
  const left = encodeTabs(first, one, openTab(one, 'c.js'), 3000);
  const right = encodeTabs(first, one, closeTabs(one, ['a.js']), 4000);
  const state = value => ({ recent: {}, keys: { [key]: { value, at: 1, by: '' } } });
  const a = merge.merge(state(left), state(right), 5000).state.keys[key].value;
  const b = merge.merge(state(right), state(left), 5000).state.keys[key].value;
  assert.deepEqual(a, b, 'both sides reach the same value');
  assert.deepEqual(decodeTabs(a).tabs.map(tab => tab.path), ['b.js', 'c.js']);
  assert.equal(merge.merge(state(a), state(left), 5000).changed, false, 'an older copy does not reopen a closed file');
  // Only the newest tasks are kept.
  const keys = {};
  for (let i = 1; i <= 20; i += 1) keys[`h5-editor:abcd-1:${i}`] = { value: first, at: i, by: '' };
  const kept = Object.keys(merge.merge({ recent: {}, keys: {} }, { recent: {}, keys }, 100).state.keys);
  assert.equal(kept.length, 12);
  assert.ok(kept.includes('h5-editor:abcd-1:20') && !kept.includes('h5-editor:abcd-1:1'));
  // A moved task keeps its open files under its new name.
  const moved = merge.merge(state(first), { recent: {}, keys: {}, moves: { 'ABCD-1|7': { to_instance: 'EF-2', to_task: '3', at: 10, by: '' } } }, 100).state.keys;
  assert.deepEqual(Object.keys(moved), ['h5-editor:ef-2:3']);
  assert.deepEqual(decodeLayout(undefined), { width: SIDE_DEFAULT, shown: true });
  assert.deepEqual(decodeLayout({ w: 9999, s: false }), { width: 480, shown: false });
});

// A file API in memory, with the revisions and errors of services/task-files.js.
function fakeFiles(initial, { stat = true, trash = true } = {}) {
  const files = new Map(Object.entries(initial).map(([path, content]) => [path, { content, rev: 1 }]));
  const bin = new Map();
  const fail = (code, status = 400, data = { error: code }) => { throw Object.assign(new Error(code), { status, data }); };
  const api = async (method, url, body) => {
    const [route, query] = url.replace('/base', '').split('?');
    const path = query ? new URLSearchParams(query).get('path') : null;
    if (route === '/content' && method === 'GET') {
      if (!files.has(path)) fail('FILE_NOT_FOUND', 404);
      const file = files.get(path);
      return { path, content: file.content, revision: `r${file.rev}`, eol: '\n', bom: false };
    }
    if (route === '/content') {
      const file = files.get(body.path);
      if (!file) fail('FILE_NOT_FOUND', 404);
      if (!body.force && body.revision !== `r${file.rev}`) fail('FILE_CONFLICT', 409);
      files.set(body.path, { content: body.content, rev: file.rev + 1 });
      return { revision: `r${file.rev + 1}` };
    }
    if (route === '/stat') {
      if (!stat) fail('HTTP 404', 404, null);
      return { files: body.paths.map(item => (files.has(item) ? { path: item, exists: true, type: 'file', revision: `r${files.get(item).rev}` } : { path: item, exists: false })) };
    }
    if (method === 'POST' && route === '') { if (files.has(body.path)) fail('FILE_EXISTS', 409); if (body.type === 'file') files.set(body.path, { content: '', rev: 1 }); return {}; }
    if (method === 'PATCH') { files.set(body.newPath, files.get(body.path)); files.delete(body.path); return {}; }
    if (method === 'DELETE') {
      if (body.trash && !trash) fail('TRASH_TOO_LARGE', 413);
      bin.set('t1', [body.path, files.get(body.path)]);
      files.delete(body.path);
      return body.trash ? { trash_id: 't1' } : {};
    }
    if (route === '/restore') { const [name, file] = bin.get(body.trash_id); files.set(name, file); return {}; }
    return fail('UNKNOWN', 404);
  };
  const write = (path, content) => files.set(path, { content, rev: (files.get(path)?.rev || 0) + 1 });
  return { api, files, write };
}
async function workspaceOn(server, { capabilities = null } = {}) {
  const { createWorkspace } = await load('editor-workspace.mjs');
  const kept = new Map();
  const store = { get: name => kept.get(name), set: (name, value) => kept.set(name, value) };
  const ws = createWorkspace({ target: { key: 'k', base: '/base', capabilities }, sharedKey: 'h5-editor:x:1', api: server.api, store });
  return { ws, kept };
}
const type = (ws, path, text) => { const doc = ws.doc(path); ws.update(doc, doc.state.update({ changes: { from: doc.state.doc.length, insert: text } }).state, true); };

test('the workspace saves, meets a conflict, overwrites, and reloads a clean file that changed on disk', async () => {
  const server = fakeFiles({ 'a.js': 'one\n', 'b.js': 'two\n' });
  const { ws, kept } = await workspaceOn(server);
  await ws.open('a.js', { preview: true });
  assert.equal(ws.isDirty('a.js'), false);
  type(ws, 'a.js', 'mine\n');
  assert.equal(ws.isDirty('a.js'), true);
  assert.equal(ws.model.tabs[0].preview, false, 'an edit keeps the tab');
  assert.deepEqual(await ws.save('a.js'), { ok: true });
  assert.equal(server.files.get('a.js').content, 'one\nmine\n');
  assert.equal(ws.isDirty('a.js'), false);
  type(ws, 'a.js', 'more\n');
  server.write('a.js', 'theirs\n');
  assert.deepEqual(await ws.save('a.js'), { conflict: true });
  assert.equal(ws.doc('a.js').conflict.content, 'theirs\n');
  assert.equal(server.files.get('a.js').content, 'theirs\n', 'nothing was written over');
  assert.deepEqual(await ws.save('a.js', { force: true }), { ok: true });
  assert.equal(server.files.get('a.js').content, 'one\nmine\nmore\n');
  await ws.open('b.js');
  server.write('b.js', 'two changed\n');
  await ws.check();
  assert.equal(ws.doc('b.js').state.doc.toString(), 'two changed\n');
  assert.equal(ws.doc('b.js').disk, null);
  type(ws, 'b.js', 'x');
  server.write('b.js', 'again\n');
  await ws.check();
  assert.equal(ws.doc('b.js').disk, 'changed', 'edited text is not replaced');
  ws.keepMine('b.js');
  assert.deepEqual(await ws.save('b.js'), { ok: true }, 'Keep mine writes over the version that was seen');
  assert.ok(kept.get('h5-editor:x:1'));
  // An answer asked before a save says nothing: the saved file is not marked as changed on disk.
  const real = server.api;
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const slow = await workspaceOn({ api: async (method, url, body) => { const answer = await real(method, url, body); if (url.endsWith('/stat') && body.paths.length) await held; return answer; } });
  await slow.ws.open('b.js');
  type(slow.ws, 'b.js', 'late');
  const checking = slow.ws.check();
  await new Promise(resolve => setImmediate(resolve));
  await slow.ws.save('b.js');
  type(slow.ws, 'b.js', '!');
  release();
  await checking;
  assert.equal(slow.ws.doc('b.js').disk, null);
});

test('the workspace follows rename and delete, recreates a deleted file on save, and works on an older engine', async () => {
  const server = fakeFiles({ 'a.js': 'one\n' });
  const { ws } = await workspaceOn(server);
  await ws.open('a.js');
  type(ws, 'a.js', 'kept\n');
  await ws.rename('a.js', 'b.js');
  assert.deepEqual(ws.model.tabs.map(tab => tab.path), ['b.js']);
  assert.equal(ws.isDirty('b.js'), true, 'unsaved text moves with the file');
  const deleted = await ws.trash('b.js', false);
  assert.equal(deleted.trashId, 't1');
  assert.equal(ws.doc('b.js').disk, 'deleted');
  await ws.restore('t1', 'b.js');
  assert.equal(ws.doc('b.js').disk, null);
  await ws.destroy('b.js', false);
  assert.deepEqual(await ws.save('b.js'), { ok: true });
  assert.equal(server.files.get('b.js').content, 'one\nkept\n');

  const old = fakeFiles({ 'a.js': 'one\n' }, { stat: false });
  const older = (await workspaceOn(old)).ws;
  await older.probe();
  assert.deepEqual(older.caps, NONE);
  await older.open('a.js');
  old.write('a.js', 'newer\n');
  await older.check();
  assert.equal(older.doc('a.js').state.doc.toString(), 'one\n', 'without stat the timer reads nothing');
  await older.check({ full: true });
  assert.equal(older.doc('a.js').state.doc.toString(), 'newer\n', 'a focus reads each open file');
  assert.deepEqual(await older.trash('a.js', false), { ask: true });

  const remote = (await workspaceOn(fakeFiles({}), { capabilities: ['files:stat'] })).ws;
  assert.deepEqual(remote.caps, { ...NONE, stat: true });
  // Its `/info` was read again (an upgraded engine): the new capabilities are used.
  remote.retarget({ ...remote.target, capabilities: ['files:stat', 'files:names', 'files:trash'] });
  assert.deepEqual(remote.caps, { ...NONE, stat: true, names: true, trash: true });
});

test('replace in the folder changes exactly what the search matches, and undo puts it back', async () => {
  const { replaceText, replaceInFiles, undoReplace, matchParts, previewReplacement, groupMatches, searchUrl } = await load('editor-search.mjs');
  const server = require('../services/file-search');
  const text = 'const Name = name; // named\n\u4e2d name \ud83d\ude00name\n';
  const queries = [
    { q: 'name', regex: false, matchCase: false, word: false }, { q: 'name', regex: false, matchCase: true, word: true },
    { q: '(na)(me)', regex: true, matchCase: false, word: false }, { q: 'x*', regex: true, matchCase: false, word: false },
    { q: '^\\w+', regex: true, matchCase: false, word: false }, { q: 'a.b(', regex: false, matchCase: false, word: false },
  ];
  for (const query of queries) {
    const found = [...server.matchLines(text, server.compile(query))];
    assert.equal(replaceText(text, query, 'Z').count, found.length, query.q);
  }
  assert.equal(replaceText('a name', { q: '(na)(me)', regex: true }, '$2$1-$&-$$').content, 'a mena-name-$');
  assert.equal(replaceText('a name', { q: 'name', regex: false }, '$1').content, 'a $1', 'a plain search takes the replacement as it is');
  assert.equal(replaceText('a\n\nb\n', { q: 'zz' }, 'y').content, 'a\n\nb\n');
  const long = `${'x'.repeat(600)} needle tail`;
  const [match] = server.matchLines(long, server.compile({ q: 'needle' }));
  assert.equal(matchParts(match).hit, 'needle');
  assert.equal(previewReplacement(match, { q: '(nee)dle', regex: true }, '$1d'), 'need');
  assert.deepEqual(groupMatches([{ path: 'a', line: 1 }, { path: 'b', line: 1 }, { path: 'a', line: 2 }]).map(group => [group.path, group.matches.length]), [['a', 2], ['b', 1]]);
  assert.match(searchUrl('/f', { q: 'a&b', regex: true, matchCase: false, word: false, include: 'src/**', exclude: '' }), /^\/f\/search\?q=a%26b&regex=1&case=0&word=0&limit=2000&include=src/);

  const files = fakeFiles({ 'a.js': 'one two\n', 'b.js': 'two two\n', 'c.js': 'none\n' });
  const { ws } = await workspaceOn(files);
  await ws.open('a.js');
  const writes = ws.writes;
  const result = await replaceInFiles(ws, files.api, ['a.js', 'b.js', 'c.js', 'gone.js'], { q: 'two' }, '2');
  assert.equal(result.count, 3);
  assert.deepEqual(result.done.map(item => item.path), ['a.js', 'b.js']);
  assert.deepEqual(result.failed.map(item => item.path), ['gone.js']);
  assert.equal(files.files.get('b.js').content, '2 2\n');
  assert.equal(ws.doc('a.js').state.doc.toString(), 'one 2\n', 'the open file is read again');
  assert.ok(ws.writes > writes);
  files.write('b.js', 'changed by someone\n');
  assert.deepEqual(await undoReplace(ws, files.api, result.done), ['b.js'], 'a file that changed since is left alone');
  assert.equal(files.files.get('a.js').content, 'one two\n');
  assert.equal(files.files.get('b.js').content, 'changed by someone\n');
});

test('the changes of the folder and the two sides of a diff', async () => {
  const { loadChanges, changeCount, diffSides } = await load('editor-changes.mjs');
  const server = fakeFiles({ 'a.js': 'new\n', 'u.js': 'fresh\n' });
  const api = async (method, url, body) => {
    if (url.endsWith('/git/status')) return { repo: true, branch: 'main', files: [{ path: 'a.js', status: 'modified' }, { path: 'u.js', status: 'untracked' }], truncated: true };
    if (url.includes('/git/base')) return { path: 'a.js', exists: true, content: 'old\n', binary: false, too_large: false };
    return server.api(method, url, body);
  };
  const { ws } = await workspaceOn({ api }, { capabilities: ['files:git'] });
  assert.equal(changeCount(ws), '');
  await Promise.all([loadChanges(ws, api), loadChanges(ws, api)]);
  assert.equal(changeCount(ws), '2+');
  assert.deepEqual(await diffSides(ws, api, { path: 'a.js', status: 'modified' }), { original: 'old\n', modified: 'new\n', unsaved: false });
  assert.deepEqual(await diffSides(ws, api, { path: 'u.js', status: 'untracked' }), { original: '', modified: 'fresh\n', unsaved: false });
  assert.deepEqual(await diffSides(ws, api, { path: 'gone.js', status: 'deleted' }), { original: 'old\n', modified: '', unsaved: false });
  await ws.open('a.js');
  type(ws, 'a.js', 'typed');
  assert.deepEqual(await diffSides(ws, api, { path: 'a.js', status: 'modified' }), { original: 'old\n', modified: 'new\ntyped', unsaved: true });
  // An engine that says it has git and has not the route: the panel says it cannot.
  const missing = async () => { throw Object.assign(new Error('Request failed'), { status: 404 }); };
  await loadChanges(ws, missing);
  assert.equal(ws.caps.git, false);
});

test('Go to Definition sends the cursor, and the unsaved text only when there is some', async () => {
  const { findDefinition, cursorPlace } = await load('editor-definition.mjs');
  const server = fakeFiles({ 'A.java': 'class A {\n  int x;\n}\n' });
  const { ws } = await workspaceOn(server);
  await ws.open('A.java');
  const sent = [];
  const api = async (method, url, body) => { sent.push([method, url, body]); return { definitions: [] }; };
  const at = ws.doc('A.java').state.update({ selection: { anchor: 16 } }).state;
  assert.deepEqual(cursorPlace(at), { line: 2, column: 7 });
  await findDefinition(ws, api, { path: 'A.java', state: at });
  assert.deepEqual(sent.pop(), ['POST', '/base/definition', { path: 'A.java', line: 2, column: 7 }]);
  type(ws, 'A.java', '// x');
  await findDefinition(ws, api, { path: 'A.java', state: ws.doc('A.java').state });
  assert.match(sent.pop()[2].content, /\/\/ x$/);
});

// T-Agent Browser, item 1.5: bookmarks, history, downloads, address suggestions and the data requests, as pure logic (no Electron).
// History uses node:sqlite in plain Node. "Bookmarks", "History", "Downloads" and "Data host" in docs/design/browser-app-data.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createBookmarkStore, bookmarkableUrl, newerRecord, BAR, OTHER } = require('../apps/browser/main/bookmarks');
const { createHistory, recordable } = require('../apps/browser/main/history');
const { createDownloadList, watchDownloads, safeName, uniquePath } = require('../apps/browser/main/downloads');
const { suggestions, rank } = require('../apps/browser/main/suggest');
const { createDataApi, createNotifier } = require('../apps/browser/main/data-host');
const { respond, FILES } = require('../apps/browser/main/internal-pages');
const { DATA_CHANNELS, DATA_EVENT_CHANNEL, DATA_EVENTS, CHROME_CHANNELS } = require('../apps/browser/main/ipc-surface');
const { loadSettings, saveSettings } = require('../apps/browser/main/browser-settings');
const { buildTemplate, flattenTemplate, ACTIONS, createDispatcher } = require('../apps/browser/main/menu');
const { internalPageName, isInternalPage, normalizeInput, tabMayLoad, isAllowedUrl, internalPageUrl } = require('../apps/browser/main/tab-model');
const { SessionStore, buildSnapshot } = require('../apps/browser/main/session-restore');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-data-'));
function clock(start = 1_700_000_000_000) {
  const state = { t: start };
  return { now: () => state.t, tick: ms => { state.t += ms; } };
}
function counter() { let n = 0; return () => `id${++n}`; }

// ---- bookmarks ----

test('bookmarks: add, order, folders, the two top folders and stable ids', () => {
  const dir = tmp();
  const { now } = clock();
  const store = createBookmarkStore({ dir, fs, now, newId: counter() });
  const a = store.add({ title: 'A', url: 'https://a.test/' });
  const b = store.add({ title: 'B', url: 'https://b.test/' });
  const folder = store.addFolder({ title: 'Work' });
  const c = store.add({ title: 'C', url: 'https://c.test/', parentId: folder.id });
  assert.deepEqual(store.children(BAR).map(item => item.title), ['A', 'B', 'Work']);
  assert.deepEqual(store.children(folder.id).map(item => item.title), ['C']);
  assert.deepEqual(store.tree().map(root => [root.id, root.title]), [['bar', 'Bookmarks bar'], ['other', 'Other bookmarks']]);
  assert.equal(store.tree()[0].children[2].children[0].id, c.id);
  assert.equal(a.id, 'id1');
  // insert at a place: the other records do not change
  const before = JSON.stringify(store.get(a.id));
  const x = store.add({ title: 'X', url: 'https://x.test/', index: 1 });
  assert.deepEqual(store.children(BAR).map(item => item.title), ['A', 'X', 'B', 'Work']);
  assert.equal(JSON.stringify(store.get(a.id)), before);
  assert.equal(store.add({ url: 'https://z.test/', parentId: 'nope' }), null, 'unknown folder');
  assert.equal(store.add({ url: 'https://z.test/', parentId: b.id }), null, 'a bookmark is not a folder');
  assert.ok(x.addedAt > 0 && x.updatedAt === x.addedAt);
});

test('bookmarks: only web pages and the browser\'s own pages can be bookmarked', () => {
  for (const bad of ['javascript:alert(1)', 'data:text/html,hi', 'file:///etc/passwd', 'about:blank', 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/x', '', 'tagent-browser://other']) assert.equal(bookmarkableUrl(bad), '', bad);
  assert.equal(bookmarkableUrl('https://a.test'), 'https://a.test/');
  assert.equal(bookmarkableUrl('tagent-browser://history'), 'tagent-browser://history');
  const store = createBookmarkStore({ dir: tmp(), fs });
  assert.equal(store.add({ url: 'javascript:alert(1)' }), null);
  const item = store.add({ url: 'https://a.test/page', title: '  \u0007Hello\n ' });
  assert.equal(item.title, 'Hello');
  assert.equal(store.add({ url: 'https://b.test/' }).title, 'https://b.test/', 'no title: the address');
});

test('bookmarks: update, move (no cycles), delete with undo, toggle by address', () => {
  const { now, tick } = clock();
  const store = createBookmarkStore({ dir: tmp(), fs, now, newId: counter() });
  const f1 = store.addFolder({ title: 'F1' });
  const f2 = store.addFolder({ title: 'F2', parentId: f1.id });
  const a = store.add({ title: 'A', url: 'https://a.test/', parentId: f2.id });
  tick(10);
  assert.equal(store.update(a.id, { title: 'A2', url: 'https://a2.test/x' }).url, 'https://a2.test/x');
  assert.ok(store.get(a.id).updatedAt > a.updatedAt);
  assert.equal(store.update(a.id, { url: 'javascript:1' }), null);
  assert.equal(store.get(a.id).title, 'A2', 'a refused patch changes nothing');
  assert.equal(store.move(f1.id, { parentId: f2.id }), null, 'a folder cannot go into its own folder');
  assert.equal(store.move(f1.id, { parentId: f1.id }), null);
  assert.equal(store.move(a.id, { parentId: OTHER }).parentId, OTHER);
  assert.deepEqual(store.children(OTHER).map(item => item.id), [a.id]);
  // delete a folder with content, then undo
  store.move(a.id, { parentId: f2.id });
  tick(10);
  const removed = store.remove(f1.id);
  assert.deepEqual(removed.sort(), [a.id, f1.id, f2.id].sort());
  assert.deepEqual(store.children(BAR), []);
  assert.equal(store.get(a.id), null);
  assert.equal(store.findByUrl('https://a2.test/x'), null);
  assert.equal(store.restore(removed), 3);
  assert.equal(store.get(a.id).parentId, f2.id);
  assert.deepEqual(store.children(BAR).map(item => item.id), [f1.id]);
  // toggle: the star
  const first = store.toggle({ url: 'https://s.test/', title: 'S' });
  assert.equal(first.bookmarked, true);
  assert.equal(first.bookmark.parentId, BAR);
  const second = store.toggle({ url: 'https://s.test/' });
  assert.equal(second.bookmarked, false);
  assert.deepEqual(second.removed, [first.bookmark.id]);
  assert.equal(store.findByUrl('https://s.test/'), null);
  assert.equal(store.toggle({ url: 'javascript:1' }).bookmarked, false);
});

test('bookmarks: restore after the folder is gone puts the record in Other bookmarks', () => {
  const store = createBookmarkStore({ dir: tmp(), fs, newId: counter() });
  const folder = store.addFolder({ title: 'F' });
  const a = store.add({ url: 'https://a.test/', parentId: folder.id });
  const ids = store.remove(folder.id);
  assert.equal(store.restore([a.id]), 1);
  assert.equal(store.get(a.id).parentId, OTHER);
  assert.equal(store.get(folder.id), null);
  assert.equal(ids.length, 2);
});

test('bookmarks: the file is written atomically, read back, and a damaged one gives an empty store', () => {
  const dir = tmp();
  const clockA = clock();
  const store = createBookmarkStore({ dir, fs, now: clockA.now, newId: counter() });
  store.add({ title: 'A', url: 'https://a.test/' });
  const folder = store.addFolder({ title: 'F' });
  store.add({ title: 'B', url: 'https://b.test/', parentId: folder.id });
  assert.ok(!fs.existsSync(`${store.file}.tmp`));
  assert.equal(JSON.parse(fs.readFileSync(store.file, 'utf8')).version, 1);
  assert.equal((fs.statSync(store.file).mode & 0o777), 0o600);
  const again = createBookmarkStore({ dir, fs, now: clockA.now });
  assert.deepEqual(again.all().map(item => item.title).sort(), ['A', 'B', 'F']);
  assert.equal(again.tree()[0].children[1].children[0].title, 'B');
  fs.writeFileSync(store.file, '{ not json');
  assert.deepEqual(createBookmarkStore({ dir, fs }).all(), []);
  fs.writeFileSync(store.file, JSON.stringify({ version: 1, records: [{ id: 'x', kind: 'bookmark', url: 'javascript:1' }, { id: 'bar', kind: 'folder' }, 5, { id: 'ok', kind: 'bookmark', url: 'https://ok.test/', title: 'Ok' }] }));
  assert.deepEqual(createBookmarkStore({ dir, fs }).all().map(item => item.id), ['ok'], 'bad records and the fixed folders are dropped');
});

test('bookmarks: a failed write keeps the list in memory and does not throw', () => {
  const failing = { ...fs, writeFileSync: () => { throw new Error('disk full'); } };
  const store = createBookmarkStore({ dir: tmp(), fs: failing });
  assert.ok(store.add({ url: 'https://a.test/' }));
  assert.equal(store.all().length, 1);
});

test('bookmarks: tombstones older than 180 days are dropped when the file is read', () => {
  const dir = tmp();
  const c = clock();
  const store = createBookmarkStore({ dir, fs, now: c.now, newId: counter() });
  const a = store.add({ url: 'https://a.test/' });
  const b = store.add({ url: 'https://b.test/' });
  store.remove(a.id);
  c.tick(181 * 24 * 60 * 60 * 1000);
  const again = createBookmarkStore({ dir, fs, now: c.now });
  assert.deepEqual(again.exportRecords().map(item => item.id), [b.id]);
});

test('bookmarks: merge keeps the newer record per id, a deletion wins over an older edit, and both orders give the same result', () => {
  const make = (id, now, newId) => createBookmarkStore({ dir: tmp(), fs, now, newId });
  const c1 = clock(1000);
  const left = make('left', c1.now, counter());
  const a = left.add({ title: 'A', url: 'https://a.test/' });
  const b = left.add({ title: 'B', url: 'https://b.test/' });
  const shared = left.exportRecords();
  const right = make('right', clock(1000).now, counter());
  right.merge(shared);
  assert.deepEqual(right.exportRecords().sort((x, y) => (x.id < y.id ? -1 : 1)), shared.slice().sort((x, y) => (x.id < y.id ? -1 : 1)));
  // the left engine renames A later; the right engine deletes B later and adds C
  c1.tick(100);
  left.update(a.id, { title: 'A left' });
  const c2 = clock(1200);
  const right2 = make('right2', c2.now, () => 'idC');
  right2.merge(shared);
  right2.remove(b.id);
  right2.add({ title: 'C', url: 'https://c.test/' });
  const toLeft = createBookmarkStore({ dir: tmp(), fs });
  toLeft.merge(left.exportRecords());
  toLeft.merge(right2.exportRecords());
  const toRight = createBookmarkStore({ dir: tmp(), fs });
  toRight.merge(right2.exportRecords());
  toRight.merge(left.exportRecords());
  const text = store => JSON.stringify(store.exportRecords().sort((x, y) => (x.id < y.id ? -1 : 1)));
  assert.equal(text(toLeft), text(toRight), 'the order of the merges does not matter');
  assert.deepEqual(toLeft.all().map(item => item.title).sort(), ['A left', 'C']);
  assert.equal(toLeft.get(b.id), null, 'the deletion arrived');
  // the tie rule is the same on both sides
  const x = { id: 'a', updatedAt: 5, title: 'x' };
  const y = { id: 'a', updatedAt: 5, title: 'y' };
  assert.equal(newerRecord(x, y), newerRecord(y, x));
  assert.equal(left.merge([{ id: 'junk' }, null, 5]), 0);
});

test('bookmarks: search finds every word in the title or the address', () => {
  const store = createBookmarkStore({ dir: tmp(), fs, newId: counter() });
  store.add({ title: 'Rust book', url: 'https://doc.rust-lang.org/book/' });
  store.add({ title: 'Cooking', url: 'https://food.test/rust-remover' });
  assert.deepEqual(store.search('rust book').map(item => item.title), ['Rust book']);
  assert.equal(store.search('rust').length, 2);
  assert.deepEqual(store.search('   '), []);
});

// ---- history ----

test('history: visits, titles, search, paging, and only web addresses are kept', () => {
  const c = clock();
  const history = createHistory({ file: ':memory:', now: c.now });
  assert.ok(history.isOn());
  for (const bad of ['about:blank', 'tagent-browser://history/', 'file:///x', 'chrome-extension://a/b', '', 'https://' + 'x'.repeat(3000)]) assert.equal(history.addVisit(bad), 0, bad.slice(0, 30));
  assert.equal(recordable('https://a.test/'), true);
  const v1 = history.addVisit('https://a.test/one');
  c.tick(1000);
  history.addVisit('https://b.test/two');
  c.tick(1000);
  history.addVisit('https://a.test/one');
  history.setTitle('https://a.test/one', 'Page One');
  history.setTitle('https://b.test/two', 'Page 100% _Two_');
  assert.equal(history.count(), 3);
  const all = history.query();
  assert.deepEqual(all.entries.map(entry => entry.url), ['https://a.test/one', 'https://b.test/two', 'https://a.test/one']);
  assert.equal(all.entries[0].title, 'Page One');
  assert.equal(all.more, false);
  assert.deepEqual(history.query({ text: 'two' }).entries.map(entry => entry.url), ['https://b.test/two']);
  assert.deepEqual(history.query({ text: '100%' }).entries.length, 1, '% is literal');
  assert.deepEqual(history.query({ text: '_two_' }).entries.length, 1, '_ is literal');
  assert.deepEqual(history.query({ text: 'a.test one' }).entries.length, 2, 'every word must match');
  assert.equal(history.query({ text: 'nothing' }).entries.length, 0);
  const first = history.query({ limit: 2 });
  assert.equal(first.entries.length, 2);
  assert.equal(first.more, true);
  const rest = history.query({ limit: 2, before: first.entries[1].id });
  assert.deepEqual(rest.entries.map(entry => entry.id), [v1]);
  assert.equal(rest.more, false);
  // an injection-shaped search is only text
  assert.equal(history.query({ text: "'; DROP TABLE visits; --" }).entries.length, 0);
  assert.equal(history.count(), 3);
  history.close();
  assert.equal(history.count(), 0, 'closed: nothing, no throw');
  assert.deepEqual(history.query(), { entries: [], more: false });
});

test('history: remove one visit, one address, and clear by range', () => {
  const c = clock();
  const history = createHistory({ file: ':memory:', now: c.now });
  const hourMs = 60 * 60 * 1000;
  history.addVisit('https://old.test/', '', c.now() - 40 * 24 * hourMs);
  history.addVisit('https://week.test/', '', c.now() - 3 * 24 * hourMs);
  history.addVisit('https://day.test/', '', c.now() - 5 * hourMs);
  const last = history.addVisit('https://now.test/', '', c.now() - 60 * 1000);
  history.addVisit('https://now.test/', '', c.now() - 30 * 1000);
  assert.equal(history.clear('hour'), 2);
  assert.deepEqual(history.query().entries.map(entry => entry.url), ['https://day.test/', 'https://week.test/', 'https://old.test/']);
  assert.equal(history.clear('nonsense'), 0);
  assert.equal(history.clear('day'), 1);
  assert.equal(history.clear({ from: c.now() - 10 * 24 * hourMs, to: c.now() }), 1);
  assert.deepEqual(history.query().entries.map(entry => entry.url), ['https://old.test/']);
  assert.deepEqual(history.suggest('week'), [], 'addresses without visits are gone from the suggestions');
  history.addVisit('https://x.test/a');
  const second = history.addVisit('https://x.test/a');
  assert.equal(history.removeVisit(second), true);
  assert.equal(history.suggest('x.test')[0].visits, 1, 'the counter follows the visits that remain');
  assert.equal(history.removeVisit(second), false);
  assert.equal(history.removeUrl('https://x.test/a'), 1);
  assert.equal(history.clear('all'), 1);
  assert.equal(history.count(), 0);
  assert.ok(last > 0);
});

test('history: suggest ranks by visits then recency, and a file on disk survives a reopen', () => {
  const dir = tmp();
  const file = path.join(dir, 'history.sqlite');
  const c = clock();
  let history = createHistory({ file, now: c.now });
  history.addVisit('https://news.test/');
  c.tick(10);
  for (let i = 0; i < 3; i++) { history.addVisit('https://newsletter.test/'); c.tick(10); }
  history.setTitle('https://news.test/', 'The News');
  assert.deepEqual(history.suggest('news').map(item => item.url), ['https://newsletter.test/', 'https://news.test/']);
  history.close();
  history = createHistory({ file, now: c.now });
  assert.equal(history.count(), 4);
  assert.equal(history.suggest('the news')[0].title, 'The News');
  history.close();
});

test('history: a file that cannot be opened turns the history off without throwing', () => {
  const quiet = console.error;
  console.error = () => {};
  try {
    const history = createHistory({ file: '/definitely/not/here/history.sqlite' });
    assert.equal(history.isOn(), false);
    assert.equal(history.addVisit('https://a.test/'), 0);
    assert.deepEqual(history.suggest('a'), []);
    assert.equal(history.clear('all'), 0);
  } finally { console.error = quiet; }
});

// ---- downloads ----

test('downloads: names are made safe and never replace a file', () => {
  assert.equal(safeName('../../etc/passwd'), 'passwd');
  assert.equal(safeName('..hidden'), 'hidden');
  assert.equal(safeName('a/b\\c:d'), 'b_c_d');
  assert.equal(safeName('   '), 'download');
  assert.equal(safeName('x'.repeat(300) + '.pdf').length, 200);
  assert.ok(safeName('x'.repeat(300) + '.pdf').endsWith('.pdf'));
  const taken = new Set(['/d/a.txt', '/d/a (1).txt', '/d/noext']);
  assert.equal(uniquePath('/d', 'a.txt', file => taken.has(file)), '/d/a (2).txt');
  assert.equal(uniquePath('/d', 'b.txt', file => taken.has(file)), '/d/b.txt');
  assert.equal(uniquePath('/d', 'noext', file => taken.has(file)), '/d/noext (1)');
});

test('downloads: the list is persistent, newest first, and a running download comes back interrupted', () => {
  const dir = tmp();
  const c = clock();
  const list = createDownloadList({ dir, fs, now: c.now, newId: counter() });
  const one = list.add({ url: 'https://a.test/a.zip', filename: 'a.zip', path: '/d/a.zip', totalBytes: 100 });
  c.tick(5);
  const two = list.add({ url: 'https://a.test/b.zip', filename: 'b.zip', path: '/d/b.zip' });
  list.update(one.id, { receivedBytes: 100, state: 'completed', endTime: c.now() });
  assert.deepEqual(list.list().map(entry => entry.id), [two.id, one.id]);
  assert.equal(list.get(two.id).state, 'progressing');
  const again = createDownloadList({ dir, fs, now: c.now });
  assert.deepEqual(again.list().map(entry => [entry.id, entry.state]), [[two.id, 'interrupted'], [one.id, 'completed']]);
  assert.equal(again.list(file => file !== '/d/a.zip').find(entry => entry.id === one.id).missing, true);
  assert.equal(again.list().find(entry => entry.id === one.id).missing, false);
  assert.equal(again.clearFinished(), 2);
  assert.deepEqual(again.list(), []);
  fs.writeFileSync(again.file, 'garbage');
  assert.deepEqual(createDownloadList({ dir, fs }).list(), []);
  const keep = createDownloadList({ dir: tmp(), fs, newId: counter() });
  const running = keep.add({ url: 'https://a.test/x', filename: 'x', path: '/d/x' });
  assert.equal(keep.clearFinished(), 0, 'a running download stays');
  assert.equal(keep.remove(running.id), true);
  assert.equal(keep.remove(running.id), false);
});

function fakeItem({ name = 'file.bin', url = 'https://a.test/file.bin', total = 1000, mime = 'application/octet-stream' } = {}) {
  const item = new EventEmitter();
  let received = 0;
  let paused = false;
  let canResume = true;
  Object.assign(item, {
    savePath: null, cancelled: false,
    getFilename: () => name, getURL: () => url, getMimeType: () => mime, getTotalBytes: () => total, getReceivedBytes: () => received,
    setSavePath(value) { item.savePath = value; }, isPaused: () => paused, canResume: () => canResume,
    pause() { paused = true; }, resume() { paused = false; }, cancel() { item.cancelled = true; },
    progress(bytes) { received = bytes; item.emit('updated', {}, 'progressing'); },
    setPaused(value) { paused = value; item.emit('updated', {}, 'progressing'); },
    end(state) { item.emit('done', {}, state); },
    setCanResume(value) { canResume = value; },
  });
  return item;
}

test('downloads: will-download saves without a dialog into a free name, tracks progress, pause, resume, cancel and completion', () => {
  const dir = tmp();
  const c = clock();
  const list = createDownloadList({ dir, fs, now: c.now, newId: counter() });
  const session = new EventEmitter();
  const downloaded = [];
  session.downloadURL = url => downloaded.push(url);
  const folder = tmp();
  fs.writeFileSync(path.join(folder, 'file.bin'), 'x');
  const shown = [];
  const notes = [];
  class Note extends EventEmitter { constructor(options) { super(); this.options = options; notes.push(this); } show() { this.shown = true; } static isSupported() { return true; } }
  const dock = { finished: [], downloadFinished(file) { this.finished.push(file); } };
  let background = true;
  const control = watchDownloads({ session, list, folder: () => folder, fs, shell: { showItemInFolder: file => shown.push(file) }, Notification: Note, dock, shouldNotify: () => background, throttleMs: 0, now: c.now });
  const item = fakeItem();
  session.emit('will-download', {}, item, { id: 7 });
  assert.equal(item.savePath, path.join(folder, 'file (1).bin'), 'a path was set (no dialog) and the existing file is not replaced');
  const [entry] = list.list();
  assert.deepEqual([entry.filename, entry.state, entry.totalBytes, entry.url], ['file (1).bin', 'progressing', 1000, 'https://a.test/file.bin']);
  assert.deepEqual(control.running(), [entry.id]);
  item.progress(400);
  assert.equal(list.get(entry.id).receivedBytes, 400);
  assert.equal(control.pause(entry.id), true);
  item.setPaused(true);
  assert.equal(list.get(entry.id).state, 'paused');
  assert.equal(control.resume(entry.id), true);
  item.setPaused(false);
  assert.equal(list.get(entry.id).state, 'progressing');
  c.tick(50);
  item.progress(1000);
  fs.writeFileSync(item.savePath, 'data');
  item.end('completed');
  const done = list.get(entry.id);
  assert.deepEqual([done.state, done.receivedBytes, done.endTime], ['completed', 1000, c.now()]);
  assert.deepEqual(control.running(), []);
  assert.deepEqual(dock.finished, [item.savePath]);
  assert.equal(notes.length, 1);
  assert.equal(notes[0].options.body, 'file (1).bin');
  notes[0].emit('click');
  assert.deepEqual(shown, [item.savePath]);
  assert.equal(control.showInFolder(entry.id), true);
  assert.equal(control.pause(entry.id), false, 'a finished download cannot be paused');
  // no notification when the person is looking at the tab
  background = false;
  const second = fakeItem({ name: 'b.bin' });
  session.emit('will-download', {}, second, { id: 7 });
  second.end('completed');
  assert.equal(notes.length, 1);
  // cancel, then retry: a new download of the same address
  const third = fakeItem({ name: 'c.bin', url: 'https://a.test/c.bin' });
  session.emit('will-download', {}, third, { id: 7 });
  const [latest] = list.list();
  assert.equal(control.retry(latest.id), false, 'a running download is not retried');
  assert.equal(control.cancel(latest.id), true);
  assert.equal(third.cancelled, true);
  third.end('cancelled');
  assert.equal(list.get(latest.id).state, 'cancelled');
  assert.equal(control.retry(latest.id), true);
  assert.deepEqual(downloaded, ['https://a.test/c.bin']);
  assert.equal(control.retry('missing'), false);
  // an interruption
  const fourth = fakeItem({ name: 'd.bin' });
  session.emit('will-download', {}, fourth, { id: 7 });
  fourth.emit('updated', {}, 'interrupted');
  assert.equal(list.list()[0].state, 'interrupted');
  fourth.end('interrupted');
  assert.equal(list.list()[0].state, 'interrupted');
  assert.equal(control.showInFolder(list.list()[0].id), false, 'no file, nothing to show');
});

test('downloads: a name from a hostile server cannot leave the downloads folder', () => {
  const list = createDownloadList({ dir: tmp(), fs, newId: counter() });
  const session = new EventEmitter();
  const folder = tmp();
  watchDownloads({ session, list, folder: () => folder, fs, shell: {}, throttleMs: 0 });
  const item = fakeItem({ name: '../../../.zshrc' });
  session.emit('will-download', {}, item, {});
  assert.equal(path.dirname(item.savePath), folder);
  assert.equal(path.basename(item.savePath), 'zshrc');
});

// ---- suggestions ----

test('suggestions: bookmarks and history that match, ranked, listed once; local objects only', () => {
  const bookmarks = createBookmarkStore({ dir: tmp(), fs, newId: counter() });
  bookmarks.add({ title: 'Rust docs', url: 'https://doc.rust-lang.org/' });
  bookmarks.add({ title: 'GitHub', url: 'https://github.com/' });
  const history = createHistory({ file: ':memory:' });
  history.addVisit('https://github.com/');
  history.addVisit('https://github.com/torin/repo');
  history.addVisit('https://news.test/github-thing');
  history.setTitle('https://github.com/torin/repo', 'Repo');
  const found = suggestions({ text: 'git', bookmarks, history });
  assert.deepEqual(found.map(item => [item.kind, item.url]), [
    ['bookmark', 'https://github.com/'], ['history', 'https://github.com/torin/repo'], ['history', 'https://news.test/github-thing'],
  ]);
  assert.deepEqual(suggestions({ text: '  ', bookmarks, history }), []);
  assert.equal(suggestions({ text: 'git', bookmarks, history, limit: 1 }).length, 1);
  assert.deepEqual(suggestions({ text: 'rust', bookmarks: null, history }), []);
  assert.equal(rank('git', { url: 'https://www.github.com/x', title: '' }), 0);
  assert.equal(rank('hub', { url: 'https://github.com/x', title: '' }), 1);
  assert.equal(rank('zzz', { url: 'https://github.com/x', title: 'zzz title' }), 2);
  history.close();
});

// ---- the data requests ----

test('the data requests answer every channel, check their input and never throw on bad input', async () => {
  const bookmarks = createBookmarkStore({ dir: tmp(), fs, newId: counter() });
  const history = createHistory({ file: ':memory:' });
  const downloads = createDownloadList({ dir: tmp(), fs, newId: counter() });
  const calls = [];
  const control = Object.fromEntries(['pause', 'resume', 'cancel', 'retry', 'showInFolder', 'open'].map(name => [name, id => { calls.push([name, id]); return true; }]));
  const api = createDataApi({ bookmarks, history, downloads, control });
  assert.deepEqual(Object.keys(api).sort(), Object.values(DATA_CHANNELS).sort(), 'one function per channel');
  const toggled = api[DATA_CHANNELS.bookmarksToggle]('https://a.test/', 'A');
  assert.equal(toggled.bookmarked, true);
  assert.deepEqual(api[DATA_CHANNELS.bookmarksState]('https://a.test/'), { bookmarked: true, id: toggled.bookmark.id });
  assert.deepEqual(api[DATA_CHANNELS.bookmarksBar]().map(item => item.title), ['A']);
  const folder = api[DATA_CHANNELS.bookmarksAddFolder]({ title: 'F' });
  const inside = api[DATA_CHANNELS.bookmarksAdd]({ title: 'In', url: 'https://in.test/', parentId: folder.id });
  assert.equal(api[DATA_CHANNELS.bookmarksMove](inside.id, { parentId: BAR, index: 0 }).parentId, BAR);
  assert.equal(api[DATA_CHANNELS.bookmarksMove](inside.id, {}), null);
  assert.equal(api[DATA_CHANNELS.bookmarksUpdate](inside.id, { title: 'Renamed' }).title, 'Renamed');
  const removed = api[DATA_CHANNELS.bookmarksRemove](inside.id);
  assert.equal(api[DATA_CHANNELS.bookmarksRestore](removed), 1);
  assert.equal(api[DATA_CHANNELS.bookmarksSearch]('renamed').length, 1);
  assert.equal(api[DATA_CHANNELS.bookmarksTree]()[0].children.length, 3);
  // hostile input
  for (const channel of Object.values(DATA_CHANNELS)) {
    for (const args of [[], [null], [undefined, undefined], [{ __proto__: null }], [5, 5], [{ url: 5, title: {}, parentId: [] }], [['a', 5, null]]]) {
      assert.doesNotThrow(() => api[channel](...args), `${channel} ${JSON.stringify(args)}`);
    }
  }
  history.addVisit('https://h.test/');
  assert.equal(api[DATA_CHANNELS.historyQuery]({ text: 'h.test' }).entries.length, 1);
  assert.equal(api[DATA_CHANNELS.historyQuery]({ limit: 'x', before: 'y' }).entries.length, 1);
  assert.equal(api[DATA_CHANNELS.historyClear]('all'), 1);
  assert.equal(api[DATA_CHANNELS.historyRemove]('1'), false);
  api[DATA_CHANNELS.downloadsPause]('dl1');
  api[DATA_CHANNELS.downloadsShow]('dl1');
  assert.ok(calls.some(call => call[0] === 'pause' && call[1] === 'dl1'));
  const entry = downloads.add({ url: 'https://a.test/x', filename: 'x', path: '/nope/x', state: 'completed' });
  downloads.update(entry.id, { state: 'completed' });
  const apiWithExists = createDataApi({ bookmarks, history, downloads, control, exists: () => false });
  assert.equal(apiWithExists[DATA_CHANNELS.downloadsList]().find(item => item.id === entry.id).missing, true);
  assert.equal(api[DATA_CHANNELS.downloadsClearFinished](), 1);
  history.close();
});

test('the notifier joins several changes into one event', async () => {
  const sent = [];
  const notify = createNotifier(name => sent.push(name), 10);
  notify('downloads'); notify('downloads'); notify('history');
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.deepEqual(sent.sort(), ['downloads', 'history']);
  assert.deepEqual(Object.values(DATA_EVENTS).sort(), ['bookmarks', 'downloads', 'history', 'settings']);
  assert.equal(DATA_EVENT_CHANNEL, 'data:event');
});

// ---- the internal pages ----

test('internal pages: the three addresses are pages, a tab may load them, typing them works, and nothing else is a page', () => {
  assert.equal(internalPageName('tagent-browser://downloads'), 'downloads');
  assert.equal(internalPageName('tagent-browser://History/'), 'history');
  assert.equal(internalPageName('tagent-browser://bookmarks/?folder=bar'), 'bookmarks');
  for (const bad of ['tagent-browser://other', 'tagent-browser://downloads/x', 'tagent-browser:downloads', 'https://history', 'tagent-browser://downloads@evil', '']) assert.equal(internalPageName(bad), null, bad);
  assert.equal(isInternalPage('tagent-browser://history'), true);
  assert.equal(tabMayLoad('tagent-browser://history/'), true);
  assert.equal(isAllowedUrl('tagent-browser://history/'), false, 'isAllowedUrl stays web only');
  assert.deepEqual(normalizeInput('tagent-browser://history'), { kind: 'url', url: 'tagent-browser://history/' });
  assert.deepEqual(normalizeInput('TAGENT-BROWSER://Downloads'), { kind: 'url', url: 'tagent-browser://downloads/' });
  assert.deepEqual(normalizeInput('tagent-browser://nothing'), { kind: 'blocked', url: null });
  assert.equal(internalPageUrl('bookmarks'), 'tagent-browser://bookmarks/');
});

test('internal pages: the handler serves three files for three hosts and nothing else', () => {
  const read = file => Buffer.from(`file:${file}`);
  assert.deepEqual(respond('tagent-browser://history/', read), { status: 200, type: 'text/html; charset=utf-8', body: Buffer.from('file:internal.html') });
  assert.equal(respond('tagent-browser://downloads/internal.js', read).body.toString(), 'file:internal.js');
  assert.equal(respond('tagent-browser://bookmarks/i18n.js?x=1', read).status, 200);
  for (const bad of ['tagent-browser://other/', 'tagent-browser://history/../main/index.js', 'tagent-browser://history/index.html', 'tagent-browser://history/%2e%2e/x', 'tagent-browser://history/__proto__', 'https://history/', 'nonsense']) {
    assert.notEqual(respond(bad, read).status, 200, bad);
  }
  assert.equal(respond('tagent-browser://history/', () => { throw new Error('gone'); }).status, 404);
  assert.deepEqual(Object.keys(FILES).sort(), ['/', '/i18n.js', '/internal.js']);
});

test('session restore keeps the tabs that show an internal page', () => {
  const dir = tmp();
  const store = new SessionStore({ fs, file: path.join(dir, 'session.json') });
  store.save(buildSnapshot({ windows: [{ bounds: null, activeIndex: 0, tabs: [{ url: 'tagent-browser://history/', title: 'History' }, { url: 'file:///x', title: 'bad' }] }], focusedIndex: 0 }));
  const loaded = store.load();
  assert.deepEqual(loaded.windows[0].tabs.map(tab => tab.url), ['tagent-browser://history/']);
});

// ---- menu and settings ----

test('menu: History, Bookmarks and Window have the items that open the pages, with Chrome\'s shortcuts', () => {
  const items = flattenTemplate(buildTemplate()).filter(item => item.action);
  const byAction = action => items.find(item => item.action === action);
  assert.equal(byAction('openHistory').accelerator, 'CmdOrCtrl+Y');
  assert.equal(byAction('openBookmarks').accelerator, 'Alt+CmdOrCtrl+B');
  assert.equal(byAction('openDownloads').accelerator, 'CmdOrCtrl+Shift+J');
  for (const action of ['openHistory', 'openBookmarks', 'openDownloads']) assert.ok(ACTIONS.includes(action));
  const dispatcher = createDispatcher({ current: () => null, zoom: {}, handlers: { openHistory: () => 'history' } });
  assert.equal(dispatcher.dispatch('openHistory'), 'history');
  assert.equal(dispatcher.dispatch('openDownloads'), undefined, 'a placeholder until the data host replaces it');
});

test('settings: the bookmarks bar choice is kept, and the extension switch is kept with it', () => {
  const dir = tmp();
  assert.equal(loadSettings({ fs, dir }).bookmarksBar, false);
  const settings = loadSettings({ fs, dir });
  settings.bookmarksBar = true;
  settings.extensions.enabled = true;
  saveSettings({ fs, dir }, settings);
  const again = loadSettings({ fs, dir });
  assert.equal(again.bookmarksBar, true);
  assert.equal(again.extensions.enabled, true);
  again.extensions.enabled = false;
  saveSettings({ fs, dir }, again);
  assert.equal(loadSettings({ fs, dir }).bookmarksBar, true, 'saving the extension switch keeps the bar');
  fs.writeFileSync(path.join(dir, 'browser-settings.json'), '{"bookmarksBar":"yes"}');
  assert.equal(loadSettings({ fs, dir }).bookmarksBar, false, 'only true turns it on');
});

// ---- the IPC surface ----

test('the IPC surface of item 1.5: both preloads repeat the channels, and the internal preload offers data only', () => {
  const read = name => fs.readFileSync(path.join(__dirname, '..', 'apps', 'browser', 'main', name), 'utf8');
  const preload = read('preload.js');
  const internal = read('internal-preload.js');
  for (const channel of Object.values(DATA_CHANNELS)) {
    assert.ok(preload.includes(`'${channel}'`), `preload.js lacks ${channel}`);
    assert.ok(internal.includes(`'${channel}'`), `internal-preload.js lacks ${channel}`);
  }
  for (const channel of [CHROME_CHANNELS.overlay, CHROME_CHANNELS.suggest]) {
    assert.ok(preload.includes(`'${channel}'`), `preload.js lacks ${channel}`);
    assert.ok(!internal.includes(`'${channel}'`), `the internal pages get no ${channel}`);
  }
  for (const source of [preload, internal]) {
    assert.ok(source.includes(`'${DATA_EVENT_CHANNEL}'`));
    const names = /const DATA_EVENT_NAMES = \[([^\]]*)\]/.exec(source)[1].split(',').map(part => part.trim().replace(/'/g, ''));
    assert.deepEqual(names.sort(), Object.values(DATA_EVENTS).sort());
  }
  assert.ok(!/\btabs\b|page:|extensions:action|extensions:store/.test(internal.replace(/\/\/.*$/gm, '')), 'the internal pages get no tabs, toolbar requests or page tools');
  assert.ok(internal.includes("window.location.hostname !== 'extensions' ? undefined"), 'only the Extensions page gets the extension group');
  assert.ok(/window\.location\.protocol === 'tagent-browser:' && window === window\.top/.test(internal), 'silent on every other address');
  assert.equal((internal.match(/exposeInMainWorld/g) || []).length, 2, 'the New Tab page\'s own group, or the data groups');
  // the main process checks the sender of every request itself
  const host = read('data-host.js');
  assert.ok(host.includes('Not allowed') && host.includes('fromInternalPage') && host.includes('frame !== event.sender.mainFrame'));
  assert.ok(host.includes('registerIpc();'));
});

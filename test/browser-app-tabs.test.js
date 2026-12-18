// The pure logic of the tab and window model of T-Agent Browser (item 1.2): reordering and moving tabs between windows (TabList), the
// closed-tab stack, where a reopened tab goes, and the session file (its content, its crash-safe write and its reading of a damaged or
// missing file). No Electron import, so it runs everywhere; test/browser-app-electron.test.js runs the real app.
// "Phase 1 in detail" in docs/design/browser-app.md and "Process model" in docs/design/browser-app-shell.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { TabList } = require('../apps/browser/main/tab-model');
const {
  ClosedTabStack, resolveReopen, buildSnapshot, parseSnapshot, boundsOnScreen, SessionStore, createSaver, SESSION_VERSION,
} = require('../apps/browser/main/session-restore');

const ids = list => list.snapshot().tabs.map(tab => tab.id);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-tabs-'));

test('reordering: move, a tab to the end, to the start, and the active tab stays', () => {
  const list = new TabList();
  for (let i = 0; i < 5; i += 1) list.add({ url: `https://t${i}.com/` });
  list.activate(3);
  assert.equal(list.move(5, 0), 0);
  assert.deepEqual(ids(list), [5, 1, 2, 3, 4]);
  assert.equal(list.move(5, 4), 4);
  assert.deepEqual(ids(list), [1, 2, 3, 4, 5]);
  assert.equal(list.move(3, 2), 2, 'a move to the same place changes nothing');
  assert.deepEqual(ids(list), [1, 2, 3, 4, 5]);
  assert.equal(list.activeId, 3);
});

test('adding at a place: index wins over afterId, and is clamped', () => {
  const list = new TabList();
  list.add({}); list.add({}); list.add({});
  assert.equal(list.add({}, { index: 1 }).id, 4);
  assert.deepEqual(ids(list), [1, 4, 2, 3]);
  list.add({}, { index: 99 });
  assert.deepEqual(ids(list), [1, 4, 2, 3, 5]);
  list.add({}, { index: 0, afterId: 3 });
  assert.deepEqual(ids(list), [6, 1, 4, 2, 3, 5]);
  list.add({}, { index: -4 });
  assert.equal(ids(list)[0], 7);
});

test('moving a tab between windows: it keeps its id, the source picks a new active tab, ids stay unique with one counter', () => {
  const counter = { next: 1 };
  const allocateId = () => counter.next++;
  const a = new TabList({ allocateId });
  const b = new TabList({ allocateId });
  for (let i = 0; i < 3; i += 1) a.add({ url: `https://a${i}.com/` });
  b.add({ url: 'https://b.com/' });
  assert.deepEqual(ids(a), [1, 2, 3]);
  assert.deepEqual(ids(b), [4], 'a second window does not reuse the ids of the first');
  a.activate(2);
  const out = a.close(2);
  assert.equal(out.activeId, 3, 'the source window activates the right neighbour');
  const place = b.insert(out.closed, 0, { activate: true });
  assert.equal(place, 0);
  assert.deepEqual(ids(b), [2, 4]);
  assert.equal(b.activeId, 2);
  assert.equal(b.get(2).url, 'https://a1.com/');
  assert.equal(b.insert(out.closed, 0), -1, 'the same id cannot join twice');
  assert.equal(b.insert({ url: 'x' }, 0), -1, 'a record needs an id');
  assert.equal(b.insert({ id: 9, url: 'https://c.com/' }, null, { activate: false }), 2, 'no place: at the end, in the background');
  assert.equal(b.activeId, 2);
  assert.equal(a.add({}).id, 5, 'new ids continue the one counter');
  // Moving the only tab leaves the source empty.
  const solo = new TabList({ allocateId });
  const tab = solo.add({});
  assert.equal(solo.close(tab.id).activeId, null);
});

test('the closed-tab stack: newest first out, 25 at most, blank and unsafe tabs are not kept', () => {
  const stack = new ClosedTabStack();
  assert.equal(stack.pop(), null);
  assert.equal(stack.push({ url: 'about:blank', title: '', windowId: 1, index: 0 }), false);
  assert.equal(stack.push({ url: 'javascript:alert(1)' }), false);
  assert.equal(stack.push({ url: 'file:///etc/hosts' }), false);
  assert.equal(stack.push(null), false);
  assert.equal(stack.size, 0);
  assert.equal(stack.push({ url: 'https://a.com/', title: 'A', windowId: 1, index: 2 }), true);
  assert.equal(stack.push({ url: 'https://b.com/', title: 'B', windowId: 2, index: 0 }), true);
  assert.deepEqual(stack.peek(), { url: 'https://b.com/', title: 'B', windowId: 2, index: 0 });
  assert.deepEqual(stack.pop(), { url: 'https://b.com/', title: 'B', windowId: 2, index: 0 });
  assert.deepEqual(stack.pop(), { url: 'https://a.com/', title: 'A', windowId: 1, index: 2 });
  assert.equal(stack.pop(), null);
  for (let i = 0; i < 40; i += 1) stack.push({ url: `https://t${i}.com/` });
  assert.equal(stack.size, 25);
  assert.equal(stack.pop().url, 'https://t39.com/');
  const entry = stack.pop();
  assert.equal(entry.windowId, null);
  assert.equal(entry.index, null);
  let last;
  while (stack.size) last = stack.pop();
  assert.equal(last.url, 'https://t15.com/', 'the oldest 15 fell off');
});

test('where a reopened tab goes: its old window at its old place, else the front window at the end, else a new window', () => {
  const entry = { url: 'https://a.com/', title: '', windowId: 2, index: 3 };
  assert.deepEqual(resolveReopen(entry, { windowIds: [1, 2], focusedId: 1 }), { windowId: 2, index: 3 });
  assert.deepEqual(resolveReopen(entry, { windowIds: [1, 5], focusedId: 5 }), { windowId: 5, index: null });
  assert.deepEqual(resolveReopen(entry, { windowIds: [1, 5], focusedId: null }), { windowId: 5, index: null }, 'no window in front: the newest');
  assert.deepEqual(resolveReopen(entry, { windowIds: [1, 5], focusedId: 9 }), { windowId: 5, index: null }, 'a front window that is gone');
  assert.deepEqual(resolveReopen(entry, { windowIds: [], focusedId: null }), { windowId: null, index: null });
  assert.equal(resolveReopen(null, { windowIds: [1] }), null);
});

test('the session snapshot: windows, tabs, the active tab, positions; nothing without a window', () => {
  const now = () => new Date('2026-12-19T10:00:00Z');
  const snapshot = buildSnapshot({
    windows: [
      { bounds: { x: 10, y: 20, width: 800, height: 600 }, activeIndex: 1, tabs: [{ url: 'https://a.com/', title: 'A' }, { url: 'https://b.com/', title: 'B' }] },
      { bounds: null, activeIndex: 0, tabs: [{ url: 'about:blank', title: '' }] },
    ],
    focusedIndex: 1,
  }, now);
  assert.deepEqual(snapshot, {
    version: SESSION_VERSION,
    savedAt: '2026-12-19T10:00:00.000Z',
    focusedIndex: 1,
    windows: [
      { bounds: { x: 10, y: 20, width: 800, height: 600 }, activeIndex: 1, tabs: [{ url: 'https://a.com/', title: 'A' }, { url: 'https://b.com/', title: 'B' }] },
      { bounds: null, activeIndex: 0, tabs: [{ url: 'about:blank', title: '' }] },
    ],
  });
  assert.equal(buildSnapshot({ windows: [] }), null);
  assert.equal(buildSnapshot({ windows: [{ tabs: [] }] }), null, 'a window without tabs is dropped');
  // A tab that must not load is dropped, and the active place follows the tabs that are left.
  const mixed = buildSnapshot({
    windows: [{ activeIndex: 2, tabs: [{ url: 'javascript:1' }, { url: 'https://a.com/' }, { url: 'https://b.com/' }, { url: 'file:///x' }] }],
    focusedIndex: 7,
  }, now);
  assert.deepEqual(mixed.windows[0].tabs.map(tab => tab.url), ['https://a.com/', 'https://b.com/']);
  assert.equal(mixed.windows[0].activeIndex, 1);
  assert.equal(mixed.focusedIndex, 0, 'a focused index out of range falls back to the last window');
  const droppedActive = buildSnapshot({ windows: [{ activeIndex: 0, tabs: [{ url: 'javascript:1' }, { url: 'https://a.com/' }] }] }, now);
  assert.equal(droppedActive.windows[0].activeIndex, 0);
  // Chinese titles are user content and survive.
  const chinese = '\u4eca\u5929\u5929\u6c14';
  assert.equal(buildSnapshot({ windows: [{ tabs: [{ url: 'https://a.com/', title: chinese }] }] }, now).windows[0].tabs[0].title, chinese);
});

test('reading a session file: a damaged, wrong or partly bad file never throws', () => {
  const good = JSON.stringify({ version: 1, savedAt: 'x', focusedIndex: 0, windows: [{ activeIndex: 0, tabs: [{ url: 'https://a.com/', title: 'A' }] }] });
  assert.equal(parseSnapshot(good).windows[0].tabs[0].url, 'https://a.com/');
  for (const bad of ['', '   ', '{', 'null', '[]', '"text"', '{"version":2,"windows":[]}', '{"version":1}', '{"version":1,"windows":"x"}',
    '{"version":1,"windows":[]}', '{"version":1,"windows":[{"tabs":[]}]}', '{"version":1,"windows":[null,42]}', good.slice(0, good.length - 5), '\u0000\u0001']) {
    assert.equal(parseSnapshot(bad), null, `not usable: ${JSON.stringify(bad)}`);
  }
  assert.equal(parseSnapshot(undefined), null);
  // The good parts of a partly bad file are kept.
  const partly = parseSnapshot(JSON.stringify({
    version: 1,
    focusedIndex: 9,
    windows: [
      null,
      { bounds: { x: 'a', y: 0, width: 1, height: 1 }, activeIndex: 'two', tabs: [{ url: 'data:text/html,x' }, { url: 'https://ok.com/', title: 5 }, 'junk'] },
    ],
  }));
  assert.equal(partly.windows.length, 1);
  assert.equal(partly.windows[0].bounds, null);
  assert.deepEqual(partly.windows[0].tabs, [{ url: 'https://ok.com/', title: '' }]);
  assert.equal(partly.windows[0].activeIndex, 0);
  assert.equal(partly.focusedIndex, 0);
  // Limits: an absurd number of tabs is cut.
  const many = { version: 1, windows: [{ tabs: Array.from({ length: 2000 }, (_, i) => ({ url: `https://t${i}.com/` })) }] };
  assert.equal(parseSnapshot(JSON.stringify(many)).windows[0].tabs.length, 500);
});

test('a saved window position is used only when it lands on a display', () => {
  const areas = [{ x: 0, y: 0, width: 1440, height: 900 }, { x: 1440, y: 0, width: 1920, height: 1080 }];
  const bounds = { x: 100, y: 100, width: 800, height: 600 };
  assert.deepEqual(boundsOnScreen(bounds, areas), bounds);
  assert.deepEqual(boundsOnScreen({ x: 1500, y: 50, width: 800, height: 600 }, areas), { x: 1500, y: 50, width: 800, height: 600 });
  assert.equal(boundsOnScreen({ x: 5000, y: 100, width: 800, height: 600 }, areas), null, 'a display that is gone');
  assert.equal(boundsOnScreen({ x: 1400, y: 880, width: 800, height: 600 }, [areas[0]]), null, 'only a corner is visible');
  assert.equal(boundsOnScreen({ x: 0, y: 0, width: 10, height: 10 }, areas), null, 'too small');
  assert.equal(boundsOnScreen(null, areas), null);
  assert.equal(boundsOnScreen(bounds, []), null);
});

test('the session store: a round trip on a real folder, a replaced file keeps the old one as .bak, no .tmp is left', () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'nested', 'session.json');
    const store = new SessionStore({ fs, file });
    assert.equal(store.load(), null, 'a missing file (and a missing folder)');
    const first = buildSnapshot({ windows: [{ activeIndex: 0, tabs: [{ url: 'https://one.com/', title: '1' }] }] });
    assert.equal(store.save(first), true);
    assert.deepEqual(store.load().windows, first.windows);
    const second = buildSnapshot({ windows: [{ activeIndex: 1, tabs: [{ url: 'https://a.com/', title: 'a' }, { url: 'https://b.com/', title: 'b' }] }] });
    assert.equal(store.save(second), true);
    assert.deepEqual(store.load().windows, second.windows);
    assert.deepEqual(parseSnapshot(fs.readFileSync(`${file}.bak`, 'utf8')).windows, first.windows);
    assert.deepEqual(fs.readdirSync(path.dirname(file)).sort(), ['session.json', 'session.json.bak']);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600, 'only the person can read it');
    assert.equal(store.save(null), false, 'nothing to save');
    assert.deepEqual(store.load().windows, second.windows, 'saving nothing leaves the file alone');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the session store: a damaged file falls back to the backup, then to nothing', () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'session.json');
    const store = new SessionStore({ fs, file });
    const first = buildSnapshot({ windows: [{ activeIndex: 0, tabs: [{ url: 'https://one.com/', title: '1' }] }] });
    const second = buildSnapshot({ windows: [{ activeIndex: 0, tabs: [{ url: 'https://two.com/', title: '2' }] }] });
    store.save(first);
    store.save(second);
    fs.writeFileSync(file, '{"version":1,"windows":[{"tabs":[{"url":"https://tw'); // cut off in the middle, like a crash during a plain write
    assert.deepEqual(store.load().windows, first.windows, 'the backup of the previous save');
    fs.writeFileSync(`${file}.bak`, 'garbage');
    assert.equal(store.load(), null, 'both damaged');
    fs.rmSync(file);
    assert.equal(store.load(), null, 'the main file is gone and the backup is damaged');
    fs.rmSync(`${file}.bak`);
    fs.writeFileSync(`${file}.bak`, JSON.stringify(second));
    assert.deepEqual(store.load().windows, second.windows, 'a crash between the two renames leaves only the .bak');
    // A folder where the file should be is just unreadable.
    fs.rmSync(`${file}.bak`);
    fs.mkdirSync(file);
    assert.equal(store.load(), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the session store: a failing write leaves the saved file untouched and never throws', () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'session.json');
    const good = new SessionStore({ fs, file });
    const first = buildSnapshot({ windows: [{ activeIndex: 0, tabs: [{ url: 'https://one.com/', title: '1' }] }] });
    good.save(first);
    const second = buildSnapshot({ windows: [{ activeIndex: 0, tabs: [{ url: 'https://two.com/', title: '2' }] }] });
    // The disk fills up while the temporary file is written.
    const full = { ...fs, writeSync: () => { throw new Error('ENOSPC'); } };
    assert.equal(new SessionStore({ fs: full, file }).save(second), false);
    assert.deepEqual(good.load().windows, first.windows, 'the earlier file is complete');
    assert.equal(fs.existsSync(`${file}.tmp`), false, 'the half-written file is removed');
    // A crash after the data is on the disk but before the rename: the temporary file is never read as the session.
    const crash = { ...fs, renameSync: (from, to) => { if (from === `${file}.tmp`) throw new Error('killed'); return fs.renameSync(from, to); } };
    assert.equal(new SessionStore({ fs: crash, file }).save(second), false);
    assert.deepEqual(good.load().windows, first.windows, 'the .bak of that save is the same earlier state');
    // The write order: the data is flushed to the disk before the rename.
    const calls = [];
    const traced = {
      ...fs,
      writeSync: (...args) => { calls.push('write'); return fs.writeSync(...args); },
      fsyncSync: (...args) => { calls.push('fsync'); return fs.fsyncSync(...args); },
      renameSync: (...args) => { calls.push('rename'); return fs.renameSync(...args); },
    };
    new SessionStore({ fs: traced, file }).save(second);
    assert.deepEqual(calls.slice(0, 2), ['write', 'fsync']);
    assert.ok(calls.indexOf('fsync') < calls.indexOf('rename'));
    assert.deepEqual(good.load().windows, second.windows);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the saver: a burst of changes is one write, flush writes at once, stop ends it', () => {
  const written = [];
  const store = { save: snapshot => { written.push(snapshot); return true; } };
  const timers = [];
  let value = 0;
  const saver = createSaver({
    store,
    collect: () => ({ n: ++value }),
    delayMs: 400,
    setTimer: (fn, ms) => { timers.push({ fn, ms, cleared: false }); return timers.length; },
    clearTimer: handle => { timers[handle - 1].cleared = true; },
  });
  saver.schedule(); saver.schedule(); saver.schedule();
  assert.equal(timers.length, 1, 'one timer for a burst');
  assert.equal(timers[0].ms, 400);
  assert.equal(saver.pending, true);
  timers[0].fn();
  assert.deepEqual(written, [{ n: 1 }]);
  assert.equal(saver.pending, false);
  saver.schedule();
  assert.equal(timers.length, 2, 'a new burst, a new timer');
  assert.equal(saver.flush(), true);
  assert.equal(timers[1].cleared, true);
  assert.deepEqual(written, [{ n: 1 }, { n: 2 }]);
  saver.schedule();
  saver.stop();
  assert.equal(timers[2].cleared, true);
  assert.equal(saver.flush(), false, 'nothing is written after stop');
  saver.schedule();
  assert.equal(timers.length, 3);
  assert.equal(written.length, 2);
});

test('the saver writes nothing when there is no window (the snapshot is null)', () => {
  const dir = tmp();
  try {
    const store = new SessionStore({ fs, file: path.join(dir, 'session.json') });
    store.save(buildSnapshot({ windows: [{ tabs: [{ url: 'https://a.com/', title: 'A' }] }] }));
    const saver = createSaver({ store, collect: () => buildSnapshot({ windows: [] }) });
    assert.equal(saver.flush(), false);
    assert.equal(store.load().windows[0].tabs[0].url, 'https://a.com/', 'the last real session stays');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

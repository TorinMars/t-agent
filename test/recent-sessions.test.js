// The recent sessions of the session switcher (scripts/h5-shell/recent-sessions.mjs): order, duplicates, the limit, sessions that are gone, other
// engines, the stored form, the rows of the Recent sessions sheet and their selection.
const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../scripts/h5-shell/recent-sessions.mjs');
const entry = (sourceKey, taskId, terminalId, extra = {}) => ({ sourceKey, taskId, terminalId, title: '', agent: null, ...extra });

test('a shown session goes first, an older copy of it goes away, and nothing changes when it is already first', async () => {
  const { noteRecent } = await load();
  let list = [];
  list = noteRecent(list, entry('local', 1, 'default', { title: 'Terminal 1' }));
  list = noteRecent(list, entry('local', 1, 'c1', { title: 'Claude work', agent: 'claude' }));
  list = noteRecent(list, entry('local', 2, 'b1'));
  assert.deepEqual(list.map(item => item.terminalId), ['b1', 'c1', 'default']);
  list = noteRecent(list, entry('local', 1, 'default', { title: 'Terminal 1' }));
  assert.deepEqual(list.map(item => item.terminalId), ['default', 'b1', 'c1'], 'shown again: first, once');
  assert.equal(noteRecent(list, entry('local', '1', 'default', { title: 'Terminal 1' })), list, 'the same list when it is first already (ids as strings or numbers)');
  const renamed = noteRecent(list, entry('local', 1, 'default', { title: 'Build' }));
  assert.notEqual(renamed, list);
  assert.equal(renamed[0].title, 'Build', 'a new name of the first one is kept');
  assert.equal(renamed.length, 3);
  assert.equal(noteRecent(list, { sourceKey: 'local', taskId: 1 }), list, 'an entry without a terminal is ignored');
});

test('at most RECENT_MAX entries are kept, the oldest go', async () => {
  const { noteRecent, RECENT_MAX } = await load();
  assert.equal(RECENT_MAX, 30);
  let list = [];
  for (let index = 0; index < 40; index += 1) list = noteRecent(list, entry('local', 1, `t${index}`));
  assert.equal(list.length, RECENT_MAX);
  assert.equal(list[0].terminalId, 't39');
  assert.equal(list.at(-1).terminalId, 't10');
  assert.equal(noteRecent([], entry('local', 1, 'x'), 3).length, 1);
});

test('sessions of other engines are entries of their own, keyed by device, task and terminal', async () => {
  const { noteRecent, recentKey, recentTaskRef } = await load();
  let list = noteRecent([], entry('local', 5, 'default'));
  list = noteRecent(list, entry('remote:7', 5, 'default', { agent: 'claude' }));
  assert.equal(list.length, 2, 'the same task id and terminal id on another engine is another session');
  assert.equal(recentKey(list[0]), 'remote:7|5|default');
  assert.equal(recentTaskRef(list[0]), 'remote:7|5', 'the ref openRow takes');
  assert.equal(list[0].agent, 'claude');
  assert.equal(noteRecent([], entry('local', 6, 'default', { agent: 'opencode' }))[0].agent, null, 'an agent that is gone (an older engine): a plain terminal');
  assert.equal(noteRecent([], entry('local', 6, 'default', { agent: 'codex' }))[0].agent, null, 'an agent that is gone (old data): a plain terminal');
});

test('sessions that are gone are dropped: a task not in the list, a terminal not among the known terminals of its task', async () => {
  const { pruneRecent } = await load();
  const list = [entry('local', 1, 'default'), entry('local', 1, 'gone'), entry('remote:7', 3, 'x'), entry('local', 9, 'y'), entry('remote:8', 1, 'z')];
  const tasks = [{ source: 'local', id: 1 }, { source: 'remote:7', id: 3 }, { source: 'remote:8', id: 1 }];
  const kept = pruneRecent(list, tasks, { 'local|1': ['default', 'c1'] });
  assert.deepEqual(kept.map(item => `${item.sourceKey}|${item.taskId}|${item.terminalId}`), ['local|1|default', 'remote:7|3|x', 'remote:8|1|z']);
  assert.equal(pruneRecent(kept, tasks, {}), kept, 'nothing gone: the same list');
  assert.deepEqual(pruneRecent(list, [], {}), [], 'an empty task list keeps nothing');
});

test('a list read before the entry was known does not drop it: only a list that proves it does', async () => {
  const { pruneRecent } = await load();
  // `fresh` was made on another device after this page read the sessions of task 1; `old` is missing from a list read after the page knew it.
  const list = [entry('local', 1, 'default'), entry('local', 1, 'fresh'), entry('local', 1, 'old'), entry('local', 9, 'y')];
  const tasks = [{ source: 'local', id: 1 }];
  const asked = [];
  const kept = pruneRecent(list, tasks, { 'local|1': ['default'] }, item => { asked.push(item.terminalId); return item.terminalId === 'old'; });
  assert.deepEqual(kept.map(item => item.terminalId), ['default', 'fresh'], 'the unproven one stays, the proven one goes, a task that is not listed goes as before');
  assert.deepEqual(asked, ['fresh', 'old'], 'the proof is asked only for an entry that is missing from a known list');
  const all = [entry('local', 1, 'default'), entry('local', 1, 'fresh')];
  assert.equal(pruneRecent(all, tasks, { 'local|1': ['default'] }, () => false), all, 'nothing proven gone: the same list');
});

test('the stored form survives a round trip; bad data reads as an empty list, duplicates and extra entries are dropped', async () => {
  const { noteRecent, parseRecent, serializeRecent, RECENT_MAX } = await load();
  let list = noteRecent([], entry('local', 1, 'default', { title: 'Terminal 1' }));
  list = noteRecent(list, entry('remote:7', 2, 'c1', { title: 'Review', agent: 'claude' }));
  assert.deepEqual(parseRecent(serializeRecent(list)), list);
  for (const bad of [null, '', 'nope', '{"a":1}', '42', '[1,2]']) assert.deepEqual(parseRecent(bad), [], String(bad));
  const messy = JSON.stringify([
    { sourceKey: 'local', taskId: 1, terminalId: 'a', agent: 'vim', title: 7 },
    { sourceKey: 'local', taskId: '1', terminalId: 'a' },
    { sourceKey: '', taskId: 1, terminalId: 'b' },
    ...Array.from({ length: 40 }, (_, index) => ({ sourceKey: 'local', taskId: 2, terminalId: `t${index}` })),
  ]);
  const read = parseRecent(messy);
  assert.equal(read.length, RECENT_MAX);
  assert.deepEqual(read[0], { sourceKey: 'local', taskId: '1', terminalId: 'a', title: '', agent: null }, 'cleaned: an unknown agent and a non-text title are dropped');
  assert.equal(read.filter(item => item.terminalId === 'a').length, 1, 'no duplicate');
});

test('the rows: the shown session first and current, then the others; the sheet opens on the previous one', async () => {
  const { switcherCards, startIndex } = await load();
  const list = [entry('local', 1, 'default'), entry('local', 2, 'b1'), entry('remote:7', 3, 'x')];
  const cards = switcherCards(list, { sourceKey: 'local', taskId: 1, terminalId: 'default' });
  assert.deepEqual(cards.map(card => [card.terminalId, card.current]), [['default', true], ['b1', false], ['x', false]]);
  assert.equal(startIndex(cards), 1);
  const underChat = switcherCards(list, null);
  assert.equal(underChat.some(card => card.current), false, 'a chat is shown: no current card');
  assert.equal(startIndex(underChat), 0);
  const alone = switcherCards([entry('local', 1, 'default')], { sourceKey: 'local', taskId: '1', terminalId: 'default' });
  assert.equal(alone.length, 1);
  assert.equal(startIndex(alone), 0, 'only the current one: it is centred');
  assert.deepEqual(switcherCards([], null), []);
});

test('the selection of the sheet: it moves with a wrap, the removed row hands it on, the current session cannot be removed', async () => {
  const { moveSelection, selectionAfterRemove, removableAt, switcherCards, startIndex } = await load();
  assert.equal(moveSelection(1, 1, 4), 2);
  assert.equal(moveSelection(3, 1, 4), 0, 'down from the last row wraps to the first');
  assert.equal(moveSelection(0, -1, 4), 3, 'up from the first row wraps to the last');
  assert.equal(moveSelection(0, 1, 0), 0, 'no rows');
  assert.equal(selectionAfterRemove(1, 3), 1, 'the row that took its place');
  assert.equal(selectionAfterRemove(3, 3), 2, 'the last row was removed: the new last row');
  assert.equal(selectionAfterRemove(0, 0), 0);
  const rows = switcherCards([entry('local', 1, 'a'), entry('local', 2, 'b')], { sourceKey: 'local', taskId: 1, terminalId: 'a' });
  assert.equal(startIndex(rows), 1, 'the selection starts on the previous session');
  assert.equal(removableAt(rows, 0), false, 'the current session has no remove');
  assert.equal(removableAt(rows, 1), true);
  assert.equal(removableAt(rows, 5), false, 'no such row');
});

test('the opening row and another press, per input mode: touch starts on the current session and a press still goes to the previous one', async () => {
  const { openingIndex, pressTarget, switcherCards } = await load();
  const list = [entry('local', 1, 'a'), entry('local', 2, 'b'), entry('local', 3, 'c')];
  const rows = switcherCards(list, { sourceKey: 'local', taskId: 1, terminalId: 'a' });
  assert.equal(openingIndex(rows, { touch: true }), 0, 'touch: the shown session');
  assert.equal(openingIndex(rows, { touch: false }), 1, 'pointer: the previous session');
  assert.equal(pressTarget(0, { touch: true, touched: false, rows }), 1, 'an untouched selection means the previous session');
  assert.equal(pressTarget(0, { touch: true, touched: true, rows }), 0, 'moved back to the current row: that row');
  assert.equal(pressTarget(2, { touch: true, touched: true, rows }), 2);
  assert.equal(pressTarget(1, { touch: false, touched: false, rows }), 1, 'pointer: the selected row');
  const absent = switcherCards(list, { sourceKey: 'local', taskId: 9, terminalId: 'z' });
  assert.equal(openingIndex(absent, { touch: true }), 0, 'the shown session is not in Recent: as with a pointer');
  assert.equal(pressTarget(0, { touch: true, rows: absent }), 0);
  const alone = switcherCards([entry('local', 1, 'a')], { sourceKey: 'local', taskId: 1, terminalId: 'a' });
  assert.equal(openingIndex(alone, { touch: true }), 0);
  assert.equal(pressTarget(0, { touch: true, rows: alone }), 0, 'only the current session: the press only closes');
  assert.equal(openingIndex([], { touch: true }), 0);
});

test('the first row "Next session that needs you" shows only when another session waits, and names the one that waited longest', async () => {
  const { nextWaitingRow } = await import('../scripts/h5-shell/waiting.mjs');
  const shown = { sourceKey: 'local', taskId: '1', terminalId: 'a' };
  const recent = [entry('local', 1, 'a'), entry('local', 2, 'b', { title: 'Docs' }), entry('local', 3, 'c', { title: 'Build' })];
  assert.equal(nextWaitingRow({ terminalActivity: { local: { 1: { a: 'done' } } }, shownTarget: shown, waitSince: {}, recent, waitNames: {} }), null, 'only the shown session waits: no row');
  const waiting = nextWaitingRow({ terminalActivity: { local: { 2: { b: 'done' }, 3: { c: 'select' } } }, shownTarget: shown, waitSince: { 'local|3|c': 100, 'local|2|b': 200 }, recent, waitNames: {} });
  assert.equal(waiting.terminalId, 'c', 'the one that has waited longest');
  assert.equal(waiting.name, 'Build');
});

test('lastUsed: a shown entry is stamped, the one left is stamped with `leave`, and old stored lists stay readable', async () => {
  const { noteRecent, parseRecent, serializeRecent } = await load();
  let list = noteRecent([], entry('local', 1, 'a'), undefined, { now: 1000 });
  assert.equal(list[0].lastUsed, 1000);
  list = noteRecent(list, entry('local', 1, 'b'), undefined, { now: 2000 });
  assert.deepEqual(list.map(item => [item.terminalId, item.lastUsed]), [['b', 2000], ['a', 1000]], 'without `leave` the one left keeps its time');
  list = noteRecent(list, entry('local', 1, 'a'), undefined, { now: 5000, leave: true });
  assert.deepEqual(list.map(item => [item.terminalId, item.lastUsed]), [['a', 5000], ['b', 4999]], 'with `leave` the one left was used until now (1 ms before, so the times keep the order)');
  assert.equal(noteRecent(list, entry('local', 1, 'a'), undefined, { now: 9000, leave: true }), list, 'shown again while first: the same list');
  const renamed = noteRecent(list, entry('local', 1, 'a', { title: 'New' }), undefined, { now: 9000, leave: true });
  assert.deepEqual([renamed[0].title, renamed[0].lastUsed, renamed[1].lastUsed], ['New', 5000, 4999], 'a new name of the first one keeps the times');
  // A list stored before lastUsed existed: read as it is, with no time, and stamped from then on.
  const old = parseRecent(JSON.stringify([{ sourceKey: 'local', taskId: '1', terminalId: 'x', title: 'Old', agent: 'claude' }]));
  assert.deepEqual(old, [{ sourceKey: 'local', taskId: '1', terminalId: 'x', title: 'Old', agent: 'claude' }]);
  assert.equal(noteRecent(old, entry('local', 2, 'y'), undefined, { now: 7000 })[1].lastUsed, undefined, 'an old entry left by a new visit keeps no time');
  assert.deepEqual(parseRecent(serializeRecent(list)), list, 'the time is stored');
  for (const bad of [0, -5, 'soon', null, Infinity]) assert.equal('lastUsed' in parseRecent(JSON.stringify([{ ...entry('local', 1, 'a'), lastUsed: bad }]))[0], false, String(bad));
});

test('editRecent renames or forgets one entry and keeps the same list when nothing changes', async () => {
  const { editRecent, recentKey } = await load();
  const list = [entry('local', 1, 'a', { title: 'One', lastUsed: 5 }), entry('remote:7', 1, 'a', { title: 'Two' })];
  const renamed = editRecent(list, recentKey(list[1]), 'Second');
  assert.deepEqual(renamed.map(item => item.title), ['One', 'Second']);
  assert.equal(renamed[0], list[0]);
  assert.equal(editRecent(list, recentKey(list[1]), 'Two'), list, 'the same name');
  assert.equal(editRecent(list, 'local|9|z', 'X'), list, 'no such entry');
  assert.deepEqual(editRecent(list, recentKey(list[0]), null).map(item => item.sourceKey), ['remote:7'], 'forgotten');
});

test('a Claude session on another backend keeps its backend in the list; a change of backend is a change; other agents and unknown backends have none', async () => {
  const { noteRecent, cleanEntry } = await load();
  const ds = entry('local', 1, 'c1', { title: 'CLAUDE-DS', agent: 'claude', backend: 'deepseek' });
  assert.equal(cleanEntry(ds).backend, 'deepseek');
  assert.equal(cleanEntry({ ...ds, backend: 'other' }).backend, undefined, 'an unknown backend is dropped');
  assert.equal(cleanEntry({ ...ds, agent: 'codex' }).backend, undefined, 'an agent that is gone has none');
  assert.equal(cleanEntry({ ...ds, agent: 'opencode' }).backend, undefined, 'an agent that is gone has none');
  assert.equal(cleanEntry({ ...ds, backend: 'official' }).backend, 'official', 'the explicit official is kept (never drawn)');
  const plain = noteRecent([], entry('local', 1, 'c1', { title: 'CLAUDE-DS', agent: 'claude' }));
  const tagged = noteRecent(plain, ds);
  assert.notEqual(tagged, plain, 'the tag arriving is a change of the first entry');
  assert.equal(tagged[0].backend, 'deepseek');
  assert.equal(noteRecent(tagged, ds), tagged, 'the same entry again changes nothing');
});

test('going back to Official is a change of the entry, so the tag goes away', async () => {
  const { noteRecent } = await load();
  const glm = noteRecent([], entry('local', 1, 'x1', { title: 'Claude 1', agent: 'claude', backend: 'glm' }));
  const back = noteRecent(glm, entry('local', 1, 'x1', { title: 'Claude 1', agent: 'claude', backend: 'official' }));
  assert.notEqual(back, glm);
  assert.equal(back[0].backend, 'official');
});

test('replacedEntry names the entry a session made through the fan replaces, and nothing when there is nothing to take out', async () => {
  const { noteRecent, recentKey, replacedEntry } = await load();
  let list = [];
  list = noteRecent(list, entry('local', 1, 'default'));
  list = noteRecent(list, entry('remote:7', 5, 'k1'));
  list = noteRecent(list, entry('local', 1, 'c1', { agent: 'claude' })); // shown at the press
  const old = recentKey(entry('local', 1, 'c1'));
  const made = entry('local', 1, 'n1');
  const after = noteRecent(list, made); // the new session shown: first
  assert.deepEqual(replacedEntry(after, old, recentKey(made)), after[1], 'the entry shown at the press goes');
  assert.equal(replacedEntry(after, old, recentKey(made)).terminalId, 'c1');
  assert.equal(replacedEntry(list, old, recentKey(made)), null, 'the new session is not in the list yet: nothing is taken out');
  assert.equal(replacedEntry(after, old, old), null, 'the same session (an existing notebook file answers its own row): nothing');
  assert.equal(replacedEntry(after, null, recentKey(made)), null, 'no session was shown at the press');
  assert.equal(replacedEntry(after, recentKey(entry('local', 9, 'x')), recentKey(made)), null, 'the old one is not in the list');
  assert.equal(replacedEntry(after, old, null), null);
  assert.equal(replacedEntry(null, old, recentKey(made)), null, 'no list');
  // The rest of the list keeps its order once the entry is forgotten.
  assert.deepEqual(after.filter(item => item !== replacedEntry(after, old, recentKey(made))).map(item => item.terminalId), ['n1', 'k1', 'default']);
});

test('a switch of the view is a change of the first entry, both ways; the explicit terminal is kept for a Claude session only', async () => {
  const { noteRecent, cleanEntry } = await load();
  const claude = more => entry('local', 1, 'v1', { title: 'Claude 1', agent: 'claude', ...more });
  const plain = noteRecent([], claude());
  const chat = noteRecent(plain, claude({ ui: 'chat' }));
  assert.notEqual(chat, plain);
  assert.equal(chat[0].ui, 'chat');
  const back = noteRecent(chat, claude({ ui: 'terminal' }));
  assert.notEqual(back, chat);
  assert.equal(back[0].ui, 'terminal');
  assert.equal(noteRecent(back, claude({ ui: 'terminal' })), back, 'the same entry again changes nothing');
  assert.equal(cleanEntry(claude({ ui: 'terminal' })).ui, 'terminal');
  assert.equal(cleanEntry(claude({ ui: 'other' })).ui, undefined);
  assert.equal(cleanEntry(entry('local', 1, 'v2', { ui: 'terminal' })).ui, undefined, 'a plain terminal has no view');
});

test('the size is the same everywhere it is kept: the page state holds RECENT_MAX for the page and twice that on the server, so nothing cuts it back', async () => {
  const { RECENT_MAX, parseRecent, serializeRecent } = await load();
  const pageSide = require('../public/js/page-state.js');
  const merge = require('../services/page-state-merge');
  const id = '11111111-1111-4111-8111-111111111111';
  const sources = [{ key: 'local', instanceId: id }];
  const shared = Array.from({ length: 45 }, (_, index) => ({ instance: id, task: '1', terminal: `t${index}`, title: '', agent: null, used: 1000 - index }));
  assert.equal(pageSide.recentForPage(shared, sources).length, RECENT_MAX);
  assert.ok(merge.RECENT_KEEP >= 2 * RECENT_MAX);
  const list = Array.from({ length: 35 }, (_, index) => entry('local', 1, `t${index}`));
  assert.equal(parseRecent(serializeRecent(list)).length, RECENT_MAX);
});

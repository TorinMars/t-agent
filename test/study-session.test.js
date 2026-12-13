// The study session of the mouse handle (scripts/h5-shell/study-session.mjs; "The session" in docs/design/study-spelling.md): the words come from the Learn queue, every
// finished word is sent to the answer endpoint at once with its grade, the round in progress stays when the bubble is closed (and is not sent twice), a skip sends
// nothing, the end of a round and the empty state read the summary, the haptics are named for each event. Fake parts (api, timer, haptics): no browser.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const dir = path.join(__dirname, '..', 'scripts', 'h5-shell');
const load = name => import(pathToFileURL(path.join(dir, name)).href);
const ZH = '\u9650\u6d41';
const card = (id, en) => ({ id, kind: 'word', en, zh: `v. ${ZH}`, phonetic: '/x/', suspended: false });
const seeded = seed => { let s = seed; return () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; }; };

// A session over fake parts. `deck`: the cards the queue gives (the answered ones are left out); `timers`: the pending timeouts, run by `fire()`.
async function make(deck, extra = {}) {
  const { createStudySession, ADVANCE_MS } = await load('study-session.mjs');
  const log = { calls: [], haptics: [], notices: [], spoken: [] };
  const timers = [];
  const answered = new Set();
  const modeKept = { on: Boolean(extra.mode) };
  const api = async (method, url, body) => {
    log.calls.push([method, url, body]);
    if (url.startsWith('/api/learn/queue')) return { cards: deck.filter(item => !answered.has(item.id)) };
    if (url === '/api/learn/settings') {
      if (extra.settingsFail) throw new Error('offline');
      if (extra.settingsGate) await extra.settingsGate;
      return extra.noField ? { voice_engine: 'system' } : { study_with_handle: extra.on !== false, voice_engine: 'system' };
    }
    if (url === '/api/learn/summary') return { next_due_at: extra.nextDue || null, new_left: 0, words: 12 };
    if (url === '/api/learn/new-words') return { new_left: 5 };
    const match = /^\/api\/learn\/cards\/(\d+)\/answer$/.exec(url);
    if (match) {
      if (extra.fail) { const error = new Error('boom'); error.status = extra.fail; throw error; }
      answered.add(Number(match[1]));
      return { card: { id: Number(match[1]), due_at: new Date(Date.UTC(2030, 0, 1)).toISOString() } };
    }
    throw new Error(`unexpected ${method} ${url}`);
  };
  const session = createStudySession({
    api, random: seeded(3), haptic: name => log.haptics.push(name), notify: text => log.notices.push(text), speak: text => log.spoken.push(text), tag: info => (info.gaveUp ? 'unknown' : 'spelling'),
    setTimer: fn => { timers.push(fn); return timers.length; }, clearTimer: id => { timers[id - 1] = null; },
    readMode: () => modeKept.on, writeMode: on => { modeKept.on = on; },
    saveSetting: extra.saveSetting ? async patch => extra.saveSetting(patch, log) : undefined,
  });
  const settle = () => new Promise(done => setImmediate(done));
  const fire = async () => { const pending = timers.splice(0).filter(Boolean); for (const fn of pending) fn(); await settle(); };
  const spell = word => { for (const ch of word) { const state = session.getState(); const entry = state.round.entries[state.round.order[state.round.cursor]]; const used = new Set(entry.word.placed.map(item => item.tile)); session.press(entry.word.tiles.find(tile => !used.has(tile.id) && tile.ch === ch).id); } };
  const shown = () => { const state = session.getState(); return state.round ? state.round.entries[state.round.order[state.round.cursor]] : null; };
  return { session, log, fire, settle, spell, shown, ADVANCE_MS, modeKept };
}

test('open reads the spell queue and starts a round of five; the setting is read from the Learn settings', async () => {
  const { session, log, settle } = await make(['cache', 'token', 'retry', 'queue', 'mutex', 'extra'].map((word, index) => card(index + 1, word)));
  assert.equal(session.enabled(), false, 'nothing is known until the settings are read');
  await session.refreshSettings();
  assert.equal(session.enabled(), true);
  session.setSettings({ study_with_handle: false });
  assert.equal(session.enabled(), false, 'the Learn page tells it at once');
  session.setAnchor({ x: 370, y: 624, area: { left: 0, top: 88, right: 390, bottom: 692 } });
  session.open();
  assert.equal(session.getState().phase, 'loading');
  await settle();
  const state = session.getState();
  assert.deepEqual([state.open, state.phase, state.round.entries.length], [true, 'round', 5]);
  assert.match(log.calls.find(call => call[1].startsWith('/api/learn/queue'))[1], /mode=spell/);
});

test('a finished word is sent at once with its grade, the next word comes after the pause, and a round of two ends with the result', async () => {
  const { session, log, fire, settle, spell, shown } = await make([card(1, 'cat'), card(2, 'dog')]);
  session.open();
  await settle();
  spell('cat');
  await settle();
  const sent = () => log.calls.filter(call => call[0] === 'POST' && /answer$/.test(call[1]));
  assert.deepEqual(sent().map(call => [call[1], call[2]]), [['/api/learn/cards/1/answer', { mode: 'spell', grade: 'good', correct: true, answer: 'cat' }]], 'sent as soon as the word was done');
  assert.equal(shown().card.id, 1, 'the finished word stays on the screen for the pause');
  assert.deepEqual(log.haptics.filter(name => name === 'word'), ['word']);
  assert.equal(shown().due, Date.UTC(2030, 0, 1), 'the next due time of the card came back');
  await fire();
  assert.equal(shown().card.id, 2, 'then the next word');
  // The second word: "I don't know" is again.
  session.giveUp();
  await settle();
  assert.equal(sent()[1][2].grade, 'again');
  assert.equal(sent()[1][2].tag, 'unknown');
  await fire();
  assert.equal(session.getState().phase, 'round', 'the revealed word waits for the tap: it does not end the round by itself');
  assert.equal(shown().card.id, 2);
  session.nextWord();
  const state = session.getState();
  assert.equal(state.phase, 'end');
  assert.deepEqual(log.haptics.at(-1), 'round');
  await settle();
  assert.equal(session.getState().end.more, false, 'the queue is empty: Done only');
  const { viewOf } = await load('study-session.mjs');
  const view = viewOf(session.getState());
  assert.deepEqual([view.result.size, view.result.first, view.result.practise.map(entry => entry.en)], [2, 1, ['dog']]);
  assert.equal(view.result.nextDue, Date.UTC(2030, 0, 1));
});

test('closing keeps the round at the same word; opening again carries on; a skip sends nothing and a finished word is never sent twice', async () => {
  const { session, log, fire, settle, spell, shown } = await make([card(1, 'cat'), card(2, 'dog'), card(3, 'fox')]);
  session.open();
  await settle();
  spell('c');
  session.close();
  assert.equal(session.getState().open, false);
  assert.equal(shown().word.placed.length, 1, 'the round is kept in memory');
  session.open();
  assert.equal(shown().word.placed.length, 1, 'opened again at the same word with its letter');
  assert.equal(log.calls.filter(call => call[1].startsWith('/api/learn/queue')).length, 1, 'the queue is not read again');
  session.skip();
  assert.equal(shown().card.id, 2, 'the skip: the next word');
  assert.equal(log.calls.some(call => /answer$/.test(call[1])), false, 'a skip sends nothing');
  assert.equal(log.haptics.includes('skip'), true);
  assert.equal(session.back(), false, 'nothing before the first word of the round');
  // Finish dog while the bubble is closed in the pause: it is sent once, and the next word is fox (cat, skipped, comes last).
  spell('dog');
  await settle();
  session.close();
  await fire();
  session.open();
  await settle();
  assert.equal(log.calls.filter(call => /cards\/2\/answer$/.test(call[1])).length, 1, 'sent once');
  assert.equal(shown().card.id, 3, 'a finished word is not shown again on opening: the next one is');
  assert.equal(session.back(), true, 'the wheel up shows the word before, as it ended');
  assert.equal(shown().card.id, 2);
});

// A word whose answer was shown (the third wrong tile, "I don't know") waits for the person: no timer, the "Next word" button (session.nextWord) or the wheel down moves on.
test('a revealed word starts no timer and waits for the tap, after "I don\'t know" and after the third wrong tile; a right word still moves on after ADVANCE_MS', async () => {
  const { session, log, fire, settle, spell, shown, ADVANCE_MS } = await make([card(1, 'cat'), card(2, 'dog'), card(3, 'fox')]);
  assert.equal(ADVANCE_MS, 800, 'a right word keeps its pause');
  session.open();
  await settle();
  const sent = () => log.calls.filter(call => call[0] === 'POST' && /answer$/.test(call[1]));
  // "I don't know": the answer is shown, sent once, and nothing is scheduled however long it takes.
  session.giveUp();
  await settle();
  assert.equal(shown().word.status, 'revealed');
  assert.equal(sent().length, 1);
  await fire();
  await fire();
  assert.deepEqual([shown().card.id, session.getState().round.cursor], [1, 0], 'no advance by itself, also after the timers ran');
  assert.equal(session.hint(), false, 'a tap on the handle (the hint) does nothing on a revealed word');
  assert.equal(session.press(shown().word.tiles[0].id), false, 'no tile is taken');
  assert.equal(session.getState().round.entries[0].word.status, 'revealed');
  // The button: the next word, one tick, no second answer.
  log.haptics.length = 0;
  assert.equal(session.nextWord(), true);
  assert.equal(shown().card.id, 2);
  assert.deepEqual(log.haptics, ['tick']);
  assert.equal(sent().length, 1, 'the answer is not sent again');
  assert.equal(session.nextWord(), false, 'a word in play is not moved by the button');
  // The third wrong tile: the same wait.
  const word = shown().word;
  for (let i = 0; i < 3; i += 1) { const entry = shown(); const bad = entry.word.tiles.find(tile => tile.ch !== 'd' && !entry.word.placed.some(item => item.tile === tile.id)); session.press(bad.id); }
  await settle();
  assert.equal(shown().word.status, 'revealed');
  assert.equal(shown().word.word, word.word);
  await fire();
  assert.equal(shown().card.id, 2, 'the third wrong tile: the answer waits too');
  assert.equal(sent()[1][2].grade, 'again');
  session.nextWord();
  assert.equal(shown().card.id, 3);
  // A right word moves on by itself after the pause (a timer of ADVANCE_MS is set), the answer already sent.
  spell('fox');
  await settle();
  assert.equal(shown().card.id, 3, 'the finished word stays for the pause');
  await fire();
  assert.equal(session.getState().phase, 'end', 'then the round goes on by itself: it was the last word');
  assert.equal(sent().length, 3);
});

test('a timer of ADVANCE_MS is set for a right word and for none after the answer was shown (the delay itself)', async () => {
  const { createStudySession, ADVANCE_MS } = await load('study-session.mjs');
  const delays = [];
  const api = async (method, url) => (url.startsWith('/api/learn/queue') ? { cards: [card(1, 'cat'), card(2, 'dog')] } : url === '/api/learn/summary' ? {} : { card: { id: 1 } });
  const session = createStudySession({ api, random: seeded(3), setTimer: (fn, ms) => { delays.push(ms); return delays.length; }, clearTimer: () => {} });
  session.open();
  await new Promise(done => setImmediate(done));
  const state = () => session.getState().round.entries[session.getState().round.order[session.getState().round.cursor]];
  for (const ch of 'cat') { const entry = state(); const used = new Set(entry.word.placed.map(item => item.tile)); session.press(entry.word.tiles.find(tile => !used.has(tile.id) && tile.ch === ch).id); }
  assert.deepEqual(delays, [ADVANCE_MS], 'a right word: one timer of 800 ms');
  session.nextWord();
  session.giveUp();
  assert.deepEqual(delays, [ADVANCE_MS], 'a revealed word: no new timer');
});

test('the wheel down on a revealed word is the same as "Next word": it moves on, counts no skip and sends nothing more; the wheel up still goes back', async () => {
  const { session, log, settle, shown } = await make([card(1, 'cat'), card(2, 'dog')]);
  session.open();
  await settle();
  session.giveUp();
  await settle();
  const posts = () => log.calls.filter(call => /answer$/.test(call[1])).length;
  assert.equal(posts(), 1);
  assert.equal(session.skip(), true);
  const entry = session.getState().round.entries[0];
  assert.deepEqual([shown().card.id, entry.skips, entry.left, entry.word.status], [2, 0, false, 'revealed'], 'the next word; the revealed word was not skipped');
  assert.equal(posts(), 1, 'no second answer');
  assert.equal(session.back(), true, 'the wheel up: the word before, as it ended, with its answer');
  assert.deepEqual([shown().card.id, shown().word.status], [1, 'revealed']);
  await settle();
  assert.equal(session.getState().round.cursor, 0, 'it waits there: no timer moves it');
  // On the last word the wheel down ends the round.
  session.skip();
  session.giveUp();
  await settle();
  assert.equal(session.getState().round.cursor, 1);
  assert.equal(session.skip(), true);
  assert.equal(session.getState().phase, 'end');
  assert.equal(log.calls.filter(call => /answer$/.test(call[1])).length, 2);
});

test('a revealed word comes back with its answer after the bubble was closed and opened again (the chip), never advances by itself, and its answer is sent once; a right word does move on', async () => {
  const { session, log, fire, settle, spell, shown } = await make([card(1, 'cat'), card(2, 'dog'), card(3, 'fox')]);
  session.open();
  await settle();
  session.giveUp();
  await settle();
  session.pause('asks'); // collapsed into the chip
  assert.deepEqual([session.getState().open, session.getState().paused], [false, 'asks']);
  await fire();
  session.open(); // the chip tapped
  await fire();
  assert.deepEqual([session.getState().open, shown().card.id, shown().word.status], [true, 1, 'revealed'], 'the same word, the answer shown, not advanced');
  session.close();
  session.open();
  await fire();
  assert.equal(shown().card.id, 1, 'closed and opened by hand: the same');
  assert.equal(log.calls.filter(call => /cards\/1\/answer$/.test(call[1])).length, 1, 'the answer is sent once');
  session.nextWord();
  assert.equal(shown().card.id, 2);
  // A right word whose pause ran out while the bubble was closed moves on at opening (as before).
  spell('dog');
  await settle();
  session.close();
  session.open();
  assert.equal(shown().card.id, 3, 'a right word moves on');
  assert.equal(log.calls.filter(call => /cards\/2\/answer$/.test(call[1])).length, 1);
});

test('a wrong tile buzzes, the haptic names are one for each event, and the answer a failed request leaves is tried again later', async () => {
  const { session, log, settle, spell, shown } = await make([card(1, 'ab')], { fail: 500 });
  session.open();
  await settle();
  const entry = shown();
  session.press(entry.word.tiles.find(tile => tile.ch === 'b').id); // the first letter is a: refused
  assert.equal(log.haptics.at(-1), 'reject');
  session.hint();
  assert.equal(log.haptics.at(-1), 'hint');
  spell('b');
  assert.equal(log.haptics.at(-1), 'word');
  session.undo();
  assert.equal(log.haptics.filter(name => name === 'undo').length, 0, 'a finished word cannot be taken back');
  await settle();
  const posts = log.calls.filter(call => /answer$/.test(call[1]));
  assert.ok(posts.length >= 1, 'the answer was tried');
  assert.equal(posts[0][2].grade, 'hard');
  assert.equal(posts[0][2].correct, false);
});

test('nothing due: the empty state has the next due time; a word that needs a server error is not shown; new words reload the queue', async () => {
  const when = new Date(Date.UTC(2030, 0, 1, 12)).toISOString();
  const { session, log, settle } = await make([], { nextDue: when });
  session.open();
  await settle();
  const state = session.getState();
  assert.deepEqual([state.phase, state.empty.nextDue, state.empty.canAddNew], ['empty', Date.parse(when), true]);
  await session.moreNewWords();
  assert.equal(log.calls.some(call => call[1] === '/api/learn/new-words' && call[2].count === 5), true);
  assert.equal(session.getState().phase, 'empty', 'still nothing in this fake deck');
  session.close();
  assert.equal(session.getState().phase, 'idle', 'a closed empty state is gone: the next opening reads the queue again');
});

// The two fallback messages of the session (shown when a failure carries no text of its own) are English literals: the page translates what is on the screen by
// its dictionary, so each needs its Chinese entry ("Interface language" in docs/design/interface-language.md).
test('the fallback messages of the session have Chinese text in the dictionaries', () => {
  const root = path.join(__dirname, '..');
  const keys = new Set();
  const sandbox = { I18n: { add: map => Object.keys(map).forEach(key => keys.add(key)) } };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const file of ['i18n-zh-ui.js', 'i18n-zh-server.js', 'i18n-zh-extra.js']) vm.runInContext(fs.readFileSync(path.join(root, 'public', 'js', file), 'utf8'), sandbox);
  const source = fs.readFileSync(path.join(dir, 'study-session.mjs'), 'utf8');
  const literals = [...source.matchAll(/deps\.notify\([^;]*?: '([^']+)'\)/g)].map(match => match[1]);
  assert.deepEqual(literals, ['Could not save your answer.', 'Could not turn on Study with the handle.', 'Could not add new words.']);
  for (const text of literals) assert.ok(keys.has(text), `"${text}" has Chinese text in public/js/i18n-zh-ui.js`);
});

test('the Study button is offered while the learning settings have the field, on or off; the first choice with the setting off saves it, switches the mode on and opens the bubble', async () => {
  const deck = ['cache', 'token', 'retry', 'queue', 'mutex'].map((word, index) => card(index + 1, word));
  const saved = [];
  const { session, log, settle, modeKept } = await make(deck, { saveSetting: patch => { saved.push(patch); return { study_with_handle: true, study_start_s: 15 }; } });
  assert.equal(session.available(), true, 'nothing is known until the settings are read: the button is offered (optimistic)');
  session.setSettings({ voice_engine: 'system' });
  assert.equal(session.available(), false, 'a server that answered without the field (an older one): no button');
  session.setSettings({ study_with_handle: false, study_start_s: 15 });
  assert.deepEqual([session.available(), session.enabled()], [true, false], 'the setting is off and the button is there');
  assert.equal(await session.choose(), 'enabled');
  assert.deepEqual(saved, [{ study_with_handle: true }], 'one save of the shared Learn setting');
  assert.deepEqual([session.enabled(), session.getState().mode, session.getState().open, modeKept.on], [true, true, true, true]);
  await settle();
  assert.equal(session.getState().phase, 'round');
  assert.deepEqual(log.notices, []);
  // With the setting on the same button is the switch of the automatic mode: nothing is saved again.
  assert.equal(await session.choose(), 'toggled');
  assert.deepEqual([session.getState().mode, session.getState().open, saved.length], [false, false, 1]);
  assert.equal(await session.choose(), 'toggled');
  assert.deepEqual([session.getState().mode, session.getState().open, saved.length], [true, true, 1]);
});

test('a failed save of the setting shows the error and opens nothing', async () => {
  const { session, log } = await make([], { saveSetting: () => { throw new Error('Learning settings are kept on a normal computer'); } });
  session.setSettings({ study_with_handle: false });
  assert.equal(await session.choose(), 'failed');
  assert.deepEqual(log.notices, ['Learning settings are kept on a normal computer']);
  assert.deepEqual([session.enabled(), session.getState().mode, session.getState().open], [false, false, false]);
  // A save that throws without a message says so in its own words.
  const quiet = await make([], { saveSetting: () => { throw new Error(''); } });
  quiet.session.setSettings({ study_with_handle: false });
  assert.equal(await quiet.session.choose(), 'failed');
  assert.deepEqual(quiet.log.notices, ['Could not turn on Study with the handle.']);
  // A second choice while a save is running does nothing.
  let release;
  const slow = await make([], { saveSetting: () => new Promise(done => { release = () => done({ study_with_handle: true }); }) });
  slow.session.setSettings({ study_with_handle: false });
  const first = slow.session.choose();
  assert.equal(await slow.session.choose(), 'none');
  release();
  assert.equal(await first, 'enabled');
});

test('the settings not known yet: the button is offered; choosing waits for the read (the touch\'s own), then goes on or says it cannot', async () => {
  // The answer arrives late; the button is chosen before it: one read only, then the first choice saves the setting.
  let open;
  const gate = new Promise(done => { open = done; });
  const saved = [];
  const late = await make([], { on: false, settingsGate: gate, saveSetting: patch => { saved.push(patch); return { study_with_handle: true }; } });
  assert.equal(late.session.available(), true);
  const touch = late.session.refreshSettings(); // the touch of the handle
  const choice = late.session.choose();
  await late.settle();
  assert.deepEqual(saved, [], 'nothing is saved while the answer is awaited');
  open();
  await touch;
  assert.equal(await choice, 'enabled');
  assert.equal(late.log.calls.filter(call => call[1] === '/api/learn/settings').length, 1, 'the touch\'s read is the only read');
  assert.deepEqual([saved, late.session.getState().mode, late.session.getState().open], [[{ study_with_handle: true }], true, true]);
  // A server that answers without the field: the error and nothing opens; after the answer the button is gone.
  const old = await make([], { noField: true, saveSetting: () => { throw new Error('must not save'); } });
  assert.equal(old.session.available(), true);
  assert.equal(await old.session.choose(), 'failed');
  assert.deepEqual(old.log.notices, ['Could not turn on Study with the handle.']);
  assert.deepEqual([old.session.available(), old.session.getState().open, old.session.getState().mode], [false, false, false]);
  // A read that fails (offline): the error, no bubble, the button stays offered.
  const down = await make([], { settingsFail: true, saveSetting: () => { throw new Error('must not save'); } });
  assert.equal(await down.session.choose(), 'failed');
  assert.deepEqual(down.log.notices, ['Could not turn on Study with the handle.']);
  assert.deepEqual([down.session.available(), down.session.getState().open], [true, false]);
  // The setting is on when the answer comes: the same choice is the switch of the automatic mode, nothing is saved.
  const on = await make(['cache', 'token', 'retry', 'queue', 'mutex'].map((word, index) => card(index + 1, word)), { on: true, saveSetting: () => { throw new Error('must not save'); } });
  assert.equal(await on.session.choose(), 'toggled');
  assert.deepEqual([on.session.getState().mode, on.session.getState().open], [true, true]);
});

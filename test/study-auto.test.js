// The automatic mode of the study bubble (scripts/h5-shell/study-auto.mjs; "The automatic mode" in docs/design/study-spelling.md): the pure step (when the bubble
// opens by itself, when it gives way to the agent), the agent's state read from the page's own state, and the controller over the real study session with a fake
// clock. No browser.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const dir = path.join(__dirname, '..', 'scripts', 'h5-shell');
const load = name => import(pathToFileURL(path.join(dir, name)).href);
const ZH = '\u9650\u6d41';
const card = (id, en) => ({ id, kind: 'word', en, zh: `v. ${ZH}`, phonetic: '/x/', suspended: false });
const seeded = seed => { let s = seed; return () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; }; };

// A study session over fake parts and a clock: `advance(ms)` moves the clock and runs the timers that are due.
async function make({ values = { study_with_handle: true, study_start_s: 15 }, mode = true, deck = ['cache', 'token', 'retry', 'queue', 'mutex'] } = {}) {
  const { createStudySession } = await load('study-session.mjs');
  const { createStudyAuto } = await load('study-auto.mjs');
  let clock = 1_000_000;
  const timers = new Map();
  let nextId = 1;
  const setTimer = (fn, ms) => { const id = nextId++; timers.set(id, { fn, at: clock + ms }); return id; };
  const clearTimer = id => { timers.delete(id); };
  const stored = { mode };
  const calls = [];
  const api = async (method, url) => {
    calls.push([method, url]);
    if (url.startsWith('/api/learn/queue')) return { cards: deck.map((word, index) => card(index + 1, word)) };
    if (url === '/api/learn/settings') return values;
    if (url === '/api/learn/summary') return { due: 7, done_today: 4, goal: 10, next_due_at: null, new_left: 0, words: 12 };
    throw new Error(`unexpected ${method} ${url}`);
  };
  const session = createStudySession({
    api, random: seeded(3), setTimer, clearTimer, haptic: () => {}, notify: () => {}, speak: () => {}, tag: () => 'spelling',
    readMode: () => stored.mode, writeMode: on => { stored.mode = on; },
  });
  session.setAnchor({ x: 370, y: 624, area: { left: 0, top: 88, right: 390, bottom: 692 } });
  session.setSettings(values);
  const auto = createStudyAuto({ session, setTimer, clearTimer, now: () => clock });
  const settle = () => new Promise(done => setImmediate(done));
  const advance = async ms => {
    const end = clock + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      clock = Math.max(clock, due[1].at);
      due[1].fn();
      await settle();
    }
    clock = end;
    await settle();
  };
  const agent = async (kind, target = 'local|1|a') => { auto.update({ target, agent: kind }); await settle(); };
  return { session, auto, agent, advance, stored, calls, settle, state: () => session.getState() };
}

test('agentOf reads the page state: working, asks, finished, idle, and none for a shell or a notebook', async () => {
  const { agentOf } = await load('study-auto.mjs');
  const target = { sourceKey: 'local', taskId: 1, terminalId: 'a' };
  const state = (activity, extra = {}) => ({ shownTarget: target, terminalAgent: 'claude', terminalActivity: { local: { 1: { a: activity } } }, attention: { items: [] }, ...extra });
  assert.equal(agentOf(state('running')), 'working');
  assert.equal(agentOf(state('select')), 'asks');
  assert.equal(agentOf(state('accept')), 'asks');
  assert.equal(agentOf(state('done')), 'finished');
  assert.equal(agentOf(state(undefined)), 'idle');
  assert.equal(agentOf(state('running', { terminalAgent: null })), 'none', 'a plain shell has no agent');
  assert.equal(agentOf(state('running', { terminalAgent: '' })), 'none');
  assert.equal(agentOf(state('running', { terminalAgent: 'notebook' })), 'none', 'a notebook is not an agent');
  assert.equal(agentOf(state('running', { shownTarget: null })), 'none');
  const waiting = { local: { 1: { a: 'running' } } };
  const item = { status: 'waiting_user', engine: 'local', context: { tagent: { task_id: 1, terminal_id: 'a' } } };
  assert.equal(agentOf({ ...state('running'), terminalActivity: waiting, attention: { items: [item] } }), 'asks', 'a T-Attention task of the session that waits for the person');
});

test('the start time setting: the choices, the default and an unknown value', async () => {
  const { startMsOf, START_CHOICES, DEFAULT_START_S } = await load('study-auto.mjs');
  assert.deepEqual([...START_CHOICES], [5, 15, 30, 60]);
  assert.equal(DEFAULT_START_S, 15);
  assert.equal(startMsOf({ study_start_s: 30 }), 30_000);
  assert.equal(startMsOf({ study_start_s: 5 }), 5_000);
  assert.equal(startMsOf({ study_start_s: 7 }), 15_000);
  assert.equal(startMsOf({}), 15_000);
  assert.equal(startMsOf(null), 15_000);
});

test('working long enough starts the bubble, and a shorter time does not', async () => {
  const w = await make();
  await w.agent('working');
  await w.advance(14_000);
  assert.equal(w.state().open, false, 'not yet');
  await w.advance(1_000);
  assert.equal(w.state().open, true, 'after the start time');
  assert.equal(w.state().phase === 'loading' || w.state().phase === 'round', true);
  await w.settle();
  assert.equal(w.state().phase, 'round');
});

test('the start time is the Learn setting: 5 s starts sooner, 30 s later', async () => {
  const fast = await make({ values: { study_with_handle: true, study_start_s: 5 } });
  await fast.agent('working');
  await fast.advance(5_000);
  assert.equal(fast.state().open, true);
  const slow = await make({ values: { study_with_handle: true, study_start_s: 30 } });
  await slow.agent('working');
  await slow.advance(29_000);
  assert.equal(slow.state().open, false);
  await slow.advance(1_000);
  assert.equal(slow.state().open, true);
});

test('a plain shell never starts it, nor does an agent at rest, nor the switch off, nor the Learn setting off', async () => {
  const shell = await make();
  await shell.agent('none');
  await shell.advance(120_000);
  assert.equal(shell.state().open, false);
  const idle = await make();
  await idle.agent('idle');
  await idle.advance(120_000);
  assert.equal(idle.state().open, false);
  const off = await make({ mode: false });
  await off.agent('working');
  await off.advance(120_000);
  assert.equal(off.state().open, false, 'the fan\'s Study switch is off');
  const unset = await make({ values: { study_with_handle: false } });
  await unset.agent('working');
  await unset.advance(120_000);
  assert.equal(unset.state().open, false, 'the Learn setting is off');
});

test('the agent asking collapses the bubble at once and the round stays at the same word', async () => {
  const w = await make();
  await w.agent('working');
  await w.advance(15_000);
  await w.settle();
  const entry = () => w.state().round.entries[w.state().round.order[w.state().round.cursor]];
  const first = entry();
  w.session.press(first.word.tiles[0].id); // a letter placed (right or not, the word keeps it)
  const letters = JSON.stringify(entry().word.placed);
  await w.agent('asks');
  const state = w.state();
  assert.deepEqual([state.open, state.paused], [false, 'asks']);
  assert.equal(JSON.stringify(entry().word.placed), letters, 'the letters stay');
  assert.equal(state.round.entries.length, 5);
  assert.equal(w.state().agent, 'asks');
});

test('after a question the bubble returns when the agent has worked for the start time again, at the same word', async () => {
  const w = await make();
  await w.agent('working');
  await w.advance(15_000);
  await w.settle();
  const id = w.state().round.entries[0].card.id;
  await w.agent('asks');
  assert.equal(w.state().open, false);
  await w.advance(60_000);
  assert.equal(w.state().open, false, 'still waiting for the person: nothing reopens it');
  await w.agent('working');
  await w.advance(14_000);
  assert.equal(w.state().open, false);
  assert.equal(w.state().paused, 'asks', 'the chip stays meanwhile');
  await w.advance(1_000);
  assert.deepEqual([w.state().open, w.state().paused], [true, null]);
  assert.equal(w.state().round.entries[0].card.id, id);
  assert.equal(w.calls.filter(call => call[1].startsWith('/api/learn/queue')).length, 1, 'the round was not read again');
});

test('a tap on the chip (open) brings it back at once, also while the agent is still asking', async () => {
  const w = await make();
  await w.agent('working');
  await w.advance(15_000);
  await w.settle();
  await w.agent('asks');
  w.session.open();
  assert.deepEqual([w.state().open, w.state().paused], [true, null]);
  await w.settle();
  assert.equal(w.state().open, true, 'the person asked for it: it does not collapse again by itself');
});

test('a finish collapses it into the finished chip, and only the chip (not time) brings it back', async () => {
  const w = await make();
  await w.agent('working');
  await w.advance(15_000);
  await w.settle();
  await w.agent('finished');
  assert.deepEqual([w.state().open, w.state().paused], [false, 'finished']);
  await w.agent('idle');
  await w.advance(300_000);
  assert.deepEqual([w.state().open, w.state().paused], [false, 'finished'], 'the agent has stopped: no reopening by itself');
  w.session.open();
  assert.deepEqual([w.state().open, w.state().paused], [true, null]);
});

test('a finish seen as "not working" after a short grace also pauses, and a flicker inside a stretch does not', async () => {
  const w = await make();
  await w.agent('working');
  await w.advance(15_000);
  await w.settle();
  await w.agent('idle'); // a flicker
  await w.advance(400);
  assert.equal(w.state().open, true);
  await w.agent('working');
  await w.advance(5_000);
  assert.equal(w.state().open, true, 'the stretch went on');
  await w.agent('idle');
  await w.advance(1_100);
  assert.deepEqual([w.state().open, w.state().paused], [false, 'finished']);
});

test('after a finish a new turn of work starts it again after the start time', async () => {
  const w = await make();
  await w.agent('working');
  await w.advance(15_000);
  await w.settle();
  await w.agent('finished');
  await w.agent('idle');
  await w.agent('working');
  await w.advance(14_000);
  assert.equal(w.state().open, false);
  assert.equal(w.state().paused, 'finished');
  await w.advance(1_000);
  assert.equal(w.state().open, true);
});

test('a question that went away without work (Esc) turns the chip into the finished one', async () => {
  const w = await make();
  await w.agent('working');
  await w.advance(15_000);
  await w.settle();
  await w.agent('asks');
  assert.equal(w.state().paused, 'asks');
  await w.agent('idle');
  assert.equal(w.state().paused, 'finished');
});

test('a bubble the person closes does not reopen during that turn, and may start again in the next turn', async () => {
  const w = await make();
  await w.agent('working');
  await w.advance(15_000);
  await w.settle();
  w.session.close();
  await w.settle();
  await w.advance(120_000);
  assert.equal(w.state().open, false, 'the same turn of work: it stays closed');
  assert.equal(w.state().paused, null, 'no chip: the person closed it');
  await w.agent('asks');
  await w.agent('working');
  await w.advance(14_000);
  assert.equal(w.state().open, false);
  await w.advance(1_000);
  assert.equal(w.state().open, true, 'the next turn');
});

test('the agent asking while no bubble is up leaves no chip', async () => {
  const w = await make();
  await w.agent('working');
  await w.advance(5_000);
  await w.agent('asks');
  assert.deepEqual([w.state().open, w.state().paused], [false, null]);
  await w.advance(30_000);
  assert.equal(w.state().open, false);
});

test('switching to a shell (no agent) drops the chip; the switch off drops it too', async () => {
  const w = await make();
  await w.agent('working');
  await w.advance(15_000);
  await w.settle();
  await w.agent('asks');
  assert.equal(w.state().paused, 'asks');
  await w.agent('none', 'local|2|b');
  assert.equal(w.state().paused, null);
  const v = await make();
  await v.agent('working');
  await v.advance(15_000);
  await v.settle();
  await v.agent('finished');
  assert.equal(v.state().paused, 'finished');
  v.session.setMode(false);
  assert.deepEqual([v.state().open, v.state().paused, v.state().mode], [false, null, false]);
  assert.equal(v.stored.mode, false, 'the choice is kept for this device');
});

test('pause keeps an end screen and the empty state, and open shows them again', async () => {
  const w = await make({ deck: [] });
  await w.agent('working');
  await w.advance(15_000);
  await w.settle();
  await w.settle();
  assert.equal(w.state().phase, 'empty');
  await w.agent('asks');
  assert.deepEqual([w.state().open, w.state().paused, w.state().phase], [false, 'asks', 'empty']);
  w.session.open();
  assert.deepEqual([w.state().open, w.state().phase], [true, 'empty']);
  assert.equal(w.calls.filter(call => call[1].startsWith('/api/learn/queue')).length, 1);
});

test('the session: setMode keeps the choice and opens the bubble now; the summary gives the day\'s numbers', async () => {
  const w = await make({ mode: false });
  assert.equal(w.state().mode, false);
  w.session.setMode(true);
  assert.deepEqual([w.state().mode, w.state().open, w.stored.mode], [true, true, true]);
  await w.session.refreshToday(true);
  assert.deepEqual(w.state().today, { done: 4, goal: 10, due: 7 });
  w.session.toggleMode();
  assert.deepEqual([w.state().mode, w.state().open], [false, false]);
});

test('ringOf: the share of the day\'s goal, full when nothing is due after some words, and the badge', async () => {
  const { ringOf } = await load('study-auto.mjs');
  assert.deepEqual(ringOf({ done: 4, goal: 10, due: 7 }), { fraction: 0.4, badge: 7 });
  assert.deepEqual(ringOf({ done: 14, goal: 10, due: 3 }), { fraction: 1, badge: 3 });
  assert.deepEqual(ringOf({ done: 4, goal: 10, due: 0 }), { fraction: 1, badge: 0 }, 'nothing is due: the ring is full, no badge');
  assert.deepEqual(ringOf({ done: 0, goal: 10, due: 0 }), { fraction: 0, badge: 0 });
  assert.deepEqual(ringOf(null), { fraction: 0, badge: 0 });
  assert.deepEqual(ringOf({ done: 3, goal: 0, due: 120 }), { fraction: 1, badge: 99 }, 'a goal of 0 does not divide; the badge stops at 99');
});

test('the chip\'s words follow the reason and the agent', async () => {
  const { chipWords } = await load('study-auto.mjs');
  assert.deepEqual(chipWords({ paused: 'asks', agent: 'asks', round: null }), { title: 'Agent needs you', dot: 'asks', sub: '' });
  assert.deepEqual(chipWords({ paused: 'finished', agent: 'idle', round: { position: 2, total: 5 } }), { title: 'Agent finished', dot: 'finished', sub: { template: 'Round paused at {1} / {2}', values: [2, 5] } });
  assert.deepEqual(chipWords({ paused: 'asks', agent: 'working', round: { position: 3, total: 5 } }).title, 'Agent working');
  assert.equal(chipWords({ paused: 'asks', agent: 'working', round: null }).dot, 'working');
});

test('placeChip: on the handle\'s side, 120 px above the disc, below it near the top, always inside the area', async () => {
  const { placeChip } = await load('study-layout.mjs');
  const area = { left: 0, top: 88, right: 390, bottom: 692 };
  assert.deepEqual(placeChip({ handle: { x: 370, y: 624 }, area }), { side: 'right', top: 460 }, 'the prototype: top 460 for the handle at 624');
  assert.deepEqual(placeChip({ handle: { x: 20, y: 624 }, area }), { side: 'left', top: 460 });
  assert.equal(placeChip({ handle: { x: 370, y: 150 }, area }).top, 186, 'no room above: below the disc');
  assert.ok(placeChip({ handle: { x: 370, y: 690 }, area }).top <= 692 - 8 - 44);
  assert.ok(placeChip({ handle: { x: 200, y: 100 }, area }).top >= 96);
});

test('the first read of the settings at a page load goes through the shared read and adds no request of its own', async () => {
  const { createStudySession } = await load('study-session.mjs');
  const calls = [];
  let shared = 0;
  const api = async (method, url) => { calls.push(url); if (url === '/api/learn/settings') return { study_with_handle: true, study_start_s: 30 }; if (url === '/api/learn/summary') return { due: 3, done_today: 1, goal: 20 }; throw new Error(url); };
  const session = createStudySession({ api, sharedSettings: async () => { shared += 1; return { study_with_handle: true, study_start_s: 60 }; }, readMode: () => true, writeMode: () => {} });
  await session.refreshSettings(true);
  assert.equal(shared, 1);
  assert.deepEqual(calls.filter(url => url === '/api/learn/settings'), [], 'no request of its own for the settings');
  assert.equal(session.getState().settings.values.study_start_s, 60, 'the value of the shared read');
  assert.equal(session.enabled(), true);
  await session.refreshSettings(true);
  assert.equal(shared, 1, 'within 30 s nothing is read again');
});

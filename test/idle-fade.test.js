// The idle fade of the mouse handle (scripts/h5-shell/idle-fade.mjs; "The handle fades when idle" in docs/design/page-terminal-mouse-ball.md): the state machine on a
// fake clock. The real handle is scripts/test-h5-mouse-ball-browser.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'idle-fade.mjs')).href);

// A fake clock: `set` keeps one timer, `advance(ms)` runs it when its time has come.
function clock() {
  const state = { now: 0, timers: new Map(), next: 1, sets: 0, clears: 0 };
  return {
    state,
    set: (fn, ms) => { const id = state.next++; state.sets += 1; state.timers.set(id, { fn, at: state.now + ms }); return id; },
    clear: id => { state.clears += 1; state.timers.delete(id); },
    advance(ms) {
      const end = state.now + ms;
      for (;;) {
        const due = [...state.timers.entries()].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        state.timers.delete(due[0]);
        state.now = due[1].at;
        due[1].fn();
      }
      state.now = end;
    },
    pending: () => state.timers.size,
  };
}
async function make(options = {}) {
  const { createIdleFade, IDLE_MS, IDLE_OPACITY } = await load();
  const c = clock();
  const changes = [];
  const fade = createIdleFade({ set: c.set, clear: c.clear, onChange: faded => changes.push(faded), ...options });
  return { fade, c, changes, IDLE_MS, IDLE_OPACITY };
}

test('the numbers: 3 seconds, 35% opacity', async () => {
  const { IDLE_MS, IDLE_OPACITY } = await make();
  assert.equal(IDLE_MS, 3000);
  assert.equal(IDLE_OPACITY, 0.35);
});

test('it fades once after 3 seconds untouched, when the handle first rests', async () => {
  const { fade, c, changes } = await make();
  fade.activity(); // the handle came into view
  c.advance(2999);
  assert.deepEqual(changes, [], 'not yet');
  c.advance(1);
  assert.deepEqual(changes, [true]);
  assert.equal(fade.isFaded(), true);
  c.advance(60000);
  assert.deepEqual(changes, [true], 'it fades once and nothing else runs');
  assert.equal(c.pending(), 0, 'no timer is left running while it is faded: nothing polls');
});

test('a touch restores at once and the wait starts again; the wait is one timer, cleared by activity', async () => {
  const { fade, c, changes } = await make();
  fade.activity();
  c.advance(3000);
  assert.deepEqual(changes, [true]);
  fade.setBusy(true); // a finger on the handle
  assert.deepEqual(changes, [true, false], 'restored at once');
  assert.equal(c.pending(), 0, 'no timer while a finger is on it');
  c.advance(10000);
  assert.deepEqual(changes, [true, false], 'held: it does not fade');
  fade.setBusy(false); // the finger lifted
  assert.equal(c.pending(), 1);
  c.advance(2999);
  assert.equal(fade.isFaded(), false);
  c.advance(1);
  assert.deepEqual(changes, [true, false, true]);
  // Activity before the time is up moves the deadline: still one timer.
  fade.activity();
  c.advance(2000);
  fade.activity();
  assert.equal(c.pending(), 1, 'one timer at a time');
  c.advance(2999);
  assert.equal(fade.isFaded(), false, 'the wait started again from the last activity');
  c.advance(1);
  assert.equal(fade.isFaded(), true);
});

test('busy (the fan, the ball, a scroll, a move, the study bubble) holds it full and a repeat of the same state changes nothing', async () => {
  const { fade, c, changes } = await make();
  fade.activity();
  fade.setBusy(true);
  fade.setBusy(true);
  c.advance(20000);
  assert.deepEqual(changes, []);
  assert.equal(c.pending(), 0);
  fade.setBusy(false);
  fade.setBusy(false);
  assert.equal(c.pending(), 1);
  c.advance(3000);
  assert.deepEqual(changes, [true]);
});

test('the option off keeps it full, and turning it off restores a faded handle; on starts the wait', async () => {
  const off = await make({ enabled: false });
  off.fade.activity();
  off.c.advance(60000);
  assert.deepEqual(off.changes, [], 'the option off: never faded');
  assert.equal(off.c.pending(), 0, 'and no timer');
  off.fade.setEnabled(true);
  off.c.advance(3000);
  assert.deepEqual(off.changes, [true]);
  off.fade.setEnabled(false);
  assert.deepEqual(off.changes, [true, false], 'switched off while faded: back to full');
  assert.equal(off.c.pending(), 0);
});

test('a hidden page runs no timer; coming back starts the wait again', async () => {
  const { fade, c, changes } = await make();
  fade.activity();
  c.advance(1000);
  fade.setHidden(true);
  assert.equal(c.pending(), 0, 'the timer is cleared while the page is hidden');
  c.advance(60000);
  assert.deepEqual(changes, []);
  fade.setHidden(false);
  assert.equal(c.pending(), 1);
  c.advance(3000);
  assert.deepEqual(changes, [true]);
  // Hidden while faded: it keeps its state and nothing is armed.
  fade.setHidden(true);
  fade.setHidden(false);
  assert.equal(c.pending(), 0);
  assert.equal(fade.isFaded(), true);
});

test('dispose clears the timer', async () => {
  const { fade, c } = await make();
  fade.activity();
  assert.equal(c.pending(), 1);
  fade.dispose();
  assert.equal(c.pending(), 0);
});

test('the option: kept as `off` per device, on when absent, announced', async () => {
  const store = new Map();
  globalThis.TALocalKeys = { get: key => (store.has(key) ? store.get(key) : null), set: (key, value) => { if (value === null) store.delete(key); else store.set(key, value); return true; }, forget: () => 0, storage: () => null };
  const events = [];
  globalThis.window = { dispatchEvent: event => { events.push(event.type); return true; } };
  try {
    const { fadeIdle, setFadeIdle, FADE_KEY, OPTIONS_EVENT } = await import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'handle-options.mjs')).href);
    assert.equal(fadeIdle(), true);
    setFadeIdle(false);
    assert.equal(store.get(FADE_KEY), 'off');
    assert.equal(fadeIdle(), false);
    setFadeIdle(true);
    assert.equal(store.has(FADE_KEY), false, 'on is the absence of the key');
    assert.deepEqual(events, [OPTIONS_EVENT, OPTIONS_EVENT]);
  } finally {
    delete globalThis.window;
    delete globalThis.TALocalKeys;
  }
});

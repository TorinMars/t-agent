// What a session's state border looks like (scripts/h5-shell/session-look.mjs; "The state of a session" in docs/design/page-task-list.md): one of four
// looks from the pushed state and whether the terminal's process runs, the four borders and the still forms of reduced motion (public/css/h5.css).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const load = () => import('../scripts/h5-shell/session-look.mjs');
const css = () => fs.readFileSync(path.join(__dirname, '..', 'public/css/h5.css'), 'utf8');

test('the four looks: an offline engine and a session without a process have no border, a quiet live one a green one, then running and waiting', async () => {
  const { sessionLook } = await load();
  assert.equal(sessionLook({ status: 'idle' }), 'off', 'no process, and an older engine that says nothing');
  assert.equal(sessionLook({ status: 'idle', open: true }), 'open');
  assert.equal(sessionLook({ status: 'running', open: true }), 'run');
  assert.equal(sessionLook({ status: 'running' }), 'run', 'an older engine');
  assert.equal(sessionLook({ status: 'waiting' }), 'need', 'a finished turn waits even when its shell ended');
  assert.equal(sessionLook({ status: null, offline: true }), 'off');
  assert.equal(sessionLook({ status: 'waiting', open: true, offline: true }), 'off');
  assert.equal(sessionLook({ status: null }), null, 'the activity is not known yet: no dot');
  assert.equal(sessionLook(), null);
});

test('open is read from the feed by task and terminal id', async () => {
  const { openIn } = await load();
  const live = { 3: ['c1', 'default'] };
  assert.equal(openIn(live, '3', 'c1'), true);
  assert.equal(openIn(live, 3, 'default'), true);
  assert.equal(openIn(live, 3, 'c2'), false);
  assert.equal(openIn(live, 4, 'c1'), false);
  assert.equal(openIn(undefined, 3, 'c1'), false);
});

test('a quiet session has a word for each look, and the loops share the page clock', async () => {
  const { quietWord, phaseDelay } = await load();
  assert.equal(quietWord('open'), 'Session open');
  assert.equal(quietWord('off'), 'Idle');
  assert.equal(phaseDelay(3300, 'run'), '-100ms');
  assert.equal(phaseDelay(3700, 'need'), '-100ms');
  assert.equal(phaseDelay(3700, 'open'), null);
  assert.equal(phaseDelay(3700, 'off'), null);
});

test('recent rows carry whether the process runs and whether the engine is offline', async () => {
  const { recentRows } = await import('../scripts/h5-shell/recent-rows.mjs');
  const list = [{ sourceKey: 'remote:7', taskId: '3', terminalId: 'm', title: 'a', lastUsed: 2 }];
  const tasks = offline => [{ source: 'remote:7', id: 3, title: 'T', device: { key: 'remote:7', offline } }];
  assert.equal(recentRows(list, { tasks: tasks(false), openOf: () => true })[0].open, true);
  assert.equal(recentRows(list, { tasks: tasks(false) })[0].open, undefined);
  assert.equal(recentRows(list, { tasks: tasks(true) })[0].offline, true);
});

test('the borders: none when not open, a line when open, an arc when running, a breathing one when waiting; still and unlike each other with reduced motion', () => {
  const text = css();
  assert.doesNotMatch(text, /\.h5-ind\[data-look="off"\]/, 'not open draws no border');
  assert.match(text, /\.h5-ind\[data-look="open"\] \{ border: 1\.5px solid var\(--h5-open\); \}/);
  assert.match(text, /\.h5-ind\[data-look="need"\] \{ border: 2px solid var\(--h5-need\); animation: h5-ind-breathe/);
  assert.match(text, /\.h5-ind\[data-look="run"\]::before[\s\S]*?animation: h5-ind-turn/);
  const still = /\/\* Reduced motion: nothing moves\. Running is a still[\s\S]*?\n\}/.exec(text)[0];
  assert.match(still, /\.h5-ind\[data-look="run"\]::before \{ animation: none; background: conic-gradient\(from 0deg, var\(--h5-run-still\) 0 75%, var\(--h5-run-tail\) 0\); \}/);
  assert.match(still, /\.h5-ind\[data-look="need"\] \{ animation: none; \}/);
});

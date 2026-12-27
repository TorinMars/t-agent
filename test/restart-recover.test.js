const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const R = require('../public/js/restart-recover.js');

test('the polling schedule: 2 s for the first minute, then 5 s, and it ends after 10 minutes', () => {
  assert.equal(R.pollDelay(0), 2000);
  assert.equal(R.pollDelay(59999), 2000);
  assert.equal(R.pollDelay(60000), 5000);
  assert.equal(R.pollDelay(9 * 60 * 1000 + 59000), 5000);
  assert.equal(R.pollDelay(10 * 60 * 1000), null);
  assert.equal(R.pollDelay(-5), 2000);
});

test('a changed boot id means a restart; a missing one says nothing', () => {
  assert.equal(R.bootChanged('a', 'b'), true);
  assert.equal(R.bootChanged('a', 'a'), false);
  assert.equal(R.bootChanged(undefined, 'b'), false);
  assert.equal(R.bootChanged('a', ''), false);
  assert.equal(R.bootChanged('a', undefined), false);
});

const row = (key, extra = {}) => ({ key, sourceKey: 'local', connected: false, disposed: false, shown: false, closedBy: 'lost', closedAt: 1000, ...extra });

test('which engines are asked: lost and exited (briefly) sessions, never a session held by another device or archived', () => {
  const now = 1000 + 30000;
  assert.deepEqual(R.engines([row('a'), row('b', { sourceKey: 'remote:2' })], now), ['local', 'remote:2']);
  assert.deepEqual(R.engines([row('a', { connected: true })], now), []);
  assert.deepEqual(R.engines([row('a', { closedBy: 'owner' }), row('b', { closedBy: 'archived' }), row('c', { disposed: true })], now), []);
  assert.deepEqual(R.engines([row('a', { closedBy: 'exit' })], now), ['local'], 'an exit is watched at first');
  assert.deepEqual(R.engines([row('a', { closedBy: 'exit' })], 1000 + R.EXIT_WATCH_MS + 1), [], 'a shell that exited long ago is not polled for');
  assert.deepEqual(R.engines([], now), []);
});

test('what to reconnect: the shown one first; a session closed with 1000 or 1008 only after a restart; never owner, archived, connected or other engines', () => {
  const sessions = [
    row('warm1'), row('shown', { shown: true }), row('exited', { closedBy: 'exit' }), row('owner', { closedBy: 'owner' }),
    row('up', { connected: true }), row('other', { sourceKey: 'remote:1' }), row('gone', { disposed: true }), row('archived', { closedBy: 'archived' }),
  ];
  assert.deepEqual(R.toReconnect(sessions, 'local', { restarted: false }), ['shown', 'warm1']);
  assert.deepEqual(R.toReconnect(sessions, 'local', { restarted: true }), ['shown', 'warm1', 'exited']);
  assert.deepEqual(R.toReconnect(sessions, 'remote:1', { restarted: true }), ['other']);
  assert.deepEqual(R.toReconnect(null, 'local'), []);
});

test('a session that was never connected (no close reason) is reconnected', () => {
  assert.deepEqual(R.toReconnect([row('a', { closedBy: null })], 'local'), ['a']);
});

const entry = (sourceKey, taskId, terminalId) => ({ sourceKey, taskId, terminalId });

test('which session opens at start: the first usable recent entry, else the next, else this window\'s own, else none', () => {
  const recent = [entry('remote:1', 5, 'a'), entry('local', 2, 'b'), entry('local', 3, 'c')];
  const own = [entry('local', 9, 'z')];
  assert.deepEqual(R.chooseStart({ recent, own }), { entry: recent[0], via: 'recent' });
  assert.deepEqual(R.chooseStart({ recent, own, usable: e => e.sourceKey === 'local' }), { entry: recent[1], via: 'recent' }, 'its engine is offline: the next one');
  assert.deepEqual(R.chooseStart({ recent, own, usable: e => e.taskId === 3 }), { entry: recent[2], via: 'recent' }, 'the first ones are gone');
  assert.deepEqual(R.chooseStart({ recent, own, usable: e => e.taskId === 9 }), { entry: own[0], via: 'own' }, 'nothing of the list exists: what this window showed');
  assert.equal(R.chooseStart({ recent, own, usable: () => false }), null);
  assert.equal(R.chooseStart({}), null);
  assert.deepEqual(R.chooseStart({ own }), { entry: own[0], via: 'own' }, 'an empty list falls back at once');
});

test('the rule applies to a plain start only: a deep link keeps its own target', () => {
  assert.equal(R.startsFromRecent({}), true);
  assert.equal(R.startsFromRecent({ deepLink: true }), false);
});

test('the one switch: when the server\'s first entry differs, only before any key or tap, within the window, once', () => {
  const base = { openedKey: 'local|1|a', wantedKey: 'local|2|b', interacted: false, sinceStartMs: 1500, switched: false };
  assert.equal(R.shouldSwitch(base), true);
  assert.equal(R.shouldSwitch({ ...base, wantedKey: 'local|1|a' }), false, 'the same session: nothing to do');
  assert.equal(R.shouldSwitch({ ...base, interacted: true }), false, 'a keypress or a tap: never after');
  assert.equal(R.shouldSwitch({ ...base, sinceStartMs: R.SWITCH_WINDOW_MS + 1 }), false, 'too late');
  assert.equal(R.shouldSwitch({ ...base, switched: true }), false, 'only once');
  assert.equal(R.shouldSwitch({ ...base, wantedKey: null }), false, 'the server has nothing usable');
  assert.equal(R.shouldSwitch({ ...base, openedKey: null }), true, 'nothing opened yet');
});

test('/v1/info carries the boot id of this process', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../routes/engine-v1.js'), 'utf8');
  assert.match(source, /boot_id: require\('\.\.\/lib\/boot-id'\)\.bootId/);
});

test('what a restart interrupted: shown once per boot id, when the server is done, and only while it is recent', () => {
  const now = 1_000_000_000_000;
  const report = (extra = {}) => ({ boot_id: 'boot-2', at: now - 1000, enabled: true, done: true, interrupted: 3, continued: 2, waiting: 1, ...extra });
  assert.equal(R.reportState(report(), 'boot-1', now), 'show');
  assert.equal(R.reportState(report(), 'boot-2', now), 'none', 'told already on this device');
  assert.equal(R.reportState(report(), undefined, now), 'show');
  assert.equal(R.reportState(report({ done: false }), 'boot-1', now), 'wait', 'a continue is still waiting to be typed');
  assert.equal(R.reportState(report({ interrupted: 0 }), 'boot-1', now), 'none', 'no interrupted session: nothing is shown');
  assert.equal(R.reportState(null, 'boot-1', now), 'none');
  assert.equal(R.reportState({}, 'boot-1', now), 'none');
  assert.equal(R.reportState(report({ at: now - R.REPORT_MAX_AGE_MS - 1 }), 'boot-1', now), 'none', 'an old restart is not announced');
});

test('the sentences of the notice: how many were interrupted, continued and wait; only the first with the switch off', () => {
  const sentences = report => R.reportSentences({ enabled: true, ...report });
  assert.deepEqual(sentences({ interrupted: 3, continued: 2, waiting: 1 }), ['The service restarted and interrupted 3 sessions.', '2 continued by themselves.', '1 is waiting for you.']);
  assert.deepEqual(sentences({ interrupted: 1, continued: 1, waiting: 0 }), ['The service restarted and interrupted 1 session.', '1 continued by itself.']);
  assert.deepEqual(sentences({ interrupted: 4, continued: 0, waiting: 4 }), ['The service restarted and interrupted 4 sessions.', '4 are waiting for you.']);
  assert.deepEqual(sentences({ enabled: false, interrupted: 2, continued: 0, waiting: 0 }), ['The service restarted and interrupted 2 sessions.']);
  assert.equal(R.REPORT_TITLE, 'Service restarted');
});

test('T-Attention opens over the session of a start unless the setting, a link or a reload of the page\'s own says otherwise', () => {
  assert.equal(R.opensAttention(), true, 'nothing stored: the default');
  assert.equal(R.opensAttention({ setting: 'attention' }), true);
  assert.equal(R.opensAttention({ setting: 'session' }), false);
  assert.equal(R.opensAttention({ setting: 'attention', link: true }), false, 'the link has its own target');
  assert.equal(R.opensAttention({ reload: 'session' }), false, 'it reloaded by itself over a session');
  assert.equal(R.opensAttention({ reload: 'attention' }), true, 'it was shown: put back');
  assert.equal(R.opensAttention({ setting: 'session', reload: 'attention' }), false, 'as before this setting');
  assert.equal(R.opensAttention({ reload: 'attention', link: true }), false);
});

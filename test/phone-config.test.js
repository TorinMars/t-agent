'use strict';
// The settings of the Android app for agent sessions ("Phone settings" in docs/design/phone-settings.md): the report, the delivery and its expiry, levels and
// confirmation, the phone's switch, Undo, the catalogue against the app's ids, the app's routes and the `tcli phone` command.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const Database = require('better-sqlite3');
const { createAgentSettings } = require('../services/agent-settings');
const { createPhoneConfig, parseValue } = require('../services/phone-config');
const catalog = require('../lib/phone-config-catalog');
const { createPhoneGroup, formatList } = require('../scripts/tcli-phone');

const PHONE = 'abc123';
const VALUES = [{ id: 'vpn.on', value: false, needs: 'vpn-consent' }, { id: 'ball.show', value: false }, { id: 'vpn.mode', value: 'rule' }, { id: 'ball.pull-side', value: 72 },
  { id: 'ball.status-parts', value: ['vpn'] }, { id: 'app.lock', value: false }, { id: 'something.new', value: 'x' }];

function setup({ waitMs = 500, ttlMs, engine = {} } = {}) {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME);
    CREATE TABLE task_terminals (task_id INTEGER, terminal_id TEXT);
    INSERT INTO task_terminals VALUES (1, 't-1');`);
  const clock = { at: Date.parse('2026-12-29T00:00:00Z') };
  const state = { 'skipads.off-apps': ['com.a.b'], 'skipads.builtin': true, 'skipads.sets-on': [], 'vpn.apps-mode': 'all', 'vpn.apps': [], 'clipboard.share': true, ...engine };
  let phone;
  const agent = createAgentSettings({ db, app: () => null, notify() {}, describe: () => ({ name: 'Fix' }), now: () => clock.at, setTimer: () => null, clearTimer() {}, phoneConfig: () => phone });
  const events = [];
  let onEvent = () => {};
  phone = createPhoneConfig({
    db, agent: () => agent, emit: () => { events.push(1); setImmediate(onEvent); },
    sources: { read: id => state[id], write: (id, _phone, value) => { state[id] = value; } },
    mainEngine: () => null, now: () => clock.at, waitMs, refreshWaitMs: 5, ...(ttlMs ? { ttlMs } : {}),
  });
  const report = (more = {}) => phone.saveSnapshot({ phone: PHONE, name: 'Pixel', app_version: '2.400.0', settings: VALUES, ...more });
  report();
  // A phone that answers every waiting change as done, unless `answer` says otherwise.
  const answering = answer => { onEvent = () => { const { changes } = phone.takeChanges(PHONE); if (changes.length) phone.saveResults({ phone: PHONE, results: changes.map(change => ({ id: change.id, ok: true, value: change.value, ...(answer ? answer(change) : {}) })) }); }; };
  return { db, agent, phone, state, clock, events, report, answering, caller: { task_id: 1, terminal_id: 't-1' } };
}
const rejectsWith = (promise, code) => assert.rejects(promise, error => error.code === code);

test('the report keeps only the known settings of the phone, and lists engine settings from the engine', async () => {
  const box = setup();
  const listed = await box.phone.view(null);
  const ids = listed.settings.map(item => item.id);
  assert.ok(ids.includes('vpn.on') && ids.includes('skipads.off-apps'));
  assert.ok(!ids.includes('something.new'));
  assert.ok(!ids.includes('adb.on'), 'a setting the phone never reported is not there');
  assert.equal(listed.settings.find(item => item.id === 'vpn.on').needs, 'vpn-consent');
  assert.equal(listed.answered, false);
  assert.ok(!JSON.stringify(box.db.prepare('SELECT value FROM system_state WHERE key = ?').get('phone_config_v1')).includes('com.a.b'), 'engine settings are not copied');
  assert.match(formatList(listed), /Pixel/);
});

test('which phone: none, one, several', async () => {
  const box = setup();
  box.db.prepare('DELETE FROM system_state').run();
  await rejectsWith(box.phone.view(null), 'NO_PHONE');
  box.report();
  box.phone.saveSnapshot({ phone: 'def', name: 'Other', settings: VALUES });
  await rejectsWith(box.phone.view(null), 'PHONE_AMBIGUOUS');
  await rejectsWith(box.phone.view('nobody'), 'PHONE_NOT_FOUND');
  assert.equal((await box.phone.view('other')).phone, 'Other');
});

test('a normal change reaches the phone, is recorded and is undone', async () => {
  const box = setup();
  box.answering();
  const done = await box.phone.set(box.caller, 'ball.pull-side', '80');
  assert.deepEqual([done.changed, done.old, done.value, done.undoable], [true, 72, 80, true]);
  const [change] = box.agent.history().changes;
  assert.deepEqual([change.kind, change.setting, change.result, change.undoable, change.phone], ['phone', 'ball.pull-side', 'applied', true, 'Pixel']);
  assert.ok(!('old' in change));
  const undone = await box.agent.undo(box.caller, change.id);
  assert.equal(undone.value, 72);
  assert.equal(box.agent.history().changes.find(item => item.id === change.id).undoable, false);
});

test('add and rm of a list, on the phone and on the engine', async () => {
  const box = setup();
  box.answering();
  assert.deepEqual((await box.phone.edit(box.caller, 'add', 'ball.status-parts', 'notifications')).value, ['notifications', 'vpn']);
  await rejectsWith(box.phone.edit(box.caller, 'add', 'ball.status-parts', 'music'), 'INVALID_VALUE');
  await rejectsWith(box.phone.edit(box.caller, 'add', 'ball.pull-side', '1'), 'NOT_A_LIST');
  const added = await box.phone.edit(box.caller, 'add', 'skipads.off-apps', 'com.c.d');
  assert.equal(added.changed, true);
  assert.deepEqual(box.state['skipads.off-apps'], ['com.a.b', 'com.c.d']);
  // Removing an app turns skipping on in it: the person is asked.
  const asked = await box.phone.edit(box.caller, 'rm', 'skipads.off-apps', 'com.a.b');
  assert.ok(asked.request);
  assert.deepEqual(box.state['skipads.off-apps'], ['com.a.b', 'com.c.d']);
  assert.equal((await box.agent.answer(asked.request.id, 'allow_once')).outcome, 'allowed');
  assert.deepEqual(box.state['skipads.off-apps'], ['com.c.d']);
});

test('confirm: the overlay is asked first; a denial changes nothing and is recorded', async () => {
  const box = setup();
  box.answering();
  const asked = await box.phone.set(box.caller, 'ball.show', 'on');
  assert.ok(asked.request);
  assert.equal(box.events.length > 0, true);
  await box.agent.answer(asked.request.id, 'deny');
  assert.equal(box.agent.history().changes[0].result, 'denied');
  const again = await box.phone.set(box.caller, 'ball.show', 'on');
  assert.equal((await box.agent.answer(again.request.id, 'allow_once')).outcome, 'allowed');
  assert.equal(box.agent.history().changes[0].result, 'applied');
});

test('what the phone must do stays with the person', async () => {
  const box = setup();
  box.answering();
  await rejectsWith(box.phone.set(box.caller, 'vpn.on', 'on'), 'NEEDS_PHONE');
  await rejectsWith(box.phone.set(box.caller, 'app.lock', 'on'), 'PAGE_ONLY');
  await rejectsWith(box.phone.set(box.caller, 'app.allow-agent-changes', 'on'), 'PAGE_ONLY');
  box.answering(() => ({ ok: false, needs: 'screenshot-capability', value: undefined }));
  const asked = await box.phone.set(box.caller, 'ball.pull-side', '80').catch(error => error);
  assert.equal(asked.code, 'NEEDS_PHONE');
  assert.equal(box.agent.history().changes[0].result, 'failed');
});

test('the switch on the phone makes everything read only', async () => {
  const box = setup();
  box.report({ allow_changes: false });
  await rejectsWith(box.phone.set(box.caller, 'ball.pull-side', '80'), 'PHONE_CHANGES_OFF');
  assert.equal((await box.phone.view(null)).settings.every(item => !item.changeable), true);
});

test('a phone that does not answer: the change waits, then is dropped and never given out', async () => {
  const box = setup({ waitMs: 10 });
  const waiting = await box.phone.set(box.caller, 'ball.pull-side', '80');
  assert.deepEqual([waiting.changed, waiting.pending], [false, true]);
  assert.equal(box.agent.history().changes[0].result, 'waiting for the phone');
  box.clock.at += 10 * 60_000 + 1;
  assert.deepEqual(box.phone.takeChanges(PHONE).changes, []);
  assert.equal(box.agent.history().changes[0].result, 'expired');
});

test('a change is given out once, and a result of another phone or a late one counts for nothing', async () => {
  const box = setup({ waitMs: 20 });
  const promise = box.phone.set(box.caller, 'ball.pull-side', '80');
  await new Promise(resolve => setTimeout(resolve, 10));
  const { changes } = box.phone.takeChanges(PHONE);
  assert.equal(changes.length, 1);
  assert.equal(box.phone.takeChanges(PHONE).changes.length, 0);
  box.phone.saveResults({ phone: 'other', results: [{ id: changes[0].id, ok: true }] });
  assert.equal((await promise).pending, true);
  assert.equal(box.agent.history().changes[0].result, 'waiting for the phone');
});

test('values are checked by type', () => {
  const entry = id => catalog.findSetting(id);
  assert.equal(parseValue(entry('vpn.on'), 'off'), false);
  assert.equal(parseValue(entry('music.sort'), 'title'), 'TITLE');
  assert.throws(() => parseValue(entry('ball.line-inset'), '3'), /steps of 2/);
  assert.throws(() => parseValue(entry('vpn.apps'), 'not-a-package'), /package/);
  assert.deepEqual(parseValue(entry('vpn.apps'), 'com.b.c, com.a.b'), ['com.a.b', 'com.b.c']);
});

test('the catalogue and the app list the same settings, gestures and actions', () => {
  const folder = path.join(__dirname, '..', 'apps', 'android', 'app', 'src', 'main', 'java', 'local', 'tagent', 'android', 'core');
  const source = fs.readFileSync(path.join(folder, 'PhoneConfig.kt'), 'utf8');
  const block = source.slice(source.indexOf('val IDS'), source.indexOf('private val PARTS'));
  const gestures = fs.readFileSync(path.join(folder, 'BallGestures.kt'), 'utf8');
  const slots = [...gestures.slice(gestures.indexOf('enum class GestureSlot'), gestures.indexOf('val pair')).matchAll(/^\s+[A-Z_]+\("(\w+)"\)/gm)].map(match => match[1]);
  const actions = [...gestures.slice(gestures.indexOf('enum class GestureAction'), gestures.indexOf('companion object')).matchAll(/^\s+[A-Z_]+\("(\w+)"\)/gm)].map(match => match[1]);
  assert.deepEqual(actions, catalog.GESTURE_ACTIONS);
  const app = [...block.matchAll(/"([a-z-]+\.[A-Za-z.-]+)"/g)].map(match => match[1]).concat(slots.map(slot => `ball.gesture.${slot}`)).sort();
  assert.deepEqual(app, catalog.SETTINGS.filter(entry => entry.home === 'phone').map(entry => entry.id).sort());
});

test('the app routes: report, take and answer', async t => {
  const box = setup({ waitMs: 2000 });
  const app = express();
  const pass = (req, res, next) => next();
  app.use('/api/android-app/config', require('../routes/phone-config').createPhoneConfigRouter({ service: () => box.phone, requireAuth: pass, clientOrigin: pass }));
  const server = app.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/api/android-app/config`;
  const send = (method, url, body) => fetch(`${base}${url}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  assert.equal((await send('PUT', '/snapshot', { phone: 'x y', settings: [] })).status, 400);
  assert.equal((await send('PUT', '/snapshot', { phone: PHONE, name: 'Pixel', settings: VALUES })).status, 200);
  const promise = box.phone.set(box.caller, 'ball.pull-side', '80');
  await new Promise(resolve => setTimeout(resolve, 100));
  const { changes } = await (await send('GET', `/changes?phone=${PHONE}`)).json();
  assert.equal(changes.length, 1);
  assert.equal((await send('POST', '/results', { phone: PHONE, results: [{ id: changes[0].id, ok: true, value: 80 }] })).status, 200);
  assert.equal((await promise).value, 80);
});

test('tcli phone: list and set through the relay', async () => {
  const calls = [];
  const shared = {
    parseArgs: (args, { values = [] } = {}) => {
      const flags = {}; const positional = [];
      for (let i = 0; i < args.length; i += 1) { const name = args[i].startsWith('--') ? args[i].slice(2) : null; if (name && values.includes(name)) flags[name] = args[++i]; else if (name) flags[name] = true; else positional.push(args[i]); }
      return { flags, positional };
    },
    callJson: async (relay, method, route, options) => {
      calls.push([method, route, options && options.body]);
      return method === 'GET' ? { phone: 'Pixel', answered: true, changes_allowed: true, settings: [{ id: 'vpn.on', value: false, changeable: true, level: 'confirm', needs: 'vpn-consent' }] } : { changed: true, id: 'ball.pull-side', phone: 'Pixel', old: 72, value: 80, undoable: true, change_id: 'ch_1' };
    },
    CliError: class extends Error {}, usage: message => new Error(message), EXIT: { ok: 0, usage: 1 },
  };
  const group = createPhoneGroup(shared);
  const lines = [];
  const ctx = { relay: () => ({}), out: line => lines.push(line), stderr: { write() {} } };
  assert.equal(await group.run('config', ['list'], ctx), 0);
  assert.match(lines[0], /vpn\.on = off {2}\(may ask, needs you on the phone\)/);
  assert.equal(await group.run('config', ['set', 'ball.pull-side', '80', '--phone', 'Pixel'], ctx), 0);
  assert.match(lines[1], /ball\.pull-side: 72 -> 80\nUndo: tcli phone config undo ch_1/);
  assert.deepEqual(calls[1].slice(0, 2), ['POST', '/agent/phone/config/ball.pull-side']);
});

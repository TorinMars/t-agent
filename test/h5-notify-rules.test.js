// The pure part of "When to tell me" (scripts/h5-shell/notify-rules-model.mjs; "T-Attention's page" in docs/design/settings-rows.md).
const test = require('node:test');
const assert = require('node:assert/strict');

const model = import('../scripts/h5-shell/notify-rules-model.mjs');
const data = {
  modes: ['message', 'call', 'off'],
  notifiers: [{ name: 'telegram' }, { name: 'email', modes: ['message', 'off'] }],
  rules: { statuses: ['waiting_user', 'failed'], modes: { telegram: { waiting_user: 'call' }, email: { failed: 'call' } }, messageDelayMinutes: 3, callDelayMinutes: 0, quietHours: { enabled: false, start: '22:00', end: '08:00' }, rateLimit: { message: 20, call: 6 }, publicUrl: '', agentMessages: true },
};

test('the form reads a missing mode as a message, a status that is off as off, and a mode the notifier cannot do as a message', async () => {
  const { formOf } = await model;
  const form = formOf(data);
  assert.equal(form.modes.telegram.waiting_user, 'call');
  assert.equal(form.modes.telegram.failed, 'message');
  assert.equal(form.modes.telegram.done, 'off');
  assert.equal(form.modes.email.failed, 'message');
  assert.equal(form.updates, null, 'a server without the updates rule');
});

test('the body is the whole set of rules with one change, and a status stays on while one notifier sends it', async () => {
  const { formOf, bodyOf, withMode, withValue } = await model;
  const body = bodyOf(data, withMode('telegram', 'failed', 'off')(formOf(data)), 'Europe/Paris');
  assert.deepEqual(body.statuses, ['waiting_user', 'failed']);
  assert.equal(body.modes.telegram.failed, 'off');
  assert.equal(body.messageDelayMinutes, '3');
  assert.deepEqual(body.rateLimit, { message: '20', call: '6' });
  assert.deepEqual(body.quietHours, { enabled: false, start: '22:00', end: '08:00', timeZone: 'Europe/Paris' });
  assert.ok(!('updates' in body));
  const off = bodyOf(data, withMode('email', 'failed', 'off')(withMode('telegram', 'failed', 'off')(formOf(data))));
  assert.deepEqual(off.statuses, ['waiting_user']);
  assert.equal(bodyOf(data, withValue('quiet', true)(formOf(data))).quietHours.enabled, true);
});

test('only a notifier that is set up has a column, and an event says what each does', async () => {
  const { formOf, columnsOf, eventSummary, notifierState } = await model;
  const overview = [{ name: 'telegram', configured: true }, { name: 'email', configured: false }];
  const { columns, missing } = columnsOf(data, overview);
  assert.deepEqual(columns.map(item => item.name), ['telegram']);
  assert.deepEqual(missing.map(item => item.name), ['email']);
  assert.deepEqual(columnsOf(data, null).columns.length, 2);
  const names = { t: text => text, nameOf: item => item.name };
  assert.equal(eventSummary(formOf(data), data.notifiers, 'waiting_user', names), 'Call: telegram · Message: email');
  assert.equal(eventSummary(formOf(data), data.notifiers, 'done', names), 'Off');
  assert.equal(notifierState({ name: 'email', configured: false }).label, 'Not configured');
  assert.equal(notifierState({ name: 'widget', configured: true }).label, 'Running');
});

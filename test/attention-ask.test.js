// The ask of a T-Attention item ("The ask" in docs/design/attention-updates.md, lib/attention-ask.mjs): every kind and every branch of its actions.
const test = require('node:test');
const assert = require('node:assert/strict');
const { askOf, cleanAsk } = require('../lib/attention-ask.mjs');

const agent = { tagent: { task_id: '1', terminal_id: 't' } };
const waiting = (extra = {}) => ({ status: 'waiting_user', title: 'x', context: agent, ...extra });
const ids = ask => ask.actions.map(entry => `${entry.id}${entry.primary ? '!' : ''}${entry.tone ? `:${entry.tone}` : ''}`);
const open = { session: { open: true, live: false } };
const live = { session: { open: true, live: true } };

test('nothing waits for the person: no ask', () => {
  for (const item of [null, { status: 'working' }, { status: 'done' }, { status: 'failed' }, { status: 'todo' }, { status: 'todo', schedule_state: 'waiting' }]) assert.equal(askOf(item), null);
});

test('a reminder that came due', () => {
  const ask = askOf({ status: 'todo', schedule_state: 'due', notes: 'Water the plants\nand more' });
  assert.deepEqual(ask, { kind: 'reminder', label: 'Reminder', text: 'Water the plants', detail: null, detail_kind: null, actions: [{ id: 'done', label: 'Mark as done', primary: true }, { id: 'later', label: 'Later' }] });
  assert.equal(askOf({ status: 'todo', schedule_state: 'due' }).text, 'It is time.');
});

test('a review: the reason, the result, and the session or the link', () => {
  const ask = askOf({ status: 'review', attention_reason: 'Check the page', result: 'All 3 tests pass', context: agent }, open);
  assert.deepEqual([ask.label, ask.text, ask.detail, ask.detail_kind], ['Check and confirm', 'Check the page', 'All 3 tests pass', 'text']);
  assert.deepEqual(ids(ask), ['confirm!', 'send_back', 'open_session:quiet']);
  const plain = askOf({ status: 'review', result: null, link_url: 'https://x.test' });
  assert.equal(plain.text, 'Finished. Check it and confirm.');
  assert.deepEqual(ids(plain), ['confirm!', 'send_back', 'open_link:quiet']);
  assert.equal(askOf({ status: 'review', attention_reason: 'same', result: 'same' }).detail, null);
  assert.deepEqual(ids(askOf({ status: 'review' })), ['confirm!', 'send_back']);
});

test('a sign-in check and interrupted sessions', () => {
  const signin = askOf(waiting({ source: 'access-log', attention_reason: 'ignored' }), open);
  assert.equal(signin.text, 'Was it you? If not, sign that device out.');
  assert.deepEqual(signin.actions, [{ id: 'done', label: 'It was me', primary: true }, { id: 'security', label: 'Not me', tone: 'danger' }]);
  // "Not me" is never `done`: an older engine takes that for "It was me".
  const { NOT_ME_STATUS, NOT_ME_RESULT, isCodesAlert } = require('../lib/attention-ask.mjs');
  assert.deepEqual([NOT_ME_STATUS, NOT_ME_RESULT], ['cancelled', 'Not me']);
  assert.ok(isCodesAlert({ source: 'access-log', title: '5 wrong codes from IP 198.51.100.66 in 10 minutes' }));
  assert.ok(!isCodesAlert({ source: 'access-log', title: 'New device signed in: Linux, IP 192.0.2.7. Was it you?' }));
  assert.ok(!isCodesAlert({ source: 'cli', title: '5 wrong codes from IP 1.2.3.4' }));
  const restart = askOf(waiting({ source: 'restart' }));
  assert.equal(restart.text, 'A restart interrupted sessions.');
  assert.deepEqual(ids(restart), ['sessions!', 'done:quiet']);
});

test('a permission, a question and an error, with and without a session or a link', () => {
  const permission = askOf(waiting({ context: { ...agent, pending: { kind: 'permission', text: 'Run a command?', command: 'rm x' } } }), live);
  assert.deepEqual([permission.kind, permission.text, permission.detail, permission.detail_kind], ['permission', 'Run a command?', 'rm x', 'command']);
  assert.deepEqual(ids(permission), ['open_session!', 'reply', 'handled:quiet']);
  assert.equal(askOf(waiting({ context: { ...agent, pending: { kind: 'permission' } } })).text, 'It asks for a permission.');

  const question = askOf(waiting({ context: JSON.stringify(agent), attention_reason: 'Which one?' }), open);
  assert.deepEqual([question.kind, question.label, question.text], ['question', 'Question', 'Which one?']);
  assert.deepEqual(ids(question), ['open_session!', 'handled:quiet']);
  assert.equal(askOf(waiting()).text, 'Open it to see what it asks.');
  assert.deepEqual(ids(askOf(waiting())), ['handled!'], 'the session is not known here');
  assert.deepEqual(ids(askOf(waiting({ link_url: 'https://x.test' }))), ['open_link!', 'handled:quiet']);

  const error = askOf(waiting({ context: { ...agent, pending: { kind: 'error', text: 'API error' } } }), live);
  assert.deepEqual([error.kind, error.label, error.text], ['error', 'Stopped with an error', 'API error']);
  assert.deepEqual(ids(error), ['open_session!', 'handled:quiet']);
  assert.deepEqual(ids(askOf(waiting({ context: { ...agent, pending: { kind: 'error' } } }))), ['handled!']);
});

test('an item no agent session stands behind is closed, not handled', () => {
  const ask = askOf({ status: 'waiting_user', source: 'android-crash', attention_reason: 'The app crashed' });
  assert.deepEqual(ask.actions, [{ id: 'done', label: 'Mark as done', primary: true }]);
  assert.deepEqual(ids(askOf({ status: 'waiting_user', link_url: 'https://x.test' })), ['open_link!', 'done:quiet']);
});

test('texts are cleaned and cut; an ask from another engine is checked again', () => {
  const ask = askOf(waiting({ context: { ...agent, pending: { kind: 'permission', text: `a\u0007\u202eb ${'x'.repeat(600)}`, command: 'y'.repeat(1500) } } }));
  assert.ok(ask.text.startsWith('ab x') && ask.text.length === 500 && ask.detail.length === 1000);
  assert.deepEqual(cleanAsk(ask), ask);
  assert.equal(cleanAsk({ kind: 'other', label: 'a', text: 'b', actions: [] }), null);
  assert.equal(cleanAsk({ kind: 'question', label: 'a', text: 'b', actions: [{ id: 'run', label: 'x' }] }), null);
  assert.equal(cleanAsk(null), null);
});

test('a scheduled prompt that was not sent and a script that failed are errors, not questions', () => {
  const due = extra => ({ status: 'waiting_user', schedule_state: 'due', attention_reason: 'The session was busy', ...extra });
  for (const then_action of [{ kind: 'prompt' }, JSON.stringify({ kind: 'script' })]) {
    const ask = askOf(due({ then_action }));
    assert.deepEqual([ask.kind, ask.label, ask.text], ['error', 'Stopped with an error', 'The session was busy']);
    assert.deepEqual(ids(ask), ['done!']);
    assert.deepEqual(ids(askOf(due({ then_action, context: agent }), open)), ['open_session!', 'handled:quiet']);
  }
  assert.equal(askOf(due({ then_action: { kind: 'prompt' }, attention_reason: '' })).text, 'It stopped with an error.');
  assert.equal(askOf(due({ then_action: { kind: 'notify' } })).kind, 'question');
  assert.equal(askOf(due({ then_action: { kind: 'prompt' }, schedule_state: 'waiting' })).kind, 'question');
});

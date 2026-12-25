// The page's part of the ask without a browser ("The page" in docs/design/attention-updates.md): which ask a row has from what the page knows of the
// item's session, and which buttons it draws.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'attention-ask-model.mjs')).href);
const item = (status, extra = {}) => ({ id: 1, engine: 'local', title: 'Task', status, ...extra });
const SESSION = { taskId: 1, terminalId: 't1' };
const tagent = { task_id: '1', terminal_id: 't1' };
const ids = ask => ask.actions.map(action => action.id);
const primaries = ask => ask.actions.filter(action => action.primary).map(action => action.id);

test('each kind has its buttons, exactly one of them contained, and no inline reply', async () => {
  const { pageAsk, askButtons } = await load();
  const cases = [
    [item('waiting_user', { context: { tagent } }), SESSION, 'question', ['open_session', 'handled']],
    [item('waiting_user', { context: { tagent, pending: { kind: 'permission', text: 'Run it?', command: 'npm test' } } }), SESSION, 'permission', ['open_session', 'handled']],
    [item('waiting_user', { context: { tagent, pending: { kind: 'error', text: 'Boom' } } }), SESSION, 'error', ['open_session', 'handled']],
    [item('review', { result: 'Shipped' }), SESSION, 'review', ['confirm', 'send_back', 'open_session']],
    [item('waiting_user', { source: 'access-log' }), null, 'signin', ['done', 'security']],
    [item('waiting_user', { source: 'restart' }), null, 'restart', ['sessions', 'done']],
    [item('todo', { schedule_state: 'due' }), null, 'reminder', ['done', 'later']],
  ];
  for (const [row, session, kind, actions] of cases) {
    const ask = pageAsk(row, { session, later: true });
    assert.equal(ask.kind, kind);
    assert.deepEqual(ids(ask), actions, kind);
    assert.equal(primaries(ask).length, 1, kind);
    assert.equal(askButtons(ask).filter(button => button.variant === 'contained').length, 1, kind);
  }
  assert.equal(pageAsk(item('working')), null);
  assert.equal(pageAsk(item('done')), null);
});

test('Later only where it can run; a link only when it is safe', async () => {
  const { pageAsk, canLater } = await load();
  const due = item('todo', { schedule_state: 'due', schedule: { kind: 'once', at: '2026-12-25T09:00' } });
  assert.deepEqual(ids(pageAsk(due, { later: false })), ['done']);
  assert.equal(canLater({ ...due, copy: true }, []), false);
  assert.deepEqual(ids(pageAsk(item('waiting_user', { link_url: 'javascript:alert(1)' }))), ['done']);
  assert.deepEqual(primaries(pageAsk(item('waiting_user', { link_url: 'https://example.test/x' }))), ['open_link']);
});

test('without the session the ask of the engine that owns it is used, less what the page cannot run, with one primary', async () => {
  const { pageAsk } = await load();
  const given = { kind: 'permission', label: 'Permission', text: 'Run it?', detail: 'rm x', detail_kind: 'command', actions: [{ id: 'open_session', label: 'Open session', primary: true }, { id: 'reply', label: 'Reply' }, { id: 'handled', label: 'Handled', tone: 'quiet' }] };
  const ask = pageAsk(item('waiting_user', { ask: given, context: { tagent } }));
  assert.equal(ask.text, 'Run it?');
  assert.equal(ask.detail, 'rm x');
  assert.deepEqual(ids(ask), ['handled']);
  assert.deepEqual(primaries(ask), ['handled']);
  // With the session found, the page's own ask is used.
  assert.deepEqual(ids(pageAsk(item('waiting_user', { ask: given, context: { tagent } }), { session: SESSION })), ['open_session', 'handled']);
});

test('the buttons keep the data-action names of the rows, Send back says it asks for more', async () => {
  const { pageAsk, askButtons } = await load();
  const buttons = askButtons(pageAsk(item('review'), { session: SESSION }));
  assert.deepEqual(buttons.map(button => [button.action, button.label]), [['confirm', 'Confirm'], ['reject', 'Send back\u2026'], ['open-session', 'Open session']]);
  assert.equal(buttons[2].quiet, true);
});

test('the default texts the page translates are the ones lib/attention-ask.mjs writes', async () => {
  const { ASK_DEFAULT_TEXTS } = await load();
  const source = require('node:fs').readFileSync(path.join(__dirname, '..', 'lib', 'attention-ask.mjs'), 'utf8');
  for (const text of ASK_DEFAULT_TEXTS) assert.ok(source.includes(`'${text}'`), text);
});

test('a retry is the one contained button and stands first', async () => {
  const { pageAsk, cardButtons, retryOf } = await load();
  assert.equal(retryOf(['View log', 'Run again']), 'Run again');
  assert.equal(retryOf(['Open terminal']), null);
  assert.equal(retryOf([]), null);
  const ask = pageAsk(item('waiting_user', { schedule_state: 'due', then_action: { kind: 'prompt' } }));
  const buttons = cardButtons(ask, 'Send now');
  assert.deepEqual(buttons.map(button => [button.action, button.variant]), [['send-now', 'contained'], ['mark-as-done', 'text']]);
  assert.deepEqual(cardButtons(ask).map(button => button.variant), ['contained']);
});

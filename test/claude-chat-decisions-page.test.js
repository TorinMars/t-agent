// The page's pure rules of "Decisions that wait for the person" (scripts/h5-shell/chat/decision-model.mjs, chat-state.mjs, chat-api.mjs;
// docs/design/claude-chat-decisions.md, "The page").
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const load = async () => ({
  model: await import('../scripts/h5-shell/chat/decision-model.mjs'),
  state: await import('../scripts/h5-shell/chat/chat-state.mjs'),
  api: await import('../scripts/h5-shell/chat/chat-api.mjs'),
});
// The page's dictionaries in an English page, as after I18n.loadZh().
function i18n() {
  const sandbox = { TALocalKeys: { get: () => null, set() {} } };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const file of ['i18n.js', 'i18n-zh-ui.js']) vm.runInContext(fs.readFileSync(path.join(ROOT, 'public/js', file), 'utf8'), sandbox);
  return sandbox.I18n;
}
const ZH = '\u6253\u5b57\u65f6\u4efb\u52a1\u884c\u4fdd\u7559\u5417\uff1f';
const decision = (id, extra = {}) => ({
  id, question: 'Two rows or one?', reason: null, options: [{ label: 'One', consequence: 'less room' }, { label: 'Two', consequence: 'as now' }], recommended: 1, going_with: null,
  state: 'open', created_at: 1, resolved_at: null, tool_use_id: null, ...extra,
});
const record = (id, result, extra = {}) => ({ kind: 'tool', key: `t:${id}`, id, name: 'mcp__t-agent-decisions__record_decision', input: { question: 'Two rows or one?' }, parent: null, status: result ? 'done' : 'running', result: result ? { text: result, error: false } : null, ...extra });
const tool = (id, name = 'Bash') => ({ kind: 'tool', key: `t:${id}`, id, name, input: {}, parent: null, status: 'done', result: { text: '', error: false } });

test('the open ones, newest first, with what this page has just done', async () => {
  const { model } = await load();
  const chat = { decisions: [decision('a'), decision('b'), decision('c', { state: 'answered' })], mine: { a: { state: 'dropped' } } };
  assert.deepEqual(model.openDecisions(chat).map(item => item.id), ['b']);
  assert.deepEqual(model.openDecisions({ decisions: null }), []);
  assert.deepEqual(model.openDecisions({ decisions: chat.decisions, mine: {} }).map(item => item.id), ['b', 'a']);
  assert.deepEqual(model.optionOrder(decision('a')), [1, 0]);
});

test('one tap in the strip: one open decision with at most three short options', async () => {
  const { model } = await load();
  const labels = (...list) => decision('a', { options: list.map(label => ({ label, consequence: '' })) });
  assert.equal(model.textWidth('\u4fdd\u7559 A'), 6);
  assert.equal(model.fitsLine([labels('\u4fdd\u7559', '\u9690\u85cf')]), true);
  assert.equal(model.fitsLine([labels('5 rows', '3 rows', '8 rows')]), true);
  assert.equal(model.fitsLine([labels('A', 'B', 'C', 'D')]), false);
  assert.equal(model.fitsLine([labels('Keep the row', 'Hide')]), false);
  assert.equal(model.fitsLine([labels('12345678', '12345678', '123')]), false);
  assert.equal(model.fitsLine([labels('A', 'B'), labels('A', 'B')]), false);
  assert.equal(model.fitsLine([]), false);
});

test('the answer is in the language of the question', async () => {
  globalThis.I18n = i18n();
  try {
    const { model } = await load();
    assert.equal(model.questionLang(ZH), 'zh');
    assert.equal(model.questionLang('\u8f93\u5165\u6846\u4e24\u884c\uff1a\u65b9\u6848 A \u8fd8\u662f B\uff1f'), 'zh');
    assert.equal(model.questionLang('Should the folder \u6587\u6863 be renamed to docs?'), 'en');
    assert.equal(model.answerText('Two rows or one?', { label: 'Two' }), 'About "Two rows or one": I choose Two.');
    assert.equal(model.answerText('Two rows or one?', { text: 'neither' }), 'About "Two rows or one": neither');
    assert.equal(model.answerText(ZH, { label: '\u4fdd\u7559' }), '\u5173\u4e8e\u300c\u6253\u5b57\u65f6\u4efb\u52a1\u884c\u4fdd\u7559\u5417\u300d\uff1a\u9009 \u4fdd\u7559');
    assert.equal(model.answerText(ZH, { text: '\u518d\u8bf4' }), '\u5173\u4e8e\u300c\u6253\u5b57\u65f6\u4efb\u52a1\u884c\u4fdd\u7559\u5417\u300d\uff1a\u518d\u8bf4');
    // The server takes the sentence (it holds the question and the answer and little else).
    const { checkAnswerMessage } = require('../lib/chat-decisions');
    assert.equal(checkAnswerMessage(model.answerText(ZH, { label: '\u4fdd\u7559' }), ZH, { label: '\u4fdd\u7559' }), true);
    assert.equal(model.quoteOf(ZH), '\u5173\u4e8e\u300c\u6253\u5b57\u65f6\u4efb\u52a1\u884c\u4fdd\u7559\u5417\u300d\uff1a');
    assert.equal(model.quoteOf('Two rows or one?'), 'About "Two rows or one": ');
  } finally { delete globalThis.I18n; }
});

test('"Other…" quotes the question before the draft; what starts with the quote answers it', async () => {
  globalThis.I18n = i18n();
  try {
    const { model } = await load();
    const first = decision('a');
    const second = decision('b', { question: ZH });
    const open = [second, first];
    const draft = model.quoted('half a thought', first, open);
    assert.equal(draft, 'About "Two rows or one": half a thought');
    assert.equal(model.quoted(draft, second, open), '\u5173\u4e8e\u300c\u6253\u5b57\u65f6\u4efb\u52a1\u884c\u4fdd\u7559\u5417\u300d\uff1ahalf a thought');
    assert.deepEqual(model.matchQuote('About "Two rows or one": both\nof them', open), { decision: first, rest: 'both\nof them' });
    assert.equal(model.matchQuote('\u5173\u4e8e\u300c\u6253\u5b57\u65f6\u4efb\u52a1\u884c\u4fdd\u7559\u5417\u300d\uff1a\u7559\u7740', open).decision, second);
    assert.equal(model.matchQuote('About "Two rows or one": ', open), null, 'a quote alone answers nothing');
    assert.equal(model.matchQuote('half a thought', open), null, 'the quote was taken out');
    const { checkAnswerMessage } = require('../lib/chat-decisions');
    const hit = model.matchQuote('About "Two rows or one": both\nof them', open);
    assert.equal(checkAnswerMessage('About "Two rows or one": both\nof them', first.question, { text: hit.rest }), true);
  } finally { delete globalThis.I18n; }
});

test('the block stands at the place of the record call, once; the other calls draw nothing', async () => {
  const { state } = await load();
  const list = [decision('d_000000000001', { tool_use_id: 'r1' }), decision('d_000000000002', { question: 'Other?' })];
  const chat = {
    ...state.createChat(), decisions: list, state: 'idle',
    items: [
      tool('b1'), record('r1', 'Recorded as decision d_000000000001.'), tool('b2'), tool('b3', 'mcp__t-agent-decisions__close_decision'), tool('b4', 'mcp__t-agent-decisions__list_decisions'), tool('b5'),
      record('r2', 'Recorded as decision d_000000000002.'), record('r3', 'Recorded as decision d_000000000002.'),
      record('r4', 'Recorded as decision d_0000000000ff.'), record('r5', null), record('r6', 'x', { result: { text: 'question is required.', error: true } }),
    ],
  };
  const rows = state.toRows(chat);
  assert.deepEqual(rows.map(row => `${row.type}:${row.key}`), ['tool:t:b1', 'decision:t:r1', 'fold:f:t:b2', 'decision:t:r2', 'decision:t:r4']);
  assert.equal(JSON.parse(rows[1].decision).id, 'd_000000000001');
  assert.deepEqual(JSON.parse(rows[4].decision), { question: 'Two rows or one?', unknown: true }, 'one no longer kept is drawn from the call');
  // An engine without decisions shows nothing of them.
  assert.deepEqual(state.toRows({ ...chat, decisions: null }).map(row => row.type), ['fold'], 'the steps around them run together');
});

test('the list comes with the snapshot and its events', async () => {
  const { state } = await load();
  let chat = state.reduce(state.createChat(), { type: 'snapshot', snapshot: { state: 'idle' } });
  assert.equal(chat.decisions, null);
  chat = state.reduce(chat, { type: 'snapshot', snapshot: { state: 'idle', decisions: [] } });
  assert.deepEqual(chat.decisions, []);
  chat = state.reduce(chat, { type: 'event', event: { type: 'decisions', decisions: [decision('a')], seq: 1 } });
  assert.equal(chat.decisions.length, 1);
  chat = state.reduce(chat, { type: 'decisionMine', id: 'a', patch: { state: 'dropped' } });
  chat = state.reduce(chat, { type: 'decisionGot', id: 'a', decision: decision('a', { state: 'dropped' }) });
  assert.deepEqual(chat.mine, {});
  assert.equal(chat.decisions[0].state, 'dropped');
});

const reply = (status, body) => ({ ok: status < 300, status, text: async () => JSON.stringify(body) });
async function controller(answer) {
  const { api } = await load();
  const calls = [];
  const notices = [];
  const list = [decision('a')];
  const made = api.createChatController({
    base: '/chat', notify: message => notices.push(message), cached: { ...(await load()).state.createChat(), decisions: list, state: 'idle', loaded: true },
    fetcher: async (url, options) => { const body = options.body ? JSON.parse(options.body) : null; calls.push({ url, body }); return answer(url, body); },
  });
  return { made, calls, notices };
}

test('an answer is shown at once; a refused message leaves the question open', async () => {
  const { made, calls, notices } = await controller(() => reply(409, { error: 'CHAT_QUEUE_FULL' }));
  const done = made.answerDecision('a', { option: 1 });
  assert.equal(made.state.mine.a.state, 'answered');
  assert.equal(await done, false);
  assert.deepEqual(made.state.mine, {});
  assert.equal(made.state.held.length, 0);
  assert.deepEqual(notices, ['Too many messages are waiting']);
  assert.equal(calls[0].url, '/chat/decisions/a/answer');
  assert.deepEqual(Object.keys(calls[0].body).sort(), ['id', 'option'], 'the server writes the English sentence');
  made.destroy();
});

test('answered or dropped on another device: the list is put right and said in words', async () => {
  const settled = decision('a', { state: 'dropped' });
  const { made, notices } = await controller(() => reply(409, { error: 'DECISION_NOT_OPEN', message: 'x', decision: settled }));
  assert.equal(await made.answerDecision('a', { option: 0 }), false);
  assert.equal(made.state.decisions[0].state, 'dropped');
  assert.deepEqual(notices, ['This question was already answered or dropped']);
  made.destroy();
});

test('a message that starts with the quote goes through the answer route', async () => {
  const { made, calls } = await controller((url, body) => reply(202, { id: body.id, queued: false, decision: decision('a', { state: 'answered' }) }));
  await made.send({ text: 'About "Two rows or one": keep both' });
  assert.equal(calls[0].url, '/chat/decisions/a/answer');
  assert.equal(calls[0].body.text, 'keep both');
  assert.equal(calls[0].body.message, 'About "Two rows or one": keep both');
  await made.send({ text: 'About "Two rows or one": again' });
  assert.equal(calls[1].url, '/chat/messages', 'it is settled: an ordinary message');
  made.destroy();
});

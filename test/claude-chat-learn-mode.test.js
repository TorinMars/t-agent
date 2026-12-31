// English learning mode of the Claude chat view ("English learning mode" in docs/design/claude-chat-page.md): which messages are checked, the
// tinted words of the better sentence, the count of questions, what is kept while the page is open and which reply is marked by itself.
const test = require('node:test');
const assert = require('node:assert/strict');

const load = async () => ({
  model: await import('../scripts/h5-shell/chat/learn-mode-model.mjs'),
  store: await import('../scripts/h5-shell/chat/learn-mode-store.mjs'),
  help: await import('../scripts/h5-shell/chat/reading-help.mjs'),
});
const answer = (data, status = 200) => ({ ok: status < 300, status, text: async () => JSON.stringify(data), headers: { get: () => 'application/json' } });
const stream = lines => {
  const chunks = lines.map(line => new TextEncoder().encode(`${JSON.stringify(line)}\n`));
  return { ok: true, status: 200, headers: { get: () => 'application/x-ndjson' }, body: { getReader: () => ({ read: async () => (chunks.length ? { value: chunks.shift(), done: false } : { done: true }) }) } };
};

test('a message is checked for three English words outside code, not a command and not too long', async () => {
  const { model } = await load();
  assert.equal(model.checkText('I want know why it fail'), 'I want know why it fail');
  assert.equal(model.checkText('look it'), '');
  assert.equal(model.checkText('/compact and keep the plan'), '');
  assert.equal(model.checkText('```\nconst one two three = 4\n```'), '');
  assert.equal(model.checkText('can you fix it\n```js\nx()\n```'), 'can you fix it');
  assert.equal(model.checkText(`${'word '.repeat(500)}`), '');
  assert.equal(model.checkText('> What should I do now?\n\nplease run the tests'), 'please run the tests');
  assert.equal(model.checkText(`can you fix it\n\`\`\`\n${'x'.repeat(3000)}\n\`\`\``), 'can you fix it');
});

test('a message written in Chinese is sent to be said in English; one with an English sentence keeps the check', async () => {
  const { model } = await load();
  const zh = '\u5e2e\u6211\u770b\u4e00\u4e0b\u4e3a\u4ec0\u4e48\u5931\u8d25';
  const kind = message => { const text = model.checkText(message); return !text ? 'nothing' : model.needsTranslation(text) ? 'translate' : 'check'; };
  assert.equal(kind(zh), 'translate');
  assert.equal(kind('\u5e2e\u6211\u770b\u770b sync.log'), 'translate');
  assert.equal(kind('\u5e2e\u6211 commit \u7136\u540e push \u5230 main \u5206\u652f'), 'translate', 'English names are not a sentence');
  assert.equal(kind(`${zh}: why does the upload job fail`), 'check', 'an English sentence among the Chinese');
  assert.equal(kind('why does the upload job fail'), 'check');
  assert.equal(kind('look it'), 'nothing');
  assert.equal(kind(`/compact ${zh}`), 'nothing');
  assert.equal(kind(`!echo ${zh}`), 'nothing');
  assert.equal(kind(`\`\`\`\n${zh}\n\`\`\``), 'nothing', 'code only');
  assert.equal(kind('\u3002\uff01\uff1f'), 'nothing', 'punctuation is no Chinese text');
  assert.equal(kind(`run \`${zh}\``), 'nothing', 'Chinese only in inline code');
  assert.equal(model.checkText(`> ${zh}\n\n${zh}\n\`\`\`js\nx()\n\`\`\``), zh, 'quote and code left out');
  assert.equal(model.checkText('\u5b57'.repeat(2001)), '');
});

test('only the words that changed are tinted', async () => {
  const { model } = await load();
  const tinted = (from, to) => model.tintParts(from, to).filter(part => part.tint).map(part => part.text);
  assert.deepEqual(tinted('I want know why the sync job is fail yesterday, can you help me look it?', 'I want to know why the sync job failed yesterday. Can you help me look into it?'), ['to', 'failed', 'into']);
  assert.deepEqual(tinted('he go home', 'He goes back home.'), ['goes back']);
  const better = 'I want to know.';
  assert.equal(model.tintParts('I want know', better).map(part => part.text).join(''), better);
});

test('the count is of the questions, at most the ten that are kept', async () => {
  const { model } = await load();
  assert.equal(model.questionCount([{ role: 'user' }, { role: 'assistant' }, { role: 'user' }]), 2);
  assert.equal(model.questionCount(Array.from({ length: 14 }, () => ({ role: 'user' }))), 10);
});

test('the mode needs Learn, and only the newest finished reply is marked by itself', async () => {
  const { model, help } = await load();
  assert.equal(model.modeValue('1'), true);
  assert.equal(model.modeValue(null), false);
  assert.equal(model.learnAvailable({ learnEnabled: true, appsOn: null }), true);
  assert.equal(model.learnAvailable({ learnEnabled: false }), false);
  assert.equal(model.learnAvailable({ learnEnabled: true, appsOn: ['mail'] }), false);
  const rows = [{ type: 'text', foot: 'old', help: 'a' }, { type: 'user' }, { type: 'text', foot: 'new', help: 'b' }, { type: 'user' }];
  assert.deepEqual(model.newestFinished(rows), { key: 'b', source: 'new' });
  assert.equal(model.newestFinished([{ type: 'user' }]), null);
  const marked = [];
  const reading = help.createReadingHelp({ mark: async text => { marked.push(text); return { words: [], level: 'B1' }; } });
  await reading.auto('b', 'new reply');
  assert.equal(reading.turn('b').on, true);
  await reading.toggle('b', 'new reply'); // the person turns it off
  await reading.auto('b', 'new reply');
  assert.equal(reading.turn('b').on, false, 'stays off');
  assert.equal(marked.length, 1);
});

test('a check is asked once, kept by its text whatever the spacing, and a failure can be asked again', async () => {
  const { store } = await load();
  const asked = [];
  let fail = true;
  const checks = store.createChecks(async (url, options) => {
    const body = JSON.parse(options.body);
    asked.push([url, body]);
    if (url.endsWith('/find')) return answer({ checks: [{ uid: 'u2', text: 'an older  message here', checked: true, ok: true, asked: 1 }] });
    if (fail) return answer({ error: 'Translation service not configured yet' }, 503);
    return answer({ uid: 'u1', text: body.text, checked: true, ok: true, asked: 0 });
  });
  assert.equal(await checks.check('run the tests please', 'en'), 'Translation service not configured yet');
  assert.equal(checks.get('run the tests please'), null);
  fail = false;
  await checks.check('run the tests please', 'en');
  await checks.check('run  the tests please', 'en');
  assert.equal(asked.length, 2);
  checks.asked('u1', 14);
  assert.equal(checks.get('run the tests please').check.asked, 10);
  await checks.find(['an older message here', 'an older message here']);
  assert.deepEqual(asked[2][1], { texts: ['an older message here'], translate: true });
  assert.equal(checks.get('an older message here').check.uid, 'u2');
});

test('a question streams into its discussion; a failure keeps the question, no model says so', async () => {
  const { store } = await load();
  const counts = [];
  const sent = [];
  let next = 'stream';
  const stored = [{ uid: 'm1', role: 'user', text: 'Why?', at: '2026-12-28T00:00:00Z' }, { uid: 'm2', role: 'assistant', text: 'Because.', at: '2026-12-28T00:00:01Z' }];
  const threads = store.createThreads(async (url, options) => {
    if (!options.method) return answer({ messages: [], translator: true });
    sent.push(JSON.parse(options.body));
    if (next === 'stream') return stream([{ delta: 'Be' }, { delta: 'cause.' }, { done: true, messages: stored }]);
    if (next === 'plain') return answer({ messages: stored });
    if (next === 'none') return answer({ error: 'Translation service not configured yet' }, 503);
    return stream([{ delta: 'Be' }, { error: 'The model is busy', status: 502 }]);
  }, { onCount: (target, count) => counts.push(count) });
  const target = { about: 'reply', sentence: 'It failed.', word: 'failed', around: 'It failed.' };
  await threads.load(target);
  const pieces = [];
  const stop = threads.subscribe(() => { const pending = threads.get('reply:It failed.').pending; if (pending) pieces.push(pending.text); });
  await threads.ask(target, 'Why?');
  stop();
  assert.ok(pieces.includes('Be'), 'piece by piece');
  assert.deepEqual(sent[0], { about: 'reply', sentence: 'It failed.', word: 'failed', around: 'It failed.', question: 'Why?' });
  assert.equal(threads.get('reply:It failed.').messages.length, 2);
  assert.equal(counts.at(-1), 1);
  next = 'plain';
  await threads.ask({ about: 'mine', uid: 'u1' }, 'Why?');
  assert.deepEqual(sent[1], { about: 'mine', uid: 'u1', question: 'Why?' });
  assert.equal(threads.get('mine:u1').messages.length, 2);
  next = 'fail';
  await threads.ask(target, 'Again?');
  assert.deepEqual(threads.get('reply:It failed.').failed, { question: 'Again?', message: 'The model is busy' });
  next = 'none';
  await threads.ask(target, 'Again?');
  assert.equal(threads.get('reply:It failed.').translator, false);
});

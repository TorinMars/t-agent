// What the person wrote while a turn ran, in history ("History" in docs/design/claude-chat.md): Claude Code writes it as an `attachment` of type
// queued_command and never as a `user` entry. The entries here have the shapes of real transcripts.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { historyPage, readMessages, lastMessageUuid, pictureOf } = require('../lib/claude-transcript');
const { search, exportConversation } = require('../lib/chat-search');
const { image } = require('../test-support/chat-pictures');

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-chat-queued-'));
test.after(() => fs.rmSync(folder, { recursive: true, force: true }));
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = n => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();

function write(name, list) {
  const file = path.join(folder, name);
  let parent = null;
  fs.writeFileSync(file, `${list.map((entry, i) => {
    const line = { uuid: uuid(i + 1), parentUuid: parent, isSidechain: false, timestamp: at(i + 1), ...entry };
    parent = line.uuid;
    return JSON.stringify(line);
  }).join('\n')}\n`);
  return file;
}
const said = content => ({ type: 'user', message: { role: 'user', content } });
const answer = text => ({ type: 'assistant', message: { id: `msg_${text}`, role: 'assistant', content: [{ type: 'text', text }] } });
const call = id => ({ type: 'assistant', message: { id: `msg_${id}`, role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'ls' } }] } });
const result = id => said([{ type: 'tool_result', tool_use_id: id, content: 'ok' }]);
const queued = (source, prompt, more = {}, entry = {}) => ({ type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt', prompt, ...(source ? { source_uuid: source } : {}), timestamp: at(0), ...more }, ...entry });

const PICTURE = image(30, 20);
const SDK = uuid(101), CLI = uuid(102), NOTICE = uuid(103), PEER = uuid(104), SIDE = uuid(105);
const FILE = write('a.jsonl', [
  said('start the work'),
  call('t1'), result('t1'),
  // The chat (SDK): no origin; a picture and text.
  queued(SDK, [{ type: 'image', source: { type: 'base64', media_type: PICTURE.media_type, data: PICTURE.data } }, { type: 'text', text: 'and this picture' }], { rowSource: 'local' }),
  call('t2'), result('t2'),
  // A terminal (CLI): origin human.
  queued(CLI, 'typed in the terminal', { origin: { kind: 'human' } }),
  // Not the person's.
  queued(NOTICE, '<task-notification><task-id>x</task-id></task-notification>', { commandMode: 'task-notification', origin: { kind: 'task-notification' } }),
  queued(uuid(106), '<task-notification><task-id>y</task-id></task-notification>'),
  queued(PEER, '<agent-message from="a">hello</agent-message>', { isMeta: true, origin: { kind: 'peer' } }),
  queued(uuid(107), 'from a peer without the mark', { origin: { kind: 'peer' } }),
  queued(SIDE, 'to a sub-agent', {}, { isSidechain: true }),
  // Without an id of its own: the entry's.
  queued(null, 'no source id', { origin: { kind: 'human' } }),
  // Handed over once more.
  queued(SDK, 'and this picture'),
  answer('Both done.'),
]);
const people = messages => messages.filter(message => message.type === 'user' && !(Array.isArray(message.message.content) && message.message.content[0]?.type === 'tool_result')).map(message => message.uuid);
const WANT = [uuid(1), CLI, uuid(13), SDK];

test('the person\'s queued messages stand at their places under their own ids, and nothing else does', () => {
  const messages = readMessages(FILE);
  assert.deepEqual(people(messages), WANT);
  const sdk = messages.find(message => message.uuid === SDK);
  assert.deepEqual([sdk.type, sdk.timestamp, sdk.message.content], ['user', at(14), 'and this picture'], 'handed over twice: once, the newest');
  assert.equal(messages.find(message => message.uuid === CLI).origin, 'human');
});

test('pages give the same conversation, and a queued message is a cursor like any other', () => {
  const whole = historyPage(FILE, { limit: 500 }).messages;
  assert.deepEqual(people(whole), WANT);
  const once = write('once.jsonl', [said('start'), call('t1'), result('t1'), queued(SDK, [{ type: 'image', source: { type: 'base64', media_type: PICTURE.media_type, data: PICTURE.data } }])]);
  const [, , , pictured] = historyPage(once, {}).messages;
  assert.deepEqual([pictured.uuid, pictured.timestamp, pictured.message.content[0].size], [SDK, at(4), { width: 30, height: 20 }], 'after the result of the step it came in at');
  assert.ok(!JSON.stringify(historyPage(once, {})).includes(PICTURE.data));
  for (const [limit, window] of [[1, undefined], [2, 64], [3, undefined]]) {
    const all = [];
    let before = null;
    do {
      const page = historyPage(FILE, { before, limit, window });
      all.unshift(...page.messages);
      before = page.next;
    } while (before);
    assert.deepEqual(all.map(message => message.uuid), whole.map(message => message.uuid), `pages of ${limit}`);
  }
  assert.deepEqual(historyPage(FILE, { before: CLI, limit: 100 }).messages.map(message => message.uuid), [uuid(1), uuid(2), uuid(3), uuid(5), uuid(6)]);
  assert.deepEqual(historyPage(FILE, { limit: 1, fill: true }).messages.map(message => message.uuid), whole.map(message => message.uuid));
});

test('a message that also has a user entry stands once, and a queued message at the end is the newest one', () => {
  const file = write('b.jsonl', [said('one'), queued(uuid(50), 'two'), { uuid: uuid(50), ...said('two') }, queued(uuid(9), 'last words')]);
  assert.deepEqual(readMessages(file).map(message => [message.uuid, message.message.content]), [[uuid(1), 'one'], [uuid(50), 'two'], [uuid(9), 'last words']]);
  assert.deepEqual(historyPage(file, {}).messages.map(message => message.uuid), [uuid(1), uuid(50), uuid(9)]);
  assert.deepEqual(historyPage(file, { limit: 1 }).messages.map(message => message.uuid), [uuid(9)]);
  assert.equal(lastMessageUuid(file), uuid(9));
  assert.equal(lastMessageUuid(write('c.jsonl', [said('one'), queued(uuid(8), 'x', { commandMode: 'task-notification' })])), uuid(1));
});

test('search, export and the picture route read them', () => {
  assert.deepEqual(search(FILE, { q: 'typed in the terminal' }).matches.map(match => match.uuid), [CLI]);
  assert.equal(search(FILE, { q: 'to a sub-agent' }).matches.length, 0);
  assert.match(exportConversation(FILE, { format: 'md' }), /typed in the terminal/);
  assert.equal(pictureOf(FILE, { id: SDK, index: 0 }).data, PICTURE.data, 'from the hand-over that holds it');
  assert.equal(pictureOf(FILE, { id: PEER, index: 0 }), null);
});

test('the page draws the same rows live and after a reload', async () => {
  const { createChat, reduce, toRows } = await import('../scripts/h5-shell/chat/chat-state.mjs');
  const file = write('d.jsonl', [said('start the work'), call('t1'), result('t1'), queued(SDK, 'also this'), call('t2'), result('t2'), answer('Done.')]);
  const reloaded = reduce(createChat(), { type: 'history', messages: historyPage(file, {}).messages, next: null });

  let live = reduce(createChat(), { type: 'snapshot', snapshot: { state: 'idle' } });
  let seq = 0;
  const event = data => { seq += 1; live = reduce(live, { type: 'event', event: { seq, at: Date.parse(at(seq)), ...data } }); };
  const sdk = entry => event({ type: 'sdk', message: { parent_tool_use_id: null, uuid: uuid(200 + seq), ...entry } });
  event({ type: 'user', id: uuid(1), text: 'start the work', images: 0 });
  sdk(call('t1'));
  sdk(result('t1'));
  event({ type: 'user', id: SDK, text: 'also this', images: 0 });
  sdk(call('t2'));
  sdk(result('t2'));
  sdk(answer('Done.'));
  const shape = state => toRows(state).map(row => [row.type, row.type === 'user' ? row.item.id : row.type === 'text' ? row.item.text : (row.tools || []).length || row.item?.name || '']);
  assert.deepEqual(shape(reloaded), shape(live));
  assert.ok(shape(live).some(([type, id]) => type === 'user' && id === SDK));
  // A page that already holds the live row does not get a second one from history.
  const both = reduce(live, { type: 'history', messages: historyPage(file, {}).messages, next: null });
  assert.equal(both.items.filter(item => item.kind === 'user' && item.id === SDK).length, 1);
});

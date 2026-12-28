// Reading a transcript from its end (historyPage of lib/claude-transcript.js): whatever the first part read, the pages are those of a full read, no
// message of the conversation or of a sub-agent is lost or given twice, `fill` fills a screen and picture data is left out.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { historyPage, readMessages, readConversation, FILL_TEXTS, FILL_MAX_MESSAGES } = require('../lib/claude-transcript');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-tail-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

let files = 0;
// A transcript with rewinds, compactions, entries that are not shown, sub-agents in the foreground and background, text of several bytes, a long line
// and a last line that is being written.
function generate(seed, steps = 80) {
  let state = seed;
  const random = n => { state = (state * 48271) % 2147483647; return state % n; };
  const lines = [];
  const chain = []; // the uuids a later entry may continue
  const agents = [];
  let parent = null;
  let n = 0;
  let clock = 0;
  const at = seconds => new Date(1700000000000 + seconds * 1000).toISOString();
  const add = (type, content, extra = {}) => {
    const uuid = `u${n += 1}`;
    clock += 10;
    lines.push(JSON.stringify({ uuid, parentUuid: parent, type, timestamp: at(clock), message: { role: type, content }, ...extra }));
    parent = uuid;
    chain.push(uuid);
    return uuid;
  };
  const words = () => `${'\u957f\u5bf9\u8bdd'.repeat(random(20))} 🎉🚀 ${'x'.repeat(random(200))}`;
  add('user', 'start');
  for (let step = 0; step < steps; step += 1) {
    const kind = random(12);
    if (kind === 0 && chain.length > 6) parent = chain[chain.length - 2 - random(4)]; // a rewind
    else if (kind === 1) add('user', 'summary of it', { parentUuid: null, logicalParentUuid: parent, isCompactSummary: true });
    else if (kind === 2) {
      add('user', 'caveat', { isMeta: true });
      lines.push(JSON.stringify({ uuid: `side${n += 1}`, parentUuid: parent, type: 'assistant', isSidechain: true, message: { role: 'assistant', content: 'aside' } }), '{"type":"summary","summary":"s"}');
    } else if (kind === 3 || kind === 4) {
      const id = `toolu_${n}`;
      const agent = `ag${n}`;
      const background = kind === 4;
      add('assistant', [{ type: 'tool_use', id, name: 'Agent', input: {} }]);
      const from = clock;
      add('user', [{ type: 'tool_result', tool_use_id: id, content: 'done' }], { toolUseResult: { agentId: agent, isAsync: background } });
      agents.push({ agent, times: background ? [from + 1, from + 25, from + 75, from + 400] : [from + 1, from + 2] });
    } else if (kind === 5) add('user', `question ${words()}`);
    else if (kind === 6) add('assistant', [{ type: 'text', text: words() }]);
    else if (kind === 7 && random(4) === 0) add('assistant', [{ type: 'text', text: 'long '.repeat(30000) }]);
    else {
      const id = `call_${n}`;
      add('assistant', [{ type: 'tool_use', id, name: 'Bash', input: { command: words() } }]);
      add('user', [{ type: 'tool_result', tool_use_id: id, content: words() }]);
    }
  }
  const name = `t${files += 1}`;
  const file = path.join(root, `${name}.jsonl`);
  fs.writeFileSync(file, `${lines.join('\n')}\n{"uuid":"half","parentUuid":"${parent}","type":"assis`);
  fs.mkdirSync(path.join(root, name, 'subagents'), { recursive: true });
  for (const { agent, times } of agents) {
    fs.writeFileSync(path.join(root, name, 'subagents', `agent-${agent}.jsonl`), times.map((time, i) => `${JSON.stringify({
      uuid: `${agent}-${i}`, parentUuid: i ? `${agent}-${i - 1}` : null, type: 'assistant', isSidechain: true, timestamp: at(time), message: { role: 'assistant', content: [{ type: 'text', text: 'sub' }] },
    })}\n`).join(''));
  }
  return file;
}

function pages(file, options) {
  const out = [];
  let before = null;
  do {
    const page = historyPage(file, { ...options, before });
    out.unshift(page);
    before = page.next;
    assert.ok(out.length < 1000);
  } while (before);
  return out;
}
const main = messages => messages.filter(message => !message.parent_tool_use_id);
const uuids = messages => messages.map(message => message.uuid);

test('pages read from the end are those of a full read, for any first window', () => {
  for (const seed of [1, 7, 42, 1234, 99991]) {
    const file = generate(seed);
    const all = readMessages(file);
    const conversation = readConversation(file);
    assert.deepEqual(historyPage(file, { limit: 500, window: 64 }).messages, conversation, `seed ${seed}: one page`);
    for (const window of [1, 97, 4096, undefined]) {
      for (const limit of [1, 7, 50]) {
        const found = pages(file, { limit, window });
        const label = `seed ${seed}, window ${window}, limit ${limit}`;
        assert.deepEqual(main(found.flatMap(page => page.messages)), all, label);
        let end = all.length;
        for (const page of [...found].reverse()) {
          const start = Math.max(0, end - limit);
          assert.deepEqual(uuids(main(page.messages)), uuids(all.slice(start, end)), label);
          assert.equal(page.next, start ? all[start].uuid : null, label);
          end = start;
        }
        const every = found.flatMap(page => page.messages.map(message => `${message.parent_tool_use_id}|${message.uuid}`));
        assert.equal(new Set(every).size, every.length, `${label}: nothing twice`);
        assert.deepEqual([...every].sort(), conversation.map(message => `${message.parent_tool_use_id}|${message.uuid}`).sort(), `${label}: nothing lost`);
        // A sub-agent's messages are on the page that holds its call.
        for (const page of found) {
          const calls = new Set(page.messages.flatMap(message => (Array.isArray(message.message.content) ? message.message.content : []).filter(block => block.type === 'tool_use').map(block => block.id)));
          for (const message of page.messages) if (message.parent_tool_use_id) assert.ok(calls.has(message.parent_tool_use_id), label);
        }
      }
    }
    assert.deepEqual(historyPage(file, { before: 'nothing-of-it', window: 128 }), { messages: [], next: null });
  }
});

const line = (uuid, parentUuid, type, content, extra = {}) => JSON.stringify({ uuid, parentUuid, type, timestamp: '2026-01-01T00:00:00Z', message: { role: type, content }, ...extra });
const write = lines => { const file = path.join(root, `f${files += 1}.jsonl`); fs.writeFileSync(file, `${lines.join('\n')}\n`); return file; };

test('a chain that names an entry the file does not have ends there, as a full read does', () => {
  const file = write([line('a', 'gone', 'user', 'one'), line('b', 'a', 'assistant', 'two')]);
  assert.deepEqual(uuids(historyPage(file, { window: 8 }).messages), ['a', 'b']);
});

test('a file over the size a full read takes still gives its newest page', () => {
  const file = write([line('a', null, 'user', 'old')]);
  fs.truncateSync(file, 257 * 1024 * 1024); // a hole, then the conversation
  fs.appendFileSync(file, `\n${line('b', null, 'user', 'new')}\n${line('c', 'b', 'assistant', 'answer')}\n`);
  assert.deepEqual(uuids(historyPage(file, { limit: 2 }).messages), ['b', 'c']);
});

test('fill goes on until a page shows enough text, or has enough messages or bytes', () => {
  const build = (turns, steps, size = 1) => {
    const lines = [];
    let parent = null;
    let n = 0;
    const add = (type, content) => { const uuid = `m${n += 1}`; lines.push(line(uuid, parent, type, content)); parent = uuid; };
    for (let turn = 0; turn < turns; turn += 1) {
      add('user', 'ask');
      for (let step = 0; step < steps; step += 1) {
        add('assistant', [{ type: 'tool_use', id: `c${n}`, name: 'Bash', input: {} }]);
        add('user', [{ type: 'tool_result', tool_use_id: `c${n - 1}`, content: 'x'.repeat(size) }]);
      }
      add('assistant', [{ type: 'text', text: 'answer' }]);
    }
    return write(lines);
  };
  const few = build(30, 10); // 22 messages a turn, 2 of them text
  assert.equal(historyPage(few, { limit: 50 }).messages.length, 50);
  const filled = historyPage(few, { limit: 50, fill: true });
  assert.equal(filled.messages.filter(message => message.type === 'assistant' ? message.message.content[0].type === 'text' : typeof message.message.content === 'string').length, FILL_TEXTS);
  assert.ok(filled.messages.length > 50 && filled.next === filled.messages[0].uuid);
  assert.equal(historyPage(build(4, 500), { limit: 50, fill: true }).messages.length, FILL_MAX_MESSAGES);
  const heavy = historyPage(build(30, 10, 40000), { limit: 10, fill: true });
  assert.ok(heavy.messages.length < 100 && JSON.stringify(heavy.messages).length < 1.7 * 1024 * 1024);
  assert.equal(historyPage(build(2, 1), { limit: 1, fill: true }).next, null, 'a short conversation is given whole');
});

test('picture and document data are left out; the blocks, their media type and the other results stay', () => {
  const source = { type: 'base64', media_type: 'image/png', data: 'AAAA' };
  const file = write([
    line('a', null, 'user', [{ type: 'image', source }, { type: 'document', source: { type: 'text', data: 'kept' } }, { type: 'text', text: 'look' }]),
    line('b', 'a', 'assistant', [{ type: 'tool_use', id: 'r', name: 'Read', input: { data: 'AAAA', base64: 'kept' } }]),
    line('c', 'b', 'user', [{ type: 'tool_result', tool_use_id: 'r', content: [{ type: 'image', source }, { type: 'text', text: 't' }] }], { toolUseResult: { type: 'image', file: { base64: 'AAAA', type: 'image/png', originalSize: 3 }, stdout: 'out' } }),
    line('d', 'c', 'user', 'mcp', { toolUseResult: [{ type: 'image', data: 'AAAA', mimeType: 'image/jpeg' }, { type: 'text', text: 't' }] }),
  ]);
  const [a, b, c, d] = historyPage(file, {}).messages;
  assert.deepEqual(a.message.content[0], { type: 'image', source: { type: 'base64', media_type: 'image/png' }, size: null });
  assert.equal(a.message.content[1].source.data, 'kept');
  assert.deepEqual(b.message.content[0].input, { data: 'AAAA', base64: 'kept' });
  assert.equal(c.message.content[0].content.filter(block => block.type === 'image').length, 1);
  assert.ok(!JSON.stringify([c, d]).includes('AAAA'));
  assert.deepEqual(c.tool_use_result, { type: 'image', file: { type: 'image/png', originalSize: 3 }, stdout: 'out' });
  assert.deepEqual(d.tool_use_result, [{ type: 'image', mimeType: 'image/jpeg' }, { type: 'text', text: 't' }]);
  assert.equal(readConversation(file)[0].message.content[0].source.data, 'AAAA', 'only the history answer changes');
});

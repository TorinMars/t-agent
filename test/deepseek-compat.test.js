const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const express = require('express');
const { createDeepSeekCompatRouter } = require('../routes/deepseek-compat');

test('the local relay authenticates, converts history and streams the upstream response', async t => {
  let received;
  const request = (url, options, callback) => {
    const outgoing = new EventEmitter();
    outgoing.end = body => {
      received = { url, options, body: JSON.parse(body) };
      const response = Readable.from(['data: one\n\n', 'data: two\n\n']);
      response.statusCode = 200;
      response.headers = { 'content-type': 'text/event-stream' };
      callback(response);
    };
    outgoing.destroy = () => {};
    return outgoing;
  };
  const app = express();
  const db = { prepare: () => ({ get: id => id === 1 ? { id } : null }) };
  app.use('/api/deepseek-compat', createDeepSeekCompatRouter({ db, verifyToken: (task, terminal, token) => task === 1 && terminal === 'term' && token === 'test-token', request }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/api/deepseek-compat/v1/messages?beta=true`;
  const headers = { 'content-type': 'application/json', 'x-t-agent-task': '1', 'x-t-agent-terminal': 'term', 'x-t-agent-token': 'test-token', authorization: 'Bearer test-key' };
  const body = { tools: [{ name: 'current', defer_loading: true }], messages: [{ role: 'system', content: [{ type: 'tool_addition', tool: { type: 'tool_definition', definition: { name: 'current' } } }] }] };
  const denied = await fetch(url, { method: 'POST', headers: { ...headers, 'x-t-agent-token': 'wrong' }, body: JSON.stringify(body) });
  assert.equal(denied.status, 403);
  assert.equal(received, undefined);
  const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'data: one\n\ndata: two\n\n');
  assert.equal(received.url, 'https://api.deepseek.com/anthropic/v1/messages?beta=true');
  assert.equal(received.options.headers.authorization, 'Bearer test-key');
  assert.equal(received.options.headers['x-t-agent-token'], undefined);
  assert.deepEqual(received.body.messages[0].content[0].tool, { type: 'tool_reference', name: 'current' });
});

// When the waiting messages of a chat reach Claude, as the line under them says it (scripts/h5-shell/chat/queue-hint.mjs).
const test = require('node:test');
const assert = require('node:assert/strict');

test('the line under the waiting messages says when they go in', async () => {
  const model = await import('../scripts/h5-shell/chat/queue-hint.mjs');
  const queue = [{ id: '1', priority: 'next' }];
  assert.equal(model.queueHint({ queue: [], state: 'running' }), '');
  assert.equal(model.queueHint({ queue, state: 'running' }), 'Goes in when this step ends');
  assert.equal(model.queueHint({ queue, state: 'waiting', pending: [{}] }), 'Goes in after you answer');
  assert.equal(model.queueHint({ queue: [{ priority: 'later' }], state: 'running' }), 'Goes in when this turn ends');
  assert.equal(model.queueHint({ queue: [{ priority: 'later' }, { priority: 'later' }], state: 'running' }), 'One goes in each time a turn ends');
  assert.equal(model.queueHint({ queue, state: 'starting' }), '', 'nothing is said while the process starts');
});

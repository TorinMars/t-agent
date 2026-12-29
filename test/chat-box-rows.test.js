// When a chat's input box is two rows ("The input box and the rows under it" in docs/design/claude-chat-composer.md).
const test = require('node:test');
const assert = require('node:assert/strict');

const rule = () => import('../scripts/h5-shell/chat-box-rows-model.mjs').then(module => module.chatBoxRows);

test('one row at rest, two with the focus, a draft or images', async () => {
  const rows = await rule();
  assert.equal(rows({}), false);
  assert.equal(rows({ focused: true }), true);
  assert.equal(rows({ draft: true }), true);
  assert.equal(rows({ images: 2 }), true);
  assert.equal(rows({ was: true }), false, 'the focus gone and nothing held: one row again');
});

test('a menu keeps the box as it is, a held microphone too', async () => {
  const rows = await rule();
  assert.equal(rows({ was: true, menu: true }), true);
  assert.equal(rows({ was: false, menu: true }), false);
  assert.equal(rows({ was: false, held: true, draft: true }), false, 'the spoken words come while it is held');
  assert.equal(rows({ was: true, held: true }), true);
});

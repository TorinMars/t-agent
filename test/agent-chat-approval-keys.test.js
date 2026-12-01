// The approval card's keys, the "Waiting for you" status and the badge of Jump to latest (scripts/agent-chat/approval-keys.mjs).
const test = require('node:test');
const assert = require('node:assert/strict');

test('the pending count and its badge', async () => {
  const { waitingCount, badgeText, isWaiting } = await import('../scripts/agent-chat/approval-keys.mjs');
  assert.equal(waitingCount([{ id: 'a' }, { id: 'b' }]), 2);
  assert.equal(waitingCount(undefined), 0);
  assert.equal(badgeText(0), '');
  assert.equal(badgeText(1), '1');
  assert.equal(badgeText(100), '99+');
  assert.equal(isWaiting({ pending: [{ id: 'a' }] }), true);
  assert.equal(isWaiting({ pending: [] }), false);
  assert.equal(isWaiting(null), false);
});

test('a new approval card takes the focus only when the person is not typing', async () => {
  const { takesFocus } = await import('../scripts/agent-chat/approval-keys.mjs');
  const composer = { tagName: 'TEXTAREA' };
  assert.equal(takesFocus({ composerText: '', active: { tagName: 'BODY' }, composer }), true, 'nothing has the focus');
  assert.equal(takesFocus({ composerText: '', active: null, composer }), true);
  assert.equal(takesFocus({ composerText: '', active: composer, composer }), true, 'the empty composer that just sent a message');
  assert.equal(takesFocus({ composerText: 'run the', active: composer, composer }), false, 'the person is typing');
  assert.equal(takesFocus({ composerText: '', active: { tagName: 'INPUT' }, composer }), false, 'something else has the focus');
});

test('Enter allows and Escape denies on the card; the reason field has its own Enter and Escape', async () => {
  const { approvalKey, typesText } = await import('../scripts/agent-chat/approval-keys.mjs');
  assert.equal(approvalKey({ key: 'Enter' }), 'allow');
  assert.equal(approvalKey({ key: 'Escape' }), 'deny');
  assert.equal(approvalKey({ key: 'a' }), null);
  assert.equal(approvalKey({ key: 'Enter', onField: true, reason: 'no' }), 'deny', 'Enter in the field denies with the reason');
  assert.equal(approvalKey({ key: 'Escape', onField: true, reason: 'no' }), 'clear', 'Escape in the field clears it first');
  assert.equal(approvalKey({ key: 'Escape', onField: true, reason: '' }), 'leave');
  assert.equal(approvalKey({ key: 'Enter', composing: true }), null, 'an Enter that picks an IME candidate is not ours');
  assert.equal(approvalKey({ key: 'Enter', modified: true }), null);
  assert.equal(typesText({ key: 'a' }), true);
  assert.equal(typesText({ key: 'a', ctrlKey: true }), false);
  assert.equal(typesText({ key: 'Enter' }), false);
});

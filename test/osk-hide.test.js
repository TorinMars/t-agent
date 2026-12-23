// When a send folds away the terminal's own keyboard (scripts/h5-shell/osk-hide.mjs).
const test = require('node:test');
const assert = require('node:assert/strict');

const rules = import('../scripts/h5-shell/osk-hide.mjs');

async function run(keys, agent = 'claude') {
  const { afterKey } = await rules;
  let typed = 0;
  let hide = false;
  for (const item of keys) ({ typed, hide } = afterKey(typed, { fromKeyboard: true, agent, ...(typeof item === 'string' ? { key: item } : item) }));
  return { typed, hide };
}

test('Enter after typed text hides the keyboard in an agent session, not in a shell or a notebook', async () => {
  assert.deepEqual(await run(['h', 'i', 'Enter']), { typed: 0, hide: true });
  assert.equal((await run(['h', 'Enter'], null)).hide, false);
  assert.equal((await run(['h', 'Enter'], 'notebook')).hide, false);
  assert.equal((await run(['Space', 'Enter'])).hide, true);
});

test('Enter with nothing typed keeps the keyboard', async () => {
  assert.equal((await run(['Enter'])).hide, false);
  assert.equal((await run(['h', 'Enter', 'Enter'])).hide, false);
  assert.equal((await run(['ArrowDown', 'Escape', 'Tab', 'Enter'])).hide, false);
  assert.equal((await run(['h', 'i', 'Backspace', 'Backspace', 'Enter'])).hide, false);
  assert.deepEqual(await run(['Backspace', 'Backspace', 'a']), { typed: 1, hide: false }, 'the count never goes below zero');
});

test('only the keys of the terminal keyboard count as typing; Enter and Backspace of the key row count too', async () => {
  assert.equal((await run([{ key: 'x', fromKeyboard: false }, 'Enter'])).hide, false);
  assert.equal((await run(['h', { key: 'Enter', fromKeyboard: false }])).hide, true);
  assert.equal((await run(['h', { key: 'Backspace', fromKeyboard: false }, 'Enter'])).hide, false);
});

test('a latched Ctrl or Alt neither hides the keyboard nor counts', async () => {
  assert.deepEqual(await run(['h', { key: 'Enter', ctrl: true }]), { typed: 1, hide: false });
  assert.deepEqual(await run(['h', { key: 'Enter', alt: true }]), { typed: 1, hide: false });
  assert.equal((await run([{ key: 'c', ctrl: true }, 'Enter'])).hide, false);
});

test('a paste counts as typed', async () => {
  const { afterKey, afterPaste } = await rules;
  assert.equal(afterPaste(0, 'ab'), 2);
  assert.equal(afterPaste(1, ''), 1);
  assert.equal(afterKey(afterPaste(0, 'ab'), { key: 'Enter', agent: 'claude' }).hide, true);
});

test('a send from the draft box hides the keyboard when it is done, not when it failed or was held', async () => {
  const { hidesAfterDraftSend } = await rules;
  const done = { sent: true, closeKeyboard: true, sameSession: true };
  assert.equal(hidesAfterDraftSend(done), true);
  assert.equal(hidesAfterDraftSend({ ...done, sent: false }), false, 'failed, or held for review in the box');
  assert.equal(hidesAfterDraftSend({ ...done, closeKeyboard: false }), false, 'a computer or a hardware keyboard');
  assert.equal(hidesAfterDraftSend({ ...done, sameSession: false }), false, 'another session is shown by now');
});

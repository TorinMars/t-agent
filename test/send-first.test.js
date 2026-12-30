'use strict';
// "Send rules" in docs/design/page-terminal-and-bottom-bar.md: the three choices of "When you press Send" with the four choices of "When you release the mic".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const window = {};
new Function('window', fs.readFileSync(path.join(__dirname, '../public/js/terminal-translate.js'), 'utf8'))(window);
const rules = window.TerminalTranslate;
const CHINESE = '\u4f60\u597d';
const RELEASES = { send_translated: 'translate-send', send_spoken: 'spoken-send', box_translated: 'translate-box', box_spoken: 'spoken-box' };
const load = () => import('../scripts/h5-shell/send-first.mjs');

test('both settings, in all their combinations', () => {
  for (const typed of ['typed', 'translated', 'box']) {
    for (const [stored, release] of Object.entries(RELEASES)) {
      const config = { enabled: true, hasApiKey: true, typed_send: typed, voice_release: stored };
      assert.deepEqual(rules.sendFirst(config), { typed, release });
      assert.deepEqual(rules.sendFirst({ ...config, enabled: false, shared_from: { name: 'K01' } }), { typed, release }, 'a linked translator counts');
      assert.deepEqual(rules.sendFirst({ ...config, hasApiKey: false }), { typed: 'typed', release: release.replace('translate-', 'spoken-') }, 'no translator: as typed and as spoken');
    }
  }
  assert.deepEqual(rules.sendFirst({ enabled: true, hasApiKey: true }), { typed: 'typed', release: 'spoken-send' }, 'an engine without the settings');
  assert.deepEqual(rules.sendFirst(null), { typed: 'typed', release: 'spoken-send' });
});

test('the plain send and the other send under each choice', () => {
  assert.deepEqual(rules.typedPlan('typed', false, CHINESE), { translate: false });
  assert.deepEqual(rules.typedPlan('typed', true, CHINESE), { translate: true });
  assert.deepEqual(rules.typedPlan('translated', false, CHINESE), { translate: true });
  assert.deepEqual(rules.typedPlan('translated', true, CHINESE), { translate: false });
  assert.deepEqual(rules.typedPlan('box', false, CHINESE), { translate: true, toBox: true });
  assert.deepEqual(rules.typedPlan('box', true, CHINESE), { translate: false });
});

test('the plain send never translates a command or text without Chinese', () => {
  for (const choice of ['translated', 'box']) {
    for (const text of ['ls -la', `/compact ${CHINESE}`, `!echo ${CHINESE}`, `  /x ${CHINESE}`]) assert.deepEqual(rules.typedPlan(choice, false, text), { translate: false }, text);
  }
});

async function spoken(config, { fail = false, review = true, text = CHINESE, configFails = false, stored = '' } = {}) {
  const { spokenForSending } = await load();
  const calls = [];
  const notices = [];
  const asked = [];
  const api = async (method, url, body) => {
    calls.push([method, url, body]);
    if (url === '/api/translate/config') { if (configFails) throw new Error('down'); return config; }
    if (fail) throw new Error('no answer');
    return { text: 'Hello', translated: true };
  };
  const say = { t: value => value, tfill: (value, a) => value.replace('{1}', a), keep: value => value, errorText: error => error.message };
  const words = await spokenForSending({
    api, say, rules, name: 'Claude 1', text, collect: null,
    ui: { notify: message => notices.push(message), get: () => ({ voiceRelease: stored }) },
    confirm: async options => { asked.push(options); return review; },
  });
  return { words, calls, notices, asked };
}
const ON = { enabled: true, hasApiKey: true };

test('speaking to another session translates for the two translated choices only', async () => {
  for (const [stored, release] of Object.entries(RELEASES)) {
    const answer = await spoken({ ...ON, voice_release: stored });
    assert.equal(answer.words, release.startsWith('translate-') ? 'Hello' : CHINESE, stored);
    assert.equal(answer.calls.length, release.startsWith('translate-') ? 2 : 1, stored);
  }
});

test('nothing is sent when the translation fails or the review is cancelled', async () => {
  const failed = await spoken({ ...ON, voice_release: 'send_translated' }, { fail: true });
  assert.equal(failed.words, null);
  assert.deepEqual(failed.notices, ['Not sent to Claude 1: no answer']);
  const cancelled = await spoken({ ...ON, voice_release: 'send_translated', review_before_send: true }, { review: false });
  assert.equal(cancelled.words, null);
  assert.equal(cancelled.asked.length, 1);
  assert.equal((await spoken({ ...ON, voice_release: 'box_translated', review_before_send: true })).words, 'Hello');
  assert.equal((await spoken(null, { configFails: true, stored: 'translate-send' })).words, null);
  assert.equal((await spoken(null, { configFails: true })).words, CHINESE);
  assert.equal((await spoken({ ...ON, voice_release: 'send_translated' }, { text: 'run it' })).words, 'run it');
});

// The swipe up on a chat's composer (scripts/h5-shell/composer-swipe.mjs): where it may start, when the box's text keeps the finger, when its tip is
// shown, and its wiring. "Swipe up on the composer" in docs/design/claude-chat-page.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const load = name => import(path.join(__dirname, '..', 'scripts', 'h5-shell', name));
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('where the swipe may start: the strip of a chat, to touch, never the microphone or under something open', async () => {
  const { composerSwipeMayStart } = await load('composer-swipe.mjs');
  const ok = { chat: true, touch: true, strip: true };
  assert.equal(composerSwipeMayStart(ok), true);
  for (const change of [{ chat: false }, { touch: false }, { strip: false }, { voice: true }, { modalOpen: true }]) {
    assert.equal(composerSwipeMayStart({ ...ok, ...change }), false, JSON.stringify(change));
  }
});

test('the box keeps the finger while its text can still scroll that way, or holds a selection', async () => {
  const { textLetsSwipe } = await load('composer-swipe.mjs');
  assert.equal(textLetsSwipe({ scrollTop: 0, clientHeight: 44, scrollHeight: 44 }), true, 'nothing to scroll');
  assert.equal(textLetsSwipe({ scrollTop: 0, clientHeight: 120, scrollHeight: 300 }), false, 'at the top of a long text');
  assert.equal(textLetsSwipe({ scrollTop: 90, clientHeight: 120, scrollHeight: 300 }), false, 'in the middle');
  assert.equal(textLetsSwipe({ scrollTop: 179.5, clientHeight: 120, scrollHeight: 300 }), true, 'at its end');
  assert.equal(textLetsSwipe({ scrollTop: 0, clientHeight: 44, scrollHeight: 44, selected: true }), false);
  assert.equal(textLetsSwipe({ scrolls: false, scrollTop: 0, clientHeight: 44, scrollHeight: 980 }), true, 'a box that does not scroll');
});

test('the tip: a phone, a chat, two recent sessions, no request, no keyboard, once', async () => {
  const { composerTipDue } = await load('composer-swipe.mjs');
  const ok = { chat: true, recent: 2, narrow: true, touch: true };
  assert.equal(composerTipDue(ok), true);
  for (const change of [{ seen: true }, { chat: false }, { recent: 1 }, { narrow: false }, { touch: false }, { request: true }, { keyboard: true }]) {
    assert.equal(composerTipDue({ ...ok, ...change }), false, JSON.stringify(change));
  }
});

test('the wiring: the gesture is drawn, the tip started, the key declared and the Chinese text there', () => {
  assert.match(read('scripts/h5-shell/App.jsx'), /<ComposerGestures ui=\{ui\} \/>/);
  assert.match(read('scripts/h5-shell/entry.jsx'), /startComposerTip\(ui,/);
  assert.match(read('public/js/local-keys.js'), /'h5-chat-swipe-tip', 'local', 'cache-of-shared-state'/);
  assert.match(read('public/js/page-state.js'), /'h5-chat-swipe-tip'/, 'a shared page choice');
  assert.ok(read('public/js/i18n-zh-ui.js').includes('"Swipe up on the box for recent sessions":'));
});

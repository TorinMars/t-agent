// The swipe up from a session's bottom zone that opens Recent sessions (scripts/h5-shell/composer-swipe.mjs): where it may start, when the box's text
// keeps the finger, when its tip is shown, and its wiring. "Swipe up for Recent sessions" in docs/design/session-switcher.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const load = name => import(path.join(__dirname, '..', 'scripts', 'h5-shell', name));
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('where the swipe may start: the bottom zone, to touch, never the microphone or under something open', async () => {
  const { composerSwipeMayStart } = await load('composer-swipe.mjs');
  const ok = { touch: true, strip: true };
  assert.equal(composerSwipeMayStart(ok), true);
  for (const change of [{ touch: false }, { strip: false }, { voice: true }, { modalOpen: true }]) {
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

test('the tip: a phone, a session with its bottom zone, two recent sessions, no request, no keyboard, once', async () => {
  const { composerTipDue } = await load('composer-swipe.mjs');
  const ok = { session: true, recent: 2, narrow: true, touch: true };
  assert.equal(composerTipDue(ok), true);
  for (const change of [{ seen: true }, { session: false }, { recent: 1 }, { narrow: false }, { touch: false }, { request: true }, { keyboard: true }]) {
    assert.equal(composerTipDue({ ...ok, ...change }), false, JSON.stringify(change));
  }
});

test('the wiring: the gesture is drawn, the tip started, the key declared and the Chinese text there', () => {
  assert.match(read('scripts/h5-shell/App.jsx'), /<ComposerGestures ui=\{ui\} \/>/);
  assert.match(read('scripts/h5-shell/entry.jsx'), /startComposerTip\(ui,/);
  assert.match(read('public/js/local-keys.js'), /'h5-chat-swipe-tip', 'local', 'cache-of-shared-state'/);
  assert.match(read('public/js/page-state.js'), /'h5-chat-swipe-tip'/, 'a shared page choice');
  assert.ok(read('public/js/i18n-zh-ui.js').includes('"Swipe up for recent sessions":'));
});

test('one gesture, a zone per view: the chat and the terminal share the code, and a phone has no Recent button', async () => {
  const { RECENT_ZONES, RECENT_ZONE, KEY_HOLD_MS, COMPOSER_HOLD_MS } = await load('composer-swipe.mjs');
  assert.deepEqual(Object.keys(RECENT_ZONES), ['chat', 'terminal']);
  assert.deepEqual(RECENT_ZONES.chat, ['#h5-bottom[data-chat] .h5-composer', '#h5-chat-footer', '.h5-chat-statusrow'], 'the input box and the rows under it; the classic composer\'s status line');
  for (const id of ['#h5-keys', '#h5-actions', '#h5-translate', '#h5-row-prompt']) assert.ok(RECENT_ZONES.terminal.some(selector => selector.endsWith(id)), id);
  assert.ok(!RECENT_ZONE.includes('#h5-osk'), "the page's own keyboard presses on the touch itself");
  assert.equal(RECENT_ZONE, [...RECENT_ZONES.chat, ...RECENT_ZONES.terminal].join(', '));
  assert.ok(KEY_HOLD_MS < 400 && KEY_HOLD_MS < COMPOSER_HOLD_MS, 'a held key is given up before its first repeat');
  const gestures = read('scripts/h5-shell/ComposerGestures.jsx');
  assert.match(gestures, /RECENT_ZONE/);
  assert.doesNotMatch(gestures, /state\.chat/, 'no branch by the kind of session');
  assert.match(read('scripts/h5-shell/Terminal.jsx'), /state\.chat \|\| phone \? null : <IconButton\s+id="h5-cycle"/, 'the Recent button only with a pointer');
  // A chat's only menu with "Recent sessions" is the right click's, which a touch screen does not have.
  assert.match(read('scripts/h5-shell/Terminal.jsx'), /openLineMenu = block && pointer \?/);
  assert.match(read('scripts/h5-shell/ChatComposer.jsx'), /item\('h5-chat-add-recent'/);
});

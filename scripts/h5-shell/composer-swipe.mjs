// The swipe up from the bottom zone of a session page that opens the Recent sessions sheet, the same in a chat and in a terminal (the owner's decision,
// 2026-12-24), as pure decisions (test/composer-swipe.test.js): where it may start, when a text field or a key keeps the finger, and when its one-time
// tip is shown. ComposerGestures.jsx touches; "Swipe up for Recent sessions" in docs/design/session-switcher.md.

// Where the swipe may start, a list of selectors per view. A new bottom row joins its view's list (and nothing else changes).
//   chat: the input row with its prompt mark, the images over it and the footer rows under it (with the row switched off: the classic composer box and the status line above it).
//   terminal: the function key rows (`#h5-keys`, the second row `#h5-keys-extra` is inside it), the tools row (`#h5-actions`) and the draft box
//   (`#h5-translate`) while it is shown. With the input row over the prompt there are no rows of buttons: the row (`#h5-translate`) and its prompt mark
//   (`#h5-row-prompt`) are the zone, and folded the terminal's own prompt row (`ui.actions.onFoldedPrompt`, Terminal.jsx). The page's own keyboard (`#h5-osk`) is no part of it: its keys press on the touch itself.
// The bottom safe-area inset is the padding of `#h5-bottom`, outside every one of these, so the system's home gesture keeps its strip.
export const RECENT_ZONES = {
  chat: ['#h5-bottom[data-chat] .h5-composer', '#h5-bottom[data-chat] #h5-row-prompt', '#h5-chat-footer', '.h5-chat-statusrow'],
  terminal: ['#h5-bottom:not([data-chat]) #h5-keys', '#h5-bottom:not([data-chat]) #h5-actions', '#h5-bottom:not([data-chat]) #h5-translate', '#h5-bottom:not([data-chat]) #h5-row-prompt'],
};
export const RECENT_ZONE = [...RECENT_ZONES.chat, ...RECENT_ZONES.terminal].join(', ');
// Inside a zone, where a still finger means something else: a function key that repeats while held (Terminal.jsx `KeyBar`).
export const KEY_ROWS = '#h5-keys';
// A finger that rested this long on a key before moving is holding the key (its repeat starts at 400 ms, Osk.jsx `REPEAT_DELAY_MS`), not swiping.
export const KEY_HOLD_MS = 300;

// A still finger this long on the text before it moves is selecting (or placing the caret), not swiping.
export const COMPOSER_HOLD_MS = 450;

// May a touch that lands now start the swipe? `strip`: it landed in the bottom zone of the shown session (`RECENT_ZONE`); `voice`: on the microphone, or
// voice input is on; `modalOpen`: a dialog, a menu, a sheet or the drawer is open (the Recent sessions sheet and Needs you included).
export function composerSwipeMayStart({ touch = false, strip = false, voice = false, modalOpen = false } = {}) {
  return Boolean(touch) && Boolean(strip) && !voice && !modalOpen;
}

// May it start on the box's text field? Not while the field scrolls and still has something to scroll to in the direction of the swipe (the finger moving
// up reads further down; a field that does not scroll, such as the one-line box without the focus, keeps nothing), and not when it holds a selection (the
// finger may be on its handles).
export function textLetsSwipe({ scrolls = true, scrollTop = 0, clientHeight = 0, scrollHeight = 0, selected = false } = {}) {
  if (selected) return false;
  return !scrolls || scrollHeight - clientHeight - scrollTop <= 1;
}

// The one-time tip "Swipe up for recent sessions": on a phone (touch input, the narrow layout) with a session shown whose bottom zone is there (a chat or
// a terminal, whichever comes first) and two recent sessions or more, never while a request waits for the person or a keyboard is up, and once per
// person (the shared key `h5-chat-swipe-tip`, named when the swipe was the chat's alone).
export function composerTipDue({ seen = false, session = false, recent = 0, narrow = false, touch = false, request = false, keyboard = false } = {}) {
  return !seen && Boolean(session) && recent >= 2 && Boolean(narrow) && Boolean(touch) && !request && !keyboard;
}

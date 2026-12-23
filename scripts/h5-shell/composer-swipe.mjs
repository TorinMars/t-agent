// The swipe up on a chat's composer that opens the Recent sessions sheet, as pure decisions (test/composer-swipe.test.js): where it may start, when the
// box's own text keeps the finger, and when its one-time tip is shown. ComposerGestures.jsx touches; "Swipe up on the composer" in
// docs/design/claude-chat-page.md.

// A still finger this long on the text before it moves is selecting (or placing the caret), not swiping.
export const COMPOSER_HOLD_MS = 450;

// May a touch that lands now start the swipe? `strip`: it landed on the composer box or on the status line above it; `voice`: on the microphone, or
// voice input is on; `modalOpen`: a dialog, a menu, a sheet or the drawer is open (the Recent sessions sheet and Needs you included).
export function composerSwipeMayStart({ chat = false, touch = false, strip = false, voice = false, modalOpen = false } = {}) {
  return Boolean(chat) && Boolean(touch) && Boolean(strip) && !voice && !modalOpen;
}

// May it start on the box's text field? Not while the field scrolls and still has something to scroll to in the direction of the swipe (the finger moving
// up reads further down; a field that does not scroll, such as the one-line box without the focus, keeps nothing), and not when it holds a selection (the
// finger may be on its handles).
export function textLetsSwipe({ scrolls = true, scrollTop = 0, clientHeight = 0, scrollHeight = 0, selected = false } = {}) {
  if (selected) return false;
  return !scrolls || scrollHeight - clientHeight - scrollTop <= 1;
}

// The one-time tip "Swipe up on the box for recent sessions": on a phone (touch input, the narrow layout) with a chat shown and two recent sessions or
// more, never while a request waits for the person or a keyboard is up, and once per person (the shared key `h5-chat-swipe-tip`).
export function composerTipDue({ seen = false, chat = false, recent = 0, narrow = false, touch = false, request = false, keyboard = false } = {}) {
  return !seen && Boolean(chat) && recent >= 2 && Boolean(narrow) && Boolean(touch) && !request && !keyboard;
}

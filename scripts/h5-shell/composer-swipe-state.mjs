// The one-time tip of the swipe up on a chat's composer ("Swipe up on the composer" in docs/design/claude-chat-page.md): a feedback capsule, once per
// person, taking turns with every other notice (the tip of the bottom bar among them, needs-sheet-state.mjs).
import { composerTipDue } from './composer-swipe.mjs';
import { readShared, writeShared } from './shared-store.mjs';

// Shown (or the swipe used) by this person: a shared page choice, set once and never cleared.
export const COMPOSER_TIP_KEY = 'h5-chat-swipe-tip';
export const COMPOSER_TIP_TEXT = 'Swipe up on the box for recent sessions';
const TIP_DELAY_MS = 2500; // after the chat is there; later than the bar's tip, so the two do not start together
const TIP_MS = 10000;

export function startComposerTip(ui, { t = text => text, doc = document } = {}) {
  let timer = 0;
  let done = false;
  const due = s => composerTipDue({
    chat: Boolean(s.chat), recent: (s.recent || []).length, narrow: !s.wide, touch: s.input === 'touch',
    request: Boolean(s.chat && s.chat.request), keyboard: Boolean(s.softKeyboard) || s.keyboard === 'draft',
  });
  const seen = () => readShared(COMPOSER_TIP_KEY) === '1';
  const busy = s => (s.notices && s.notices.length) || s.switcher || s.needsOpen || s.commandBar || s.allApps || doc.querySelector('.MuiModal-root:not(.MuiModal-hidden), dialog[open]');
  const maybeTip = () => {
    if (done || timer || !due(ui.get())) return; // the cheap checks first: this runs on every change of the page
    if (seen()) { done = true; return; }
    timer = setTimeout(() => {
      timer = 0;
      const now = ui.get();
      if (!due(now) || busy(now)) return; // not now: the next change looks again
      done = true;
      if (seen()) return;
      writeShared(COMPOSER_TIP_KEY, '1');
      ui.notify(t(COMPOSER_TIP_TEXT), 'info', { key: 'chat-swipe-tip', ms: TIP_MS, action: { label: 'OK', run: () => {} } });
    }, TIP_DELAY_MS);
  };
  const stopSubscribe = ui.subscribe(() => {
    const s = ui.get();
    // One that is up goes when it would lie over what the person is doing now: a request to answer, another kind of session, a keyboard.
    if (done && ui.dismissNotices && (s.notices || []).some(notice => notice.key === 'chat-swipe-tip') && (!s.chat || s.chat.request || s.softKeyboard || s.switcher)) ui.dismissNotices('chat-swipe-tip');
    maybeTip();
  });
  maybeTip();
  return { stop() { stopSubscribe(); clearTimeout(timer); } };
}

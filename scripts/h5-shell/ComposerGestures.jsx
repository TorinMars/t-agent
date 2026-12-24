import { useEffect } from 'react';
import { pullSheetUp } from './sheet-pull.mjs';
import { COMPOSER_HOLD_MS, KEY_HOLD_MS, KEY_ROWS, RECENT_ZONE, composerSwipeMayStart, textLetsSwipe } from './composer-swipe.mjs';
import { COMPOSER_TIP_KEY } from './composer-swipe-state.mjs';
import { writeShared } from './shared-store.mjs';

// The finger on the bottom zone of a session page ("Swipe up for Recent sessions" in docs/design/session-switcher.md): a swipe up that starts there
// pulls the Recent sessions sheet up (Switcher.jsx; sheet-pull.mjs), the same in a chat (its composer and status line) and in a terminal (its key rows,
// tools row and draft box): one gesture, a zone per view (`RECENT_ZONES` in composer-swipe.mjs). The same sheet without the gesture: the header's title.
const STRIP = RECENT_ZONE;
const modalOpen = () => Boolean(document.querySelector('.MuiModal-root:not(.MuiModal-hidden), #h5-switcher, dialog[open]'));

export function ComposerGestures({ ui }) {
  useEffect(() => pullSheetUp({
    sheetId: 'h5-switcher-sheet',
    open: () => {
      writeShared(COMPOSER_TIP_KEY, '1'); // a person who has used it needs no tip
      ui.actions.openSwitcher({ finger: true });
    },
    unfollowed: () => {
      const open = ui.get().switcher;
      if (open && open.finger) ui.set({ switcher: { ...open, finger: false } });
    },
    start: event => {
      const state = ui.get();
      const target = event.target;
      if (!ui.actions.openSwitcher || !(target instanceof Element)) return null;
      const voice = Boolean(target.closest('#h5-voice, [data-voice-mic]') || document.querySelector('.h5-voice.starting, .h5-voice.listening'));
      // The input row folded: the terminal's own prompt row is the zone (it is drawn by the terminal, so it is known by its place).
      const folded = Boolean(ui.actions.onFoldedPrompt && target.closest('#h5-terminal') && !target.closest('button, a') && ui.actions.onFoldedPrompt(event.touches[0].clientY));
      if (!composerSwipeMayStart({
        touch: state.input === 'touch', strip: folded || Boolean(target.closest(STRIP)), voice,
        modalOpen: modalOpen() || Boolean(state.switcher) || Boolean(state.needsOpen) || Boolean(state.commandBar) || Boolean(state.allApps),
      })) return null;
      const text = folded ? null : target.closest('textarea, input');
      if (text && !textLetsSwipe({
        scrolls: /auto|scroll/.test(getComputedStyle(text).overflowY), scrollTop: text.scrollTop, clientHeight: text.clientHeight, scrollHeight: text.scrollHeight,
        selected: document.activeElement === text && text.selectionStart !== text.selectionEnd,
      })) return null;
      // A still finger keeps what it rests on: the text (a selection, the caret) or a function key (it repeats while held).
      const rest = text ? COMPOSER_HOLD_MS : target.closest(KEY_ROWS) ? KEY_HOLD_MS : 0;
      const at = event.timeStamp;
      return { hold: true, may: rest ? move => move.timeStamp - at < rest : null };
    },
  }), [ui]);
  return null;
}

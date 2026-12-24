import { useEffect } from 'react';
import { pullSheetUp } from './sheet-pull.mjs';
import { COMPOSER_HOLD_MS, composerSwipeMayStart, textLetsSwipe } from './composer-swipe.mjs';
import { COMPOSER_TIP_KEY } from './composer-swipe-state.mjs';
import { writeShared } from './shared-store.mjs';

// The finger on a chat's composer ("Swipe up on the composer" in docs/design/claude-chat-page.md): a swipe up that starts on the composer box or on the
// status line above it pulls the Recent sessions sheet up (Switcher.jsx), as the bottom bar pulls Needs you (sheet-pull.mjs, shared with
// BarGestures.jsx). The same sheet without the gesture: "Recent sessions" in the composer's plus menu.
const STRIP = '#h5-bottom[data-chat] .h5-composer, .h5-chat-statusrow';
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
      if (!state.chat || !ui.actions.openSwitcher || !(target instanceof Element)) return null;
      const voice = Boolean(target.closest('#h5-voice') || document.querySelector('.h5-voice.starting, .h5-voice.listening'));
      if (!composerSwipeMayStart({
        chat: true, touch: state.input === 'touch', strip: Boolean(target.closest(STRIP)), voice,
        modalOpen: modalOpen() || Boolean(state.switcher) || Boolean(state.needsOpen) || Boolean(state.commandBar) || Boolean(state.allApps),
      })) return null;
      const text = target.closest('textarea, input');
      if (text && !textLetsSwipe({
        scrolls: /auto|scroll/.test(getComputedStyle(text).overflowY), scrollTop: text.scrollTop, clientHeight: text.clientHeight, scrollHeight: text.scrollHeight,
        selected: document.activeElement === text && text.selectionStart !== text.selectionEnd,
      })) return null;
      const at = event.timeStamp;
      return { hold: true, may: text ? move => move.timeStamp - at < COMPOSER_HOLD_MS : null };
    },
  }), [ui]);
  return null;
}

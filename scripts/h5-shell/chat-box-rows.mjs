// The two-row input box of a chat: it sets `data-two` on the box (`.h5-composer`) at once, so the field is measured in its new width, and moves what
// the person sees into place with `transform` and `opacity` (the box itself takes its new height at once). The rule is chat-box-rows-model.mjs.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { chatBoxRows } from './chat-box-rows-model.mjs';
import { DURATION, EASING, play } from './motion.mjs';
import { voiceHold } from './voice-hold.mjs';

const FIELD = '#h5-translate .h5-translate-input';
const SLIDE = ['#h5-line-mic', '#h5-chat-stop', '#h5-line-translate']; // they move sideways to make or give back the send mark's place
const FADE = ['#h5-line-tools', '#h5-translate-send']; // they come at their new place
// Under the box: the request card on it, and the openers of the model's and the mode's menus, which change nothing in the box.
const OPENERS = '#h5-chat-selector, #h5-chat-mode';
const STAYS = `.h5-chat-request, ${OPENERS}`;
const places = node => [FIELD, ...SLIDE].map(selector => { const el = node.querySelector(selector); return el ? { el, rect: el.getBoundingClientRect() } : null; });

function move(node, before, two) {
  const options = { duration: two ? DURATION.boxOpen : DURATION.boxClose, easing: EASING.standard };
  before.forEach(was => {
    if (!was || !was.el.isConnected) return;
    const now = was.el.getBoundingClientRect();
    // The field moves with the box's top edge, the controls sideways along its bottom edge, which keeps its place.
    const [x, y] = was.el.matches(FIELD) ? [0, was.rect.top - now.top] : [was.rect.left - now.left, 0];
    if (x || y) play(was.el, 'chat-box-rows', [{ transform: `translate(${x}px, ${y}px)` }, { transform: 'none' }], options);
  });
  for (const selector of FADE) {
    const el = node.querySelector(selector);
    if (el) play(el, 'chat-box-rows', [{ opacity: 0 }, { opacity: 1 }], { duration: DURATION.boxFade, easing: EASING.standard });
  }
}

// `ref`: the box; `on`: it is the chat's input box; `images`: how many images wait in it. Returns whether it is two rows.
export function useChatBoxRows(ref, ui, { on, images }) {
  const [two, setTwo] = useState(false);
  const waiting = useRef(images);
  waiting.current = images;
  const sync = useRef(() => {});
  useLayoutEffect(() => {
    const node = ref.current;
    if (!on || !node) return undefined;
    let down = false; // a pointer is down: the box does not change under it, so the click lands on what was pressed
    let timer = 0;
    let drafted = false; // the field held text at the last look
    let pressed = null; // what the last press was on
    const text = () => { const input = document.getElementById('h5-translate-input'); return Boolean(input && input.value); };
    // `events`: the focus or a press changed it, which refits the field and is seen moving. The draft's own changes come from h5.js `autosize`,
    // which measures right after and moves nothing.
    const apply = events => {
      const was = node.hasAttribute('data-two');
      const active = document.activeElement;
      drafted = text();
      const next = chatBoxRows({
        was, focused: node.contains(active), draft: drafted, images: waiting.current,
        menu: !node.contains(active) && Boolean((active && active.closest(`.MuiPopover-root, .MuiDialog-root, .MuiDrawer-modal, [role="menu"], ${STAYS}`)) || (pressed && pressed.closest && pressed.closest(STAYS))),
        held: voiceHold.get().phase === 'hold',
      });
      if (next === was) return;
      const before = events ? places(node) : null;
      node.toggleAttribute('data-two', next);
      setTwo(next);
      if (!events) return;
      if (ui.actions.refitDraft) ui.actions.refitDraft();
      move(node, before, next);
    };
    // A menu opened from under the box takes the focus: a box that had it keeps its lit border (`data-lit`, Terminal.jsx `CHAT_CARD`).
    const lit = target => {
      if (!target || !target.closest) return;
      if (target.closest(OPENERS)) { if (node.contains(document.activeElement)) node.setAttribute('data-lit', ''); }
      else if (!target.closest('.MuiModal-root, .MuiPopper-root')) node.removeAttribute('data-lit');
    };
    const entered = event => { if (node.contains(event.target)) node.removeAttribute('data-lit'); };
    const later = () => { clearTimeout(timer); timer = setTimeout(() => { if (!down) apply(true); }, 0); };
    const press = event => { down = true; pressed = event.target; lit(pressed); };
    const release = () => { down = false; later(); };
    sync.current = () => apply(false);
    // h5.js says it from `autosize`, which also runs while the focus moves: only a draft that came or went is taken here, the focus is ours.
    ui.actions.syncChatBox = () => { if (text() !== drafted) apply(false); };
    // A moment after the focus moved: a tap focuses before its click, and the field must still be where it was tapped.
    document.addEventListener('focusin', later);
    document.addEventListener('focusin', entered);
    document.addEventListener('focusout', later);
    window.addEventListener('pointerdown', press, true);
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
    const stopVoice = voiceHold.subscribe(later);
    apply(false);
    if (ui.actions.refitDraft) ui.actions.refitDraft();
    return () => {
      clearTimeout(timer);
      stopVoice();
      document.removeEventListener('focusin', later);
      document.removeEventListener('focusin', entered);
      document.removeEventListener('focusout', later);
      window.removeEventListener('pointerdown', press, true);
      window.removeEventListener('pointerup', release, true);
      window.removeEventListener('pointercancel', release, true);
      delete ui.actions.syncChatBox;
      sync.current = () => {};
      node.removeAttribute('data-two');
      node.removeAttribute('data-lit');
      setTwo(false);
    };
  }, [ref, ui, on]);
  useEffect(() => { sync.current(); if (ui.actions.refitDraft) ui.actions.refitDraft(); }, [ui, images]);
  return on && two;
}

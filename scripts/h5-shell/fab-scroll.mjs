// When the round "+" of the T-Attention list on a phone (AttentionFab.jsx) is shown: it goes away while the list scrolls down and comes back when it
// scrolls up or reaches the top. A pure function of the scroll position, so the numbers are tested without a browser (test/phone-follow.test.js).
export const FAB_SCROLL = {
  slop: 8, // px of scroll the other way before it changes (a small shake of the list does not flicker it)
  top: 16, // px from the top of the list: it is always shown here
};

// `top`: the list's scrollTop now; `anchor`: where the last change (or the start of the scroll) was; `visible`: whether it is shown now.
// Returns { visible, anchor }; the anchor follows the finger in the direction it moves, so a long slow scroll still counts.
export function fabScroll({ top, anchor, visible }) {
  if (top <= FAB_SCROLL.top) return { visible: true, anchor: top };
  if (top >= anchor + FAB_SCROLL.slop) return { visible: false, anchor: top };
  if (top <= anchor - FAB_SCROLL.slop) return { visible: true, anchor: top };
  return { visible, anchor };
}

// The sub-pages that are open inside a layer (TopLayer.jsx `LayerSub`, and the second level of a session row's menu, TermMenu.jsx), counted for the back button (back.mjs): each one is a step of its own, so a quick second Back press finds its
// history entry still there ("The layers" in docs/design/page-navigation.md). The step itself is taken by the layer (`onStep`, the menu's `onClose`: Escape goes to the sub-page first), so a sub-page is a count here, not a closer.
let count = 0;
const listeners = new Set();
const fire = () => { for (const listener of listeners) listener(); };

export const openSubs = () => count;
// A sub-page opened: returns the function that says it closed (once).
export function trackSub() {
  count += 1;
  fire();
  let done = false;
  return () => { if (done) return; done = true; count -= 1; fire(); };
}
export function onSubsChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

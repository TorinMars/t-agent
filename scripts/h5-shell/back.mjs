// The back button of Android (and the back gesture, the browser's back) closes what is open on the page instead of leaving it: a sheet (task sheet on a
// phone, settings, the file sheet, the terminal menu), a dialog or a menu. Every open layer has one history entry of its own, pushed when it opens with
// the same address (so `?openTerminal=` and the Home Screen app's address stay as they are); a back press pops that entry and the page closes the top layer.
// A layer closed another way (its close button, a tap beside it, Escape) takes its entry back off with history.go, so the history never fills up.
//
// Layers are found in the page itself, so every sheet and dialog takes part without telling anyone: the open Material UI modals (each one is a
// `.MuiModal-root` straight under <body>; a kept-mounted closed one has `.MuiModal-hidden`), plus `extra()` for a layer that is not a modal (the mind
// maps, the session switcher). The top modal is closed the way Escape closes it (a modal that ignores Escape, the upload overlay, stays).
//
// `over()`: the small surfaces that are not modals (a menu drawn in place, a side panel; layer-subs.mjs `trackSurface`), oldest first. Each lies over the
// modals that were open when it appeared and under one that opens later, and Back calls its own `close` instead of sending Escape anywhere.
export function createBackLayers({ win = window, doc = document, extra = () => [], over = () => [], closeTimeoutMs = 600, goTimeoutMs = 2000 } = {}) {
  const history = win.history;
  let depth = 0; // the entries this page pushed that are still on the history
  let goes = 0; // history.go calls whose popstate has not arrived yet
  const closing = new Set(); // modals asked to close by a back press; they still exist during their exit animation
  let scheduled = false;
  let goTimer = null;
  const under = new WeakMap(); // a surface -> the modals that were open when it appeared

  const isOpenModal = el => el.classList && el.classList.contains('MuiModal-root') && !el.classList.contains('MuiModal-hidden') && !closing.has(el);
  function layers() {
    for (const el of [...closing]) if (!el.isConnected || el.classList.contains('MuiModal-hidden')) closing.delete(el);
    const modals = [...doc.body.children].filter(isOpenModal).map(el => ({ el, close: () => closeModal(el) }));
    const found = [...(extra() || []), ...modals];
    for (const surface of over() || []) {
      if (!under.has(surface)) under.set(surface, new Set(modals.map(layer => layer.el)));
      const later = found.findIndex(layer => layer.el && !under.get(surface).has(layer.el));
      found.splice(later === -1 ? found.length : later, 0, surface);
    }
    return found;
  }
  function closeModal(el) {
    closing.add(el);
    const KeyboardEventImpl = win.KeyboardEvent || win.Event;
    const press = new KeyboardEventImpl('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true });
    press.h5Back = true; // a part that keeps typed text can tell Back from a real Escape (Prototypes.jsx `ComposeComment`)
    el.dispatchEvent(press);
    // A layer that took the key as a step inside itself (a sub-page went back: TopLayer.jsx `onStep` sets `h5Step`) stays open: it is not closing, and the history keeps its entry.
    if (press.h5Step) { closing.delete(el); return; }
    // A modal that does not close on Escape is a layer again (it gets a new entry, so the next back press does not leave the page).
    win.setTimeout(() => { if (closing.has(el) && el.isConnected && !el.classList.contains('MuiModal-hidden')) { closing.delete(el); sync(); } }, closeTimeoutMs);
  }

  function sync() {
    scheduled = false;
    if (goes) return; // wait for the pending history.go: pushing now would land on the wrong entry
    const open = layers().length;
    if (open > depth) {
      for (let i = depth; i < open; i += 1) history.pushState({ ...(history.state || {}), h5Layer: i + 1 }, '');
      depth = open;
    } else if (open < depth) {
      const back = depth - open;
      depth = open;
      goes += 1;
      history.go(-back);
      // A frame's own navigation (a script in a prototype screen) is an entry of the same tab history: the step can travel through those and no `popstate`
      // reaches the page. It stops being waited for, else no later layer would get an entry and Back would leave the page.
      win.clearTimeout(goTimer);
      goTimer = win.setTimeout(() => { if (goes) { goes = 0; schedule(); } }, goTimeoutMs);
    }
  }
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    win.setTimeout(sync, 0);
  }

  function onPop() {
    if (goes) { goes -= 1; if (!goes) win.clearTimeout(goTimer); schedule(); return; } // our own history.go
    if (!depth) return; // not one of our entries: the page's normal history
    depth -= 1;
    const top = layers().at(-1);
    if (top) top.close();
    schedule();
  }
  win.addEventListener('popstate', onPop);

  // New modals appear as children of <body>; a kept-mounted one opens and closes by its class.
  const watched = new WeakSet();
  const classes = new win.MutationObserver(schedule);
  const children = new win.MutationObserver(() => {
    for (const el of doc.body.children) {
      if (!watched.has(el) && el.classList && el.classList.contains('MuiModal-root')) { watched.add(el); classes.observe(el, { attributes: true, attributeFilter: ['class'] }); }
    }
    schedule();
  });
  children.observe(doc.body, { childList: true });
  schedule();

  return {
    // A back press the page does itself: true when a layer was open (its entry is popped, so `onPop` closes it). For the Android app (`window.h5PageBack`,
    // docs/design/android-edge-drawer.md): a layer opened without a touch on the page has an entry the web view's own Back would skip; `history.back` does not.
    pop() {
      if (!depth) return false;
      history.back();
      return true;
    },
    sync: schedule,
    get depth() { return depth; },
    dispose() { win.clearTimeout(goTimer); win.removeEventListener('popstate', onPop); children.disconnect(); classes.disconnect(); },
  };
}

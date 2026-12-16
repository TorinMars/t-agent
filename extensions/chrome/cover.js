// The cover of a page T-Agent controls ("Cover and Take control" in docs/design/browser-extension.md, extension 1.6.0, feature `tab.cover`).
// `paintCover(state)` is serialised by chrome.scripting.executeScript, once per frame (allFrames), so it must stay self-contained (no imports,
// no outer names). state (every field is optional, a missing one changes nothing):
//   on:       true builds the cover, false takes it away (listeners, pill and all).
//   agent_ms: the agent's own input is dispatched for the next `agent_ms` milliseconds: trusted events pass; 0 closes that window at once.
//   avoid:    { x, y } a point (or null) the pill moves away from (the click point of a command), so the pill never hides the target.
//   hidden:   true hides the pill for the moment of a screenshot.
// How it is transparent to T-Agent and opaque to the person:
//   - The page is not covered by an element, so hit tests (elementFromPoint, :hover, the agent's x,y clicks) see the page itself. The cover is a set of
//     capture-phase listeners on the window of each frame, registered by the extension's isolated world as early as it can be (onCommitted, injectImmediately),
//     that stop the TRUSTED mouse, pointer, touch, wheel, key, drag and edit events (stopImmediatePropagation + preventDefault, so the default action
//     such as a link, a focus, a scroll or a typed character does not happen either).
//   - Events a page script makes (isTrusted false) are never touched: that is the page's own life and T-Agent's script path (el.click(), dispatchEvent).
//   - T-Agent's own trusted input (CDP Input.dispatch*) comes inside an "agent window": background.js opens it (agent_ms) right before the first Input
//     call and closes it a moment after the last one, so a real event inside it passes. The person's input outside it is stopped.
//   - The one piece of drawn UI is the pill, a `div[data-tagent-overlay="cover"]` with a CLOSED shadow root on the document element (top frame only),
//     which holds a real button "Take control" (focus, hover and a screen reader's access work as for any button). The page does not see the events of
//     the pill (they are stopped at the window; the cover reads them itself): a click on it is nothing to the page. It acts only on a trusted click or
//     Enter / Space made outside the agent window. The events of the old Stop pill (another `data-tagent-overlay` host) are let through.
//   - If the extension was reloaded or removed (chrome.runtime.id is gone) the first event takes the cover away, so a page never keeps a cover with no one
//     behind it.
export function paintCover(state) {
  const KEY = '__tagentCover';
  const s = state || {};
  let store = window[KEY];
  const isTop = window === window.top;
  const teardown = () => {
    if (!store) return;
    for (const [type, fn, opts] of store.listeners) window.removeEventListener(type, fn, opts);
    try { store.observer && store.observer.disconnect(); } catch { /* nothing to disconnect */ }
    clearTimeout(store.timer);
    clearTimeout(store.nudgeTimer);
    if (store.host && store.host.isConnected) store.host.remove();
    delete window[KEY];
    store = undefined;
  };
  if (s.on === false) { teardown(); return { on: false, top: isTop }; }

  if (!store) {
    store = window[KEY] = { listeners: [], until: 0, top: isTop, corner: 'br' };
    const alive = () => { try { return !!(chrome.runtime && chrome.runtime.id); } catch { return false; } };
    const open = () => Date.now() < store.until;
    // An event that comes from T-Agent's own controls (the cover's pill, the old Stop pill): their host carries data-tagent-overlay.
    const own = e => { const t = e.target; return !!(t && t.nodeType === 1 && typeof t.hasAttribute === 'function' && t.hasAttribute('data-tagent-overlay')); };
    // Browser shortcuts the person keeps (reload, find, address bar, tabs, zoom, print, DevTools keys): Chrome handles them after the page, and a page
    // that prevents them would trap the person. Only with Ctrl or Command, and the function keys.
    const BROWSER_KEYS = new Set(['l', 'r', 't', 'w', 'n', 'f', 'd', 'p', 'j', 'h', 'y', '[', ']', '0', '=', '+', '-', 'tab', 'pageup', 'pagedown', '1', '2', '3', '4', '5', '6', '7', '8', '9']);
    const browserKey = e => (e.type === 'keydown' || e.type === 'keyup' || e.type === 'keypress')
      && (((e.ctrlKey || e.metaKey) && !e.altKey && BROWSER_KEYS.has(String(e.key).toLowerCase())) || /^F(5|6|11|12)$/.test(e.key));
    const nudge = () => {
      if (!store.pill) return;
      store.pill.classList.add('nudge');
      clearTimeout(store.nudgeTimer);
      store.nudgeTimer = setTimeout(() => store && store.pill && store.pill.classList.remove('nudge'), 500);
    };
    const take = () => {
      try { chrome.runtime.sendMessage({ type: 'cover.take' }).catch(() => {}); } catch { /* the extension was reloaded */ }
    };
    // The events of the pill itself: the page does not see them; the cover reads a click on the button (by its place, or a keyboard or screen reader
    // activation of the focused button) and Enter or Space on it. Nothing here counts inside the agent window (T-Agent's own input).
    const onPill = e => {
      e.stopImmediatePropagation();
      if (open() || !store.act) return;
      const focused = store.root && store.root.activeElement === store.act;
      if (e.type === 'keydown' && focused && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        take();
      } else if (e.type === 'click') {
        const r = store.act.getBoundingClientRect();
        const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
        if (inside || e.detail === 0 && focused) take();
      }
    };
    const block = e => {
      if (!e.isTrusted) return; // a page script's event, or T-Agent's script path
      if (!alive()) { teardown(); return; }
      if (store.host && e.target === store.host) { onPill(e); return; }
      if (open() || own(e) || browserKey(e)) return;
      // Tab moves the focus to the pill's button, so the cover is reachable from the keyboard (the page's own focus is not used).
      if (e.type === 'keydown' && e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey && store.act) {
        e.preventDefault();
        e.stopImmediatePropagation();
        store.act.focus();
        return;
      }
      if (e.cancelable) e.preventDefault();
      e.stopImmediatePropagation();
      if (e.type === 'pointerdown' || e.type === 'keydown' || e.type === 'wheel' || e.type === 'touchstart') nudge();
    };
    const OPTS = { capture: true, passive: false };
    const TYPES = [
      'pointerdown', 'pointerup', 'pointermove', 'pointerover', 'pointerout', 'pointerenter', 'pointerleave', 'pointercancel',
      'mousedown', 'mouseup', 'mousemove', 'mouseover', 'mouseout', 'mouseenter', 'mouseleave', 'click', 'dblclick', 'auxclick', 'contextmenu',
      'touchstart', 'touchmove', 'touchend', 'touchcancel', 'wheel',
      'keydown', 'keyup', 'keypress', 'beforeinput', 'compositionstart', 'compositionupdate', 'compositionend', 'paste', 'cut',
      'dragstart', 'dragenter', 'dragover', 'drop',
    ];
    for (const type of TYPES) {
      window.addEventListener(type, block, OPTS);
      store.listeners.push([type, block, OPTS]);
    }

    if (isTop) {
      const host = document.createElement('div');
      host.setAttribute('data-tagent-overlay', 'cover');
      host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;pointer-events:none!important;display:block!important;';
      const root = host.attachShadow({ mode: 'closed' });
      const style = document.createElement('style');
      style.textContent = [
        ':host{all:initial;display:block;position:fixed;inset:0;pointer-events:none;z-index:2147483647}',
        '*{box-sizing:border-box}',
        '.pill{position:fixed;display:flex;align-items:center;gap:12px;min-height:48px;max-width:calc(100vw - 32px);padding:4px 4px 4px 16px;border-radius:8px;background:#272727;color:#fff;font:400 14px/20px Roboto,system-ui,-apple-system,sans-serif;pointer-events:auto;box-shadow:0 3px 5px -1px rgba(0,0,0,.4),0 6px 10px rgba(0,0,0,.28),0 1px 18px rgba(0,0,0,.24)}',
        '.pill.agent{pointer-events:none}',
        '.pill.nudge{background:#37474f}',
        '.pill.br{right:16px;bottom:16px}.pill.bl{left:16px;bottom:16px}.pill.tr{right:16px;top:16px}.pill.tl{left:16px;top:16px}',
        '.dot{width:8px;height:8px;border-radius:50%;background:#90caf9;flex:0 0 8px}',
        '.label{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
        '.act{display:inline-flex;align-items:center;justify-content:center;min-width:44px;min-height:40px;margin:0;padding:0 16px;border:0;border-radius:8px;background:#90caf9;color:#0d1b2a;font:500 14px/20px Roboto,system-ui,-apple-system,sans-serif;letter-spacing:.02em;cursor:pointer}',
        '.act:hover{background:#a8d4fb}',
        '.act:focus-visible{outline:2px solid #fff;outline-offset:2px}',
        '@media (pointer:coarse){.act{min-height:44px;min-width:48px}}',
        '@media (max-width:560px){.label,.dot{display:none}.pill{padding-left:4px}}',
        '@media print{:host{display:none!important}}',
      ].join('');
      const pill = document.createElement('div');
      pill.className = 'pill br';
      pill.setAttribute('role', 'region');
      pill.setAttribute('aria-label', 'T-Agent is working in this tab');
      const dot = document.createElement('span');
      dot.className = 'dot';
      const label = document.createElement('span');
      label.className = 'label';
      label.textContent = 'T-Agent is working in this tab';
      const act = document.createElement('button');
      act.type = 'button';
      act.className = 'act';
      act.textContent = 'Take control';
      pill.append(dot, label, act);
      root.append(style, pill);
      store.host = host;
      store.root = root;
      store.pill = pill;
      store.act = act;
      // The host goes onto the document element as soon as there is one, and back when the page removes it.
      const attach = () => {
        if (!store || store.host.isConnected || !document.documentElement) return;
        document.documentElement.append(host);
      };
      attach();
      store.observer = new MutationObserver(() => {
        attach();
        if (store && document.documentElement && store.watching !== document.documentElement) {
          store.watching = document.documentElement;
          store.observer.observe(document.documentElement, { childList: true });
        }
      });
      store.observer.observe(document, { childList: true });
      if (document.documentElement) {
        store.watching = document.documentElement;
        store.observer.observe(document.documentElement, { childList: true });
      }
    }
  }

  const sync = () => {
    if (!store) return;
    if (store.pill) store.pill.classList.toggle('agent', Date.now() < store.until);
  };
  if (typeof s.agent_ms === 'number') {
    clearTimeout(store.timer);
    store.until = s.agent_ms > 0 ? Date.now() + s.agent_ms : 0;
    if (s.agent_ms > 0) store.timer = setTimeout(sync, s.agent_ms + 10);
    sync();
  }
  if ('avoid' in s && store.pill) {
    const pill = store.pill;
    const p = s.avoid && Number.isFinite(s.avoid.x) && Number.isFinite(s.avoid.y) ? s.avoid : null;
    let chosen = 'br';
    if (p) {
      const vw = document.documentElement.clientWidth, vh = window.innerHeight, m = 16;
      const w = pill.offsetWidth || 280, h = pill.offsetHeight || 48;
      const spots = { br: [vw - m - w, vh - m - h], bl: [m, vh - m - h], tr: [vw - m - w, m], tl: [m, m] };
      const hit = ([x, y]) => p.x >= x - 8 && p.x <= x + w + 8 && p.y >= y - 8 && p.y <= y + h + 8;
      chosen = Object.keys(spots).find(name => !hit(spots[name])) || 'br';
    }
    pill.classList.remove('br', 'bl', 'tr', 'tl');
    pill.classList.add(chosen);
    store.corner = chosen;
  }
  if (typeof s.hidden === 'boolean' && store.host) store.host.style.setProperty('display', s.hidden ? 'none' : 'block', 'important');
  return { on: true, top: isTop, corner: store.corner };
}

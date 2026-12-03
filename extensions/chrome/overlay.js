// The in-page overlay (frame and pill) of a session working in a tab ("The pill and the frame" in docs/design/browser-side-panel.md).
// `paintOverlay(state)` is serialised by chrome.scripting.executeScript, so it must stay self-contained (no imports, no outer names).
// state: { mode: 'work' | 'wait' | 'stopped' | 'none', session_name, shortcut, avoid, ring, hidden }
//   avoid: the rectangle of a target about to be clicked or hovered, { x, y, w, h } (or { left, top, width, height }) in viewport pixels;
//   hidden: true for the moment of a screenshot of the page; ring: the question's target { ref, rect: { x, y, w, h }, label }, drawn in the wait
//   mode around the live node of that ref, else around its rectangle; mode 'none' removes everything.
// The host is one `div[data-tagent-overlay="pill"]` on the document element with a CLOSED shadow root, so the page's scripts and styles cannot reach
// the pill or its button. Its one real button acts only on a trusted click (a click the person made, not one a page script dispatched).
// A second call updates the same elements in place (a repeated call with the same state changes nothing the person or a screen reader can notice).
export function paintOverlay(state) {
  const KEY = '__tagentOverlay';
  const s = state || {};
  const mode = s.mode === 'work' || s.mode === 'wait' || s.mode === 'stopped' ? s.mode : 'none';
  let store = window[KEY];
  const remove = () => {
    if (!store) return;
    clearTimeout(store.timer);
    for (const [target, type, fn, opts] of store.listeners) target.removeEventListener(type, fn, opts);
    if (store.host && store.host.isConnected) store.host.remove();
    delete window[KEY];
    store = undefined;
  };
  if (mode === 'none') { remove(); return; }
  let keep = 0;
  if (store && !store.host.isConnected) { // the page replaced its document element: build again, keeping the time of the Stop
    keep = store.stoppedAt;
    remove();
  }
  const FRAME = { work: '#1e88e5', wait: '#ef6c00', stopped: '#c62828' };
  const PILL = { work: ['#243444', '#64b5f6', 'Stop', '#ff8a80'], wait: ['#8a4b00', '#ffd54f', 'Review', '#ffe0b2'], stopped: ['#7f1d1d', '#ffd54f', 'Resume', '#ffcdd2'] };
  const MESSAGE = { work: 'pill.stop', wait: 'pill.review', stopped: 'pill.resume' };
  const name = String(s.session_name || 'The session').slice(0, 60);
  const shortcut = String(s.shortcut || '').slice(0, 20);

  if (!store) {
    store = window[KEY] = { listeners: [], stoppedAt: keep };
    const host = document.createElement('div');
    host.setAttribute('data-tagent-overlay', 'pill');
    host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;pointer-events:none!important;display:block!important;';
    const root = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = [
      ':host{all:initial;display:block;position:fixed;inset:0;pointer-events:none;z-index:2147483647}',
      '*{box-sizing:border-box}',
      '.frame{position:absolute;inset:0;border:3px solid transparent;pointer-events:none;display:none}',
      '.ring{position:absolute;display:none;box-sizing:border-box;border:3px solid #ef6c00;border-radius:8px;pointer-events:none}',
      '.ring .tag{position:absolute;right:-3px;top:-3px;transform:translateY(-100%);background:#ef6c00;color:#fff;border-radius:4px;padding:0 6px;font:500 12px/18px Roboto,system-ui,-apple-system,sans-serif;white-space:nowrap}',
      '.ring.below .tag{top:auto;bottom:-3px;transform:translateY(100%)}',
      '.pill{position:absolute;bottom:14px;left:50%;transform:translateX(-50%);display:inline-flex;align-items:center;gap:10px;height:36px;padding:0 6px 0 14px;border-radius:18px;color:#fff;font:13px/18px Roboto,system-ui,-apple-system,sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.35);white-space:nowrap;pointer-events:none;transition:none}',
      '.pill.left{left:14px;transform:none}',
      '.pill.high{bottom:94px}',
      '.dot{width:8px;height:8px;border-radius:50%;flex:0 0 8px}',
      '.label b{font-weight:500}',
      '.act{pointer-events:auto;display:inline-flex;align-items:center;height:28px;padding:0 12px;margin:0;border:0;border-radius:14px;background:rgba(255,255,255,.18);font:500 13px/18px Roboto,system-ui,-apple-system,sans-serif;cursor:pointer}',
      '.act:focus-visible{outline:2px solid #fff;outline-offset:1px}',
      '.tip{display:none;position:absolute;bottom:44px;right:0;background:#111;color:#fff;border-radius:4px;padding:5px 9px;font-size:12px;line-height:16px;pointer-events:none}',
      '.act:hover~.tip,.act:focus-visible~.tip{display:block}',
      '.live{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}',
      '@media print{:host{display:none!important}}',
    ].join('');
    const frame = document.createElement('div');
    frame.className = 'frame';
    const ring = document.createElement('div');
    ring.className = 'ring';
    const ringTag = document.createElement('span');
    ringTag.className = 'tag';
    ring.append(ringTag);
    const pill = document.createElement('div');
    pill.className = 'pill';
    pill.setAttribute('role', 'region');
    pill.setAttribute('aria-label', 'T-Agent');
    const dot = document.createElement('span');
    dot.className = 'dot';
    const label = document.createElement('span');
    label.className = 'label';
    const brand = document.createElement('b');
    brand.textContent = 'T-Agent';
    const rest = document.createTextNode('');
    label.append(brand, rest);
    const live = document.createElement('span');
    live.className = 'live';
    live.setAttribute('role', 'status');
    live.setAttribute('aria-live', 'polite');
    const act = document.createElement('button');
    act.type = 'button';
    act.className = 'act';
    act.setAttribute('aria-describedby', 'tip');
    const tip = document.createElement('span');
    tip.className = 'tip';
    tip.id = 'tip';
    tip.setAttribute('role', 'tooltip');
    pill.append(dot, label, live, act, tip);
    root.append(style, frame, ring, pill);
    document.documentElement.append(host);
    Object.assign(store, { host, frame, ring, ringTag, pill, dot, rest, live, act, tip });
    act.addEventListener('click', e => {
      if (!e.isTrusted) return; // a click a page script made up is ignored
      const type = MESSAGE[store.mode];
      if (type) try { chrome.runtime.sendMessage({ type }); } catch { /* the extension was reloaded */ }
    });
    // Keep the pill clear of controls while the page scrolls or resizes (one measurement per animation frame). The pointer is not a reason to move
    // it: the person's pointer on the pill is the person reaching for its button.
    let queued = false;
    const again = () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => { queued = false; if (window[KEY] === store) place(); });
    };
    for (const [target, type, opts] of [[window, 'scroll', { capture: true, passive: true }], [window, 'resize', { passive: true }]]) {
      target.addEventListener(type, again, opts);
      store.listeners.push([target, type, again, opts]);
    }
  }

  // The position: centred; at the bottom-left when an interactive element of the page is under the centred place;
  // 80px higher while the target of the next click or hover would be under the pill.
  const INTERACTIVE = 'a[href],button,input,select,textarea,summary,label,[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=menuitem],[role=option],[contenteditable=""],[contenteditable="true"],[tabindex]:not([tabindex="-1"]),[onclick]';
  function place() {
    const { pill, host } = store;
    if (!pill.isConnected) return;
    const vw = document.documentElement.clientWidth, vh = window.innerHeight, w = pill.offsetWidth || 260, h = 36;
    const at = (x, bottom) => ({ x, y: vh - bottom - h, w, h });
    const hits = r => {
      for (const fx of [0, 0.25, 0.5, 0.75, 1]) for (const fy of [0.25, 0.75]) {
        const px = Math.min(vw - 1, Math.max(0, r.x + r.w * fx)), py = Math.min(vh - 1, Math.max(0, r.y + r.h * fy));
        for (const el of document.elementsFromPoint(px, py)) {
          if (el === host || el === document.documentElement || el === document.body) continue;
          try { if (el.closest(INTERACTIVE) || getComputedStyle(el).cursor === 'pointer') return true; } catch { /* a detached node */ }
          break; // only the topmost element counts
        }
      }
      return false;
    };
    const centred = at((vw - w) / 2, 14);
    const left = hits(centred);
    const spot = left ? at(14, 14) : centred;
    let high = false;
    const cur = store.state || {};
    const a = cur.avoid && typeof cur.avoid === 'object' ? cur.avoid : null;
    if (a) {
      const ax = Number(a.x ?? a.left), ay = Number(a.y ?? a.top), aw = Number(a.w ?? a.width), ah = Number(a.h ?? a.height);
      if ([ax, ay, aw, ah].every(Number.isFinite)) high = ax < spot.x + spot.w && ax + aw > spot.x && ay < spot.y + spot.h && ay + ah > spot.y;
    }
    pill.classList.toggle('left', left);
    pill.classList.toggle('high', high);
    placeRing();
  }

  // The ring of an open question (Release 2): around the live node the question's ref names, else around its rectangle; orange, 3px, 8px corners,
  // with the label tag above the top right (below when there is no room above). It takes no pointer events and is drawn only in the wait mode.
  function placeRing() {
    const el = store.ring;
    if (!el) return;
    const cur = store.state || {};
    const ring = cur.ring && typeof cur.ring === 'object' ? cur.ring : null;
    const hide = () => { if (store.ringShown) { el.style.display = 'none'; store.ringShown = false; store.ringSig = null; } };
    if (store.mode !== 'wait' || !ring) { hide(); return; }
    let box = null;
    if (typeof ring.ref === 'string') {
      const page = globalThis.__tagentPage;
      const node = page && page.refs && typeof page.refs.get === 'function' ? page.refs.get(ring.ref) : null;
      if (node && node.isConnected && node.ownerDocument === document) {
        try { const r = node.getBoundingClientRect(); box = { x: r.left, y: r.top, w: r.width, h: r.height }; } catch { /* a node without a box */ }
      }
    }
    if (!box && ring.rect) {
      const r = ring.rect;
      box = { x: Number(r.x), y: Number(r.y), w: Number(r.w), h: Number(r.h) };
    }
    if (!box || ![box.x, box.y, box.w, box.h].every(Number.isFinite)) { hide(); return; }
    const label = String(ring.label || 'Waiting for you'), below = box.y < 24;
    const sig = `${box.x}|${box.y}|${box.w}|${box.h}|${below}|${label}`;
    if (store.ringSig === sig && store.ringShown) return;
    store.ringSig = sig;
    el.style.left = `${box.x}px`;
    el.style.top = `${box.y}px`;
    el.style.width = `${Math.max(0, box.w)}px`;
    el.style.height = `${Math.max(0, box.h)}px`;
    el.style.display = 'block';
    el.classList.toggle('below', below);
    if (store.ringTag.textContent !== label) store.ringTag.textContent = label;
    store.ringShown = true;
  }

  store.state = s;
  const first = store.mode !== mode;
  if (first) {
    store.mode = mode;
    if (mode === 'stopped') store.stoppedAt = Date.now();
    const [bg, dotColor, text, textColor] = PILL[mode];
    store.pill.style.background = bg;
    store.dot.style.background = dotColor;
    store.act.textContent = text;
    store.act.style.color = textColor;
  }
  const verb = mode === 'work' ? 'is working here' : mode === 'wait' ? 'is waiting for you' : 'is stopped';
  const rest = ` · ${name} ${verb}`;
  if (store.rest.data !== rest) store.rest.data = rest;
  const live = `T-Agent: ${name} ${mode === 'work' ? 'is working in this page' : verb}`;
  if (store.live.textContent !== live) store.live.textContent = live;
  const tip = mode === 'work' ? (shortcut ? `Stop this session (${shortcut})` : 'Stop this session') : mode === 'wait' ? 'Open the T-Agent side panel' : 'Let this session use the page again';
  if (store.tip.textContent !== tip) store.tip.textContent = tip;
  store.host.style.setProperty('display', s.hidden ? 'none' : 'block', 'important');

  // The frame: steady (no animation). Red only for 2 seconds after a Stop.
  clearTimeout(store.timer);
  const showFrame = mode !== 'stopped' || Date.now() - store.stoppedAt < 2000;
  store.frame.style.display = showFrame ? 'block' : 'none';
  store.frame.style.borderColor = FRAME[mode];
  if (mode === 'stopped' && showFrame) store.timer = setTimeout(() => { if (window[KEY] === store) store.frame.style.display = 'none'; }, Math.max(0, 2000 - (Date.now() - store.stoppedAt)));
  place();
}

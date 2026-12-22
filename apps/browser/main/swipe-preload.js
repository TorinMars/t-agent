'use strict';
// The two-finger swipe for Back and Forward, seen from the page's own wheel events (Electron has no such event on macOS: the window's `swipe` is the
// three-finger setting only). A preload of every tab, in its isolated world: it gives the page no object, takes only events the person made
// (isTrusted), and draws a small arrow at the edge that follows the fingers (transform and opacity only). The gesture counts only when, at its
// start, nothing under the pointer can scroll that way and the page does not handle the wheel itself. The main process decides (gestures.js).
const { ipcRenderer } = require('electron');

const THRESHOLD = 220; // px of sideways scrolling that make a swipe
const QUIET_MS = 150; // no wheel event for this long: the gesture ended

if (window === window.top && /^(https?|tagent-browser):$/.test(window.location.protocol)) {
  let gesture = null; // { direction, total, allowed }
  let timer = null;
  let arrow = null;

  // Whether something on the way from the target to the document can still scroll in this direction (1 = to the right).
  const scrollsSideways = (path, sign) => {
    const room = element => (sign > 0 ? element.scrollLeft + element.clientWidth < element.scrollWidth - 1 : element.scrollLeft > 0);
    for (const element of path) {
      if (!(element instanceof Element) || element === document.documentElement || element === document.body) continue;
      if (element.scrollWidth > element.clientWidth && /(auto|scroll)/.test(getComputedStyle(element).overflowX) && room(element)) return true;
    }
    const root = document.scrollingElement;
    return Boolean(root) && root.scrollWidth > root.clientWidth && room(root);
  };

  const hide = () => { if (arrow) { arrow.remove(); arrow = null; } };
  // A 48px disc with an arrow that slides in from the edge. No innerHTML (pages with trusted types) and no style sheet (content security).
  const draw = (direction, progress) => {
    if (!arrow) {
      arrow = document.createElement('div');
      const root = arrow.attachShadow({ mode: 'closed' });
      const disc = document.createElement('div');
      Object.assign(disc.style, { position: 'fixed', top: 'calc(50% - 24px)', width: '48px', height: '48px', borderRadius: '24px', background: '#424242', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: '2147483647', pointerEvents: 'none', boxShadow: '0 3px 5px rgba(0,0,0,0.4)' });
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      for (const [name, value] of Object.entries({ viewBox: '0 0 24 24', width: '24', height: '24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) svg.setAttribute(name, value);
      const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      svg.append(line);
      disc.append(svg);
      root.append(disc);
      arrow.disc = disc;
      arrow.line = line;
      document.documentElement.append(arrow);
    }
    const back = direction === 'back';
    arrow.line.setAttribute('d', back ? 'M15 5l-7 7 7 7' : 'M9 5l7 7-7 7');
    Object.assign(arrow.disc.style, { left: back ? '0' : '', right: back ? '' : '0', opacity: String(0.3 + 0.7 * progress), transform: `translateX(${(back ? -1 : 1) * (48 - 64 * progress)}px) scale(${progress >= 1 ? 1.1 : 1})` });
  };

  const end = () => {
    const done = gesture;
    gesture = null;
    hide();
    if (done && done.allowed && done.total * (done.direction === 'back' ? -1 : 1) >= THRESHOLD) ipcRenderer.send('gesture:swipe', done.direction);
  };

  window.addEventListener('wheel', event => {
    if (!event.isTrusted || event.ctrlKey) return; // ctrlKey: a pinch
    clearTimeout(timer);
    timer = setTimeout(end, QUIET_MS);
    const path = event.composedPath();
    if (!gesture) {
      const sideways = Math.abs(event.deltaX) > Math.abs(event.deltaY) * 1.5;
      const direction = event.deltaX < 0 ? 'back' : 'forward';
      // The rest of this run of events belongs to the same gesture, whatever it was.
      gesture = { direction, total: 0, allowed: false };
      if (!sideways || scrollsSideways(path, Math.sign(event.deltaX))) return;
      const current = gesture;
      // Whether the page takes the wheel itself is known after its listeners ran.
      setTimeout(() => {
        if (event.defaultPrevented) return;
        ipcRenderer.invoke('gesture:state').then(state => { if (state && state[direction]) current.allowed = true; }).catch(() => {});
      }, 0);
    }
    gesture.total += event.deltaX;
    if (!gesture.allowed) return;
    const progress = Math.max(0, Math.min(1, gesture.total * (gesture.direction === 'back' ? -1 : 1) / THRESHOLD));
    if (progress > 0.08) draw(gesture.direction, progress); else hide();
  }, { capture: true, passive: true });
  window.addEventListener('pagehide', () => { clearTimeout(timer); gesture = null; hide(); });
}

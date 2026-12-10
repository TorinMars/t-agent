// The tools on the picture of the selected topic ("Pictures on topics" in docs/design/mind-maps.md): a remove button at the picture's top-right corner and a resize
// handle at its bottom-right corner. They are drawn over the map, not inside the topic (the library draws a topic again on every change), at a fixed size on the
// screen whatever the zoom: 24px with a mouse, 44px targets on touch input. The dark colours of the map; the icon is the Ant Design `close` of the page's set.
//   attachPictureTools(mind, host, { target, resize, remove, t }) -> { refresh, dragging, cancel, destroy }
//   target()  the topic whose picture gets the tools (one selected topic with a picture, not being edited), or null
//   resize(tpc, { width, height })  commits a new shown size (one undo step); remove(tpc)  takes the picture away (one undo step)
// A drag of the handle keeps the proportions (the picture's own pixels, `pictureSize`), shows the size while it goes and changes the page only when it ends: Escape or
// a cancelled pointer puts the old size back.
import { PATHS } from '../h5-shell/Icons.jsx';
import { IMAGE, pictureSize } from './image.mjs';

const SVG_NS = 'http://www.w3.org/2000/svg';
const DISC = 24; // visible size of the remove button, px
const GRIP = 12; // visible size of the resize handle, px
const COARSE = '(pointer: coarse)';

export const naturalSize = img => {
  const w = img && img.naturalWidth;
  const h = img && img.naturalHeight;
  if (w > 0 && h > 0) return { width: w, height: h };
  const shown = img ? { width: parseFloat(img.style.width) || 0, height: parseFloat(img.style.height) || 0 } : { width: 0, height: 0 };
  return { width: shown.width * IMAGE.shownScale, height: shown.height * IMAGE.shownScale }; // not decoded yet: the picture is stored at twice its shown size
};

export function attachPictureTools(mind, host, { target, resize, remove, t }) {
  const el = (tag, className, props = {}) => { const node = document.createElement(tag); node.className = className; for (const [k, v] of Object.entries(props)) node.setAttribute(k, v); return node; };
  const removeLabel = t('Remove picture');
  const tools = el('div', 'mm-pic-tools', { translate: 'no' });
  tools.hidden = true;
  const removeButton = el('button', 'mm-pic-remove', { type: 'button', 'aria-label': removeLabel, title: removeLabel });
  const disc = el('span', 'mm-pic-disc');
  const icon = document.createElementNS(SVG_NS, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 1024 1024', width: '14', height: '14', fill: 'currentColor', 'aria-hidden': 'true', focusable: 'false' })) icon.setAttribute(k, v);
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', PATHS.close);
  icon.append(path);
  disc.append(icon);
  removeButton.append(disc);
  // The handle is for a pointer; the keyboard has "Picture size" in the More menu.
  const handle = el('div', 'mm-pic-handle', { 'aria-hidden': 'true', title: t('Resize picture') });
  handle.append(el('span', 'mm-pic-grip'));
  const label = el('div', 'mm-pic-size', { role: 'status' });
  label.hidden = true;
  tools.append(removeButton, handle, label);
  host.append(tools);

  let frame = 0;
  let shown = '';
  let drag = null;
  let disposed = false;
  const imageOf = tpc => (tpc && tpc.isConnected ? tpc.querySelector('img') : null);
  const place = (node, x, y, hit) => { node.style.left = `${Math.round(x)}px`; node.style.top = `${Math.round(y)}px`; node.style.width = `${hit}px`; node.style.height = `${hit}px`; };

  function position() {
    frame = 0;
    if (disposed) return;
    const tpc = drag ? drag.tpc : target();
    const img = imageOf(tpc);
    if (!img) { if (drag) { endDrag(false); } tools.hidden = true; shown = ''; return; }
    const box = host.getBoundingClientRect();
    const r = img.getBoundingClientRect();
    const visible = r.width >= 6 && r.right > box.left && r.left < box.right && r.bottom > box.top && r.top < box.bottom;
    tools.hidden = !visible;
    if (visible) {
      const coarse = matchMedia(COARSE).matches;
      const hit = coarse ? Math.max(DISC, Math.min(44, Math.floor(r.height))) : DISC; // two 44px targets would overlap on a very small picture
      const clampX = x => Math.min(Math.max(x, hit / 2), box.width - hit / 2);
      const clampY = y => Math.min(Math.max(y, hit / 2), box.height - hit / 2);
      const key = [r.left, r.top, r.right, r.bottom, box.left, box.top, box.width, box.height, hit].map(Math.round).join(',');
      if (key !== shown) {
        shown = key;
        place(removeButton, clampX(r.right - box.left), clampY(r.top - box.top), hit);
        place(handle, clampX(r.right - box.left), clampY(r.bottom - box.top), hit);
        if (drag) { label.style.left = `${Math.round(clampX((r.left + r.right) / 2 - box.left))}px`; label.style.top = `${Math.round(Math.max(14, r.top - box.top - 14))}px`; }
      }
    }
    frame = requestAnimationFrame(position);
  }
  // Called when the selection, the picture or the history changes: starts the loop that keeps the tools on the picture while the map is moved or zoomed.
  function refresh() {
    if (disposed) return;
    if (!frame) frame = requestAnimationFrame(position);
  }

  // ── The drag of the handle ──
  let linkFrame = 0;
  const redraw = () => { if (linkFrame) return; linkFrame = requestAnimationFrame(() => { linkFrame = 0; if (!disposed) mind.linkDiv(); }); }; // the lines follow the topic's new size
  function apply(size) {
    const img = imageOf(drag.tpc);
    if (!img) return;
    img.style.width = `${size.width}px`;
    img.style.height = `${size.height}px`;
    drag.size = size;
    label.textContent = `${size.width} × ${size.height}`;
    redraw();
  }
  function onMove(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    const scale = mind.scaleVal || 1;
    // The proportions stay, so one number is enough: the larger of the two ways the handle was pulled.
    const factor = Math.max(1 + (event.clientX - drag.x) / (drag.start.width * scale), 1 + (event.clientY - drag.y) / (drag.start.height * scale));
    apply(pictureSize(drag.natural.width, drag.natural.height, Math.round(Math.max(drag.start.width, drag.start.height) * factor)));
  }
  function endDrag(commit) {
    if (!drag) return;
    const state = drag;
    drag = null;
    try { handle.releasePointerCapture(state.pointerId); } catch { /* already released */ }
    handle.removeEventListener('pointermove', onMove);
    handle.removeEventListener('pointerup', onUp);
    handle.removeEventListener('pointercancel', onCancel);
    handle.removeEventListener('lostpointercapture', onCancel);
    label.hidden = true;
    tools.removeAttribute('data-dragging');
    const img = imageOf(state.tpc);
    const size = state.size;
    const changed = commit && size && (size.width !== state.start.width || size.height !== state.start.height);
    if (img && !changed) { img.style.width = `${state.start.width}px`; img.style.height = `${state.start.height}px`; if (!disposed) mind.linkDiv(); }
    else if (changed) resize(state.tpc, size);
    shown = '';
    refresh();
  }
  const onUp = event => { if (drag && event.pointerId === drag.pointerId) { event.preventDefault(); endDrag(true); } };
  const onCancel = event => { if (drag && event.pointerId === drag.pointerId) endDrag(false); };
  handle.addEventListener('pointerdown', event => {
    if (drag || (event.pointerType === 'mouse' && event.button !== 0)) return;
    const tpc = target();
    const img = imageOf(tpc);
    if (!img) return;
    event.preventDefault();
    event.stopPropagation(); // the map's own press (pan, selection rectangle, topic drag) must not start
    const image = tpc.nodeObj.image;
    drag = { pointerId: event.pointerId, tpc, x: event.clientX, y: event.clientY, start: { width: image.width, height: image.height }, natural: naturalSize(img), size: null };
    try { handle.setPointerCapture(event.pointerId); } catch { /* a pointer that is gone */ }
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onCancel);
    handle.addEventListener('lostpointercapture', onCancel);
    tools.setAttribute('data-dragging', '');
    label.textContent = `${image.width} × ${image.height}`;
    label.hidden = false;
    shown = '';
    refresh();
  });
  // The tools are outside the map's container, so its handlers do not see these presses; the button must not start a selection rectangle either.
  removeButton.addEventListener('pointerdown', event => event.stopPropagation());
  removeButton.addEventListener('click', event => {
    event.preventDefault();
    event.stopPropagation();
    const tpc = target();
    if (tpc) remove(tpc);
  });

  return {
    refresh,
    dragging: () => Boolean(drag),
    cancel: () => endDrag(false),
    destroy() {
      endDrag(false);
      disposed = true;
      cancelAnimationFrame(frame);
      cancelAnimationFrame(linkFrame);
      tools.remove();
    },
  };
}

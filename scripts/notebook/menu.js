// The menus of the notebook view (a cell's, the prompt row's "+"). With a pointer a menu at the button; on a touch screen the look of the page's
// bottom sheet (8px top corners, the grip, 44px rows over a dimmed page). The view is plain DOM, so it cannot use the MUI Menu or BottomSheet: the
// sheet closes with a tap outside, Escape or the system's Back, not by dragging it down.
import { el } from './dom.js';

let open = null; // { layer, opener, release }

// The page's Back closes what the notebook draws over itself, through the page's own history door (`H5UI.backSurface`, back.mjs). Returns the release.
export const backSurface = close => (typeof window !== 'undefined' && window.H5UI && window.H5UI.backSurface ? window.H5UI.backSurface(close) : () => {});

export function closeMenu({ focus = false } = {}) {
  if (!open) return;
  const { layer, opener, release } = open;
  open = null;
  release();
  layer.remove();
  if (opener && opener.isConnected) {
    opener.setAttribute('aria-expanded', 'false');
    if (focus) opener.focus({ preventScroll: true });
  }
}

// `items`: [{ label, name, run, disabled, danger }] with null for a divider; the labels are already translated. `sheet`: the bottom sheet.
export function openMenu(anchor, items, { label, sheet = false, animate = true } = {}) {
  const again = open && open.opener === anchor;
  closeMenu();
  if (again) return;
  const layer = el('div', 'nb-menu-layer', { 'data-sheet': sheet ? 'true' : undefined, 'data-animate': animate ? 'true' : undefined });
  const menu = el('div', 'nb-menu', { role: 'menu', 'aria-label': label });
  if (sheet) menu.append(el('span', 'nb-grip', { 'aria-hidden': 'true' }));
  for (const item of items) {
    if (!item) { menu.append(el('hr', 'nb-menu-sep')); continue; }
    const node = el('button', `nb-menu-item${item.danger ? ' nb-danger' : ''}`, { type: 'button', role: 'menuitem', 'data-action': item.name, text: item.label });
    node.disabled = Boolean(item.disabled);
    node.addEventListener('click', () => { closeMenu({ focus: true }); item.run(); });
    menu.append(node);
  }
  layer.append(menu);
  layer.addEventListener('pointerdown', event => { if (event.target === layer) { event.preventDefault(); closeMenu(); } });
  layer.addEventListener('keydown', event => {
    event.stopPropagation();
    const nodes = [...menu.querySelectorAll('.nb-menu-item:not(:disabled)')];
    const at = nodes.indexOf(document.activeElement);
    if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); closeMenu({ focus: true }); }
    else if (event.key === 'ArrowDown' && nodes.length) { event.preventDefault(); nodes[(at + 1) % nodes.length].focus(); }
    else if (event.key === 'ArrowUp' && nodes.length) { event.preventDefault(); nodes[(at - 1 + nodes.length) % nodes.length].focus(); }
  });
  open = { layer, opener: anchor, release: backSurface(() => closeMenu({ focus: true })) };
  anchor.setAttribute('aria-expanded', 'true');
  document.body.append(layer);
  if (!sheet) {
    const at = anchor.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = menu;
    menu.style.left = `${Math.max(8, Math.min(at.right - width, window.innerWidth - width - 8))}px`;
    menu.style.top = `${at.bottom + height + 4 > window.innerHeight - 8 ? Math.max(8, at.top - height - 4) : at.bottom + 4}px`;
  }
  const first = menu.querySelector('.nb-menu-item:not(:disabled)');
  if (first) first.focus({ preventScroll: true });
}

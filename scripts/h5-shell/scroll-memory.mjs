// Where a document of the design / file sheet was scrolled to ("Scroll position" in docs/design/page-files-and-settings.md): kept per file while the page is
// open (memory only: not stored, not shared; a reload starts at the top, which is why the "One experience on every device" rule does not apply).

// The key of a shown file: the engine and the task (the base address of its files, which names both), plus the path.
// `design` is the sheet's state ({ imageBase, dir, path, absolute }).
export function scrollKey(design) {
  if (!design) return null;
  const where = design.imageBase || `${design.absolute ? 'abs' : 'dir'}:${design.dir || ''}`;
  return `${where}\n${design.path || 'DESIGN.md'}`;
}

export function createScrollMemory() {
  const map = new Map();
  return {
    get: key => (key !== null && map.has(key) ? map.get(key) : 0),
    set(key, top) {
      if (key === null || key === undefined) return;
      if (top > 0) map.set(key, Math.round(top)); else map.delete(key);
    },
    size: () => map.size,
  };
}

// The one memory of this page.
export const scrollMemory = createScrollMemory();

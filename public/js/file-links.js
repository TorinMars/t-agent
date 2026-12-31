// Links to files that were uploaded to the bucket and are now also kept on a computer ("Old links" in docs/design/upload-local.md): what the
// page shows or opens points at the local copy. Stored text is never changed. One helper for every place: `TAFileLinks.local(url)`, used by
// OpenLink and by the observer below for every link and picture that comes into the page (chat, file viewer, Markdown, notes, mind maps,
// tasks). The list of copies comes from GET /api/files/links; a link without a copy stays as it is.
const TAFileLinks = (() => {
  const KEY = /^\d{4}-\d{2}-\d{2}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\.[a-z0-9]{1,10})?$/;
  const PARTS = 'a[href], img[src], video[src], audio[src], source[src]';
  const REFRESH_MS = 60_000;
  let bases = [];
  let files = new Map(); // key -> signed query ('' for a file just uploaded)
  let readAt = 0;
  let reading = null;
  let observer = null;

  const keyOfPath = path => (path.startsWith('/files/') && KEY.test(path.slice(7)) ? path.slice(7) : null);
  function keyOf(url) {
    let parsed;
    try { parsed = new URL(url); } catch { return null; }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const own = keyOfPath(parsed.pathname);
    if (own && files.has(own)) return own;
    const plain = `${parsed.origin}${parsed.pathname}`; // an old signature is not part of the name
    for (const base of bases) {
      if (!plain.startsWith(base)) continue;
      let rest;
      try { rest = decodeURIComponent(plain.slice(base.length)); } catch { return null; }
      if (files.has(rest)) return rest;
    }
    return null;
  }
  // The address of the local copy of `url` on this page's own server, else `url` itself.
  function local(url, origin = location.origin) {
    if (typeof url !== 'string' || !files.size) return url;
    const key = keyOf(url);
    if (!key) return url;
    const query = files.get(key);
    // A link this computer just made carries its own valid signature.
    if (!query) return url;
    return `${origin}/files/${key}?${query}`;
  }
  const has = url => keyOf(url) !== null;

  function point(node) {
    if (node.closest('.xterm')) return;
    const name = node.tagName === 'A' ? 'href' : 'src';
    const value = node.getAttribute(name);
    if (!value) return;
    const next = local(value);
    if (next !== value) node.setAttribute(name, next);
  }
  function walk(node) {
    if (node.nodeType !== 1) return;
    if (node.matches(PARTS)) point(node);
    for (const part of node.querySelectorAll(PARTS)) point(part);
  }
  function watch() {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    if (!observer && files.size) {
      observer = new MutationObserver(records => {
        for (const record of records) {
          if (record.type === 'attributes') { if (record.target.matches(PARTS)) point(record.target); }
          else for (const node of record.addedNodes) walk(node);
        }
      });
      observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['href', 'src'] });
    }
    if (observer) walk(document.documentElement);
  }

  // `data`: the answer of GET /api/files/links.
  function load(data) {
    bases = [];
    for (const base of (data && data.bases) || []) {
      try { bases.push(new URL(base).href); } catch { /* an unusable address */ }
    }
    files = new Map(((data && data.files) || []).filter(item => KEY.test(item[0])));
    watch();
  }
  // A link the page just got for an upload: it is known to be a stored file.
  function add(url) {
    try {
      const key = keyOfPath(new URL(url).pathname);
      if (key && !files.has(key)) files.set(key, '');
    } catch { /* not an address */ }
  }
  // Reads the list again, at most once a minute unless `force`. A failed read keeps what is known.
  function refresh({ force = false } = {}) {
    if (reading || (!force && Date.now() - readAt < REFRESH_MS)) return reading;
    readAt = Date.now();
    reading = fetch('/api/files/links', { headers: { 'X-Requested-With': 'XMLHttpRequest' } })
      .then(response => (response.ok ? response.json() : null))
      .then(data => { if (data) load(data); })
      .catch(() => {})
      .finally(() => { reading = null; });
    return reading;
  }

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    refresh();
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  }
  return { local, has, load, add, refresh };
})();
if (typeof window !== 'undefined') window.TAFileLinks = TAFileLinks;
if (typeof module !== 'undefined' && module.exports) module.exports = TAFileLinks;

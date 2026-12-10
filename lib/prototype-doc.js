'use strict';
// The pure rules of Prototypes shared by the server (services/prototype.js), the page (scripts/h5-shell/Prototypes.jsx) and `tcli proto`
// (scripts/tcli-proto.js): the limits, the device sizes, the sandboxed document a screen is shown in, the links between screens and the screens
// folder (`<screen>.html`, `style.css`, `screens.json`). See "Prototypes" in docs/design/prototypes.md. No Node module, no DOM: it also runs in the browser.

const LIMITS = Object.freeze({
  screenHtmlBytes: 300 * 1024,
  cssBytes: 200 * 1024,
  screens: 40,
  prototypeBytes: 4 * 1024 * 1024, // the JSON of one prototype (its screens, css and comments)
  snapshots: 30, // versions kept per prototype, oldest dropped first
  snapshotBytes: 40 * 1024 * 1024, // all the snapshots of one prototype together
  prototypes: 200,
  titleChars: 120,
  descriptionChars: 1000,
  screenNameChars: 80,
  messageChars: 300,
  comments: 500,
  commentChars: 2000,
  replies: 50,
});

// The sizes a screen is drawn at (CSS pixels, portrait for the phone and the tablet; Rotate swaps them).
const DEVICES = Object.freeze({
  phone: { width: 390, height: 844, label: 'Phone' },
  tablet: { width: 820, height: 1180, label: 'Tablet' },
  desktop: { width: 1440, height: 900, label: 'Desktop' },
});
const DEVICE_NAMES = Object.freeze(Object.keys(DEVICES));

const SCREEN_ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const PROTOTYPE_ID = /^pr-[a-z0-9]{10}$/;

// What a screen may load: nothing from the network, images and fonts only as data: URLs. The page puts this in every srcdoc ("The sandbox and the
// CSP" in docs/design/prototypes.md). form-action and base-uri are not covered by default-src, so they are named.
const CSP = "default-src 'none'; style-src 'unsafe-inline' data:; img-src data: blob:; font-src data:; script-src 'unsafe-inline'; media-src data:; form-action 'none'; base-uri 'none'";

// The script the page adds to every screen. A click on [data-go="<screen>"] or a link href="#go:<screen>" tells the parent to show that screen,
// [data-back] asks for a step back, every other link click is cancelled and a form cannot submit. In comment mode (the parent sends
// { type: 'tagent-proto-mode', comment: true }) a click reports its place as fractions of the document (x of the width, y of the whole height) and does
// nothing else; the size and the scroll position are reported too, so the parent can put the pins on the right place. The parent can also ask the screen to scroll
// to a fraction of its scrollable height ({ type: 'tagent-proto-scroll', fraction }: the compare view keeps two screens scrolled together). ES5 on purpose.
const BRIDGE = `(function () {
  var parentWindow = window.parent;
  var comment = false;
  function post(message) { try { parentWindow.postMessage(message, '*'); } catch (error) { /* no parent */ } }
  function docHeight() { return Math.max(document.documentElement.scrollHeight, window.innerHeight, 1); }
  var queued = false;
  function report() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(function () {
      queued = false;
      post({ type: 'tagent-proto-meta', scrollY: window.scrollY || 0, height: docHeight(), width: Math.max(window.innerWidth, 1), viewHeight: window.innerHeight });
    });
  }
  window.addEventListener('message', function (event) {
    if (event.source !== parentWindow || !event.data) return;
    if (event.data.type === 'tagent-proto-scroll') {
      var fraction = Number(event.data.fraction);
      if (isFinite(fraction)) window.scrollTo(0, Math.max(0, docHeight() - window.innerHeight) * Math.min(1, Math.max(0, fraction)));
      return;
    }
    if (event.data.type !== 'tagent-proto-mode') return;
    comment = event.data.comment === true;
    document.documentElement.style.cursor = comment ? 'crosshair' : '';
  });
  document.addEventListener('click', function (event) {
    var start = event.target && event.target.nodeType === 1 ? event.target : event.target && event.target.parentElement;
    if (comment) {
      event.preventDefault();
      event.stopPropagation();
      post({ type: 'tagent-proto-click', x: Math.min(1, Math.max(0, event.clientX / Math.max(window.innerWidth, 1))), y: Math.min(1, Math.max(0, ((window.scrollY || 0) + event.clientY) / docHeight())) });
      return;
    }
    if (!start || !start.closest) return;
    var go = start.closest('[data-go]');
    if (go) { event.preventDefault(); post({ type: 'tagent-proto-go', screen: String(go.getAttribute('data-go') || '') }); return; }
    if (start.closest('[data-back]')) { event.preventDefault(); post({ type: 'tagent-proto-back' }); return; }
    var link = start.closest('a');
    if (link) {
      event.preventDefault();
      var match = /^#go:([a-z0-9_-]{1,40})$/.exec(link.getAttribute('href') || '');
      if (match) post({ type: 'tagent-proto-go', screen: match[1] });
    }
  }, true);
  document.addEventListener('submit', function (event) { event.preventDefault(); }, true);
  window.addEventListener('scroll', report, { passive: true });
  window.addEventListener('resize', report);
  window.addEventListener('load', report);
  if (window.ResizeObserver) new ResizeObserver(report).observe(document.documentElement);
  report();
})();`;

const escapeText = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;');

// A <meta http-equiv="refresh"> would send the frame to another address; a screen has no use for it.
const REFRESH_META = /<meta\b[^>]*\bhttp-equiv\s*=\s*["']?\s*refresh\b[^>]*>/gi;
// A </script> in the shared css or in the bridge cannot happen (both are ours or inside <style>), but a </style> in the css would end the style early.
const STYLE_END = /<\/style/gi;

// The document a screen is drawn from (iframe srcdoc): our head first (the CSP, so it holds before anything of the screen is read), then the shared css,
// then the screen's own markup, then the bridge. The screen may be a fragment or a whole document: a <head>, <html> or <body> tag inside the body of
// our document only merges its attributes, and its <style>, <meta> and <title> elements keep working.
function srcdocOf({ html = '', css = '', comment = false } = {}) {
  const body = String(html).replace(REFRESH_META, '');
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${escapeText(CSP).replace(/"/g, '&quot;')}">`
    + '<meta name="viewport" content="width=device-width, initial-scale=1">'
    + `<style>${String(css).replace(STYLE_END, '<\\/style')}</style></head><body${comment ? ' data-tagent-comment="1"' : ''}>${body}<script>${BRIDGE}</script></body></html>`;
}

// The screens a screen links to, in the order they first appear: data-go="<id>" and href="#go:<id>". Parsed from the text (never run); ids that are not
// screen ids are left out.
const GO_ATTRIBUTE = /\bdata-go\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`=]+))/gi;
const GO_HREF = /\bhref\s*=\s*(?:"#go:([^"]*)"|'#go:([^']*)'|#go:([^\s"'<>`=]+))/gi;
function goTargets(html) {
  const text = typeof html === 'string' ? html : '';
  const found = [];
  for (const pattern of [GO_ATTRIBUTE, GO_HREF]) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(text))) {
      const id = String(match[1] !== undefined ? match[1] : match[2] !== undefined ? match[2] : match[3] || '').trim();
      if (SCREEN_ID.test(id)) found.push({ index: match.index, id });
    }
  }
  found.sort((a, b) => a.index - b.index);
  return [...new Set(found.map(entry => entry.id))];
}

// The text of <title> (entities of the few kinds a title has decoded), or ''.
function titleOf(html) {
  const match = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(typeof html === 'string' ? html : '');
  if (!match) return '';
  return match[1].replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim();
}

// A screen id from a file name: `Settings Page.html` -> `settings-page`. '' when nothing is left.
function screenIdOf(fileName) {
  const base = String(fileName || '').replace(/^.*[\\/]/, '').replace(/\.html?$/i, '');
  return base.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+|[-_]+$/g, '').slice(0, 40);
}

const byteLength = text => {
  if (typeof Buffer !== 'undefined') return Buffer.byteLength(text, 'utf8');
  return new TextEncoder().encode(text).length;
};

class FolderError extends Error {}

// The push body of a screens folder. `files`: { '<name>.html': text, 'style.css': text, 'screens.json': text } (the file names only, no folders).
//   screens.json (optional): { "start": "home", "screens": [{ "id": "home", "name": "Home" }, ...] } or just the array. It sets the order and the names;
//   a screen it does not list goes after the listed ones, in file name order; a listed screen without a file is an error.
//   The name of a screen: screens.json, else its <title>, else its id.
// Returns { screens: [{ id, name, html }], css, start? }. Throws FolderError with a sentence for the person or the model.
function screensFromFiles(files, { start = '' } = {}) {
  const names = Object.keys(files || {});
  const pages = names.filter(name => /\.html?$/i.test(name)).sort((a, b) => a.localeCompare(b));
  const byId = new Map();
  for (const name of pages) {
    const id = screenIdOf(name);
    if (!SCREEN_ID.test(id)) throw new FolderError(`The file name "${name}" does not make a screen id (letters, digits, - and _; at most 40 characters)`);
    if (byId.has(id)) throw new FolderError(`Two files make the screen id "${id}": ${byId.get(id).file} and ${name}`);
    byId.set(id, { file: name, html: String(files[name]) });
  }
  let order = [];
  let titles = {};
  let first = '';
  if (typeof files['screens.json'] === 'string') {
    let parsed;
    try { parsed = JSON.parse(files['screens.json']); } catch { throw new FolderError('screens.json is not valid JSON'); }
    const list = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.screens) ? parsed.screens : null;
    if (!list) throw new FolderError('screens.json needs a "screens" array: [{ "id": "home", "name": "Home" }]');
    if (parsed && !Array.isArray(parsed) && typeof parsed.start === 'string') first = parsed.start;
    for (const entry of list) {
      const id = typeof entry === 'string' ? entry : entry && typeof entry === 'object' ? entry.id : '';
      if (typeof id !== 'string' || !byId.has(id)) throw new FolderError(`screens.json names the screen "${String(id)}", which has no file (${String(id)}.html)`);
      if (!order.includes(id)) order.push(id);
      if (entry && typeof entry === 'object' && typeof entry.name === 'string' && entry.name.trim()) titles[id] = entry.name.trim();
    }
  }
  for (const id of byId.keys()) if (!order.includes(id)) order.push(id);
  if (!order.length) throw new FolderError('The folder has no .html file: one file is one screen (home.html, settings.html ...)');
  const screens = order.map(id => ({ id, name: (titles[id] || titleOf(byId.get(id).html) || id).slice(0, LIMITS.screenNameChars), html: byId.get(id).html }));
  const wanted = start || first;
  if (wanted && !byId.has(wanted)) throw new FolderError(`The start screen "${wanted}" is not one of the screens: ${order.join(', ')}`);
  const css = typeof files['style.css'] === 'string' ? files['style.css'] : '';
  return { screens, css, ...(wanted ? { start: wanted } : {}) };
}

// The files `tcli proto pull` writes for a prototype (the same layout `screensFromFiles` reads): { files: { '<id>.html': text, 'style.css': text, 'screens.json': text } }.
function filesFromPrototype(prototype) {
  const files = {};
  for (const screen of prototype.screens || []) files[`${screen.id}.html`] = screen.html;
  if (prototype.css) files['style.css'] = prototype.css;
  files['screens.json'] = `${JSON.stringify({ start: prototype.start, screens: (prototype.screens || []).map(screen => ({ id: screen.id, name: screen.name })) }, null, 2)}\n`;
  return files;
}

module.exports = { LIMITS, DEVICES, DEVICE_NAMES, SCREEN_ID, PROTOTYPE_ID, CSP, BRIDGE, srcdocOf, goTargets, titleOf, screenIdOf, screensFromFiles, filesFromPrototype, FolderError, byteLength };

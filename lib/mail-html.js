'use strict';
// The HTML of a message of the mail reader ("The HTML of a message" in docs/design/mail.md). Message HTML is untrusted: it is cleaned here on the server
// (the second line of defence) and then drawn by the page in a sandboxed iframe (the first: `sandbox` without scripts, forms or same origin, and a CSP that
// allows no script, no network except the images the person chose to load, no form, no base). Pure: no Node module and no DOM, so the page shares it.

// Tags that stay. Everything else loses its tag and keeps its text; `script`, `iframe`, `object`, `embed`, `applet`, `noscript`, `template`, `svg`
// and `math` lose their content as well.
const KEEP = new Set(('a abbr address article aside b big blockquote body br caption center cite code col colgroup dd del details dfn div dl dt em figcaption figure font footer h1 h2 h3 h4 h5 h6 header hr i img ins kbd li main mark nav ol p pre q s samp section small span strike strong sub summary sup table tbody td tfoot th thead tr tt u ul var wbr style').split(' '));
const DROP_WITH_CONTENT = /<(script|iframe|object|embed|applet|noscript|template|svg|math|title|textarea|select|button)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi;
const ATTRS = new Set(('align alt bgcolor border cellpadding cellspacing class color colspan dir face height href id lang name nowrap rel rowspan size span src start style summary target title type valign width').split(' '));
const VOID = new Set(['br', 'col', 'hr', 'img', 'wbr']);
const SAFE_LINK = /^(?:https?:|mailto:|tel:|#)/i;
const SAFE_IMAGE_DATA = /^data:image\/(?:png|jpe?g|gif|webp|bmp|x-icon);/i;
const REMOTE = /^(?:https?:)?\/\//i;

const escapeAttr = value => String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const decodeEntities = value => String(value).replace(/&#x([0-9a-f]+);?/gi, (all, hex) => String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff))).replace(/&#(\d+);?/g, (all, dec) => String.fromCodePoint(Math.min(Number(dec), 0x10ffff))).replace(/&colon;/gi, ':').replace(/&tab;/gi, '\t').replace(/&newline;/gi, '\n').replace(/&amp;/gi, '&');
// The characters a browser ignores inside a URL scheme ("java\tscript:") are removed before the scheme is looked at.
const plainUrl = value => decodeEntities(value).replace(/[\u0000-\u0020\u007f-\u009f\u200b-\u200f\u2028\u2029\ufeff]+/g, '');

// CSS: no import, no expression, no script URL, no behaviour; `url(` of a remote image is counted (the CSP of the frame decides if it loads).
function cleanCss(css, state) {
  let text = String(css).replace(/\/\*[\s\S]*?\*\//g, '').replace(/@import[^;]*;?/gi, '').replace(/expression\s*\(/gi, 'blocked(').replace(/-moz-binding\s*:[^;}]*/gi, '').replace(/behavior\s*:[^;}]*/gi, '');
  text = text.replace(/url\(\s*(['"]?)([\s\S]*?)\1\s*\)/gi, (all, quote, url) => {
    const plain = plainUrl(url);
    if (/^javascript:|^vbscript:/i.test(plain)) return 'url()';
    if (REMOTE.test(plain)) state.remote += 1;
    return all;
  });
  return text.replace(/<\/?style/gi, '');
}

function attributesOf(source) {
  const out = [];
  const pattern = /([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = pattern.exec(source))) {
    const name = match[1].toLowerCase();
    const value = match[2] !== undefined ? match[2] : (match[3] !== undefined ? match[3] : (match[4] !== undefined ? match[4] : ''));
    out.push([name, value]);
  }
  return out;
}

// sanitize(html, { cids }) -> { html, remoteImages }
//   cids: { <content id>: 'data:image/png;base64,...' } the inline images of the message the caller decided to inline; a cid: reference without one is dropped.
//   remoteImages: how many images (img src, background images and url() in styles) would load from the network: the page asks the person before it allows them.
function sanitize(input, { cids = {} } = {}) {
  const state = { remote: 0 };
  let source = String(input == null ? '' : input).replace(/<!--[\s\S]*?(?:-->|$)/g, '').replace(/<![^>]*>/g, '').replace(/<\?[\s\S]*?\?>/g, '');
  source = source.replace(DROP_WITH_CONTENT, '');
  const pieces = [];
  let styleOpen = false;
  const tag = /<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/g;
  let last = 0;
  let match;
  while ((match = tag.exec(source))) {
    const before = source.slice(last, match.index);
    pieces.push(styleOpen ? cleanCss(before, state) : before.replace(/</g, '&lt;'));
    last = tag.lastIndex;
    const closing = Boolean(match[1]);
    const name = match[2].toLowerCase();
    if (!KEEP.has(name)) continue;
    if (name === 'body') continue;
    if (name === 'style') { pieces.push(closing ? '</style>' : '<style>'); styleOpen = !closing; continue; }
    if (closing) { if (!VOID.has(name)) pieces.push(`</${name}>`); continue; }
    const kept = [];
    let imageSource = null;
    for (const [attr, raw] of attributesOf(match[3])) {
      if (attr.startsWith('on') || !ATTRS.has(attr)) {
        if (attr === 'background' && name !== 'img') { const url = plainUrl(raw); if (REMOTE.test(url)) state.remote += 1; }
        continue;
      }
      if (attr === 'href') {
        if (name !== 'a') continue;
        if (!SAFE_LINK.test(plainUrl(raw))) continue;
        kept.push(`href="${escapeAttr(decodeEntities(raw).trim())}"`);
      } else if (attr === 'src') {
        if (name !== 'img') continue;
        imageSource = decodeEntities(raw).trim();
      } else if (attr === 'style') kept.push(`style="${escapeAttr(cleanCss(decodeEntities(raw), state))}"`);
      else if (attr === 'target' || attr === 'rel') continue;
      else kept.push(`${attr}="${escapeAttr(decodeEntities(raw))}"`);
    }
    if (name === 'img') {
      const plain = plainUrl(imageSource || '');
      let url = null;
      if (/^cid:/i.test(plain)) {
        const wanted = decodeURIComponent(plain.slice(4).replace(/^<|>$/g, ''));
        url = cids[wanted] || null;
      } else if (SAFE_IMAGE_DATA.test(plain)) url = plain;
      else if (REMOTE.test(plain)) { url = plain.startsWith('//') ? `https:${plain}` : plain; state.remote += 1; }
      if (!url) continue;
      kept.push(`src="${escapeAttr(url)}"`, 'referrerpolicy="no-referrer"');
    }
    if (name === 'a') kept.push('target="_blank"', 'rel="noopener noreferrer"');
    pieces.push(`<${name}${kept.length ? ` ${kept.join(' ')}` : ''}>`);
  }
  const tail = source.slice(last);
  pieces.push(styleOpen ? cleanCss(tail, state) : tail.replace(/</g, '&lt;'));
  return { html: pieces.join(''), remoteImages: state.remote };
}

// The document an iframe shows (srcdoc). `images`: the person chose to load the images of this message. The CSP is the first thing in it.
const CSP_BASE = "default-src 'none'; style-src 'unsafe-inline'; font-src data:; media-src 'none'; script-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'";
// `look` is for a message that has text only: it is drawn in the page's own background and text colours and font. An HTML message keeps the white sheet its
// colours were made for.
const CSS_VALUE = /^[#a-zA-Z0-9(),.%'" _-]{1,240}$/;
function frameDocument(html, { images = false, look = null } = {}) {
  const csp = `${CSP_BASE}; img-src ${images ? 'data: https: http:' : 'data:'}`;
  const style = 'html,body{margin:0;padding:0}body{padding:12px;font:14px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#202124;background:#fff;word-wrap:break-word;overflow-wrap:anywhere}img{max-width:100%;height:auto}pre{white-space:pre-wrap}blockquote{margin:8px 0;padding-left:12px;border-left:3px solid #ccc;color:#555}a{color:#1a56c9}';
  const own = look && [look.background, look.color, look.link, look.font].every(value => CSS_VALUE.test(value || ''))
    ? `:root{color-scheme:${look.scheme === 'light' ? 'light' : 'dark'}}body{background:${look.background};color:${look.color};font-family:${look.font}}a{color:${look.link}}blockquote{color:inherit;opacity:.8}${Number.isInteger(look.maxWidth) ? `body{max-width:${look.maxWidth}px}` : ''}` : '';
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="referrer" content="no-referrer"><base target="_blank"><style>${style}${own}</style></head><body>${html}</body></html>`;
}
// The sandbox attribute of the iframe: links may open a new tab; nothing else (no scripts, no forms, no same origin, no top navigation).
const FRAME_SANDBOX = 'allow-popups allow-popups-to-escape-sandbox';

// A message that has text only: the HTML of it (for a person who prefers the reading view to be the same) -- escaped, with links.
function textToHtml(text) {
  const escaped = String(text == null ? '' : text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<div style="white-space:pre-wrap">${escaped.replace(/\bhttps?:\/\/[^\s<>"]+/g, url => `<a href="${url.replace(/[.,;:!?)]+$/, '')}" target="_blank" rel="noopener noreferrer">${url.replace(/[.,;:!?)]+$/, '')}</a>${url.match(/[.,;:!?)]+$/) ? url.match(/[.,;:!?)]+$/)[0] : ''}`)}</div>`;
}

module.exports = { sanitize, frameDocument, textToHtml, FRAME_SANDBOX, CSP_BASE };

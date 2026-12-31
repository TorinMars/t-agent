'use strict';
// Reading an RSS 2.0, Atom or RDF feed ("Parsing" in docs/design/news.md). Pure: bytes in, plain items out. The parser expands no entity at all
// (`processEntities: false`), so a document's own DTD cannot grow; the few entities a feed uses are decoded here, and CDATA is taken as it is.
const { XMLParser } = require('fast-xml-parser');

const MAX_ITEMS = 2000;
const MAX_CONTENT_CHARS = 200 * 1000;
const MAX_TEXT_CHARS = 600;
const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', ndash: '\u2013', mdash: '\u2014', hellip: '\u2026', lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201c', rdquo: '\u201d',
  copy: '\u00a9', reg: '\u00ae', trade: '\u2122', middot: '\u00b7', bull: '\u2022', laquo: '\u00ab', raquo: '\u00bb', deg: '\u00b0', times: '\u00d7', euro: '\u20ac', pound: '\u00a3',
};

const decodeEntities = text => String(text).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, name) => {
  if (name[0] === '#') {
    const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : all;
  }
  return Object.prototype.hasOwnProperty.call(NAMED, name.toLowerCase()) ? NAMED[name.toLowerCase()] : all;
});

// The raw inside of an element (stop node): the CDATA parts literally, the rest with its entities decoded.
function unwrap(raw) {
  return String(raw).split(/(<!\[CDATA\[[\s\S]*?\]\]>)/).map(part => (part.startsWith('<![CDATA[') ? part.slice(9, -3) : decodeEntities(part.replace(/<!--[\s\S]*?-->/g, '')))).join('');
}

const list = value => (value === undefined || value === null ? [] : Array.isArray(value) ? value : [value]);
const first = value => list(value)[0];
const rawOf = node => {
  const value = first(node);
  if (value === undefined || value === null) return '';
  return typeof value === 'object' ? String(value['#text'] ?? '') : String(value);
};
// A field that is HTML: an Atom `type="xhtml"` element already holds markup.
function htmlOf(node) {
  const value = first(node);
  const text = rawOf(value);
  const out = value && typeof value === 'object' && value['@type'] === 'xhtml' ? text : unwrap(text);
  return out.trim().slice(0, MAX_CONTENT_CHARS);
}
// A field that is plain text: no tags, one line; an entity that was encoded twice is decoded too.
const plainOf = node => decodeEntities(unwrap(rawOf(node)).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT_CHARS);
// An element read by the parser itself (not a stop node).
const textOf = node => decodeEntities(rawOf(node)).replace(/\s+/g, ' ').trim();

// An address made absolute against the feed's or the item's; only http and https are kept.
function absolute(value, base) {
  const text = String(value || '').trim();
  if (!text) return '';
  try {
    const url = new URL(text, base);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : '';
  } catch { return ''; }
}
const absolutizeHtml = (html, base) => (base ? html.replace(/(\s(?:src|href)\s*=\s*)(["'])(?![a-z][a-z0-9+.-]*:|#)([^"'<>]*)\2/gi, (all, start, quote, url) => {
  const full = absolute(url, base);
  return full ? `${start}${quote}${full.replace(/["']/g, encodeURIComponent)}${quote}` : all;
}) : html);

const dateOf = node => {
  const time = Date.parse(textOf(node));
  return Number.isFinite(time) && time > 0 ? time : null;
};

// Atom `link`: the one with rel=alternate (or none).
function atomLink(links, base) {
  const all = list(links).filter(link => link && typeof link === 'object');
  const chosen = all.find(link => (!link['@rel'] || link['@rel'] === 'alternate') && /html/i.test(link['@type'] || 'html')) || all.find(link => !link['@rel'] || link['@rel'] === 'alternate');
  return chosen ? absolute(decodeEntities(chosen['@href']), base) : '';
}

const parser = new XMLParser({
  ignoreAttributes: false, attributeNamePrefix: '@', parseTagValue: false, parseAttributeValue: false, processEntities: false, ignoreDeclaration: true, ignorePiTags: true,
  stopNodes: ['*.title', '*.description', '*.content', '*.summary', '*.content:encoded'], maxNestedTags: 200,
});

function itemOf(node, kind, base) {
  const atom = kind === 'atom';
  let url = atom ? atomLink(node.link, base) : absolute(textOf(node.link), base);
  const guidText = textOf(atom ? node.id : node.guid);
  // An RSS guid that is an address stands for a missing link, unless it says it is not one.
  if (!url && !atom && /^https?:\/\//i.test(guidText) && !(first(node.guid) && first(node.guid)['@isPermaLink'] === 'false')) url = absolute(guidText, base);
  const itemBase = url || base;
  const summary = absolutizeHtml(htmlOf(atom ? node.summary : node.description), itemBase);
  const content = absolutizeHtml(htmlOf(atom ? node.content : node['content:encoded']), itemBase);
  const author = atom ? textOf(first(node.author) && first(node.author).name) : textOf(node['dc:creator'] ?? node.author);
  const title = plainOf(node.title) || plainOf(atom ? node.summary : node.description).slice(0, 120) || url;
  const guid = (guidText || (node['@rdf:about'] ? String(node['@rdf:about']) : '') || url || title).slice(0, 1000);
  const published = atom ? (dateOf(node.published) ?? dateOf(node.updated)) : (dateOf(node.pubDate) ?? dateOf(node['dc:date']) ?? dateOf(node.date));
  return guid && title ? { guid, url, title, author: author.slice(0, 200), published, summary, content } : null;
}

// The bytes as text: the charset of the answer, else of the XML declaration, else UTF-8.
function decodeBytes(buffer, contentType = '') {
  const header = /charset\s*=\s*"?([\w.:-]+)/i.exec(contentType);
  const declared = /<\?xml[^>]*encoding\s*=\s*["']([\w.:-]+)["']/i.exec(buffer.subarray(0, 200).toString('latin1'));
  for (const label of [header && header[1], declared && declared[1]]) {
    if (!label) continue;
    try { return new TextDecoder(label).decode(buffer); } catch { /* an unknown name */ }
  }
  return new TextDecoder('utf-8').decode(buffer);
}

class FeedError extends Error {
  constructor() { super('This address did not answer with an RSS or Atom feed'); this.name = 'FeedError'; this.code = 'NEWS_NOT_A_FEED'; }
}

// parseFeed(text, address) -> { title, items: [{ guid, url, title, author, published (ms or null), summary (HTML), content (HTML) }] }
function parseFeed(text, base) {
  let doc;
  try { doc = parser.parse(String(text).replace(/^\uFEFF/, '').replace(/<!DOCTYPE[^[>]*(\[[\s\S]*?\])?\s*>/i, '')); } catch { throw new FeedError(); }
  const rss = first(doc.rss);
  const atom = first(doc.feed);
  const rdf = first(doc['rdf:RDF']);
  let kind;
  let head;
  let nodes;
  if (rss && first(rss.channel) !== undefined) { kind = 'rss'; head = first(rss.channel); nodes = list(head.item); }
  else if (atom !== undefined) { kind = 'atom'; head = atom || {}; nodes = list(head.entry); }
  else if (rdf) { kind = 'rss'; head = first(rdf.channel) || {}; nodes = list(rdf.item); }
  else throw new FeedError();
  const items = [];
  const seen = new Set();
  for (const node of nodes.slice(0, MAX_ITEMS)) {
    if (!node || typeof node !== 'object') continue;
    const item = itemOf(node, kind, base);
    if (item && !seen.has(item.guid)) { seen.add(item.guid); items.push(item); }
  }
  return { title: plainOf(head.title).slice(0, 100), items };
}

module.exports = { parseFeed, decodeBytes, decodeEntities, FeedError, MAX_ITEMS, MAX_CONTENT_CHARS };

'use strict';
// What a comment on a prototype is about ("A comment's anchor" in docs/design/prototypes.md): the element that was tapped, the place inside it and how the
// screen was scrolled, besides the fractions of the screen (`x`, `y`) every comment has. Shared by the script inside every screen (ANCHOR_BRIDGE: it makes an
// anchor at the tap, finds its element again, and says where it is now), the server and the page (readAnchor: what may be stored) and `tcli proto comments`
// (describeAnchor: the anchor in words). No Node module, no DOM outside ANCHOR_BRIDGE.

const ANCHOR = Object.freeze({
  bytes: 16 * 1024, // the JSON of an anchor that is sent; what is kept is far smaller
  path: 300, // characters of a path
  depth: 10, // steps of a path
  text: 120, // the element's text, its surroundings, the heading above it
  name: 80, // `button.primary`, as in the source
  at: 80, // the words under the finger inside a long text
  scrolls: 6,
  pixels: 1000000,
});

// A path is a CSS selector of a small kind only: steps joined by " > ", each an id, one of the data names below, or a tag with its place among its kind.
const MARK_NAMES = ['data-name', 'data-id', 'data-key', 'data-testid', 'data-screen', 'data-go'];
const MARK_VALUE = '[^"\\\\<>\\u0000-\\u001f\\u007f-\\u009f]{1,60}';
const STEP = `(?:#[A-Za-z][\\w-]{0,60}|\\[(?:${MARK_NAMES.join('|')})="${MARK_VALUE}"\\]|[a-z][a-z0-9-]{0,40}(?::nth-of-type\\([1-9]\\d{0,4}\\))?)`;
const PATH = new RegExp(`^${STEP}(?: > ${STEP}){0,${ANCHOR.depth - 1}}$`);
const TAG = /^[a-z][a-z0-9-]{0,40}$/;

class AnchorError extends Error {}

// One line without control characters, at most `max` long, never half a character. The bridge has the same function: a text that was stored compares equal.
function cleanText(value, max) {
  const cut = String(value).replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, ' ').trim().slice(0, max);
  return cut.replace(/[\ud800-\udbff]$/, '').trim();
}

// The anchor as it is kept, from what a screen (untrusted) or a client sent; throws AnchorError with a sentence. Unknown keys are dropped, texts cut, numbers
// held to a range. undefined and null: no anchor (undefined).
function readAnchor(value) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) throw new AnchorError('The anchor of the comment is not an object');
  let size;
  try { size = JSON.stringify(value).length; } catch { throw new AnchorError('The anchor of the comment is not valid'); }
  if (size > ANCHOR.bytes) throw new AnchorError('The anchor of the comment is too large');
  const path = (input, name) => {
    if (input === undefined || input === '') return '';
    if (typeof input !== 'string' || input.length > ANCHOR.path || !PATH.test(input)) throw new AnchorError(`The ${name} of the anchor is not a path to an element`);
    return input;
  };
  const text = (input, max, name) => {
    if (input === undefined) return '';
    if (typeof input !== 'string') throw new AnchorError(`The ${name} of the anchor is text`);
    return cleanText(input, max);
  };
  const number = (input, name, low, high) => {
    if (typeof input !== 'number' || !Number.isFinite(input)) throw new AnchorError(`The ${name} of the anchor is a number`);
    return Math.min(high, Math.max(low, input));
  };
  const pixels = (input, name, low = 0) => Math.round(number(input, name, low, ANCHOR.pixels));
  const fraction = (input, name) => Math.round(number(input, name, 0, 1) * 10000) / 10000;
  if (typeof value.tag !== 'string' || !TAG.test(value.tag)) throw new AnchorError('The tag of the anchor is not an element name');
  const out = { path: path(value.path, 'path'), tag: value.tag, name: text(value.name, ANCHOR.name, 'name') || value.tag, text: text(value.text, ANCHOR.text, 'text') };
  if (typeof value.role === 'string' && /^[a-z]{1,30}$/.test(value.role)) out.role = value.role;
  if (value.whole === true) out.whole = true;
  if (value.only === true) out.only = true;
  if (value.apart === true) out.apart = true;
  for (const [name, max] of [['around', ANCHOR.text], ['near', ANCHOR.text], ['at', ANCHOR.at]]) {
    const clean = text(value[name], max, name);
    if (clean) out[name] = clean;
  }
  out.ox = fraction(value.ox, 'offset');
  out.oy = fraction(value.oy, 'offset');
  const scrolls = value.scrolls === undefined ? [] : value.scrolls;
  if (!Array.isArray(scrolls)) throw new AnchorError('The scroll state of the anchor is a list');
  out.scrolls = scrolls.slice(0, ANCHOR.scrolls).map(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new AnchorError('The scroll state of the anchor is not valid');
    const at = path(entry.path, 'scroll path');
    return {
      path: at, name: text(entry.name, ANCHOR.name, 'scroll name') || at || 'a box',
      top: pixels(entry.top, 'scroll position'), left: pixels(entry.left, 'scroll position', -ANCHOR.pixels), // negative: right to left
      height: pixels(entry.height, 'scroll size'), width: pixels(entry.width, 'scroll size'), viewHeight: pixels(entry.viewHeight, 'scroll size'), viewWidth: pixels(entry.viewWidth, 'scroll size'),
    };
  });
  if (value.frame !== undefined) {
    if (!value.frame || typeof value.frame !== 'object') throw new AnchorError('The frame of the anchor is not valid');
    out.frame = { width: Math.round(number(value.frame.width, 'frame', 1, 20000)), height: Math.round(number(value.frame.height, 'frame', 1, 20000)) };
  }
  return out;
}

// The anchor in words, one fact a line, for the agent that reads the comment. `device`: { width, height } of the comment's device (another frame is named: rotated).
function describeAnchor(anchor, device = null) {
  if (!anchor || typeof anchor !== 'object') return [];
  const lines = [`on <${anchor.name}>${anchor.text ? ` "${anchor.text}"` : ''}${anchor.path ? `  at ${anchor.path}` : ''}`];
  if (anchor.at) lines.push(`the words tapped: "${anchor.at}"`);
  if (anchor.near) lines.push(`under "${anchor.near}"`);
  for (const scroll of anchor.scrolls || []) {
    const where = scroll.path === 'html' ? 'the screen' : scroll.name;
    if (scroll.top) lines.push(`scrolled ${scroll.top} px in ${where} (${scroll.height} px of content, ${scroll.viewHeight} px in sight)`);
    if (scroll.left) lines.push(`scrolled ${Math.abs(scroll.left)} px sideways in ${where} (${scroll.width} px of content, ${scroll.viewWidth} px in sight)`);
  }
  if (anchor.frame && device && (anchor.frame.width !== device.width || anchor.frame.height !== device.height)) lines.push(`in a frame of ${anchor.frame.width} x ${anchor.frame.height}`);
  return lines;
}

// Part of the script inside every screen (BRIDGE of lib/prototype-doc.js, whose `post`, `element` and `docHeight` it uses). ES5 on purpose; no backtick in it.
//   makeAnchor(target, x, y): the anchor of a tap, sent with tagent-proto-click.
//   { type: 'tagent-proto-pins', pins: [{ id, anchor, same }] } from the page: the comments that are drawn now (`same`: made on the version that is shown). Until
//   the list is empty again the screen reports where they are, at most once a frame and only when something changed: { type: 'tagent-proto-places', places:
//   [{ id, state, x, y, dir }] } in its viewport's px. `state`: on (in sight), out (scrolled out of a box: x, y is the point at that box's edge, dir the way to it),
//   hidden (the element is there but not drawn), gone (nothing matches).
//   { type: 'tagent-proto-show', id, anchor, y, restore }: scrolls to the place and answers tagent-proto-shown { id }.
const ANCHOR_BRIDGE = String.raw`
  var MARK_NAMES = ${JSON.stringify(MARK_NAMES)};
  var MARK_VALUE = /^${MARK_VALUE}$/;
  var NO_TEXT = /^(script|style|title|template|noscript)$/i;
  function clean(value, max) {
    var cut = String(value == null ? '' : value).replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, ' ').trim().slice(0, max);
    return cut.replace(/[\ud800-\udbff]$/, '').trim();
  }
  function tagOf(el) { return el.tagName.toLowerCase(); }
  function styleOf(el) { return window.getComputedStyle(el); }
  function isDrawn(el) { return el.getClientRects().length > 0 && styleOf(el).visibility !== 'hidden'; }
  // The text inside an element (without 'skip'), read only as far as it is needed.
  function textOf(el, skip) {
    var out = '';
    var left = 2000;
    (function read(node) {
      for (var child = node.firstChild; child && left > 0 && out.length < ${ANCHOR.text}; child = child.nextSibling) {
        left -= 1;
        if (child === skip) continue;
        if (child.nodeType === 3) { var part = clean(child.nodeValue, 1000); if (part) out += (out ? ' ' : '') + part; }
        else if (child.nodeType === 1 && !NO_TEXT.test(child.tagName)) read(child);
      }
    })(el);
    return clean(out, ${ANCHOR.text});
  }
  function ownText(el) {
    var out = '';
    for (var child = el.firstChild; child; child = child.nextSibling) if (child.nodeType === 3) out += child.nodeValue + ' ';
    return clean(out, ${ANCHOR.text});
  }
  // The fingerprint: the tag, the role and the text (its own; else its label; else what is inside it: 'whole').
  function printOf(el) {
    var text = NO_TEXT.test(el.tagName) ? '' : /^textarea$/i.test(el.tagName) ? '' : ownText(el);
    var names = ['placeholder', 'aria-label', 'alt', 'title'];
    for (var i = 0; !text && i < names.length; i += 1) text = clean(el.getAttribute(names[i]), ${ANCHOR.text});
    var whole = false;
    if (!text) { text = textOf(el, null); whole = Boolean(text); }
    var role = String(el.getAttribute('role') || '');
    return { tag: tagOf(el), role: /^[a-z]{1,30}$/.test(role) ? role : '', text: text, whole: whole };
  }
  function samePrint(print, anchor) { return print.tag === anchor.tag && print.role === (anchor.role || '') && print.text === (anchor.text || '') && print.whole === (anchor.whole === true); }
  // The text around it: of the nearest ancestor that has any besides the element's own. It tells the "Edit" of one row from the "Edit" of the next.
  function aroundOf(el) {
    for (var up = el.parentElement; up && up !== document.documentElement; up = up.parentElement) { var text = textOf(up, el); if (text) return text; }
    return '';
  }
  // Do its surroundings tell it from every other element of its tag? Those of a name in a list of rows with the same button in each do not.
  function isApart(el, around) {
    if (!around) return false;
    var all = document.getElementsByTagName(tagOf(el));
    if (all.length > 1000) return false;
    for (var i = 0; i < all.length; i += 1) if (all[i] !== el && !all[i].contains(el) && !el.contains(all[i]) && aroundOf(all[i]) === around) return false;
    return true;
  }
  function nameOf(el) {
    var out = tagOf(el);
    var classes = String(el.getAttribute('class') || '').split(/\s+/);
    for (var i = 0, n = 0; i < classes.length && n < 3; i += 1) if (/^[\w-]+$/.test(classes[i])) { out += '.' + classes[i]; n += 1; }
    return clean(out, ${ANCHOR.name});
  }
  function find(path) { if (!path) return []; try { return document.querySelectorAll(path); } catch (error) { return []; } }
  // A name that is only once in the screen: its id or one of the data names.
  function nameStep(el) {
    var id = el.getAttribute('id') || '';
    if (/^[A-Za-z][\w-]{0,60}$/.test(id) && find('#' + id).length === 1) return '#' + id;
    for (var i = 0; i < MARK_NAMES.length; i += 1) {
      var value = el.getAttribute(MARK_NAMES[i]) || '';
      var step = '[' + MARK_NAMES[i] + '="' + value + '"]';
      if (MARK_VALUE.test(value) && find(step).length === 1) return step;
    }
    return '';
  }
  function pathOf(el) {
    var steps = [];
    for (var up = el; up && steps.length < ${ANCHOR.depth}; up = up.parentElement) {
      var named = nameStep(up);
      var tag = tagOf(up);
      if (named || up === document.body || up === document.documentElement) { steps.unshift(named || tag); break; }
      if (!/^[a-z][a-z0-9-]{0,40}$/.test(tag)) return '';
      var place = 1;
      var alone = true;
      var next;
      for (next = up.previousElementSibling; next; next = next.previousElementSibling) if (next.tagName === up.tagName) place += 1;
      for (next = up.nextElementSibling; alone && place === 1 && next; next = next.nextElementSibling) if (next.tagName === up.tagName) alone = false;
      steps.unshift(place > 1 || !alone ? tag + ':nth-of-type(' + place + ')' : tag);
    }
    while (steps.length && steps.join(' > ').length > ${ANCHOR.path}) steps.shift();
    return steps.join(' > ');
  }

  // ---- Boxes. The screen may draw a scaled phone of its own, so a box's px are multiplied by how large it is drawn.
  function factor(el, rect) { return el.offsetWidth ? rect.width / el.offsetWidth || 1 : 1; }
  function scrollsBy(style, axis) { return /^(auto|scroll)$/.test(style['overflow' + axis]); }
  function isScroller(el) {
    if (el === document.documentElement || (el === document.body && !rootClips())) return false;
    var style = styleOf(el);
    return scrollsBy(style, 'X') || scrollsBy(style, 'Y');
  }
  // The overflow of <body> belongs to the window, unless <html> has one of its own.
  function rootClips() { var style = styleOf(document.documentElement); return clips(style); }
  function clips(style) { return (style.overflowX || 'visible') !== 'visible' || (style.overflowY || 'visible') !== 'visible'; }
  function insideOf(el) { // the part of a box in which its content is seen
    var rect = el.getBoundingClientRect();
    var k = factor(el, rect);
    var left = rect.left + (el.clientLeft || 0) * k;
    var top = rect.top + (el.clientTop || 0) * k;
    return { left: left, top: top, right: left + el.clientWidth * k, bottom: top + el.clientHeight * k, k: k };
  }
  // The box an offset is a part of: the element's; for one that scrolls itself (a tap on its own background) all of its content, which moves with the scroll.
  function boxOf(el) {
    var rect = el.getBoundingClientRect();
    if (!isScroller(el)) return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    var inside = insideOf(el);
    return { left: inside.left - el.scrollLeft * inside.k, top: inside.top - el.scrollTop * inside.k, width: el.scrollWidth * inside.k, height: el.scrollHeight * inside.k };
  }
  // The boxes that cut the element off, the nearest first: [{ el, x, y }] (x, y: it can be scrolled that way). 'fixed' on the list: the window does not scroll it.
  function boxesOf(el) {
    var out = [];
    var add = function (box) { var style = styleOf(box); if (clips(style)) out.push({ el: box, x: scrollsBy(style, 'X'), y: scrollsBy(style, 'Y') }); };
    if (isScroller(el)) add(el);
    var position = styleOf(el).position;
    var root = rootClips();
    for (var up = el.parentElement; up && up !== document.documentElement; up = up.parentElement) {
      var style = styleOf(up);
      var holds = Boolean(style.transform) && style.transform !== 'none';
      if (!holds && (position === 'fixed' || (position === 'absolute' && style.position === 'static'))) continue;
      position = style.position;
      if (up !== document.body || root) add(up);
    }
    out.fixed = position === 'fixed';
    return out;
  }
  function pointOf(el, anchor) { var box = boxOf(el); return { x: box.left + box.width * anchor.ox, y: box.top + box.height * anchor.oy }; }
  function rootHides(axis) {
    var name = 'overflow' + axis;
    var own = styleOf(document.documentElement)[name];
    return /^(hidden|clip)$/.test((own || 'visible') !== 'visible' ? own : document.body ? styleOf(document.body)[name] : '');
  }
  function clamp(value, low, high) { return Math.max(low, Math.min(high, value)); }
  function pinPlaceOf(el, anchor) {
    if (!isDrawn(el)) return { state: 'hidden' };
    var real = pointOf(el, anchor);
    var x = real.x;
    var y = real.y;
    var dir = ''; // the way out of the outermost box it is out of: at whose edge the arrow is
    var pull = function (left, top, right, bottom) {
      var toX = clamp(x, left, right);
      var toY = clamp(y, top, bottom);
      dir = Math.abs(x - toX) > Math.abs(y - toY) ? (x < toX ? 'left' : 'right') : y < toY ? 'up' : 'down';
      x = toX;
      y = toY;
    };
    var boxes = boxesOf(el);
    for (var i = 0; i < boxes.length; i += 1) {
      var inside = insideOf(boxes[i].el);
      var offX = x < inside.left - 1 || x > inside.right + 1;
      var offY = y < inside.top - 1 || y > inside.bottom + 1;
      if ((offX && !boxes[i].x) || (offY && !boxes[i].y)) return { state: 'hidden' };
      if (offX || offY) pull(inside.left, inside.top, inside.right, inside.bottom);
    }
    var width = window.innerWidth;
    var height = window.innerHeight;
    var pastX = x < -1 || x > width + 1;
    var pastY = y < -1 || y > height + 1;
    if (pastX || pastY) {
      var page = document.documentElement;
      var toX = (window.scrollX || 0) + x;
      var toY = (window.scrollY || 0) + y;
      if (boxes.fixed || (pastX && (rootHides('X') || toX < -1 || toX > page.scrollWidth + 1)) || (pastY && (rootHides('Y') || toY < -1 || toY > docHeight() + 1))) return { state: 'hidden' };
      pull(0, 0, width, height);
    }
    var round = function (value) { return Math.round(value * 10) / 10; };
    var place = { state: dir ? 'out' : 'on', x: round(x), y: round(y) };
    if (dir) place.dir = dir;
    return place;
  }

  // ---- Making an anchor
  function headingAbove(el) {
    if (el.labels && el.labels[0]) return textOf(el.labels[0], el);
    var list = document.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"],legend,label,caption,summary');
    for (var i = list.length - 1; i >= 0; i -= 1) {
      if (list[i].contains(el) || !(list[i].compareDocumentPosition(el) & 4) || !isDrawn(list[i])) continue;
      var text = textOf(list[i], null);
      if (text) return text;
    }
    return '';
  }
  // The words under the finger, when the element holds more text than its fingerprint (a whole log in one <pre>).
  function wordsAt(el, x, y) {
    try {
      var node = null;
      var at = 0;
      if (document.caretPositionFromPoint) { var caret = document.caretPositionFromPoint(x, y); if (caret) { node = caret.offsetNode; at = caret.offset; } }
      else if (document.caretRangeFromPoint) { var range = document.caretRangeFromPoint(x, y); if (range) { node = range.startContainer; at = range.startOffset; } }
      if (!node || node.nodeType !== 3 || !el.contains(node) || node.nodeValue.trim().length <= ${ANCHOR.text}) return '';
      var text = node.nodeValue;
      var from = Math.max(text.lastIndexOf('\n', at - 1) + 1, at - ${ANCHOR.at / 2});
      var end = text.indexOf('\n', at);
      return clean(text.slice(from, Math.min(end < 0 ? text.length : end, from + ${ANCHOR.at})), ${ANCHOR.at});
    } catch (error) { return ''; }
  }
  function scrollState(path, name, height, width, viewHeight, viewWidth, top, left) {
    return { path: path, name: name, top: Math.round(top), left: Math.round(left), height: Math.round(height), width: Math.round(width), viewHeight: Math.round(viewHeight), viewWidth: Math.round(viewWidth) };
  }
  function scrollsOf(el) {
    var out = [];
    var boxes = boxesOf(el);
    for (var i = 0; i < boxes.length && out.length < ${ANCHOR.scrolls - 1}; i += 1) {
      var box = boxes[i].el;
      if ((!boxes[i].x && !boxes[i].y && !box.scrollTop && !box.scrollLeft) || (box.scrollHeight <= box.clientHeight + 1 && box.scrollWidth <= box.clientWidth + 1)) continue;
      out.push(scrollState(pathOf(box), nameOf(box), box.scrollHeight, box.scrollWidth, box.clientHeight, box.clientWidth, box.scrollTop, box.scrollLeft));
    }
    var page = document.documentElement;
    if (docHeight() > window.innerHeight + 1 || page.scrollWidth > window.innerWidth + 1) out.push(scrollState('html', 'html', docHeight(), page.scrollWidth, window.innerHeight, window.innerWidth, window.scrollY || 0, window.scrollX || 0));
    return out;
  }
  function makeAnchor(target, x, y) {
    try {
      var el = element(target);
      for (var up = el; up; up = up.parentElement) if (/^svg$/i.test(up.tagName)) el = up; // a drawing is one thing
      if (!el || el === document.documentElement) el = document.body;
      if (!el || !/^[a-z][a-z0-9-]{0,40}$/.test(tagOf(el))) return null;
      var anchor = printOf(el);
      anchor.path = pathOf(el);
      anchor.name = nameOf(el);
      anchor.only = twinsOf(anchor, {}).length === 1;
      anchor.around = aroundOf(el);
      anchor.apart = isApart(el, anchor.around);
      anchor.near = headingAbove(el);
      anchor.at = wordsAt(el, x, y);
      var box = boxOf(el);
      var part = function (value, start, size) { return size > 0 ? Math.round(clamp((value - start) / size, 0, 1) * 10000) / 10000 : 0; };
      anchor.ox = part(x, box.left, box.width);
      anchor.oy = part(y, box.top, box.height);
      anchor.scrolls = scrollsOf(el);
      anchor.frame = { width: window.innerWidth, height: window.innerHeight };
      return anchor;
    } catch (error) { return null; } // the fractions still say where
  }

  // ---- Finding it again. Of the three things known (the path, the text, what is around it) two have to agree; a name of its own (an id) or a text that was
  // and is the only one of its kind is enough. Else nothing is found: a pin that says "uncertain" is better than one on the wrong element.
  // The drawn elements with the same fingerprint. 'index': the fingerprints of one look round, by tag.
  function twinsOf(anchor, index) {
    if (!Object.prototype.hasOwnProperty.call(index, anchor.tag)) {
      var all = document.getElementsByTagName(anchor.tag);
      var made = index[anchor.tag] = {};
      for (var i = 0; i < all.length && i < 4000; i += 1) { var print = printOf(all[i]); var key = [print.role, print.whole, print.text].join('|'); (made['k' + key] = made['k' + key] || []).push(all[i]); }
    }
    var list = index[anchor.tag]['k' + [anchor.role || '', anchor.whole === true, anchor.text || ''].join('|')] || [];
    var out = [];
    for (var n = 0; n < list.length && n < 200; n += 1) {
      if (!isDrawn(list[n])) continue;
      if (out.length && out[out.length - 1].contains(list[n])) out[out.length - 1] = list[n]; // a box around the same text
      else out.push(list[n]);
    }
    return out;
  }
  function locate(anchor, same, index) {
    var around = anchor.around || '';
    var hits = find(anchor.path);
    if (hits.length === 1 && /^[#\[][^>]*$/.test(anchor.path)) return hits[0];
    for (var i = 0; i < hits.length && i < 50; i += 1) if (samePrint(printOf(hits[i]), anchor) && aroundOf(hits[i]) === around) return hits[i];
    var twins = twinsOf(anchor, index);
    var close = [];
    for (var n = 0; n < twins.length; n += 1) if (aroundOf(twins[n]) === around) close.push(twins[n]);
    if (close.length === 1) return close[0];
    if (anchor.text && anchor.only && twins.length === 1) return twins[0];
    if (hits.length === 1 && tagOf(hits[0]) === anchor.tag) {
      var alike = aroundOf(hits[0]) === around;
      if (alike && (around ? anchor.apart && isApart(hits[0], around) : same)) return hits[0]; // its text changed in its place
      if (same && anchor.path.indexOf(':nth') < 0 && samePrint(printOf(hits[0]), anchor)) return hits[0]; // no row of a list: another state of the same version
    }
    return null;
  }
  // One that is there but not drawn (the phone's bar on a computer's layout): the only drawn one of its kind takes its place.
  function seek(anchor, same, index) {
    var el = locate(anchor, same, index);
    if (el && !isDrawn(el) && anchor.text) { var twins = twinsOf(anchor, index); if (twins.length === 1) return twins[0]; }
    return el;
  }

  // ---- The pins the page draws now
  var pins = []; // [{ id, anchor, same, el, place }]
  var stale = true; // the content changed: look for the elements again
  var placesQueued = false;
  var lookedAt = 0;
  var lookLater = 0;
  var saidPlaces = '';
  var changes = null;
  var sizes = null;
  function placeSoon() { if (!pins.length || placesQueued) return; placesQueued = true; requestAnimationFrame(function () { placesQueued = false; placeNow(); }); }
  function look() {
    var index = {};
    stale = false;
    lookedAt = Date.now();
    if (sizes) sizes.disconnect();
    for (var i = 0; i < pins.length; i += 1) {
      pins[i].el = seek(pins[i].anchor, pins[i].same, index);
      if (pins[i].el && sizes) sizes.observe(pins[i].el);
    }
  }
  function placeNow(now) {
    if (!pins.length) return;
    if (stale) {
      if (now || Date.now() - lookedAt >= 200) look();
      else if (!lookLater) lookLater = setTimeout(function () { lookLater = 0; placeSoon(); }, 200); // a screen that is always changing: five looks a second at most
    }
    var places = [];
    for (var i = 0; i < pins.length; i += 1) {
      var pin = pins[i];
      if (!pin.el) pin.place = { state: 'gone' };
      else if (pin.el.isConnected !== false) pin.place = pinPlaceOf(pin.el, pin.anchor); // else it was drawn again: its last place until the next look
      var place = { id: pin.id };
      for (var key in pin.place) place[key] = pin.place[key];
      places.push(place);
    }
    var said = JSON.stringify(places);
    if (said === saidPlaces) return;
    saidPlaces = said;
    post({ type: 'tagent-proto-places', places: places });
  }
  function changed(records) {
    for (var i = 0; i < records.length && !stale; i += 1) if (records[i].type !== 'attributes' || /^(id|role|data-|aria-label|placeholder|alt|title)/.test(records[i].attributeName)) stale = true;
    placeSoon();
  }
  function follow(on) {
    if (on === Boolean(changes)) return;
    var set = on ? 'addEventListener' : 'removeEventListener';
    document[set]('scroll', placeSoon, true); // the scroll of every box in the screen, on its way down
    window[set]('resize', placeSoon);
    ['load', 'transitionend', 'animationend', 'input'].forEach(function (type) { document[set](type, placeSoon, true); });
    if (on) {
      changes = new MutationObserver(changed);
      changes.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true });
      if (window.ResizeObserver) sizes = new ResizeObserver(placeSoon);
    } else {
      changes.disconnect();
      if (sizes) sizes.disconnect();
      changes = sizes = null;
    }
  }
  function setPins(list) {
    pins = [];
    for (var i = 0; Array.isArray(list) && i < list.length && i < 501; i += 1) if (list[i] && list[i].anchor) pins.push({ id: String(list[i].id), anchor: list[i].anchor, same: list[i].same === true, el: null, place: { state: 'gone' } });
    stale = true;
    lookedAt = 0;
    saidPlaces = '';
    follow(pins.length > 0);
    placeSoon();
  }

  // ---- Showing one
  var ROOM = 24; // a pin needs this much to an edge
  function scrollBox(el, left, top) { try { el.scrollTo({ left: left, top: top, behavior: 'instant' }); } catch (error) { el.scrollLeft = left; el.scrollTop = top; } }
  // As it was at the tap: every box that still has the content it had.
  function restoreScrolls(anchor) {
    var list = Array.isArray(anchor.scrolls) ? anchor.scrolls : [];
    for (var i = 0; i < list.length; i += 1) {
      var state = list[i];
      if (state.path === 'html') { if (Math.abs(docHeight() - state.height) <= 2) scrollBox(window, state.left, state.top); continue; }
      var hits = find(state.path);
      if (hits.length === 1 && Math.abs(hits[0].scrollHeight - state.height) <= 2 && Math.abs(hits[0].scrollWidth - state.width) <= 2) scrollBox(hits[0], state.left, state.top);
    }
  }
  function bringIn(el, anchor) {
    var boxes = boxesOf(el);
    var toward = function (value, low, high) { var room = Math.min(ROOM, (high - low) / 4); return value < low + room || value > high - room ? value - (low + high) / 2 : 0; };
    for (var i = 0; i < boxes.length; i += 1) {
      var point = pointOf(el, anchor);
      var inside = insideOf(boxes[i].el);
      var dx = boxes[i].x ? toward(point.x, inside.left, inside.right) / inside.k : 0;
      var dy = boxes[i].y ? toward(point.y, inside.top, inside.bottom) / inside.k : 0;
      if (dx || dy) scrollBox(boxes[i].el, boxes[i].el.scrollLeft + dx, boxes[i].el.scrollTop + dy);
    }
    if (boxes.fixed) return;
    var last = pointOf(el, anchor);
    var byX = toward(last.x, 0, window.innerWidth);
    var byY = toward(last.y, 0, window.innerHeight);
    if (byX || byY) scrollBox(window, (window.scrollX || 0) + byX, (window.scrollY || 0) + byY);
  }
  function showPlace(data) {
    var anchor = data.anchor && typeof data.anchor === 'object' ? data.anchor : null;
    if (anchor && data.restore === true) restoreScrolls(anchor);
    var el = anchor ? seek(anchor, data.same === true, {}) : null;
    if (el && isDrawn(el)) bringIn(el, anchor);
    else {
      var at = (Number(data.y) || 0) * docHeight() - (window.scrollY || 0);
      if (at < ROOM || at > window.innerHeight - ROOM) scrollBox(window, window.scrollX || 0, (window.scrollY || 0) + at - window.innerHeight / 2);
    }
    // The answer goes after the scroll position and the places of this view.
    requestAnimationFrame(function () { stale = true; placeNow(true); report(); requestAnimationFrame(function () { post({ type: 'tagent-proto-shown', id: String(data.id) }); }); });
  }
`;

module.exports = { ANCHOR, ANCHOR_BRIDGE, AnchorError, readAnchor, describeAnchor, cleanText };

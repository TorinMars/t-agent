'use strict';
// The pure rules of Prototypes shared by the server (services/prototype.js), the page (scripts/h5-shell/Prototypes.jsx) and `tcli proto`
// (scripts/tcli-proto.js): the limits, the device sizes, the sandboxed document a screen is shown in, the links between screens and the screens
// folder (`<screen>.html`, `style.css`, `screens.json`). See "Prototypes" in docs/design/prototypes.md. No Node module, no DOM: it also runs in the browser.
const { ANCHOR_BRIDGE } = require('./prototype-anchor');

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

// A sideways swipe on the screen ("The page" in docs/design/prototypes.md): the bridge reports a drag as soon as the finger has moved SWIPE.slop px and went more
// sideways than up or down (dx is more than SWIPE.ratio times dy); the page decides what it does. The same numbers are the page's own for a touch on the stage
// around the frame (prototypes-model.mjs).
const SWIPE = Object.freeze({ slop: 10, ratio: 1.5, windowMs: 80 });

// The script the page adds to every screen. A click on [data-go="<screen>"] or a link href="#go:<screen>" tells the parent to show that screen,
// [data-back] asks for a step back, every other link click is cancelled and a form cannot submit. In comment mode (the parent sends
// { type: 'tagent-proto-mode', comment: true }) a click reports its place as fractions of the document (x of the width, y of the whole height) and does
// nothing else; the size and the scroll position are reported too, so the parent can put the pins on the right place. The parent can also ask the screen to scroll
// to a fraction of its scrollable height ({ type: 'tagent-proto-scroll', fraction }: the compare view keeps two screens scrolled together).
// The viewer also tells it { type: 'tagent-proto-mode', comment, swipe } and with swipe: true (off by default) a one-finger sideways drag is reported as
// { type: 'tagent-proto-swipe', phase: 'start' | 'move' | 'end' | 'cancel', dx, velocity } (dx and velocity in screen px and px/ms, positive to the right: from
// the touch's screenX, which does not move with the frame the page drags) and Left and Right keys as { type: 'tagent-proto-key', key }. A drag that starts in
// a box that scrolls sideways itself, in a range input or in a field is left alone. With canvas: true (the viewer's canvas) Ctrl/Cmd + wheel, a wheel nothing
// here can scroll with, Space, the zoom keys and a middle-button drag are reported as tagent-proto-canvas-wheel, -space, -key and -drag. With handles: true (the
// canvas's edit mode) the page draws the selection: the screen reports tagent-proto-canvas-box, -snap, -hover, -move and -nav. In edit mode a data-locked element is not reached by
// acting on the screen, and tagent-proto-edit-hover outlines the element the layers panel points at. Zoom and move ({ type: 'tagent-proto-zoom' }, off until the
// page says so, so `tcli proto shot` draws the same): see the section in the script. The element a comment is about, its pins and showing one
// (tagent-proto-pins, -places, -show, -shown): ANCHOR_BRIDGE of lib/prototype-anchor.js. ES5 on purpose.
const BRIDGE = `(function () {
  var parentWindow = window.parent;
  var comment = false;
  var swipe = false;
  var gesture = null;
  var SLOP = ${SWIPE.slop};
  var RATIO = ${SWIPE.ratio};
  var WINDOW = ${SWIPE.windowMs};
  function element(node) { return node && node.nodeType === 1 ? node : node && node.parentElement; }
  function isField(el) { return Boolean(el) && (Boolean(el.isContentEditable) || /^(input|textarea|select)$/i.test(el.tagName)); }
  // Does a touch that starts at \`el\` belong to something that moves sideways itself: a range input, a field, or a box that scrolls sideways?
  function ownsSideways(el) {
    for (el = element(el); el && el.nodeType === 1; el = el.parentElement) {
      if (isField(el)) return true;
      if (el.scrollWidth > el.clientWidth + 1) {
        var overflow = window.getComputedStyle(el).overflowX;
        if (overflow === 'auto' || overflow === 'scroll') return true;
      }
    }
    return false;
  }
  function speed(samples, now) {
    var recent = [];
    for (var i = 0; i < samples.length; i += 1) if (now - samples[i].t <= WINDOW) recent.push(samples[i]);
    if (recent.length < 2) return 0;
    var span = recent[recent.length - 1].t - recent[0].t;
    return span > 0 ? (recent[recent.length - 1].x - recent[0].x) / span : 0;
  }
  function touchOf(event, list) {
    for (var i = 0; i < list.length; i += 1) if (list[i].identifier === gesture.id) return list[i];
    return null;
  }
  // ---- Zoom and move ("Zoom and move" in docs/design/prototypes.md). The page scales this screen's frame; touches in here never reach it, so while the page
  // says zoom is on ({ type: 'tagent-proto-zoom', on, zoomed }) the fingers are reported as tagent-proto-touch (their place on the display and in this viewport;
  // the page does the arithmetic). While zoomed, or with two fingers down, this screen does not scroll by itself: the page moves the view and hands back what
  // the view cannot take ({ type: 'tagent-proto-zoom-scroll', dx, dy }). A range input keeps its own drag.
  var zoomOn = false;
  var zoomed = false;
  var sequence = null; // the touch that is on: { target, multi, moved, x, y }
  var swallow = false; // the click that would follow a drag of the view
  var carry = { x: 0, y: 0 }; // parts of a pixel not scrolled yet
  var HANDLED = 'a, button, input, textarea, select, label, summary, [data-go], [data-back], [onclick], [contenteditable], [role="button"], [role="link"], [role="tab"], [role="switch"], [role="checkbox"], [role="radio"], [role="menuitem"], [role="option"], [role="slider"]';
  function handlesTaps(el) {
    el = element(el);
    if (!el) return false;
    return Boolean(el.closest && el.closest(HANDLED)) || window.getComputedStyle(el).cursor === 'pointer';
  }
  function isRange(el) { el = element(el); return Boolean(el) && el.tagName === 'INPUT' && el.type === 'range'; }
  function touchAction() {
    var value = zoomOn ? (zoomed ? 'none' : swipe ? 'pan-y' : 'pan-x pan-y') : swipe ? 'pan-y pinch-zoom' : ''; // sideways belongs to the page, up and down still scroll
    document.documentElement.style.touchAction = value;
  }
  function fingersOf(list) {
    var out = [];
    for (var i = 0; i < list.length && out.length < 5; i += 1) if (!isRange(list[i].target)) out.push({ id: list[i].identifier, x: list[i].screenX, y: list[i].screenY, cx: list[i].clientX, cy: list[i].clientY });
    return out;
  }
  function zoomTouch(phase, event) {
    if (!zoomOn) return;
    var fingers = fingersOf(event.changedTouches);
    if (phase === 'start') {
      if (!sequence || event.touches.length === event.changedTouches.length) { // the first finger (or two at once)
        swallow = false;
        carry = { x: 0, y: 0 };
        var first = event.changedTouches[0];
        sequence = { target: element(event.target), multi: false, moved: false, x: first.screenX, y: first.screenY };
      }
      if (event.touches.length > 1) sequence.multi = true;
      if (event.touches.length > 1 && event.cancelable) event.preventDefault();
    } else if (phase === 'move') {
      var touch = event.touches[0];
      if (sequence && touch && Math.abs(touch.screenX - sequence.x) + Math.abs(touch.screenY - sequence.y) > SLOP) sequence.moved = true;
      if (fingers.length && (zoomed || (sequence && sequence.multi)) && event.cancelable) event.preventDefault();
    } else if (sequence && (sequence.multi || (zoomed && sequence.moved))) swallow = true;
    if (!fingers.length) return;
    var live = [];
    for (var i = 0; i < event.touches.length; i += 1) live.push(event.touches[i].identifier);
    post({ type: 'tagent-proto-touch', phase: phase, t: event.timeStamp, fingers: fingers, live: live, own: phase === 'start' && handlesTaps(event.target) });
  }
  document.addEventListener('touchstart', function (event) { zoomTouch('start', event); }, { passive: false });
  document.addEventListener('touchmove', function (event) { zoomTouch('move', event); }, { passive: false });
  document.addEventListener('touchend', function (event) { zoomTouch('end', event); }, { passive: false });
  document.addEventListener('touchcancel', function (event) { zoomTouch('cancel', event); }, { passive: false });
  // Scrolls what the finger is on: the nearest box with room in that direction, else the screen.
  function scrollRest(dx, dy) {
    var page = document.scrollingElement || document.documentElement;
    carry.x += dx;
    carry.y += dy;
    var by = { x: carry.x < 0 ? Math.ceil(carry.x) : Math.floor(carry.x), y: carry.y < 0 ? Math.ceil(carry.y) : Math.floor(carry.y) };
    carry.x -= by.x;
    carry.y -= by.y;
    var axes = ['x', 'y'];
    for (var i = 0; i < axes.length; i += 1) {
      var across = axes[i] === 'x';
      var move = by[axes[i]];
      if (!move) continue;
      var found = null;
      for (var el = sequence && sequence.target; el && el.nodeType === 1 && el !== document.body && el !== page; el = el.parentElement) {
        var overflow = window.getComputedStyle(el)[across ? 'overflowX' : 'overflowY'];
        var at = across ? el.scrollLeft : el.scrollTop;
        var max = across ? el.scrollWidth - el.clientWidth : el.scrollHeight - el.clientHeight;
        if ((overflow === 'auto' || overflow === 'scroll') && max > 0 && (move < 0 ? at > 0 : at < max - 1)) { found = el; break; }
      }
      (found || window).scrollBy({ left: across ? move : 0, top: across ? 0 : move, behavior: 'instant' });
    }
  }
  function endGesture(phase, dx, velocity) {
    if (gesture && gesture.mode === 'swipe') post({ type: 'tagent-proto-swipe', phase: phase, dx: dx || 0, velocity: velocity || 0 });
    gesture = null;
  }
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
  // ---- The place of a comment ("A comment's anchor" in docs/design/prototypes.md)
${ANCHOR_BRIDGE}
  // ---- Edit mode ("Editing in the page" in docs/design/prototype-editing.md): a tap selects an element (the one that carries data-tagent-eid), it is outlined,
  // and the page asks for changes to show. Nothing of this document goes back into the source: the page edits its own copy of the source.
  var edit = false;
  var selected = 0;
  var picked = []; // every selected element (the page's list); \`selected\` is the primary one
  var typing = null;
  var box = null;
  var tag = null;
  function byEid(eid) { return eid ? document.querySelector('[data-tagent-eid="' + Number(eid) + '"]') : null; }
  function eidOf(el) { return el ? Number(el.getAttribute('data-tagent-eid')) || 0 : 0; }
  function outline() {
    if (handles) queueBox();
    var el = edit && !handles ? byEid(selected) : null;
    if (!el || !el.getClientRects().length) { if (box) box.style.display = 'none'; return; }
    if (!box || !box.parentNode) {
      box = document.createElement('div');
      box.setAttribute('data-tagent-outline', '');
      box.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;box-sizing:border-box;border:2px solid #2196f3;border-radius:2px;margin:0;padding:0;';
      tag = document.createElement('div');
      tag.style.cssText = 'position:absolute;left:-2px;bottom:100%;max-width:240px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;background:#2196f3;color:#fff;font:600 11px/16px system-ui,sans-serif;padding:0 4px;';
      box.appendChild(tag);
      document.documentElement.appendChild(box);
    }
    var rect = el.getBoundingClientRect();
    box.style.display = 'block';
    box.style.left = rect.left + 'px';
    box.style.top = rect.top + 'px';
    box.style.width = rect.width + 'px';
    box.style.height = rect.height + 'px';
    var classes = String(el.getAttribute('class') || '').trim();
    tag.textContent = el.tagName.toLowerCase() + (classes ? '.' + classes.split(/\\s+/).join('.') : '');
    tag.style.bottom = rect.top < 16 ? 'auto' : '100%';
    tag.style.top = rect.top < 16 ? '0' : 'auto';
  }
  // The names the page's properties panel reads (scripts/h5-shell/prototype-properties.mjs has the same list).
  var COMPUTED = ['color', 'backgroundColor', 'fontSize', 'fontWeight', 'fontFamily', 'lineHeight', 'letterSpacing', 'textAlign', 'textDecorationLine', 'padding', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'margin', 'borderRadius', 'borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomRightRadius', 'borderBottomLeftRadius', 'borderWidth', 'borderStyle', 'borderColor', 'boxShadow', 'opacity', 'overflow', 'width', 'height', 'minWidth', 'minHeight', 'maxWidth', 'maxHeight', 'left', 'top', 'position', 'display', 'flexDirection', 'flexWrap', 'gap', 'justifyContent', 'alignItems', 'alignSelf'];
  function computedOf(el) {
    var style = window.getComputedStyle(el);
    var out = {};
    for (var i = 0; i < COMPUTED.length; i += 1) out[COMPUTED[i]] = String(style[COMPUTED[i]] || '').slice(0, 300);
    return out;
  }
  // What the panel needs of one selected element: its computed values, whether it takes elements, the direction of a flex parent, and its place.
  function factsOf(el) {
    var parent = el.parentElement ? window.getComputedStyle(el.parentElement) : null;
    var flow = parent && String(parent.display).indexOf('flex') >= 0 ? (String(parent.flexDirection).indexOf('column') === 0 ? 'column' : 'row') : '';
    var rect = el.getBoundingClientRect();
    var left = parseFloat(el.style.left);
    var top = parseFloat(el.style.top);
    return { eid: eidOf(el), computed: computedOf(el), container: isContainer(el) || Boolean(el.firstElementChild), flow: flow, rect: [rect.left, rect.top, rect.width, rect.height], left: isFinite(left) ? left : el.offsetLeft || 0, top: isFinite(top) ? top : el.offsetTop || 0 };
  }
  var reportQueued = false;
  // Several changes of one frame are reported once.
  function queueReport() { if (!reportQueued) { reportQueued = true; requestAnimationFrame(function () { reportQueued = false; reportSelected(undefined, true); }); } }
  // \`at\`: the point of the tap that selected it, for a page that was waiting to place something when the tap overtook its message.
  function reportSelected(at, more) {
    var el = byEid(selected);
    var all = [];
    for (var i = 0; el && i < picked.length && i < 200; i += 1) { var one = byEid(picked[i]); if (one) all.push(factsOf(one)); }
    post({ type: 'tagent-proto-edit-selected', eid: el ? selected : 0, computed: el ? computedOf(el) : {}, all: all, at: design && at ? at : undefined, echo: more || undefined });
  }
  function numbers(list) { var out = []; for (var i = 0; Array.isArray(list) && i < list.length && out.length < 200; i += 1) if (Number(list[i]) > 0) out.push(Number(list[i])); return out; }
  // \`from\`: the page's own message (its list, and the report says it is an answer); else a tap or a drag here, which selects one.
  function select(eid, at, from) {
    endTyping();
    selected = Number(eid) || 0;
    picked = from && from.eids ? numbers(from.eids) : selected ? [selected] : [];
    outline();
    reportSelected(at, Boolean(from));
    if (design) markDrag();
  }
  // ---- Locked elements (data-locked, "The layers panel" in docs/design/prototype-editing.md): acting on the screen reaches the nearest element that is not
  // inside one. View mode ignores the mark.
  function lockOf(el) { var found = null; for (var up = el; up && up.closest && (up = up.closest('[data-locked]')); up = up.parentElement) found = up; return found; }
  function reachable(el) { var lock = el ? lockOf(el) : null; return lock ? numbered(lock.parentElement) : el; }
  // The row of the layers panel under the pointer: a dashed outline, in the screen.
  var hinted = 0;
  var hint = null;
  function showHint() {
    var el = edit ? byEid(hinted) : null;
    if (!el || !el.getClientRects().length) { if (hint) hint.style.display = 'none'; return; }
    if (!hint || !hint.parentNode) {
      hint = document.createElement('div');
      hint.setAttribute('data-tagent-hover', '');
      document.documentElement.appendChild(hint);
    }
    var rect = el.getBoundingClientRect();
    hint.style.cssText = 'position:fixed;z-index:2147483646;pointer-events:none;box-sizing:border-box;margin:0;padding:0;border:2px dashed #2196f3;left:' + rect.left + 'px;top:' + rect.top + 'px;width:' + rect.width + 'px;height:' + rect.height + 'px;';
  }
  // ---- The design canvas: where something dragged or tapped would land (the screen knows its layout), and dragging an element of the screen. The page
  // edits its source; this screen only names elements by number, a side, and the place inside a box.
  var design = false;
  var placing = false;
  var freeing = false;
  var mark = null;
  var drag = null;
  var dragged = false;
  function markDrag() {
    var old = document.querySelectorAll('[data-tagent-drag]');
    for (var i = 0; i < old.length; i += 1) old[i].removeAttribute('data-tagent-drag');
    var el = design ? byEid(selected) : null;
    if (el && el !== document.body) el.setAttribute('data-tagent-drag', '');
  }
  function designStyle(on) {
    var sheet = document.querySelector('style[data-tagent-design]');
    if (on && !sheet) {
      sheet = document.createElement('style');
      sheet.setAttribute('data-tagent-design', '');
      sheet.textContent = 'html{-webkit-user-select:none;user-select:none}[contenteditable]{-webkit-user-select:text;user-select:text}[data-tagent-drag],[data-tagent-drag] *{touch-action:none!important}';
      document.head.appendChild(sheet);
    } else if (!on && sheet) sheet.parentNode.removeChild(sheet);
  }
  // A box that takes elements: the body, or a block that has element children or nothing at all (not one that only holds text).
  function isContainer(el) {
    if (el === document.body) return true;
    if (!/^(DIV|SECTION|MAIN|HEADER|FOOTER|NAV|ARTICLE|ASIDE|FORM|UL|OL|LI)$/.test(el.tagName)) return false;
    return el.children.length > 0 || !String(el.textContent || '').trim();
  }
  function sideways(el) {
    var style = el ? window.getComputedStyle(el) : null;
    if (!style) return false;
    if (style.display.indexOf('flex') >= 0) return style.flexDirection.indexOf('row') === 0;
    return style.display.indexOf('grid') >= 0 && columns(el, style);
  }
  // A grid is a row only when it lays its children out in more than one column: it has two tracks, and two children (when there are two) lie beside each other.
  function columns(el, style) {
    if (String(style.gridTemplateColumns).replace(/\\[[^\\]]*\\]/g, ' ').trim().split(/\\s+/).length < 2) return false;
    var boxes = [];
    for (var child = el.firstElementChild; child && boxes.length < 50; child = child.nextElementSibling) {
      var at = child.getBoundingClientRect();
      var position = window.getComputedStyle(child).position;
      if ((at.width || at.height) && position !== 'absolute' && position !== 'fixed') boxes.push(at);
    }
    if (boxes.length < 2) return true;
    for (var i = 0; i < boxes.length; i += 1) for (var j = 0; j < boxes.length; j += 1) if (boxes[j].left >= boxes[i].right - 1) return true;
    return false;
  }
  function numbered(el) { return el && el.closest ? el.closest('[data-tagent-eid]') : null; }
  // { el, position, rect, x, y, anchor } at a point of the viewport, or null where it cannot go. \`moving\`: the element that is dragged.
  function dropAt(x, y, free, moving) {
    var el = numbered(element(document.elementFromPoint(x, y))) || document.body;
    var lock = lockOf(el);
    if (lock) el = lock; // nothing goes into a locked element, only beside it
    if (moving && moving.contains(el)) return null;
    if (free) {
      while (el !== document.body && (!isContainer(el) || lockOf(el))) el = numbered(el.parentElement) || document.body;
      var box_ = el.getBoundingClientRect();
      return {
        el: el, position: 'inside', rect: box_, x: Math.round(x - box_.left - el.clientLeft + el.scrollLeft), y: Math.round(y - box_.top - el.clientTop + el.scrollTop),
        anchor: el !== document.body && window.getComputedStyle(el).position === 'static'
      };
    }
    var rect = el.getBoundingClientRect();
    var across = el !== document.body && sideways(el.parentElement);
    var along = across ? x - rect.left : y - rect.top;
    var size = across ? rect.width : rect.height;
    if (el !== document.body && (lock || !isContainer(el))) return { el: el, position: along < size / 2 ? 'before' : 'after', rect: rect, across: across };
    var edge = Math.min(10, size / 4);
    if (el !== document.body && (along < edge || along > size - edge)) return { el: el, position: along < edge ? 'before' : 'after', rect: rect, across: across };
    var wide = sideways(el);
    for (var child = el.firstElementChild; child; child = child.nextElementSibling) {
      if (child === moving || !child.hasAttribute('data-tagent-eid')) continue;
      var at = child.getBoundingClientRect();
      if (window.getComputedStyle(child).position === 'fixed' || (!at.width && !at.height)) continue;
      if (wide ? x < at.left + at.width / 2 : y < at.top + at.height / 2) return { el: child, position: 'before', rect: at, across: wide };
    }
    return { el: el, position: 'inside', rect: rect };
  }
  function showDrop(found) {
    if (!found) { if (mark) mark.style.display = 'none'; return; }
    if (!mark || !mark.parentNode) {
      mark = document.createElement('div');
      mark.setAttribute('data-tagent-drop', '');
      document.documentElement.appendChild(mark);
    }
    var rect = found.rect;
    var line = found.position !== 'inside';
    var after = found.position === 'after';
    var css = 'position:fixed;z-index:2147483647;pointer-events:none;box-sizing:border-box;margin:0;padding:0;';
    if (!line) css += 'border:2px dashed #2196f3;left:' + rect.left + 'px;top:' + rect.top + 'px;width:' + rect.width + 'px;height:' + Math.min(rect.height, window.innerHeight) + 'px;';
    else if (found.across) css += 'background:#2196f3;left:' + ((after ? rect.right : rect.left) - 2) + 'px;top:' + rect.top + 'px;width:4px;height:' + rect.height + 'px;';
    else css += 'background:#2196f3;left:' + rect.left + 'px;top:' + ((after ? rect.bottom : rect.top) - 2) + 'px;width:' + rect.width + 'px;height:4px;';
    mark.style.cssText = css;
    mark.setAttribute('data-tagent-drop', found.position);
  }
  function answer(found) {
    return found ? { eid: eidOf(found.el), position: found.position, x: found.x || 0, y: found.y || 0, anchor: found.anchor === true } : { eid: 0, position: 'none' };
  }
  function answerAt(x, y, free, drop) {
    if (y < 40) window.scrollBy(0, -12); else if (y > window.innerHeight - 40) window.scrollBy(0, 12);
    var found = dropAt(x, y, free, null);
    showDrop(drop ? null : found);
    var message = answer(found);
    message.type = 'tagent-proto-edit-drop-at';
    message.drop = drop;
    post(message);
  }
  function endDrag() { drag = null; showDrop(null); }
  document.addEventListener('pointerdown', function (event) {
    dragged = false;
    drag = null;
    if (!design || placing || typing || event.button !== 0) return;
    if (handles && (event.ctrlKey || event.metaKey)) return; // a marquee
    var el = numbered(element(event.target));
    if (!el || el === document.body) return;
    // With several selected, taking hold inside one of them takes hold of all.
    if (handles && picked.length > 1) for (var i = 0; i < picked.length; i += 1) { var held = byEid(picked[i]); if (held && held.contains(el)) el = held; }
    // A finger scrolls the screen; it moves only the element that is selected already.
    if (event.pointerType === 'touch') { el = byEid(selected); if (!el || el === document.body || !el.contains(event.target)) return; }
    if (lockOf(el)) return;
    // Several are dragged together: not when one of them is locked.
    if (handles && picked.indexOf(eidOf(el)) >= 0) for (var j = 0; j < picked.length; j += 1) if (lockOf(byEid(picked[j]))) return;
    drag = { el: el, id: event.pointerId, x: event.clientX, y: event.clientY, found: null, moving: false };
  }, true);
  document.addEventListener('pointermove', function (event) {
    if (design && placing && !drag) { showDrop(dropAt(event.clientX, event.clientY, freeing, null)); return; }
    if (!drag || event.pointerId !== drag.id) return;
    if (!drag.moving) {
      if (Math.abs(event.clientX - drag.x) < 6 && Math.abs(event.clientY - drag.y) < 6) return;
      drag.moving = true;
      if (eidOf(drag.el) !== selected && picked.indexOf(eidOf(drag.el)) < 0) select(eidOf(drag.el));
      try { document.documentElement.setPointerCapture(drag.id); } catch (error) { /* the pointer is gone */ }
      if (delegated(drag.el)) startMove();
    }
    if (drag.delegate) { postMove('move', event); return; }
    if (event.clientY < 40) window.scrollBy(0, -12); else if (event.clientY > window.innerHeight - 40) window.scrollBy(0, 12);
    drag.found = dropAt(event.clientX, event.clientY, freeing, drag.el);
    // Free position keeps the place where the element was taken hold of.
    if (drag.found && freeing) {
      var start = drag.el.getBoundingClientRect();
      drag.found.x -= Math.round(drag.x - start.left);
      drag.found.y -= Math.round(drag.y - start.top);
    }
    showDrop(drag.found);
    outline();
  }, true);
  document.addEventListener('pointerup', function (event) {
    if (!drag || event.pointerId !== drag.id) return;
    if (drag.moving) {
      dragged = true;
      if (drag.delegate) endMove(event);
      else if (drag.found) {
        var message = answer(drag.found);
        message.type = 'tagent-proto-edit-move';
        message.target = message.eid;
        message.eid = eidOf(drag.el);
        post(message);
      }
    }
    endDrag();
  }, true);
  document.addEventListener('pointercancel', function () { if (drag && drag.delegate) postMove('cancel'); endDrag(); }, true);
  document.addEventListener('dragstart', function (event) { if (edit) event.preventDefault(); }, true);
  // ---- The canvas ("The canvas" in docs/design/prototype-editing.md): while the page shows every screen on a board, the zoom wheel, Space, the zoom keys and
  // a middle-button drag belong to the board, not to this screen. A plain wheel still scrolls what can scroll here; what cannot moves the board.
  var canvas = false;
  var spaceDown = false;
  var panning = null;
  function scrolls(el, dx, dy) {
    var vertical = Math.abs(dy) >= Math.abs(dx);
    var page = document.scrollingElement || document.documentElement;
    for (el = element(el); el && el.nodeType === 1 && el !== document.body && el !== page; el = el.parentElement) {
      var overflow = window.getComputedStyle(el)[vertical ? 'overflowY' : 'overflowX'];
      if (overflow === 'auto' || overflow === 'scroll') {
        var at = vertical ? el.scrollTop : el.scrollLeft;
        var max = vertical ? el.scrollHeight - el.clientHeight : el.scrollWidth - el.clientWidth;
        if (max > 0 && (vertical ? (dy < 0 ? at > 0 : at < max - 1) : (dx < 0 ? at > 0 : at < max - 1))) return true;
      }
    }
    var top = vertical ? page.scrollTop : page.scrollLeft;
    var room = vertical ? page.scrollHeight - page.clientHeight : page.scrollWidth - page.clientWidth;
    return room > 0 && (vertical ? (dy < 0 ? top > 0 : top < room - 1) : (dx < 0 ? top > 0 : top < room - 1));
  }
  function canvasWheel(event) {
    var unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? window.innerHeight : 1;
    var dx = event.deltaX * unit;
    var dy = event.deltaY * unit;
    var zoom = event.ctrlKey || event.metaKey;
    if (!zoom && event.shiftKey && !dx) { dx = dy; dy = 0; }
    if (!zoom && scrolls(event.target, dx, dy)) return;
    event.preventDefault();
    post({ type: 'tagent-proto-canvas-wheel', x: event.clientX, y: event.clientY, dx: dx, dy: dy, zoom: zoom });
  }
  function canvasKeyOf(event) {
    if (event.ctrlKey || event.metaKey || event.altKey) return '';
    if (event.shiftKey && event.code === 'Digit1') return 'fit';
    if (event.shiftKey && event.code === 'Digit2') return 'one';
    if (event.shiftKey && event.code === 'Digit0') return 'real';
    return event.key === '+' || event.key === '=' ? 'in' : event.key === '-' || event.key === '_' ? 'out' : '';
  }
  function setSpace(down) {
    if (spaceDown === down) return;
    spaceDown = down;
    post({ type: 'tagent-proto-canvas-space', down: down });
  }
  document.addEventListener('keydown', function (event) {
    if (!canvas || typing || isField(element(event.target))) return;
    if (event.key === ' ') { event.preventDefault(); setSpace(true); return; }
    var key = canvasKeyOf(event);
    if (key) { event.preventDefault(); post({ type: 'tagent-proto-canvas-key', key: key }); }
  }, true);
  document.addEventListener('keyup', function (event) {
    if (spaceDown && event.key === ' ') { event.preventDefault(); setSpace(false); }
  }, true);
  document.addEventListener('mousedown', function (event) {
    if (!canvas || event.button !== 1) return;
    event.preventDefault();
    panning = { x: event.screenX, y: event.screenY };
  }, true);
  document.addEventListener('mousemove', function (event) {
    if (!panning) return;
    if (!(event.buttons & 4)) { panning = null; return; }
    post({ type: 'tagent-proto-canvas-drag', dx: event.screenX - panning.x, dy: event.screenY - panning.y });
    panning = { x: event.screenX, y: event.screenY };
  }, true);
  document.addEventListener('mouseup', function (event) { if (event.button === 1) panning = null; }, true);
  function setCanvas(on) {
    if (on === canvas) return;
    canvas = on;
    // Only while the canvas is on: a wheel listener that can cancel costs scroll speed.
    if (on) window.addEventListener('wheel', canvasWheel, { passive: false });
    else { window.removeEventListener('wheel', canvasWheel, { passive: false }); spaceDown = false; panning = null; }
  }
  // ---- Working on the screen ("Working on the screen" in docs/design/prototype-editing.md): with handles the page draws the selection itself, so this
  // screen only says where the selected element is, what is near it, what the pointer is over, how far a freely placed element is dragged and which key was
  // pressed. All of it is in this screen's own px.
  var handles = false;
  var boxQueued = false;
  var lastPointer = null;
  var lastHover = '';
  function rectList(rect) { return [rect.left, rect.top, rect.width, rect.height]; }
  function pixels(value) { return parseFloat(value) || 0; }
  function contentBox(el) {
    var at = el.getBoundingClientRect();
    var style = window.getComputedStyle(el);
    var left = pixels(style.borderLeftWidth) + pixels(style.paddingLeft);
    var top = pixels(style.borderTopWidth) + pixels(style.paddingTop);
    return [at.left + left, at.top + top, Math.max(0, at.width - left - pixels(style.borderRightWidth) - pixels(style.paddingRight)), Math.max(0, at.height - top - pixels(style.borderBottomWidth) - pixels(style.paddingBottom))];
  }
  function placeOf(el, style) {
    var left = parseFloat(el.style.left);
    var top = parseFloat(el.style.top);
    return { left: isFinite(left) ? left : el.offsetLeft - pixels(style.marginLeft), top: isFinite(top) ? top : el.offsetTop - pixels(style.marginTop) };
  }
  // [eid, left, top, width, height, padding and border outside width, outside height, inline, left and top as a free place].
  function item(el) {
    var style = window.getComputedStyle(el);
    var inner = style.boxSizing !== 'border-box';
    var place = placeOf(el, style);
    return [eidOf(el)].concat(rectList(el.getBoundingClientRect()), [
      inner ? pixels(style.paddingLeft) + pixels(style.paddingRight) + pixels(style.borderLeftWidth) + pixels(style.borderRightWidth) : 0,
      inner ? pixels(style.paddingTop) + pixels(style.paddingBottom) + pixels(style.borderTopWidth) + pixels(style.borderBottomWidth) : 0,
      style.display === 'inline' ? 1 : 0, place.left, place.top
    ]);
  }
  function itemsOf(list) { var out = []; for (var i = 0; i < list.length && i < 200; i += 1) { var el = byEid(list[i]); if (el) out.push(item(el)); } return out; }
  function postBox() {
    boxQueued = false;
    var el = handles ? byEid(selected) : null;
    if (!el) return;
    var one = item(el);
    post({
      type: 'tagent-proto-canvas-box', eid: selected, rect: one.slice(1, 5), parent: contentBox(el.parentElement || el), ex: one[5], ey: one[6], inline: one[7] === 1, left: one[8], top: one[9],
      items: picked.length > 1 ? itemsOf(picked) : [one]
    });
  }
  function queueBox() { if (!boxQueued) { boxQueued = true; requestAnimationFrame(postBox); } }
  // The rectangles a drag can line up with: the numbered siblings.
  function siblingRects(el) {
    var out = [];
    for (var node = el.parentElement ? el.parentElement.firstElementChild : null; node && out.length < 199; node = node.nextElementSibling) {
      if (node === el || !node.hasAttribute('data-tagent-eid') || picked.indexOf(eidOf(node)) >= 0) continue;
      var at = node.getBoundingClientRect();
      if (at.width || at.height) out.push(rectList(at));
    }
    return out;
  }
  function postHover(alt) {
    if (!handles) return;
    var el = lastPointer ? numbered(element(document.elementFromPoint(lastPointer.x, lastPointer.y))) : null;
    el = reachable(el);
    if (el && el === document.body) el = null;
    for (var i = 0; el && i < picked.length; i += 1) { var chosen = byEid(picked[i]); if (chosen && el.contains(chosen)) el = null; }
    var message = { type: 'tagent-proto-canvas-hover', eid: eidOf(el), rect: el ? rectList(el.getBoundingClientRect()) : null, alt: alt === true };
    var key = JSON.stringify(message);
    if (key === lastHover) return;
    lastHover = key;
    post(message);
  }
  // A freely placed element that is dragged with the Free position switch on: the page places it (it snaps), this screen says how far the pointer went.
  function delegated(el) {
    if (!handles || !freeing) return false;
    var list = picked.length > 1 ? picked : [eidOf(el)];
    for (var i = 0; i < list.length; i += 1) { var one = byEid(list[i]); if (!one || window.getComputedStyle(one).position !== 'absolute') return false; }
    return true;
  }
  function postMove(phase, event, more) {
    var message = more || {};
    message.type = 'tagent-proto-canvas-move';
    message.phase = phase;
    message.eid = eidOf(drag.el);
    message.dx = event ? event.clientX - drag.x : 0;
    message.dy = event ? event.clientY - drag.y : 0;
    message.alt = Boolean(event && event.altKey);
    post(message);
  }
  function startMove() {
    var place = placeOf(drag.el, window.getComputedStyle(drag.el));
    drag.delegate = true;
    postMove('start', null, { rect: rectList(drag.el.getBoundingClientRect()), rects: siblingRects(drag.el), parent: contentBox(drag.el.parentElement), left: place.left, top: place.top });
  }
  // Let go: in the same container the page's place counts; over another one it is a move like any other.
  function endMove(event) {
    var found = picked.length > 1 ? null : dropAt(event.clientX, event.clientY, true, drag.el); // several keep their containers
    if (found && found.el !== (numbered(drag.el.parentElement) || document.body)) {
      var start = drag.el.getBoundingClientRect();
      found.x -= Math.round(drag.x - start.left);
      found.y -= Math.round(drag.y - start.top);
      postMove('cancel');
      var message = answer(found);
      message.type = 'tagent-proto-edit-move';
      message.target = message.eid;
      message.eid = eidOf(drag.el);
      post(message);
    } else postMove('end', event);
  }
  // ---- The marquee: a drag that starts on the screen's own background, or anywhere with Cmd or Ctrl. The page draws it; this screen says which elements it
  // touches: the element children of the deepest element whose box holds the whole rectangle (the body at worst).
  var marquee = null;
  function marqueeItems(rect) {
    var holds = function (el) { var at = el.getBoundingClientRect(); return at.left <= rect[0] && at.top <= rect[1] && at.right >= rect[0] + rect[2] && at.bottom >= rect[1] + rect[3]; };
    var root = document.body;
    var next = root;
    while (next) {
      root = next;
      next = null;
      for (var child = root.firstElementChild; child && !next; child = child.nextElementSibling) if (child.hasAttribute('data-tagent-eid') && child.firstElementChild && holds(child)) next = child;
    }
    var out = [];
    for (var el = root.firstElementChild; el && out.length < 200; el = el.nextElementSibling) {
      if (!el.hasAttribute('data-tagent-eid') || (el.closest && el.closest('[data-locked]'))) continue;
      var at = el.getBoundingClientRect();
      if ((at.width || at.height) && at.left < rect[0] + rect[2] && at.right > rect[0] && at.top < rect[1] + rect[3] && at.bottom > rect[1]) out.push(item(el));
    }
    return out;
  }
  function postMarquee(phase, event) {
    var rect = [Math.min(marquee.x, event.clientX), Math.min(marquee.y, event.clientY), Math.abs(event.clientX - marquee.x), Math.abs(event.clientY - marquee.y)];
    post({ type: 'tagent-proto-canvas-marquee', phase: phase, rect: rect, items: marqueeItems(rect), shift: event.shiftKey });
  }
  function cancelMarquee() { if (marquee && marquee.on) post({ type: 'tagent-proto-canvas-marquee', phase: 'cancel' }); marquee = null; }
  document.addEventListener('pointerdown', function (event) {
    marquee = null;
    if (!handles || placing || typing || event.button !== 0 || event.pointerType === 'touch') return;
    var el = element(event.target);
    if (!(event.ctrlKey || event.metaKey || el === document.body || el === document.documentElement)) return;
    marquee = { x: event.clientX, y: event.clientY, id: event.pointerId, on: false };
  }, true);
  document.addEventListener('pointermove', function (event) {
    if (!marquee || event.pointerId !== marquee.id) return;
    if (!marquee.on) {
      if (Math.abs(event.clientX - marquee.x) <= 4 && Math.abs(event.clientY - marquee.y) <= 4) return;
      marquee.on = true;
      try { document.documentElement.setPointerCapture(marquee.id); } catch (error) { /* the pointer is gone */ }
    }
    postMarquee('move', event);
  }, true);
  document.addEventListener('pointerup', function (event) {
    if (!marquee || event.pointerId !== marquee.id) return;
    if (marquee.on) { dragged = true; postMarquee('end', event); }
    marquee = null;
  }, true);
  document.addEventListener('pointercancel', cancelMarquee, true);
  // With the page's selection, a drag or a Shift+click marks no text (typing in an element does).
  document.addEventListener('selectstart', function (event) { if (handles && !typing) event.preventDefault(); }, true);
  document.addEventListener('pointermove', function (event) {
    if (!handles) return;
    lastPointer = { x: event.clientX, y: event.clientY };
    postHover(event.altKey);
  }, true);
  document.addEventListener('pointerout', function (event) { if (handles && !event.relatedTarget) { lastPointer = null; postHover(event.altKey); } });
  document.addEventListener('keydown', function (event) {
    if (!handles) return;
    if (event.key === 'Alt') { event.preventDefault(); postHover(true); return; }
    if (drag && drag.delegate && event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); postMove('cancel'); dragged = true; endDrag(); return; }
    if (marquee && marquee.on && event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); dragged = true; cancelMarquee(); return; }
    if (typing || isField(element(event.target)) || event.altKey) return;
    var mod = event.metaKey || event.ctrlKey;
    var key = event.key;
    var command = mod && !event.shiftKey ? key.toLowerCase() : '';
    if (!selected && command !== 'a' && command !== 'v') return; // with nothing selected only select all and paste mean something
    if (!(/^Arrow(Up|Down|Left|Right)$/.test(key) || (!mod && (key === 'Enter' || key === 'Tab')) || /^[dacxv]$/.test(command))) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    post({ type: 'tagent-proto-canvas-nav', key: key, shift: event.shiftKey, mod: mod });
  }, true);
  document.addEventListener('keyup', function (event) { if (handles && event.key === 'Alt') { event.preventDefault(); postHover(false); } }, true);
  document.addEventListener('scroll', function () { if (handles) queueBox(); }, true);
  function textNode(el) {
    var found = [];
    for (var node = el.firstChild; node; node = node.nextSibling) if (node.nodeType === 3 && node.nodeValue.trim()) found.push(node);
    return found.length === 1 ? found[0] : null;
  }
  function applyText(el, text) {
    var node = textNode(el);
    if (node) node.nodeValue = /^\\s*/.exec(node.nodeValue)[0] + text + /\\s*$/.exec(node.nodeValue)[0];
    else if (!el.firstElementChild) el.textContent = text;
  }
  function startTyping(eid) {
    var el = byEid(eid);
    if (!edit || !el || el.firstElementChild || /^(input|textarea|select|img|body)$/i.test(el.tagName)) return;
    endTyping();
    typing = el;
    el.setAttribute('contenteditable', 'plaintext-only');
    if (el.contentEditable !== 'plaintext-only') el.setAttribute('contenteditable', 'true');
    el.focus();
    var range = document.createRange();
    range.selectNodeContents(el);
    var selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    post({ type: 'tagent-proto-edit-inline', eid: selected, active: true });
  }
  function endTyping() {
    if (!typing) return;
    var el = typing;
    typing = null;
    el.removeAttribute('contenteditable');
    el.blur();
    post({ type: 'tagent-proto-edit-inline', eid: eidOf(el), active: false });
  }
  // The whole source again (a structural change, undo): the body is drawn from it, without running its scripts again.
  function render(html) {
    endTyping();
    var parsed = new DOMParser().parseFromString(String(html), 'text/html');
    var body = document.body;
    if (!body || !parsed.body) return;
    var x = window.scrollX || 0;
    var y = window.scrollY || 0;
    var i;
    for (i = body.attributes.length - 1; i >= 0; i -= 1) body.removeAttribute(body.attributes[i].name);
    for (i = 0; i < parsed.body.attributes.length; i += 1) {
      try { body.setAttribute(parsed.body.attributes[i].name, parsed.body.attributes[i].value); } catch (error) { /* a half-typed attribute name */ }
    }
    body.innerHTML = parsed.head.innerHTML + parsed.body.innerHTML;
    window.scrollTo(x, y);
    report();
  }
  function editMessage(data) {
    if (data.type === 'tagent-proto-edit-hit') {
      if (data.end) showDrop(null); else answerAt(Number(data.x) || 0, Number(data.y) || 0, data.free === true, data.drop === true);
    } else if (data.type === 'tagent-proto-edit-place') {
      placing = data.active === true;
      freeing = data.free === true;
      if (placing) endTyping(); else showDrop(null);
    } else if (data.type === 'tagent-proto-edit-select') {
      select(data.eid, undefined, data);
      var target = byEid(selected);
      if (target && target.scrollIntoView && data.reveal) { target.scrollIntoView({ block: 'nearest', inline: 'nearest' }); outline(); }
    } else if (data.type === 'tagent-proto-edit-apply') {
      var el = byEid(data.eid);
      if (!el) return;
      if (typeof data.style === 'string') { if (data.style) el.setAttribute('style', data.style); else el.removeAttribute('style'); }
      if (typeof data.text === 'string' && el !== typing) applyText(el, data.text);
      outline(); queueReport(); report();
    } else if (data.type === 'tagent-proto-edit-render') { render(data.html); select(data.eid, undefined, data); }
    else if (data.type === 'tagent-proto-edit-marquee') {
      if (Array.isArray(data.rect)) post({ type: 'tagent-proto-canvas-picked', items: marqueeItems(data.rect.slice(0, 4).map(Number)), end: data.end === true });
    }
    else if (data.type === 'tagent-proto-edit-candidates') {
      var subject = byEid(data.eid);
      if (subject) post({ type: 'tagent-proto-canvas-snap', eid: eidOf(subject), rects: siblingRects(subject), parent: contentBox(subject.parentElement || subject) });
    }
    else if (data.type === 'tagent-proto-edit-css') {
      var sheet = document.querySelector('style[data-tagent-css]');
      if (sheet) { sheet.textContent = String(data.css || ''); outline(); report(); }
    }
    else if (data.type === 'tagent-proto-edit-hover') { hinted = Number(data.eid) || 0; showHint(); }
    else if (data.type === 'tagent-proto-edit-inline') { if (data.active) startTyping(data.eid); else endTyping(); }
  }
  document.addEventListener('input', function (event) {
    if (typing && event.target === typing) { post({ type: 'tagent-proto-edit-text', eid: eidOf(typing), text: String(typing.textContent || '').slice(0, 20000) }); outline(); }
  });
  document.addEventListener('focusout', function (event) { if (typing && event.target === typing) endTyping(); });
  document.addEventListener('dblclick', function (event) {
    if (!edit) return;
    var el = element(event.target);
    el = el && el.closest ? el.closest('[data-tagent-eid]') : null;
    if (!el) return;
    event.preventDefault();
    var free = reachable(el);
    if (!free) { select(0); return; }
    if (eidOf(free) !== selected) select(eidOf(free));
    if (free === el) startTyping(selected);
  }, true);
  document.addEventListener('keydown', function (event) {
    if (!edit) return;
    if (typing) {
      if (event.key === 'Enter' && !event.shiftKey || event.key === 'Escape') { event.preventDefault(); endTyping(); }
      else if (event.key === ' ' && typing.closest('button, summary')) { event.preventDefault(); document.execCommand('insertText', false, ' '); } // a space presses a button instead of being typed in it
      return;
    }
    if (isField(element(event.target))) return;
    var key = event.key.toLowerCase();
    var out = (event.metaKey || event.ctrlKey) && key === 'z' ? (event.shiftKey ? 'redo' : 'undo') : (event.metaKey || event.ctrlKey) && key === 'y' ? 'redo'
      : key === 'escape' ? 'escape' : key === 'delete' || key === 'backspace' ? 'delete'
      : !design ? '' : (event.metaKey || event.ctrlKey) && key === 'g' ? (event.shiftKey ? 'ungroup' : 'group') : event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && key === 'a' ? 'stack' : '';
    if (out) { event.preventDefault(); post({ type: 'tagent-proto-edit-key', key: out }); }
  });
  window.addEventListener('scroll', outline, { passive: true });
  window.addEventListener('resize', outline);
  window.addEventListener('message', function (event) {
    if (event.source !== parentWindow || !event.data) return;
    if (edit && /^tagent-proto-edit-/.test(String(event.data.type))) { editMessage(event.data); return; }
    if (event.data.type === 'tagent-proto-pins') { setPins(event.data.pins); return; }
    if (event.data.type === 'tagent-proto-show') { showPlace(event.data); return; }
    if (event.data.type === 'tagent-proto-scroll') {
      var fraction = Number(event.data.fraction);
      if (isFinite(fraction)) window.scrollTo(0, Math.max(0, docHeight() - window.innerHeight) * Math.min(1, Math.max(0, fraction)));
      return;
    }
    if (event.data.type === 'tagent-proto-zoom') {
      zoomOn = event.data.on === true;
      zoomed = zoomOn && event.data.zoomed === true;
      if (zoomed) endGesture('cancel');
      touchAction();
      return;
    }
    if (event.data.type === 'tagent-proto-zoom-scroll') {
      var x = Number(event.data.dx);
      var y = Number(event.data.dy);
      if (zoomOn && isFinite(x) && isFinite(y)) scrollRest(x, y);
      return;
    }
    if (event.data.type !== 'tagent-proto-mode') return;
    comment = event.data.comment === true;
    setCanvas(event.data.canvas === true);
    var wasEdit = edit;
    edit = event.data.edit === true && !comment;
    if (!edit && wasEdit) { endTyping(); selected = 0; picked = []; outline(); hinted = 0; showHint(); }
    var wasHandles = handles;
    handles = edit && event.data.handles === true;
    lastHover = '';
    if (handles !== wasHandles) outline();
    var wasDesign = design;
    design = edit && event.data.design === true;
    // Outside the design mode none of its work runs; leaving it takes its marks away once.
    if (design || wasDesign) {
      if (!design) { placing = false; endDrag(); }
      designStyle(design);
      markDrag();
    }
    document.documentElement.style.cursor = comment ? 'crosshair' : edit ? 'default' : '';
    var wasSwipe = swipe;
    swipe = event.data.swipe === true && !comment && !edit;
    if (!swipe && wasSwipe) endGesture('cancel'); // turned off while a finger moves the screen
    touchAction();
  });
  document.addEventListener('touchstart', function (event) {
    if (gesture && event.touches.length > 1) endGesture('cancel'); // a second finger: not a swipe
    gesture = null;
    if (!swipe || zoomed || event.touches.length !== 1) return;
    var touch = event.touches[0];
    gesture = { id: touch.identifier, x: touch.screenX, y: touch.screenY, mode: ownsSideways(event.target) ? 'native' : null, samples: [] };
  }, { passive: true });
  document.addEventListener('touchmove', function (event) {
    if (!gesture || gesture.mode === 'native') return;
    var touch = touchOf(event, event.touches);
    if (!touch) return;
    var dx = touch.screenX - gesture.x;
    var dy = touch.screenY - gesture.y;
    if (!gesture.mode) {
      if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return;
      if (Math.abs(dx) <= RATIO * Math.abs(dy)) { gesture.mode = 'native'; return; }
      gesture.mode = 'swipe';
      post({ type: 'tagent-proto-swipe', phase: 'start', dx: dx, velocity: 0 });
    }
    if (event.cancelable) event.preventDefault();
    gesture.samples.push({ t: event.timeStamp, x: touch.screenX });
    if (gesture.samples.length > 12) gesture.samples.shift();
    post({ type: 'tagent-proto-swipe', phase: 'move', dx: dx, velocity: speed(gesture.samples, event.timeStamp) });
  }, { passive: false });
  function lifted(event) {
    if (!gesture) return;
    if (gesture.mode !== 'swipe') { gesture = null; return; }
    var touch = touchOf(event, event.changedTouches);
    if (!touch) return;
    if (event.cancelable) event.preventDefault(); // no click after a swipe
    var dx = touch.screenX - gesture.x;
    endGesture(event.type === 'touchend' ? 'end' : 'cancel', dx, speed(gesture.samples, event.timeStamp));
  }
  document.addEventListener('touchend', lifted, { passive: false });
  document.addEventListener('touchcancel', lifted, { passive: false });
  document.addEventListener('keydown', function (event) {
    if (!swipe || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    if (isField(element(event.target))) return;
    post({ type: 'tagent-proto-key', key: event.key });
  });
  document.addEventListener('click', function (event) {
    var start = event.target && event.target.nodeType === 1 ? event.target : event.target && event.target.parentElement;
    if (swallow) { swallow = false; event.preventDefault(); event.stopPropagation(); return; } // the end of a drag or a pinch, not a tap
    if (comment) {
      event.preventDefault();
      event.stopPropagation();
      post({ type: 'tagent-proto-click', x: Math.min(1, Math.max(0, event.clientX / Math.max(window.innerWidth, 1))), y: Math.min(1, Math.max(0, ((window.scrollY || 0) + event.clientY) / docHeight())), anchor: makeAnchor(event.target, event.clientX, event.clientY) });
      return;
    }
    if (edit) {
      event.preventDefault();
      event.stopPropagation();
      if (dragged) { dragged = false; return; } // the end of a drag, not a tap
      if (placing) { answerAt(event.clientX, event.clientY, freeing, true); return; }
      if (typing && start && typing.contains(start)) return;
      var hit = start && start.closest ? start.closest('[data-tagent-eid]') : null;
      var open = reachable(hit);
      var eid = eidOf(open);
      var at = { x: event.clientX, y: event.clientY };
      if (handles && event.shiftKey) { if (eid) post({ type: 'tagent-proto-edit-selected', eid: eid, shift: true }); return; } // the page adds or takes out
      if (eid && eid === selected && picked.length < 2 && open === hit) { reportSelected(at); startTyping(eid); } // a second tap on the selected element types in it
      else select(eid, at);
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
// `edit` (the viewer's edit mode): the bridge is read before the screen, so markup that is not finished (an open comment, <textarea> or <style> while it is
// typed in the code editor) cannot swallow it, and the shared css is in a <style> of its own that a message can change.
function srcdocOf({ html = '', css = '', comment = false, edit = false } = {}) {
  const body = String(html).replace(REFRESH_META, '');
  const bridge = `<script>${BRIDGE}</script>`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${escapeText(CSP).replace(/"/g, '&quot;')}">`
    + '<meta name="viewport" content="width=device-width, initial-scale=1">'
    // The `hidden` attribute hides, whatever the screen's css says (the eye of the layers panel): an `!important` of the first cascade layer beats every other.
    + '<style>@layer tagent-base{[hidden]{display:none!important}}</style>'
    + `<style${edit ? ' data-tagent-css' : ''}>${String(css).replace(STYLE_END, '<\\/style')}</style>${edit ? bridge : ''}</head><body${comment ? ' data-tagent-comment="1"' : ''}>${body}${edit ? '' : bridge}</body></html>`;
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

module.exports = { LIMITS, DEVICES, DEVICE_NAMES, SCREEN_ID, PROTOTYPE_ID, CSP, BRIDGE, SWIPE, srcdocOf, goTargets, titleOf, screenIdOf, screensFromFiles, filesFromPrototype, FolderError, byteLength };

// The swipe between screens of a prototype ("Swipe between screens" in docs/design/prototypes.md): the pure decisions of the page (scripts/h5-shell/prototype-swipe.mjs)
// and the bridge that the page adds to every screen (lib/prototype-doc.js BRIDGE), run here against a small fake document, so what a screen reports for a touch is tested
// without a browser. The real thing in Chromium: scripts/test-h5-prototype-swipe-browser.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const doc = require('../lib/prototype-doc');

let model = null;
test.before(async () => { model = await import('../scripts/h5-shell/prototype-swipe.mjs'); });

const SCREENS = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

test('claimSwipe: sideways more than 1.5 times up or down is a swipe, the rest stays with the page, too early is null', () => {
  assert.equal(model.claimSwipe({ dx: 4, dy: 3 }), null);
  assert.equal(model.claimSwipe({ dx: -12, dy: 2 }), 'swipe');
  assert.equal(model.claimSwipe({ dx: 12, dy: -6 }), 'swipe');
  assert.equal(model.claimSwipe({ dx: 12, dy: 10 }), 'native', 'a diagonal');
  assert.equal(model.claimSwipe({ dx: 2, dy: 14 }), 'native', 'down');
  assert.equal(model.SWIPE.slop, 10);
  assert.ok(doc.BRIDGE.includes(`var SLOP = ${model.SWIPE.slop};`) && doc.BRIDGE.includes(`var RATIO = ${model.SWIPE.ratio};`), 'the bridge claims by the same numbers');
});

test('neighbourOf: the order of the chips, null at the ends and for an unknown screen', () => {
  assert.equal(model.neighbourOf(SCREENS, 'b', 1), 'c');
  assert.equal(model.neighbourOf(SCREENS, 'b', -1), 'a');
  assert.equal(model.neighbourOf(SCREENS, 'c', 1), null);
  assert.equal(model.neighbourOf(SCREENS, 'a', -1), null);
  assert.equal(model.neighbourOf(SCREENS, 'zzz', 1), null);
  assert.equal(model.neighbourOf(null, 'a', 1), null);
});

test('swipeOffset: 1:1 toward a neighbour, a rubber band of at most 40px where there is none', () => {
  assert.equal(model.swipeOffset(-90, { hasNext: true }), -90);
  assert.equal(model.swipeOffset(60, { hasPrevious: true }), 60);
  assert.equal(model.swipeOffset(-100, { hasPrevious: true }), -30, 'no next screen: 30% of the move');
  assert.equal(model.swipeOffset(500, { hasNext: true }), 40, 'never more than 40px');
  assert.equal(model.swipeOffset(-500), -40);
  assert.equal(model.swipeOffset(0), 0);
});

test('releaseSwipe: past a quarter of the width or a flick goes, a short drag or a quick move back stays, no neighbour stays', () => {
  const both = { hasPrevious: true, hasNext: true, width: 360 };
  assert.equal(model.releaseSwipe({ ...both, dx: -100 }), 'next', 'a quarter of 360 is 90');
  assert.equal(model.releaseSwipe({ ...both, dx: 100 }), 'previous');
  assert.equal(model.releaseSwipe({ ...both, dx: -60 }), 'stay');
  assert.equal(model.releaseSwipe({ ...both, dx: -30, velocity: -0.6 }), 'next', 'a flick that has moved it 16px');
  assert.equal(model.releaseSwipe({ ...both, dx: -10, velocity: -2 }), 'stay', 'a flick has to move it a little');
  assert.equal(model.releaseSwipe({ ...both, dx: -120, velocity: 0.8 }), 'stay', 'a quick move back keeps the screen');
  assert.equal(model.releaseSwipe({ ...both, dx: 150, hasPrevious: false }), 'stay', 'no previous screen');
  assert.equal(model.releaseSwipe({ ...both, dx: -150, hasNext: false, velocity: -3 }), 'stay', 'no next screen, even by a flick');
  assert.equal(model.releaseSwipe({ ...both, dx: -40, width: 100 }), 'next', 'a small frame: at least 40px');
  assert.equal(model.releaseSwipe({ ...both, dx: -150, width: 1000 }), 'stay');
  assert.equal(model.releaseSwipe({ ...both, dx: -170, width: 1000 }), 'next', 'a big frame: at most 160px');
  assert.equal(model.releaseSwipe({ ...both, dx: 0 }), 'stay');
});

test('keyStep: Left and Right without modifiers', () => {
  assert.equal(model.keyStep({ key: 'ArrowLeft' }), -1);
  assert.equal(model.keyStep({ key: 'ArrowRight' }), 1);
  assert.equal(model.keyStep({ key: 'ArrowRight', shiftKey: true }), 0);
  assert.equal(model.keyStep({ key: 'ArrowLeft', metaKey: true }), 0);
  assert.equal(model.keyStep({ key: 'ArrowLeft', altKey: true }), 0, 'Alt+Left is the browser\'s Back');
  assert.equal(model.keyStep({ key: 'ArrowDown' }), 0);
  assert.equal(model.keyStep(null), 0);
  assert.equal(model.readKey({ type: 'tagent-proto-key', key: 'ArrowRight' }), 1);
  assert.equal(model.readKey({ type: 'tagent-proto-key', key: 'x' }), 0);
  assert.equal(model.readKey({ type: 'other', key: 'ArrowRight' }), 0);
});

test('swipeAllowed: off in comment mode, the overview and the compare view, and with fewer than two screens', () => {
  assert.equal(model.swipeAllowed({ screens: 3 }), true);
  assert.equal(model.swipeAllowed({ screens: 3, commenting: true }), false);
  assert.equal(model.swipeAllowed({ screens: 3, overview: true }), false);
  assert.equal(model.swipeAllowed({ screens: 3, comparing: true }), false);
  assert.equal(model.swipeAllowed({ screens: 1 }), false);
  assert.equal(model.swipeAllowed({ screens: 3, shown: false }), false);
});

test('readSwipe: only the known phases, numbers held to a sane size (a screen is untrusted)', () => {
  assert.deepEqual(model.readSwipe({ type: 'tagent-proto-swipe', phase: 'move', dx: -20, velocity: -0.4 }), { phase: 'move', dx: -20, velocity: -0.4 });
  assert.deepEqual(model.readSwipe({ type: 'tagent-proto-swipe', phase: 'end', dx: 1e9, velocity: -1e9 }), { phase: 'end', dx: 4000, velocity: -20 });
  assert.deepEqual(model.readSwipe({ type: 'tagent-proto-swipe', phase: 'start', dx: 'x', velocity: NaN }), { phase: 'start', dx: 0, velocity: 0 });
  assert.equal(model.readSwipe({ type: 'tagent-proto-swipe', phase: 'nope', dx: 1 }), null);
  assert.equal(model.readSwipe({ type: 'tagent-proto-go', phase: 'move' }), null);
  assert.equal(model.readSwipe(null), null);
  assert.equal(model.readSwipe('text'), null);
});

test('usesArrows: a field, a slider, a menu', () => {
  const el = (tagName, extra = {}) => ({ nodeType: 1, tagName, closest: () => null, ...extra });
  assert.equal(model.usesArrows(el('INPUT')), true);
  assert.equal(model.usesArrows(el('TEXTAREA')), true);
  assert.equal(model.usesArrows(el('DIV', { isContentEditable: true })), true);
  assert.equal(model.usesArrows(el('SPAN', { closest: () => ({}) })), true, 'inside a slider or a menu');
  assert.equal(model.usesArrows(el('BUTTON')), false);
  assert.equal(model.usesArrows(null), false);
});

// ---- The bridge, run against a small fake document ----
function bridge() {
  const posted = [];
  const listeners = {};
  const parent = { postMessage: message => posted.push(message) };
  const style = {};
  const context = vm.createContext({});
  Object.assign(context, {
    window: context, parent, scrollY: 0, innerHeight: 600, innerWidth: 390,
    requestAnimationFrame: callback => callback(),
    getComputedStyle: el => ({ overflowX: el.overflowX || 'visible' }),
    addEventListener: (type, handler) => { (listeners[`window:${type}`] = listeners[`window:${type}`] || []).push(handler); },
    document: {
      documentElement: { scrollHeight: 600, style },
      addEventListener: (type, handler) => { (listeners[type] = listeners[type] || []).push(handler); },
    },
  });
  vm.runInContext(doc.BRIDGE, context);
  const fire = (type, event) => { const result = { type: type.replace('window:', ''), prevented: false, ...event, preventDefault() { result.prevented = true; }, cancelable: true, timeStamp: event.timeStamp || 0 }; for (const handler of listeners[type] || []) handler(result); return result; };
  const message = (data, source = parent) => fire('window:message', { data, source });
  const swipes = () => posted.filter(item => item.type === 'tagent-proto-swipe');
  const keys = () => posted.filter(item => item.type === 'tagent-proto-key');
  const touch = (x, y) => ({ identifier: 1, screenX: x, screenY: y });
  const el = (extra = {}) => ({ nodeType: 1, tagName: 'DIV', scrollWidth: 100, clientWidth: 100, parentElement: null, ...extra });
  const drag = (target, path, { end = 'touchend' } = {}) => {
    const [first, ...rest] = path;
    fire('touchstart', { target, touches: [touch(...first)], timeStamp: 0 });
    let t = 0;
    for (const point of rest) { t += 16; fire('touchmove', { target, touches: [touch(...point)], timeStamp: t }); }
    const last = rest[rest.length - 1] || first;
    return fire(end, { target, touches: [], changedTouches: [touch(...last)], timeStamp: t + 4 });
  };
  return { posted, parent, style, fire, message, swipes, keys, el, drag, touch };
}

test('the bridge reports nothing about a touch until the page turns the swipe on, and only the parent can', () => {
  const b = bridge();
  b.drag(b.el(), [[200, 300], [180, 300], [150, 300], [100, 300]]);
  assert.equal(b.swipes().length, 0, 'off by default');
  b.message({ type: 'tagent-proto-mode', comment: false, swipe: true }, { other: true });
  b.drag(b.el(), [[200, 300], [180, 300], [150, 300], [100, 300]]);
  assert.equal(b.swipes().length, 0, 'a message that is not from the parent window changes nothing');
  assert.equal(b.style.touchAction, undefined);
  b.message({ type: 'tagent-proto-mode', comment: false, swipe: true });
  assert.equal(b.style.touchAction, 'pan-y pinch-zoom', 'sideways belongs to the page, up and down still scroll');
  b.drag(b.el(), [[200, 300], [180, 300], [150, 300], [100, 300]]);
  assert.deepEqual(b.swipes().map(item => item.phase), ['start', 'move', 'move', 'move', 'end']);
});

test('a sideways drag: start after the slop, then dx from the touch\'s screenX, the speed at the lift, no click after it', () => {
  const b = bridge();
  b.message({ type: 'tagent-proto-mode', swipe: true });
  const lift = b.drag(b.el(), [[300, 400], [280, 402], [250, 403], [210, 404]]);
  const swipes = b.swipes();
  assert.equal(swipes[0].phase, 'start');
  assert.equal(swipes[0].dx, -20);
  assert.deepEqual(swipes.slice(1, 4).map(item => item.dx), [-20, -50, -90]);
  assert.equal(swipes[4].phase, 'end');
  assert.equal(swipes[4].dx, -90);
  assert.ok(swipes[4].velocity < -1 && swipes[4].velocity > -3, `px/ms to the left: ${swipes[4].velocity}`);
  assert.equal(lift.prevented, true, 'the lift is cancelled so the screen gets no click');
  b.drag(b.el(), [[100, 400], [140, 400]], { end: 'touchcancel' });
  assert.equal(b.swipes().pop().phase, 'cancel', 'a cancelled touch reports a cancel');
});

test('a drag that is mostly up and down, or starts in a box that scrolls sideways, a range or a field is left alone', () => {
  const b = bridge();
  b.message({ type: 'tagent-proto-mode', swipe: true });
  b.drag(b.el(), [[200, 300], [205, 330], [210, 380]]);
  assert.equal(b.swipes().length, 0, 'a vertical drag');
  b.drag(b.el(), [[200, 300], [215, 312], [240, 330]]);
  assert.equal(b.swipes().length, 0, 'a diagonal');
  const strip = b.el({ scrollWidth: 900, clientWidth: 300, overflowX: 'auto' });
  b.drag(b.el({ parentElement: strip }), [[250, 300], [200, 300], [100, 300]]);
  assert.equal(b.swipes().length, 0, 'inside a box that scrolls sideways');
  b.drag(b.el({ parentElement: b.el({ scrollWidth: 900, clientWidth: 300, overflowX: 'scroll' }) }), [[250, 300], [100, 300]]);
  assert.equal(b.swipes().length, 0, 'overflow-x: scroll too');
  const hidden = b.el({ scrollWidth: 900, clientWidth: 300, overflowX: 'hidden' });
  b.drag(b.el({ parentElement: hidden }), [[250, 300], [200, 300], [100, 300]]);
  assert.ok(b.swipes().length > 0, 'a box that clips and does not scroll is not its own');
  const before = b.swipes().length;
  b.drag(b.el({ tagName: 'INPUT', type: 'range' }), [[250, 300], [200, 300], [100, 300]]);
  b.drag(b.el({ tagName: 'TEXTAREA' }), [[250, 300], [200, 300], [100, 300]]);
  b.drag(b.el({ isContentEditable: true }), [[250, 300], [200, 300], [100, 300]]);
  assert.equal(b.swipes().length, before, 'a range input and a field');
});

test('a second finger, comment mode and turning the swipe off cancel what is going on', () => {
  const b = bridge();
  b.message({ type: 'tagent-proto-mode', swipe: true });
  b.fire('touchstart', { target: b.el(), touches: [b.touch(300, 300)] });
  b.fire('touchmove', { target: b.el(), touches: [b.touch(250, 300)], timeStamp: 16 });
  b.fire('touchstart', { target: b.el(), touches: [b.touch(250, 300), { identifier: 2, screenX: 100, screenY: 300 }] });
  assert.equal(b.swipes().pop().phase, 'cancel', 'two fingers: not a swipe');
  b.fire('touchstart', { target: b.el(), touches: [b.touch(300, 300)] });
  b.fire('touchmove', { target: b.el(), touches: [b.touch(250, 300)], timeStamp: 16 });
  b.message({ type: 'tagent-proto-mode', swipe: true, comment: true });
  assert.equal(b.swipes().pop().phase, 'cancel', 'comment mode turns it off at once');
  assert.equal(b.style.touchAction, '');
  b.drag(b.el(), [[300, 300], [250, 300], [200, 300]]);
  assert.equal(b.swipes().filter(item => item.phase === 'start').length, 2, 'no new swipe in comment mode');
});

test('Left and Right are relayed when the swipe is on, not with a modifier or in a field', () => {
  const b = bridge();
  b.fire('keydown', { key: 'ArrowRight', target: b.el() });
  assert.equal(b.keys().length, 0, 'off by default');
  b.message({ type: 'tagent-proto-mode', swipe: true });
  b.fire('keydown', { key: 'ArrowRight', target: b.el() });
  b.fire('keydown', { key: 'ArrowLeft', target: b.el() });
  assert.deepEqual(b.keys().map(item => item.key), ['ArrowRight', 'ArrowLeft']);
  b.fire('keydown', { key: 'ArrowLeft', target: b.el(), altKey: true });
  b.fire('keydown', { key: 'ArrowLeft', target: b.el({ tagName: 'INPUT' }) });
  b.fire('keydown', { key: 'ArrowUp', target: b.el() });
  b.fire('keydown', { key: 'ArrowLeft', target: b.el(), defaultPrevented: true });
  assert.equal(b.keys().length, 2);
});

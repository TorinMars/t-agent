// What a comment on a prototype is about (lib/prototype-anchor.js; "A comment's anchor" in docs/design/prototypes.md): the script inside a screen makes an anchor
// at the tap and finds its element again (run here against linkedom with made-up boxes), what may be stored, and the anchor in words. The real browser
// (scrolling, zoom, versions) is scripts/test-h5-prototype-anchor-browser.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { parseHTML } = require('linkedom');
const { ANCHOR, ANCHOR_BRIDGE, AnchorError, readAnchor, describeAnchor, cleanText } = require('../lib/prototype-anchor');
const doc = require('../lib/prototype-doc');

// A screen: `boxes`: { selector: [left, top, width, height] }, everything else is 100 x 20 at 0, 0; `hidden`: selectors that are not drawn.
function screenOf(html, { boxes = {}, hidden = [], styles = {} } = {}) {
  const { document } = parseHTML(`<!doctype html><html><head></head><body>${html}</body></html>`);
  const posted = [];
  const rectOf = el => {
    const found = Object.keys(boxes).find(selector => el.matches(selector));
    const [left, top, width, height] = found ? boxes[found] : [0, 0, 100, 20];
    return { left, top, width, height, right: left + width, bottom: top + height };
  };
  const proto = Object.getPrototypeOf(Object.getPrototypeOf(document.createElement('div')));
  proto.getBoundingClientRect = function box() { return this.ownerDocument.rects(this); };
  proto.getClientRects = function rects() { return this.ownerDocument.drawn(this) ? [1] : []; };
  document.rects = rectOf;
  document.drawn = el => !hidden.some(selector => el.closest(selector));
  const window = { innerWidth: 390, innerHeight: 844, scrollX: 0, scrollY: 0, getComputedStyle: el => { const found = Object.keys(styles).find(selector => el.matches(selector)); return { overflowX: 'visible', overflowY: 'visible', position: 'static', visibility: 'visible', ...(found ? styles[found] : {}) }; } };
  const context = vm.createContext({ window, document, posted, requestAnimationFrame: run => run(), setTimeout: () => 0 });
  vm.runInContext(`function element(node) { return node && node.nodeType === 1 ? node : node && node.parentElement; }
    function docHeight() { return 844; } function report() {} function post(message) { posted.push(message); }
    ${ANCHOR_BRIDGE}`, context);
  const plain = value => (value === null || value === undefined ? value : JSON.parse(JSON.stringify(value)));
  return {
    document,
    tap: (selector, x = 10, y = 10) => plain(context.makeAnchor(document.querySelector(selector), x, y)),
    // A node is never handed to assert.equal: printing one takes minutes.
    find: (anchor, same = false) => context.seek(anchor, same, {}),
    stored: (selector, x, y) => readAnchor(plain(context.makeAnchor(document.querySelector(selector), x === undefined ? 10 : x, y === undefined ? 10 : y))),
  };
}
const LIST = rows => `<h1>Orders</h1><ul>${rows.map(row => `<li><b>${row}</b><button>Edit</button></li>`).join('')}</ul>`;

test('the path: an id or a data name that is there once, else tags with their place, at most ten steps', () => {
  const screen = screenOf('<main id="app"><section><p>One</p><p>Two <em>words</em></p></section></main><div id="twice"></div><div id="twice"><i>x</i></div><a data-go="cart">Cart</a><a data-go="home">A</a><a data-go="home">B</a><svg><path d="M0 0"></path></svg>');
  assert.equal(screen.tap('em').path, '#app > section > p:nth-of-type(2) > em');
  assert.equal(screen.tap('[data-go="cart"]').path, '[data-go="cart"]');
  assert.equal(screen.tap('[data-go="home"]').path, 'body > a:nth-of-type(2)', 'a name that is there twice names nothing');
  assert.equal(screen.tap('i').path, 'body > div:nth-of-type(2) > i');
  assert.deepEqual([screen.tap('path').tag, screen.tap('path').path], ['svg', 'body > svg'], 'a drawing is one thing');
  const deep = screenOf(`${'<div><span></span>'.repeat(14)}<p>Deep</p>${'</div>'.repeat(14)}`);
  const anchor = deep.tap('p');
  assert.equal(anchor.path.split(' > ').length, ANCHOR.depth);
  assert.equal(deep.find(anchor).textContent, 'Deep');
});

test('the fingerprint, the surroundings, the heading above and the offset', () => {
  const screen = screenOf(`${LIST(['Tea', 'Milk'])}<input placeholder="Your name"><button aria-label="Close"></button>`, { boxes: { button: [200, 100, 50, 40] } });
  const anchor = screen.tap('li:nth-of-type(2) button', 210, 130);
  assert.deepEqual([anchor.tag, anchor.text, anchor.whole, anchor.only, anchor.around, anchor.near], ['button', 'Edit', false, false, 'Milk', 'Orders']);
  assert.deepEqual([anchor.ox, anchor.oy], [0.2, 0.75]);
  assert.deepEqual([screen.tap('li').text, screen.tap('li').whole], ['Tea Edit', true]);
  assert.equal(screen.tap('input').text, 'Your name');
  assert.equal(screen.tap('body > button').text, 'Close');
});

test('finding it again: the same screen, a row above it, a new text, the last of several', () => {
  const before = screenOf(LIST(['Tea', 'Milk', 'Bread']));
  const edit = before.stored('li:nth-of-type(2) button');
  const row = before.stored('li:nth-of-type(2) b');
  const rowOf = el => el && el.parentElement.querySelector('b').textContent;
  assert.equal(rowOf(before.find(edit)), 'Milk');
  const more = screenOf(LIST(['Water', 'Tea', 'Milk', 'Bread']));
  assert.equal(rowOf(more.find(edit)), 'Milk', 'the button of the same row, not the one in its old place');
  assert.equal(more.find(row).textContent, 'Milk');
  const without = screenOf(LIST(['Tea', 'Bread']));
  assert.ok(!without.find(edit), 'its row is gone: another "Edit" is not it');
  assert.ok(!without.find(row));
  assert.ok(!screenOf(LIST(['Bread'])).find(edit), 'the only "Edit" that is left is not it either');
  assert.ok(!screenOf(LIST(['Bread', 'Milk'])).find(screenOf(LIST(['Tea', 'Milk'])).stored('li b')), 'nor is another name in the first place, though the same button is beside it');
  assert.ok(!screenOf(LIST(['Bread'])).find(screenOf(LIST(['Tea', 'Milk'])).stored('li b')));
  assert.ok(!without.find(edit, true), 'not on the same version either: a script removed the row');
  // A text that changed in its place, with the same things around it.
  const renamed = screenOf('<div><span>Total</span><button>Pay</button></div>').stored('button');
  assert.equal(screenOf('<div><span>Total</span><button>Pay now</button></div>').find(renamed).textContent, 'Pay now');
  assert.ok(screenOf('<p>Else</p><div><i>Nothing</i></div>').find(renamed) === null);
  // Its text is the only one of its kind: found wherever it went.
  assert.equal(screenOf('<footer><p>New</p><nav><button>Pay</button></nav></footer>').find(renamed).textContent, 'Pay');
});

test('an id is enough; an element that is not drawn gives way to the drawn one of its kind', () => {
  const named = screenOf('<button id="save">Save</button>').stored('#save');
  assert.equal(screenOf('<p>Moved</p><div><button id="save">Keep it</button></div>').find(named).textContent, 'Keep it');
  const html = '<nav class="phone"><a>Home</a></nav><nav class="wide"><a>Home</a></nav>';
  const phone = screenOf(html, { hidden: ['.wide'] }).stored('.phone a');
  assert.equal(screenOf(html, { hidden: ['.phone'] }).find(phone).parentElement.className, 'wide');
  assert.equal(screenOf(html, { hidden: ['.phone', '.wide'] }).find(phone).parentElement.className, 'phone');
});

test('a picture without a text needs its path and its surroundings, or the same version', () => {
  const before = screenOf('<div><i class="dot"></i><span>Online</span></div>').stored('i');
  assert.equal(screenOf('<div><i class="dot"></i><span>Online</span></div>').find(before).className, 'dot');
  const changed = screenOf('<div><i class="dot"></i><span>Offline</span></div>');
  assert.ok(!changed.find(before));
  assert.equal(changed.find(before, true).className, 'dot', 'the same version in another state');
});

test('what is stored: only known fields, cut and rounded; odd input is refused; no anchor stays none', () => {
  assert.equal(readAnchor(undefined), undefined);
  assert.equal(readAnchor(null), undefined);
  const good = { path: '#app > div:nth-of-type(2) > [data-go="cart"]', tag: 'button', name: 'button.primary', text: ` Add\u001b[31m to\n cart ${'x'.repeat(300)}`, ox: 0.123456, oy: 7, extra: { a: 1 }, role: 'tab', whole: 'yes', only: true,
    scrolls: Array.from({ length: 9 }, () => ({ path: 'html', name: 'html', top: 10.4, left: -3, height: 1e9, width: 390, viewHeight: 800, viewWidth: 390, code: 'x' })), frame: { width: 390, height: 844 } };
  const kept = readAnchor(good);
  assert.deepEqual(Object.keys(kept), ['path', 'tag', 'name', 'text', 'role', 'only', 'ox', 'oy', 'scrolls', 'frame']);
  assert.equal(kept.text.length, ANCHOR.text);
  assert.ok(kept.text.startsWith('Add [31m to cart xx'));
  assert.deepEqual([kept.ox, kept.oy], [0.1235, 1]);
  assert.equal(kept.scrolls.length, ANCHOR.scrolls);
  assert.deepEqual(kept.scrolls[0], { path: 'html', name: 'html', top: 10, left: -3, height: ANCHOR.pixels, width: 390, viewHeight: 800, viewWidth: 390 });
  assert.deepEqual(readAnchor(kept), kept, 'reading it again changes nothing');
  assert.equal(cleanText(`${'a'.repeat(119)}\u{1F600}`, 120), 'a'.repeat(119), 'no half character');
  const bad = change => assert.throws(() => readAnchor({ ...good, ...change }), AnchorError, JSON.stringify(change));
  for (const path of ['div:hover', 'a{}', '*', 'div, p', 'div > ', '[onclick="x"]', '[data-go="<b>"]', 'x'.repeat(400), 5, `div${' > div'.repeat(ANCHOR.depth)}`]) bad({ path });
  for (const change of [{ tag: 'DIV' }, { tag: undefined }, { ox: 'left' }, { oy: NaN }, { text: 5 }, { scrolls: {} }, { scrolls: [1] }, { scrolls: [{ path: 'html', top: '1' }] }, { frame: 5 }, { frame: { width: 1 } }, { junk: 'x'.repeat(ANCHOR.bytes) }]) bad(change);
  for (const value of ['text', 5, true, []]) assert.throws(() => readAnchor(value), AnchorError);
});

test('the anchor in words', () => {
  const lines = describeAnchor({ path: 'body > main', tag: 'pre', name: 'pre.term', text: 'npm test', at: '12 passed', near: 'The line', ox: 0, oy: 0, frame: { width: 844, height: 390 },
    scrolls: [{ path: 'body > main', name: 'main.stage', top: 588, left: 0, height: 1396, width: 390, viewHeight: 808, viewWidth: 390 }, { path: 'html', name: 'html', top: 0, left: 40, height: 844, width: 900, viewHeight: 844, viewWidth: 390 }] }, doc.DEVICES.phone);
  assert.deepEqual(lines, ['on <pre.term> "npm test"  at body > main', 'the words tapped: "12 passed"', 'under "The line"', 'scrolled 588 px in main.stage (1396 px of content, 808 px in sight)',
    'scrolled 40 px sideways in the screen (900 px of content, 390 px in sight)', 'in a frame of 844 x 390']);
  assert.deepEqual(describeAnchor(undefined), []);
});

test('the bridge holds the script once and stays old JavaScript without a template mark', () => {
  assert.ok(doc.BRIDGE.includes(ANCHOR_BRIDGE));
  assert.ok(!/`|\blet\b |=>|\bconst\b /.test(ANCHOR_BRIDGE.replace(/\/\/.*$/gm, '')));
  const names = [...doc.BRIDGE.matchAll(/^ {2}(?:var|function) (\w+)/gm)].map(match => match[1]);
  assert.deepEqual(names.filter((name, index) => names.indexOf(name) !== index), [], 'no two parts of the script use one name');
});

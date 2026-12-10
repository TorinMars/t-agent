// The pure rules of Prototypes (lib/prototype-doc.js): the sandboxed document, the links between screens, the screens folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const doc = require('../lib/prototype-doc');

test('the document of a screen puts the CSP before anything of the screen and adds the bridge', () => {
  const html = doc.srcdocOf({ html: '<h1>Hi</h1>', css: 'h1{color:red}' });
  assert.ok(html.indexOf('Content-Security-Policy') < html.indexOf('<h1>Hi</h1>'), 'the CSP comes first');
  assert.ok(html.indexOf('<style>h1{color:red}</style>') < html.indexOf('<h1>Hi</h1>'));
  assert.ok(html.includes("default-src 'none'"));
  assert.ok(html.includes("script-src 'unsafe-inline'"));
  assert.ok(html.includes('tagent-proto-go'));
  assert.match(html, /<script>[\s\S]*<\/script><\/body><\/html>$/);
  assert.equal((html.match(/<meta http-equiv="Content-Security-Policy"/g) || []).length, 1);
});

test('a refresh meta tag of a screen is dropped and a </style> in the shared css cannot end it early', () => {
  const html = doc.srcdocOf({ html: '<meta http-equiv="refresh" content="0;url=https://example.com"><p>x</p>', css: 'a{} </style><script>alert(1)</script>' });
  assert.ok(!/http-equiv="refresh"/i.test(html));
  assert.ok(!html.includes('</style><script>alert(1)'));
});

test('goTargets reads data-go and #go: links from the text, once each, in order', () => {
  const html = `<button data-go="cart">Cart</button><a href="#go:detail">d</a><div data-go='cart'></div><span data-go=pay></span><a href="https://x.test/">x</a>
    <a href='#go:Bad Id'>no</a><i data-go="../etc"></i>`;
  assert.deepEqual(doc.goTargets(html), ['cart', 'detail', 'pay']);
  assert.deepEqual(doc.goTargets(''), []);
  assert.deepEqual(doc.goTargets(null), []);
});

test('screenIdOf and titleOf', () => {
  assert.equal(doc.screenIdOf('Settings Page.html'), 'settings-page');
  assert.equal(doc.screenIdOf('/x/y/Home.HTM'), 'home');
  assert.equal(doc.screenIdOf('---.html'), '');
  assert.equal(doc.titleOf('<head><title> A &amp; B </title></head>'), 'A & B');
  assert.equal(doc.titleOf('<p>no title</p>'), '');
});

test('screensFromFiles: order, names, start and the css', () => {
  const files = {
    'cart.html': '<title>Your cart</title>', 'home.html': '<title>Home</title><a href="#go:cart">c</a>', 'extra.html': '<p>x</p>',
    'style.css': 'body{margin:0}', 'screens.json': JSON.stringify({ start: 'home', screens: [{ id: 'home', name: 'Welcome' }, { id: 'cart' }] }),
    'notes.txt': 'ignored',
  };
  const body = doc.screensFromFiles(files);
  assert.deepEqual(body.screens.map(screen => [screen.id, screen.name]), [['home', 'Welcome'], ['cart', 'Your cart'], ['extra', 'extra']]);
  assert.equal(body.css, 'body{margin:0}');
  assert.equal(body.start, 'home');
  assert.equal(doc.screensFromFiles(files, { start: 'cart' }).start, 'cart');
  // Without screens.json: file name order, names from <title> or the id.
  const plain = doc.screensFromFiles({ 'b.html': '<title>B</title>', 'a.html': 'x' });
  assert.deepEqual(plain.screens.map(screen => [screen.id, screen.name]), [['a', 'a'], ['b', 'B']]);
  assert.equal(plain.start, undefined);
});

test('screensFromFiles refuses a folder that cannot be pushed, with a sentence', () => {
  assert.throws(() => doc.screensFromFiles({ 'style.css': '' }), /no \.html file/);
  assert.throws(() => doc.screensFromFiles({ 'a b.html': '', 'a-b.html': '' }), /Two files make the screen id "a-b"/);
  assert.throws(() => doc.screensFromFiles({ 'home.html': '', 'screens.json': '{' }), /not valid JSON/);
  assert.throws(() => doc.screensFromFiles({ 'home.html': '', 'screens.json': '{"screens":[{"id":"gone"}]}' }), /"gone", which has no file/);
  assert.throws(() => doc.screensFromFiles({ 'home.html': '' }, { start: 'nope' }), /start screen "nope"/);
  assert.throws(() => doc.screensFromFiles({ '...html': '' }), /does not make a screen id/);
});

test('filesFromPrototype writes the layout screensFromFiles reads', () => {
  const prototype = { start: 'two', css: 'p{}', screens: [{ id: 'one', name: 'One', html: '<p>1</p>' }, { id: 'two', name: 'Two', html: '<p>2</p>' }] };
  const files = doc.filesFromPrototype(prototype);
  assert.deepEqual(Object.keys(files).sort(), ['one.html', 'screens.json', 'style.css', 'two.html']);
  const again = doc.screensFromFiles(files);
  assert.deepEqual(again.screens, prototype.screens);
  assert.equal(again.start, 'two');
  assert.equal(again.css, 'p{}');
});

test('the bridge scrolls on request from its parent only (the compare view keeps two screens together)', () => {
  assert.ok(doc.BRIDGE.includes("'tagent-proto-scroll'"));
  const body = doc.BRIDGE.slice(doc.BRIDGE.indexOf("addEventListener('message'"));
  assert.ok(body.indexOf('event.source !== parentWindow') < body.indexOf("'tagent-proto-scroll'"), 'the source is checked first');
  assert.doesNotThrow(() => new Function(doc.BRIDGE), 'the bridge is valid script');
});

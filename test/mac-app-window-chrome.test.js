// The page script of the Mac app's merged title bar (windowChromeScript in apps/macos/WindowChrome.swift; "The merged title
// bar" in docs/design/mac-app.md), run with a fake DOM: the mark, the attribute and variables, which press drags.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SWIFT = fs.readFileSync(path.join(__dirname, '..', 'apps', 'macos', 'WindowChrome.swift'), 'utf8');
const SCRIPT = SWIFT.match(/let windowChromeScript = #"""\n([\s\S]*?)\n\s*"""#/)[1];
const VALUES = { allowed: true, buttonsWidth: 81, topRow: 40 };

// An element that matches the selectors of the list given to it: tags, [name], [name="value"] and tag[name].
function element(tag, attributes = {}, parentNode = null) {
  const one = selector => {
    if (selector.includes(':not(')) return attributes.contenteditable !== undefined && attributes.contenteditable !== 'false';
    const [, name, rest] = selector.match(/^([a-z]*)(.*)$/);
    if (name && name !== tag) return false;
    return [...rest.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)].every(([, key, value]) => key in attributes && (value === undefined || attributes[key] === value));
  };
  return { nodeType: 1, parentNode, matches: list => list.split(',').some(selector => one(selector.trim())) };
}

function page({ declares, config = VALUES }) {
  const listeners = {};
  const posts = [];
  const attributes = {};
  const style = {};
  let observer = null;
  const state = { declares };
  const root = {
    style: { setProperty: (name, value) => { style[name] = value; }, removeProperty: name => { delete style[name]; } },
    setAttribute: (name, value) => { attributes[name] = value; },
    getAttribute: name => (name in attributes ? attributes[name] : null),
    removeAttribute: name => { delete attributes[name]; },
  };
  const window = {
    document: {
      documentElement: root,
      querySelector: () => (state.declares ? {} : null),
      addEventListener: (type, fn) => { listeners[`document:${type}`] = fn; },
    },
    webkit: { messageHandlers: { tagentWindow: { postMessage: message => posts.push(JSON.parse(JSON.stringify(message))) } } },
    addEventListener: (type, fn) => { listeners[type] = fn; },
    MutationObserver: class {
      constructor(fn) { observer = fn; }
      observe() {}
      disconnect() { observer = null; }
    },
  };
  vm.runInNewContext(SCRIPT.replace('__CONFIG__', JSON.stringify(config)), { window });
  const press = (target, options = {}) => {
    const event = { target, button: 0, ctrlKey: false, isTrusted: true, prevented: false, composedPath: () => [target], ...options };
    event.preventDefault = () => { event.prevented = true; };
    listeners.mousedown(event);
    return event;
  };
  return { window, listeners, posts, attributes, style, state, press, mutate: () => observer && observer() };
}

test('a page with the mark gets the attribute and the variables as soon as the meta is parsed', () => {
  const p = page({ declares: false });
  p.mutate();
  assert.deepEqual(p.posts, []);
  p.state.declares = true;
  p.mutate();
  assert.equal(p.attributes['data-window-chrome'], 'merged');
  assert.deepEqual(p.style, { '--ta-window-buttons-width': '81px', '--ta-window-top-row': '40px' });
  assert.deepEqual(p.posts, [{ type: 'page', declares: true }]);
});

test('a page without the mark is left alone and says so', () => {
  const p = page({ declares: false });
  p.listeners['document:DOMContentLoaded']();
  assert.deepEqual(p.attributes, {});
  assert.deepEqual(p.style, {});
  assert.deepEqual(p.posts, [{ type: 'page', declares: false }]);
  p.press(element('div', { 'data-window-drag': '' }));
  assert.equal(p.posts.length, 1);
});

test('full screen changes the width, a title note takes everything away, a restored page reports again', () => {
  const p = page({ declares: true });
  p.listeners['document:DOMContentLoaded']();
  p.window.taWindowChrome.update({ allowed: true, buttonsWidth: 0, topRow: 40 });
  assert.equal(p.style['--ta-window-buttons-width'], '0px');
  p.window.taWindowChrome.update({ allowed: false, buttonsWidth: 81, topRow: 40 });
  assert.deepEqual(p.attributes, {});
  assert.deepEqual(p.style, {});
  p.posts.length = 0;
  assert.equal(p.press(element('div', { 'data-window-drag': '' })).prevented, false);
  p.listeners.pageshow({ persisted: false });
  p.listeners.pageshow({ persisted: true });
  assert.deepEqual(p.posts, [{ type: 'page', declares: true }]);
});

test('a press drags from a drag area and never from a control in it', () => {
  const p = page({ declares: true });
  p.listeners['document:DOMContentLoaded']();
  p.posts.length = 0;
  const row = element('div', { 'data-window-drag': '' });
  const label = element('span', {}, element('div', {}, row));
  const event = p.press(label);
  assert.equal(event.prevented, true);
  assert.deepEqual(p.posts, [{ type: 'drag' }]);
  p.posts.length = 0;
  const controls = [element('button', {}, row), element('a', { href: '/x' }, row), element('input', {}, row),
    element('div', { role: 'button' }, row), element('div', { role: 'tab' }, row), element('div', { contenteditable: '' }, row),
    element('div', { 'data-window-no-drag': '' }, row), element('svg', {}, element('button', {}, row))];
  for (const control of controls) assert.equal(p.press(control).prevented, false);
  p.press(element('div'));
  p.press(row, { button: 2 });
  p.press(row, { ctrlKey: true });
  p.press(row, { isTrusted: false });
  assert.deepEqual(p.posts, []);
  // A drag area inside a control drags: the innermost of the two decides.
  p.press(element('div', { 'data-window-drag': '' }, element('button')));
  assert.deepEqual(p.posts, [{ type: 'drag' }]);
});

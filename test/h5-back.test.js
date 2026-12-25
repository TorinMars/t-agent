// The back button of the phone page closes the open layer (scripts/h5-shell/back.mjs), with fake history, body and modals.
const test = require('node:test');
const assert = require('node:assert/strict');

function fakePage() {
  const listeners = {};
  const observers = [];
  const entries = [{ state: null }];
  let index = 0;
  const pops = [];
  const win = {
    addEventListener: (type, fn) => { listeners[type] = fn; },
    removeEventListener: type => { delete listeners[type]; },
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: id => clearTimeout(id),
    Event: class { constructor(type, init) { this.type = type; Object.assign(this, init); } },
    MutationObserver: class { constructor(fn) { this.fn = fn; observers.push(this); } observe() {} disconnect() {} },
    history: {
      get state() { return entries[index].state; },
      get length() { return entries.length; },
      pushState(state) { entries.splice(index + 1); entries.push({ state }); index += 1; },
      go(delta) { pops.push(delta); setTimeout(() => { index = Math.max(0, index + delta); listeners.popstate?.({}); }, 1); },
    },
    back() { index -= 1; listeners.popstate?.({}); }, // what the Android back button does
    get index() { return index; },
  };
  const body = { children: [] };
  const doc = { body };
  function modal(name, { escape = true } = {}) {
    const classes = new Set(['MuiModal-root']);
    const el = {
      name, isConnected: true,
      classList: { contains: c => classes.has(c) },
      dispatchEvent(event) { if (event.key === 'Escape' && escape) el.remove(); },
      remove() { el.isConnected = false; body.children.splice(body.children.indexOf(el), 1); for (const o of observers) o.fn(); },
    };
    body.children.push(el);
    for (const o of observers) o.fn();
    return el;
  }
  return { win, doc, modal, pops, entries };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 20));

test('each open layer has its own entry; back closes the top one and a closed one takes its entry back', async () => {
  const { createBackLayers } = await import('../scripts/h5-shell/back.mjs');
  const page = fakePage();
  const back = createBackLayers({ win: page.win, doc: page.doc, closeTimeoutMs: 50 });
  await settle();
  assert.equal(page.win.history.length, 1, 'nothing open: no entry');

  const settings = page.modal('settings');
  await settle();
  const dialog = page.modal('engine dialog');
  await settle();
  assert.equal(back.depth, 2);
  assert.equal(page.win.index, 2);

  page.win.back(); // closes the dialog, not the page
  await settle();
  assert.equal(dialog.isConnected, false);
  assert.equal(settings.isConnected, true);
  assert.equal(back.depth, 1);
  assert.deepEqual(page.pops, [], 'no history.go: the entry was already popped');

  settings.remove(); // its close button
  await settle();
  assert.deepEqual(page.pops, [-1], 'its entry is taken back');
  assert.equal(page.win.index, 0);
  assert.equal(back.depth, 0);

  // A back press with nothing open is the page's own (leave the page): nothing is closed or pushed.
  page.win.back();
  await settle();
  assert.equal(back.depth, 0);
  back.dispose();
});

test('a modal that ignores Escape (the upload overlay) gets a new entry, so the next back press does not leave the page', async () => {
  const { createBackLayers } = await import('../scripts/h5-shell/back.mjs');
  const page = fakePage();
  const back = createBackLayers({ win: page.win, doc: page.doc, closeTimeoutMs: 30 });
  const overlay = page.modal('upload', { escape: false });
  await settle();
  assert.equal(back.depth, 1);
  page.win.back();
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(overlay.isConnected, true);
  assert.equal(back.depth, 1, 'pushed again');
  assert.equal(page.win.index, 1);
  back.dispose();
});

test('an extra layer (the file sheet beside the terminal) is closed by back like a modal', async () => {
  const { createBackLayers } = await import('../scripts/h5-shell/back.mjs');
  const page = fakePage();
  let open = true;
  const back = createBackLayers({ win: page.win, doc: page.doc, extra: () => (open ? [{ close: () => { open = false; } }] : []) });
  await settle();
  assert.equal(back.depth, 1);
  page.win.back();
  await settle();
  assert.equal(open, false);
  assert.equal(back.depth, 0);
  assert.deepEqual(page.pops, []);
  back.dispose();
});

test('a layer that takes the back press as a step inside itself (a sub-page) stays open and keeps its entry, so a quick second Back closes it', async () => {
  const { createBackLayers } = await import('../scripts/h5-shell/back.mjs');
  const page = fakePage();
  let subs = 1; // an open sub-page counts as one more entry (layer-subs.mjs, entry.jsx)
  const back = createBackLayers({ win: page.win, doc: page.doc, closeTimeoutMs: 50, extra: () => Array.from({ length: subs }, () => ({ close: () => {} })) });
  const layer = page.modal('layer');
  const press = layer.dispatchEvent;
  layer.dispatchEvent = event => { // TopLayer.jsx: with a sub-page open Escape is a step back, marked `h5Step`
    if (event.key === 'Escape' && subs) { subs = 0; event.h5Step = true; return; }
    press(event);
  };
  back.sync();
  await settle();
  assert.equal(back.depth, 2, 'the layer and its sub-page');
  page.win.back(); // first Back: the sub-page
  page.win.back(); // a quick second Back, before any timer
  await settle();
  assert.equal(layer.isConnected, false, 'the second Back closed the layer');
  assert.equal(page.win.index >= 0, true);
  assert.equal(back.depth, 0);
  assert.deepEqual(page.pops, [], 'no history.go round trip');
  back.dispose();
});

test('a history step that never reports back (a frame took its entries) is not waited for: later layers get their entry again', async () => {
  const { createBackLayers } = await import('../scripts/h5-shell/back.mjs');
  const page = fakePage();
  page.win.history.go = delta => { page.pops.push(delta); }; // no popstate
  const back = createBackLayers({ win: page.win, doc: page.doc, closeTimeoutMs: 50, goTimeoutMs: 60 });
  const viewer = page.modal('viewer');
  await settle();
  viewer.remove();
  await settle();
  assert.deepEqual(page.pops, [-1]);
  page.modal('settings');
  await settle();
  assert.equal(back.depth, 0, 'the step is still waited for');
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(back.depth, 1, 'given up: the open layer has an entry');
  back.dispose();
});

test('a leave that has to ask goes on after a yes only, and of several the last one', async () => {
  const { leaveFirst } = await import('../scripts/h5-shell/layers-actions.mjs');
  const answers = [];
  const ui = { get: () => ({ app: { id: 'protos' } }), appLeave: { protos: () => new Promise(resolve => answers.push(resolve)) } };
  const gone = [];
  leaveFirst(ui, () => gone.push('first'));
  leaveFirst(ui, () => gone.push('second'));
  answers[0](true);
  answers[1](true);
  await settle();
  assert.deepEqual(gone, ['second']);
  leaveFirst(ui, () => gone.push('kept'));
  answers[2](false);
  await settle();
  ui.appLeave.protos = () => true;
  leaveFirst(ui, () => gone.push('at once'));
  assert.deepEqual(gone, ['second', 'at once']);
});

test('a small surface that is no modal takes Back by its own close, over the modals it appeared over and under a later one', async () => {
  const { createBackLayers } = await import('../scripts/h5-shell/back.mjs');
  const { openSurfaces, trackSurface, onSubsChange } = await import('../scripts/h5-shell/layer-subs.mjs');
  const page = fakePage();
  const back = createBackLayers({ win: page.win, doc: page.doc, over: openSurfaces, closeTimeoutMs: 50 });
  const off = onSubsChange(back.sync);
  const layer = page.modal('layer');
  await settle();
  const closed = [];
  trackSurface(() => closed.push('panel'));
  await settle();
  assert.equal(back.depth, 2);
  const popover = page.modal('popover over the panel');
  await settle();
  page.win.back();
  await settle();
  assert.equal(popover.isConnected, false, 'the later modal goes first');
  assert.deepEqual(closed, []);
  page.win.back();
  await settle();
  assert.deepEqual(closed, ['panel']);
  assert.equal(layer.isConnected, true, 'the layer under it stays');
  assert.equal(back.depth, 1);
  const release = trackSurface(() => closed.push('menu'));
  await settle();
  release(); // closed by itself
  release();
  await settle();
  assert.equal(back.depth, 1);
  assert.equal(openSurfaces().length, 0);
  off();
  back.dispose();
});

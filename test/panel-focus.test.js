'use strict';
// Where the focus goes when the panel of a computer closes (scripts/h5-shell/panels.mjs, "The panel" in docs/design/page-navigation.md), with the late half of the
// return held back and run by hand, so that nothing depends on timing.
const test = require('node:test');
const assert = require('node:assert/strict');

// A document with a terminal and two buttons of the rail; `visible` is what `:focus-visible` answers.
function setup() {
  const listeners = [];
  const doc = {
    body: { closest: () => null },
    activeElement: null,
    addEventListener: (type, run) => listeners.push(run),
    removeEventListener: () => {},
  };
  const element = (name, rail) => ({
    name, visible: false, isConnected: true,
    closest: selector => (rail && selector.includes('#h5-columns-nav') ? {} : null),
    matches() { return this.visible; },
    focus() { if (doc.activeElement === this) return; doc.activeElement = this; for (const run of listeners) run({ target: this }); },
    blur() { if (doc.activeElement === this) doc.activeElement = doc.body; },
  });
  doc.activeElement = doc.body;
  return { doc, terminal: element('terminal', false), sessions: element('sessions', true), settings: element('settings', true) };
}

async function start() {
  const { createStore } = await import('../scripts/h5-shell/store.mjs');
  const { startPanels } = await import('../scripts/h5-shell/panels.mjs');
  const page = setup();
  const ui = createStore({ wide: true, settingsOpen: false, app: null, attention: { open: false }, needsOpen: false, shownTarget: 't1' });
  const late = [];
  const soon = [];
  startPanels(ui, { doc: page.doc, later: run => late.push(run), soon: run => soon.push(run) });
  const flush = queue => { for (const run of queue.splice(0)) run(); };
  page.terminal.focus();
  page.settings.focus(); // a mouse press on the rail opens Settings
  ui.set({ settingsOpen: true });
  flush(soon);
  // The close, by a press on `button` (or by nothing that moves the focus), up to the point where only the late return is left.
  const close = button => { if (button) button.focus(); ui.set({ settingsOpen: false }); flush(soon); };
  return { ...page, ui, close, runLate: () => flush(late) };
}

const at = page => (page.doc.activeElement === page.doc.body ? 'body' : page.doc.activeElement.name);

test('the rail holds the focus because of the press that closed the panel: it goes back to the page', async () => {
  const page = await start();
  page.close(page.sessions);
  page.runLate();
  assert.equal(at(page), 'terminal');
});

test('a rail button that gets the focus after the close keeps it, however late the return runs', async () => {
  for (const name of ['sessions', 'settings']) {
    const page = await start();
    page.close(page.sessions);
    page[name].focus(); // the same button the press was on, or another one
    page.runLate();
    assert.equal(at(page), name);
  }
});

test('a rail button with the keyboard focus keeps it', async () => {
  const page = await start();
  page.sessions.visible = true;
  page.close(page.sessions);
  page.runLate();
  assert.equal(at(page), 'sessions');
});

test('the focus left in the closed panel or nowhere goes back to the page', async () => {
  const page = await start();
  page.doc.activeElement = page.doc.body;
  page.close(null);
  page.runLate();
  assert.equal(at(page), 'terminal');
});

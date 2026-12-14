// What a pane of the page says and reads (scripts/h5-shell/pane-messages.mjs, used by pane.mjs): wheel gestures, column keys, the actions of a header, a device tag.
const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../scripts/h5-shell/pane-messages.mjs');

test('sideways wheel: a horizontal swipe or Shift+wheel, never a vertical scroll or a pinch', async () => {
  const { sidewaysDelta } = await load();
  assert.equal(sidewaysDelta({ deltaX: 30, deltaY: 4 }), 30);
  assert.equal(sidewaysDelta({ deltaX: -12, deltaY: 0 }), -12);
  assert.equal(sidewaysDelta({ deltaX: 4, deltaY: 30 }), 0, 'mostly vertical');
  assert.equal(sidewaysDelta({ deltaX: 0, deltaY: 100 }), 0);
  assert.equal(sidewaysDelta({ deltaX: 10, deltaY: 10 }), 0, 'a tie is vertical');
  assert.equal(sidewaysDelta({ deltaY: 100, shiftKey: true }), 100, 'Shift+wheel where the system does not turn it into deltaX');
  assert.equal(sidewaysDelta({ deltaX: 100, shiftKey: true }), 100);
  assert.equal(sidewaysDelta({ deltaX: 3, deltaMode: 1 }), 120, 'lines are 40px');
  assert.equal(sidewaysDelta({ deltaX: 1, deltaMode: 2 }, 900), 900, 'pages are the page width');
  assert.equal(sidewaysDelta({ deltaX: 30, ctrlKey: true }), 0, 'a pinch');
  assert.equal(sidewaysDelta({ deltaX: 30, metaKey: true }), 0);
  assert.equal(sidewaysDelta({}), 0);
  assert.equal(sidewaysDelta(), 0);
});

test('column keys: Ctrl+Alt+Left / Right', async () => {
  const { columnStep } = await load();
  assert.equal(columnStep({ key: 'ArrowRight', ctrlKey: true, altKey: true }), 1);
  assert.equal(columnStep({ key: 'ArrowLeft', ctrlKey: true, altKey: true }), -1);
  for (const other of [{ key: 'ArrowRight', ctrlKey: true }, { key: 'ArrowRight', altKey: true }, { key: 'ArrowRight', ctrlKey: true, altKey: true, metaKey: true },
    { key: 'ArrowRight', ctrlKey: true, altKey: true, shiftKey: true }, { key: 'ArrowUp', ctrlKey: true, altKey: true }, { key: 'l', ctrlKey: true, altKey: true }, {}]) {
    assert.equal(columnStep(other), 0, JSON.stringify(other));
  }
});

test('column move keys: Ctrl+Alt+Shift+Left / Right, never the step keys', async () => {
  const { columnMove, columnStep } = await load();
  assert.equal(columnMove({ key: 'ArrowRight', ctrlKey: true, altKey: true, shiftKey: true }), 1);
  assert.equal(columnMove({ key: 'ArrowLeft', ctrlKey: true, altKey: true, shiftKey: true }), -1);
  for (const other of [{ key: 'ArrowRight', ctrlKey: true, altKey: true }, { key: 'ArrowRight', ctrlKey: true, shiftKey: true }, { key: 'ArrowRight', altKey: true, shiftKey: true },
    { key: 'ArrowRight', ctrlKey: true, altKey: true, shiftKey: true, metaKey: true }, { key: 'ArrowUp', ctrlKey: true, altKey: true, shiftKey: true }, {}]) {
    assert.equal(columnMove(other), 0, JSON.stringify(other));
  }
  assert.equal(columnStep({ key: 'ArrowRight', ctrlKey: true, altKey: true, shiftKey: true }), 0, 'a move is never a step');
});

test('Cmd/Ctrl+Shift+Enter maximizes or restores; Alt or an IME composition does not', async () => {
  const { maximizeKey } = await load();
  assert.equal(maximizeKey({ key: 'Enter', metaKey: true, shiftKey: true }), true);
  assert.equal(maximizeKey({ key: 'Enter', ctrlKey: true, shiftKey: true }), true);
  assert.equal(maximizeKey({ key: 'Enter', metaKey: true }), false, 'Cmd+Enter is the map\'s Add parent topic');
  assert.equal(maximizeKey({ key: 'Enter', shiftKey: true }), false, 'Shift+Enter is Add topic before');
  assert.equal(maximizeKey({ key: 'Enter', metaKey: true, shiftKey: true, altKey: true }), false);
  assert.equal(maximizeKey({ key: 'Enter', metaKey: true, shiftKey: true, isComposing: true }), false);
  assert.equal(maximizeKey({ key: 'Enter', ctrlKey: true, shiftKey: true, keyCode: 229 }), false);
});

test('header actions read by a pane: only the agreed events', async () => {
  const { readAction, MESSAGE_TYPE } = await load();
  assert.equal(MESSAGE_TYPE, 't-agent-pane');
  assert.deepEqual(readAction({ type: 't-agent-pane', event: 'tasks', toggle: true }), { event: 'tasks', toggle: true });
  assert.deepEqual(readAction({ type: 't-agent-pane', event: 'tasks' }), { event: 'tasks', toggle: false });
  assert.deepEqual(readAction({ type: 't-agent-pane', event: 'width' }), { event: 'width' });
  assert.deepEqual(readAction({ type: 't-agent-pane', event: 'width', mode: 'wide', cols: 160 }), { event: 'width', mode: 'wide', cols: 160 });
  assert.deepEqual(readAction({ type: 't-agent-pane', event: 'width', mode: 'fit' }), { event: 'width', mode: 'fit' });
  for (const event of ['rename', 'restart', 'reload']) assert.deepEqual(readAction({ type: 't-agent-pane', event }), { event });
  assert.deepEqual(readAction({ type: 't-agent-pane', event: 'width', mode: 'odd', cols: 3 }), { event: 'width' });
  assert.equal(readAction({ type: 'other', event: 'rename' }), null);
  assert.equal(readAction({ type: 't-agent-pane', event: 'open' }), null);
  assert.equal(readAction({ type: 't-agent-pane', event: 'delete' }), null);
  assert.equal(readAction(null), null);
});

test('the device of a pane\'s task: a name or this machine, nothing else', async () => {
  const { readDevice, deviceOfRow } = await load();
  assert.deepEqual(readDevice({ name: ' K01 ', instanceId: 'i-1', local: false, extra: 1 }), { name: 'K01', instanceId: 'i-1', local: false, offline: false });
  assert.deepEqual(readDevice({ local: true }), { name: '', instanceId: '', local: true, offline: false }, 'this machine of an older server has no name');
  for (const bad of [null, 'K01', {}, { name: '' }, { name: 42 }, { local: 'yes' }]) assert.equal(readDevice(bad), null, JSON.stringify(bad));
  assert.equal(readDevice({ name: 'x'.repeat(200) }).name.length, 80);
  assert.equal(readDevice({ name: 'Off', offline: true }).offline, true);
  // From a tagged task row of the pane's list (h5.js deviceTag): this machine is named by `name`, a remote device by `label`.
  assert.deepEqual(deviceOfRow({ device: { key: 'local', local: true, label: 'This machine', name: 'MacBook', instanceId: 'm1', offline: false } }), { name: 'MacBook', instanceId: 'm1', local: true, offline: false });
  assert.deepEqual(deviceOfRow({ device: { key: 'remote:7', local: false, label: 'VPS', name: '', instanceId: 'v1', offline: true } }), { name: 'VPS', instanceId: 'v1', local: false, offline: true });
  assert.equal(deviceOfRow({ device: null }), null);
  assert.equal(deviceOfRow(null), null);
});

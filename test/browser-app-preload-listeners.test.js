// The event subscriptions of the browser UI's preload (apps/browser/main/preload.js): one ipcRenderer listener per channel however many parts of the
// UI subscribe, and none once they have all left. The preload runs here against a stand-in for Electron, so the listeners can be counted.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const surface = require('../apps/browser/main/ipc-surface');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'apps', 'browser', 'main', 'preload.js'), 'utf8');

function load() {
  const ipcRenderer = new EventEmitter();
  ipcRenderer.sendSync = () => 'en';
  ipcRenderer.invoke = () => Promise.resolve();
  let api;
  const errors = [];
  const electron = { ipcRenderer, contextBridge: { exposeInMainWorld: (_name, value) => { api = value; } } };
  vm.runInNewContext(SOURCE, { require: () => electron, window: { localStorage: { setItem() {} } }, console: { error: error => errors.push(error) } });
  return { api, ipcRenderer, errors };
}

// Every way the preload offers to listen: [channel, subscribe(callback), the message that reaches that callback].
function subscriptions(api) {
  const named = (group, channel, names) => Object.values(names).map(name => [channel, callback => group.on(name, callback), { name, payload: {} }]);
  return [
    ...named(api.tabs, surface.EVENT_CHANNEL, surface.EVENTS),
    ...named(api.page, surface.COMMAND_CHANNEL, surface.COMMANDS),
    ...named(api.data, surface.DATA_EVENT_CHANNEL, surface.DATA_EVENTS),
    ...named(api.extensions, surface.EXTENSION_EVENT_CHANNEL, surface.EXTENSION_EVENTS),
    [surface.GATE_EVENT_CHANNEL, callback => api.gate.on(callback), { view: null }],
  ];
}

const channels = [surface.EVENT_CHANNEL, surface.COMMAND_CHANNEL, surface.DATA_EVENT_CHANNEL, surface.EXTENSION_EVENT_CHANNEL, surface.GATE_EVENT_CHANNEL];
const counts = ipcRenderer => channels.map(channel => ipcRenderer.listenerCount(channel));

test('however many subscribe, a channel has one IPC listener, and none once they have left', () => {
  const { api, ipcRenderer } = load();
  assert.deepEqual(counts(ipcRenderer), [0, 0, 0, 0, 0]);
  // The parts of the UI mount and unmount many times, several of each at once (two components may follow the same event).
  for (let round = 0; round < 5; round += 1) {
    const stops = [...subscriptions(api), ...subscriptions(api)].map(([, subscribe]) => subscribe(() => {}));
    assert.deepEqual(counts(ipcRenderer), [1, 1, 1, 1, 1]);
    stops.forEach(stop => stop());
    assert.deepEqual(counts(ipcRenderer), [0, 0, 0, 0, 0]);
  }
});

test('each subscriber hears its own event until it stops, and stopping twice or a failing subscriber takes nobody else with it', () => {
  const { api, ipcRenderer, errors } = load();
  for (const [channel, subscribe, message] of subscriptions(api)) {
    let heard = 0;
    const callback = () => { heard += 1; };
    const failing = subscribe(() => { throw new Error('subscriber'); });
    const first = subscribe(callback);
    const second = subscribe(callback);
    ipcRenderer.emit(channel, {}, message);
    assert.equal(heard, 2, channel);
    first();
    first();
    ipcRenderer.emit(channel, {}, message);
    assert.equal(heard, 3, channel);
    second();
    failing();
    ipcRenderer.emit(channel, {}, message);
    assert.equal(heard, 3, channel);
    assert.equal(ipcRenderer.listenerCount(channel), 0, channel);
  }
  assert.ok(errors.length, 'the failure is reported');
});

// The model of the Engine proxy app (scripts/h5-shell/engine-proxy-model.mjs): what the engine answers, the line under the switch, when the switch is disabled and how often the
// page asks again. "Engine proxy" in docs/design/apps-and-navigation.md. The real page is scripts/test-h5-engine-proxy-browser.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'engine-proxy-model.mjs')).href);
const status = (state, extra = {}) => ({ available: true, enabled: false, state, port: null, error: null, since: null, profile: true, ...extra });

test('an answer without a proxy (an older engine) is an engine with nothing to offer; a bad field falls back', async () => {
  const { normalizeProxy, isUnavailable } = await load();
  for (const answer of [null, undefined, {}, { proxy: null }, { proxy: 'on' }, 'x']) {
    const proxy = normalizeProxy(answer);
    assert.deepEqual([proxy.state, proxy.available, proxy.enabled, isUnavailable(proxy)], ['unsupported', false, false, true]);
  }
  const proxy = normalizeProxy({ supported: true, proxy: { available: true, enabled: true, state: 'bogus', port: 70000, error: 'SOMETHING', since: 5, profile: 'yes' } });
  assert.deepEqual(proxy, { available: true, enabled: true, state: 'off', port: null, error: null, since: null, profile: false, other: null });
  assert.deepEqual(normalizeProxy({ proxy: { available: true, enabled: true, state: 'ready', port: 41080, error: null, since: '2026-12-12T09:59:00.000Z', profile: true } }),
    { available: true, enabled: true, state: 'ready', port: 41080, error: null, since: '2026-12-12T09:59:00.000Z', profile: true, other: null });
});

test('another proxy of the computer: a known kind gives one sentence, a missing or unknown kind none', async () => {
  const { normalizeProxy, otherLine, OTHER_KIND_TEXT } = await load();
  assert.deepEqual(OTHER_KIND_TEXT, { env: 'environment variables', local_app: 'a proxy app', system: 'the system proxy' });
  assert.equal(normalizeProxy({ proxy: status('off') }).other, null, 'an engine that sends no field');
  assert.equal(normalizeProxy({ proxy: status('off', { other: '10.0.0.1:7890' }) }).other, null, 'an address or an unknown kind is dropped');
  assert.equal(otherLine(normalizeProxy({ proxy: status('off') })), '');
  assert.equal(otherLine(null), '');
  for (const [kind, name] of [['env', 'environment variables'], ['local_app', 'a proxy app'], ['system', 'the system proxy']]) {
    const proxy = normalizeProxy({ proxy: status('off', { other: kind }) });
    assert.equal(proxy.other, kind);
    assert.equal(otherLine(proxy), `This computer already uses a proxy (${name}). While this is on, T-Agent and new terminals use the engine proxy instead; the other proxy is not changed.`);
  }
});

test('the line under the switch, by state and error', async () => {
  const { statusLine, ERROR_TEXT } = await load();
  assert.deepEqual(statusLine(null), { kind: 'none', text: '', error: false });
  assert.deepEqual(statusLine(status('off')), { kind: 'none', text: '', error: false }, 'off says nothing');
  assert.deepEqual(statusLine(status('starting', { enabled: true })), { kind: 'starting', text: 'Starting…', error: false });
  assert.deepEqual(statusLine(status('ready', { enabled: true, port: 41080 })), { kind: 'text', text: 'Running on 127.0.0.1:41080', error: false });
  assert.deepEqual(statusLine(status('ready', { enabled: true })), { kind: 'text', text: 'Running on 127.0.0.1', error: false }, 'no port, no colon');
  assert.deepEqual(statusLine(status('no_profile', { profile: false })), { kind: 'text', text: 'Set up your VPN profile in the Android app first: the proxy uses it.', error: false });
  assert.deepEqual(statusLine(status('unsupported', { available: false })), { kind: 'text', text: 'Not available on this engine.', error: false });
  assert.deepEqual(ERROR_TEXT, {
    PROXY_UNSUPPORTED: 'This computer is not supported', PROXY_DOWNLOAD_FAILED: 'Could not download the proxy program', PROXY_START_FAILED: 'Could not start the proxy', PROXY_PORT_BUSY: 'The port is in use',
  });
  for (const [error, text] of Object.entries(ERROR_TEXT)) assert.deepEqual(statusLine(status('failed', { enabled: true, error })), { kind: 'text', text, error: true }, error);
  assert.equal(statusLine(status('failed', { enabled: true })).text, 'Could not start the proxy', 'a failure without a code reads as a failed start');
  assert.equal(statusLine(status('failed', { enabled: true, available: false, error: 'PROXY_UNSUPPORTED' })).text, 'This computer is not supported', 'a failed start is not "not available"');
});

test('the switch is disabled before the status is read, while it is saved, with no profile and where the engine has no proxy', async () => {
  const { switchDisabled } = await load();
  assert.equal(switchDisabled(null), true);
  assert.equal(switchDisabled(status('off'), true), true, 'busy');
  assert.equal(switchDisabled(status('off')), false);
  assert.equal(switchDisabled(status('starting', { enabled: true })), false);
  assert.equal(switchDisabled(status('ready', { enabled: true })), false);
  assert.equal(switchDisabled(status('failed', { enabled: true })), false, 'a failed start can be turned off');
  assert.equal(switchDisabled(status('no_profile', { profile: false })), true);
  assert.equal(switchDisabled(status('no_profile', { enabled: true, profile: false })), false, 'turning it off stays possible');
  assert.equal(switchDisabled(status('unsupported', { available: false })), true);
  assert.equal(switchDisabled(status('off', { available: false })), true);
});

test('the page asks again every 5 s while the proxy is starting and every 30 s otherwise', async () => {
  const { pollDelay, POLL_STARTING_MS, POLL_IDLE_MS } = await load();
  assert.deepEqual([POLL_STARTING_MS, POLL_IDLE_MS], [5000, 30000]);
  assert.equal(pollDelay(status('starting', { enabled: true })), 5000);
  for (const state of ['off', 'ready', 'failed', 'no_profile', 'unsupported']) assert.equal(pollDelay(status(state)), 30000, state);
  assert.equal(pollDelay(null), 30000);
});

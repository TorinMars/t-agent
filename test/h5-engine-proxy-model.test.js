// The model of the Engine proxy app (scripts/h5-shell/engine-proxy-model.mjs): what the engine answers, the line under the switch, when the switch is disabled and how often the
// page asks again. "Engine proxy" in docs/design/apps-and-navigation.md. The real page is scripts/test-h5-engine-proxy-browser.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'engine-proxy-model.mjs')).href);
const DEF = { id: 'default', name: 'Default', proxies: 0, groups: 0 };
const status = (state, extra = {}) => ({ available: true, enabled: false, state, port: null, error: null, since: null, profile: true, ...extra });

test('an answer without a proxy (an older engine) is an engine with nothing to offer; a bad field falls back', async () => {
  const { normalizeProxy, isUnavailable } = await load();
  for (const answer of [null, undefined, {}, { proxy: null }, { proxy: 'on' }, 'x']) {
    const proxy = normalizeProxy(answer);
    assert.deepEqual([proxy.state, proxy.available, proxy.enabled, isUnavailable(proxy)], ['unsupported', false, false, true]);
  }
  const proxy = normalizeProxy({ supported: true, proxy: { available: true, enabled: true, state: 'bogus', port: 70000, error: 'SOMETHING', since: 5, profile: 'yes' } });
  assert.deepEqual(proxy, { available: true, enabled: true, state: 'off', port: null, error: null, since: null, profile: false, subscription: DEF, other: null, mode: 'process', systemProxy: { state: 'unsupported', error: null }, tun: { state: 'unsupported', error: null } });
  assert.deepEqual(normalizeProxy({ proxy: { available: true, enabled: true, state: 'ready', port: 41080, error: null, since: '2026-12-12T09:59:00.000Z', profile: true } }),
    { available: true, enabled: true, state: 'ready', port: 41080, error: null, since: '2026-12-12T09:59:00.000Z', profile: true, subscription: DEF, other: null, mode: 'process', systemProxy: { state: 'unsupported', error: null }, tun: { state: 'unsupported', error: null } });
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
    PROXY_SUBSCRIPTION_MISSING: 'The subscription this engine uses was deleted. Choose another one.', PROXY_SUBSCRIPTION_FAILED: 'Could not fetch the subscription this engine uses',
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

test('the modes: an older engine sends none (no choice shown); a known mode and its parts are kept, anything else falls back', async () => {
  const { normalizeProxy, modeAvailable, showModes, MODES } = await load();
  assert.deepEqual(MODES, ['process', 'system', 'tun']);
  const old = normalizeProxy({ proxy: status('ready', { enabled: true }) });
  assert.equal(old.mode, 'process');
  assert.equal(showModes(old), false, 'the engine has neither the system proxy nor the VPN mode');
  assert.equal(modeAvailable(old, 'process'), true);
  assert.equal(modeAvailable(old, 'tun'), false);
  const mac = normalizeProxy({ proxy: status('ready', { enabled: true, mode: 'tun', system_proxy: { state: 'off', error: null }, tun: { state: 'ready', error: null } }) });
  assert.equal(mac.mode, 'tun');
  assert.equal(showModes(mac), true);
  assert.deepEqual([modeAvailable(mac, 'system'), modeAvailable(mac, 'tun')], [true, true]);
  const bad = normalizeProxy({ proxy: status('ready', { enabled: true, mode: 'vpn', system_proxy: { state: 'weird', error: '/etc/passwd' }, tun: 'x' }) });
  assert.equal(bad.mode, 'process');
  assert.deepEqual(bad.systemProxy, { state: 'off', error: null });
  assert.deepEqual(bad.tun, { state: 'unsupported', error: null });
  assert.equal(showModes(normalizeProxy({ proxy: status('unsupported', { available: false, tun: { state: 'off' } }) })), false, 'an engine with no proxy shows nothing');
});

test('the line of the chosen mode: the system proxy on, the TUN starting and ready, each error; nothing for the process mode or a switch that is off', async () => {
  const { normalizeProxy, modeLine, MODE_ERROR_TEXT, pollDelay } = await load();
  const make = (mode, part, extra = {}) => normalizeProxy({ proxy: status('ready', { enabled: true, mode, system_proxy: { state: 'off' }, tun: { state: 'off' }, ...part, ...extra }) });
  assert.deepEqual(modeLine(null), { kind: 'none', text: '', error: false });
  assert.equal(modeLine(make('process', {})).kind, 'none');
  assert.equal(modeLine(make('system', { system_proxy: { state: 'on' } }, { enabled: false })).kind, 'none');
  assert.equal(modeLine(make('system', { system_proxy: { state: 'on' } })).text, 'The network proxy settings of this computer point at the proxy.');
  assert.equal(modeLine(make('tun', { tun: { state: 'starting' } })).text, 'Starting the VPN (TUN): macOS may ask for your administrator password.');
  assert.equal(modeLine(make('tun', { tun: { state: 'ready' } })).text, 'The VPN (TUN) is on: the traffic of this computer goes through the proxy rules.');
  assert.equal(pollDelay(make('tun', { tun: { state: 'starting' } })), 5000, 'asked again soon while the prompt waits');
  assert.equal(pollDelay(make('tun', { tun: { state: 'ready' } })), 30000);
  assert.deepEqual(Object.keys(MODE_ERROR_TEXT).sort(), ['SYSTEM_PROXY_FAILED', 'SYSTEM_PROXY_RESTORE_FAILED', 'TUN_IN_USE', 'TUN_NOT_AUTHORIZED', 'TUN_START_FAILED', 'TUN_STOP_FAILED']);
  for (const [error, text] of Object.entries(MODE_ERROR_TEXT)) {
    const part = error.startsWith('TUN') ? { tun: { state: 'failed', error } } : { system_proxy: { state: 'failed', error } };
    assert.deepEqual(modeLine(make(error.startsWith('TUN') ? 'tun' : 'system', part)), { kind: 'text', text, error: true }, error);
  }
});

test('a failed TUN says the step and the AppleScript error number; unknown values and an older engine add nothing', async () => {
  const { normalizeProxy, modeLine, TUN_STEP_TEXT } = await load();
  const line = tun => modeLine(normalizeProxy({ proxy: status('ready', { enabled: true, mode: 'tun', tun: { state: 'failed', error: 'TUN_START_FAILED', ...tun } }) }));
  assert.deepEqual(line({ step: 'script', number: 2 }), { kind: 'text', text: 'Could not start the VPN (TUN)', error: true, step: TUN_STEP_TEXT.script, number: 2 });
  assert.equal(line({ step: 'port' }).number, null);
  assert.equal(line({ step: 'ready', detail: 'can\'t download MMDB' }).detail, 'can\'t download MMDB');
  assert.equal(line({ step: '/etc/x', number: '2' }).step, undefined);
  assert.equal(line({}).step, undefined);
  const zh = fs.readFileSync(path.join(__dirname, '..', 'public/js/i18n-zh-ui.js'), 'utf8');
  for (const text of Object.values(TUN_STEP_TEXT)) assert.ok(zh.includes(JSON.stringify(text)), text);
});

test('the subscription this engine uses: the default for an older engine, a bad id falls back, a deleted one has no name; a missing one is its own line', async () => {
  const { normalizeProxy, statusLine, ERROR_TEXT } = await load();
  assert.deepEqual(normalizeProxy({ proxy: status('off') }).subscription, DEF, 'an engine that sends none');
  assert.deepEqual(normalizeProxy({ proxy: status('off', { subscription: { id: '../x', name: 'n' } }) }).subscription, DEF);
  assert.deepEqual(normalizeProxy({ proxy: status('off', { subscription: { id: 'work1', name: 'Work', proxies: 7, groups: 2 } }) }).subscription, { id: 'work1', name: 'Work', proxies: 7, groups: 2 });
  assert.equal(normalizeProxy({ proxy: status('off', { subscription: { id: 'work1', name: null } }) }).subscription.name, null);
  const missing = normalizeProxy({ proxy: status('no_profile', { enabled: true, error: 'PROXY_SUBSCRIPTION_MISSING', subscription: { id: 'work1', name: null } }) });
  assert.equal(missing.error, 'PROXY_SUBSCRIPTION_MISSING');
  assert.deepEqual(statusLine(missing), { kind: 'text', text: ERROR_TEXT.PROXY_SUBSCRIPTION_MISSING, error: true });
  assert.deepEqual(statusLine(normalizeProxy({ proxy: status('failed', { enabled: true, error: 'PROXY_SUBSCRIPTION_FAILED' }) })), { kind: 'text', text: 'Could not fetch the subscription this engine uses', error: true });
  assert.equal(statusLine(normalizeProxy({ proxy: status('no_profile', { profile: false }) })).error, false, 'no default profile stays the old line');
});

test('the list of subscriptions and the options of the select', async () => {
  const { normalizeSubscriptions, subscriptionChoices, subscriptionRowText, normalizeProxy } = await load();
  const answer = { max: 20, subscriptions: [
    { id: 'default', name: 'Default', default: true, has_url: true, hint: 'https://d.example/…1111', profile: { updated_at: 5, proxies: 12, groups: 3, error: null } },
    { id: 'work1', name: 'Work', hint: 'https://w.example/…2222', profile: { updated_at: null, proxies: 0, groups: 0, error: 'The subscription address could not be reached' } },
    { id: 'Bad Id', name: 'x' }, { name: 'no id' }, null,
  ] };
  const { list, max } = normalizeSubscriptions(answer);
  assert.equal(max, 20);
  assert.deepEqual(list.map(item => [item.id, item.isDefault, item.proxies, item.error]), [['default', true, 12, null], ['work1', false, 0, 'The subscription address could not be reached']]);
  assert.deepEqual(normalizeSubscriptions(null), { list: [], max: 20 });
  assert.deepEqual(subscriptionRowText(list[0]), { error: false, hint: 'https://d.example/…1111', template: '{1} nodes', n: 12 });
  assert.deepEqual(subscriptionRowText({ ...list[0], proxies: 1 }).template, '{1} node');
  assert.deepEqual(subscriptionRowText(list[1]), { error: true, hint: 'https://w.example/…2222', template: 'The subscription address could not be reached', n: null });
  assert.equal(subscriptionRowText({ ...list[0], fetched: false }).template, 'Not fetched yet');
  assert.equal(subscriptionRowText({ ...list[0], hasUrl: false }).template, 'No address yet');
  const proxy = id => normalizeProxy({ proxy: status('off', { subscription: { id, name: id === 'work1' ? 'Work' : null, proxies: 0, groups: 0 } }) });
  assert.deepEqual(subscriptionChoices(list, proxy('work1')), { value: 'work1', options: [{ id: 'default', label: 'Default', disabled: false }, { id: 'work1', label: 'Work', disabled: false }], missing: false });
  const gone = subscriptionChoices(list, proxy('gone-id'));
  assert.equal(gone.value, 'gone-id');
  assert.deepEqual(gone.options.at(-1), { id: 'gone-id', label: 'A deleted subscription', disabled: true });
  assert.equal(gone.missing, true);
  assert.deepEqual(subscriptionChoices(null, proxy('work1')).options.map(option => option.id), ['work1'], 'before the list is read: only the chosen one');
});

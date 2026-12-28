// The Engine proxy app, as pure functions (no React, no fetch): what the engine answers, the line under the switch and how often the page asks again ("Engine proxy" in
// docs/design/apps-and-navigation.md). The route is the status of this engine's core for the engine proxy, on the engine the page is open on: GET /api/vpn/engine-core answers `proxy`, PUT
// /api/vpn/engine-core { proxy_enabled, proxy_mode, force } answers the same status. The three modes ("The three modes" in docs/design/vpn-engine-proxy.md): this engine and its
// terminals only (`process`), the network proxy settings of the computer (`system`), a virtual network device that carries all traffic (`tun`, the computer's "VPN" mode).

export const ENGINE_CORE_URL = '/api/vpn/engine-core';
// The shared list of subscriptions ("Several subscriptions" in docs/design/android-vpn.md): the engine proxy of each engine chooses one (`proxy_subscription`).
export const SUBSCRIPTIONS_URL = '/api/vpn/subscriptions';
export const DEFAULT_SUBSCRIPTION = 'default';
export const SUBSCRIPTION_NAME_MAX = 60;
// While the proxy is starting the page asks again every 5 s, otherwise every 30 s; it asks nothing while the page is hidden.
export const POLL_STARTING_MS = 5000;
export const POLL_IDLE_MS = 30000;

const STATES = ['off', 'starting', 'ready', 'failed', 'no_profile', 'unsupported'];
// The kinds of another proxy the computer already uses (`proxy.other`, never an address) and how a sentence names them.
const OTHERS = ['env', 'local_app', 'system'];
export const OTHER_KIND_TEXT = { env: 'environment variables', local_app: 'a proxy app', system: 'the system proxy' };
const ERRORS = ['PROXY_UNSUPPORTED', 'PROXY_DOWNLOAD_FAILED', 'PROXY_START_FAILED', 'PROXY_PORT_BUSY', 'PROXY_SUBSCRIPTION_MISSING', 'PROXY_SUBSCRIPTION_FAILED'];
export const MODES = ['process', 'system', 'tun'];
const MODE_STATES = ['off', 'starting', 'on', 'ready', 'failed', 'unsupported'];
const MODE_ERRORS = ['SYSTEM_PROXY_FAILED', 'SYSTEM_PROXY_RESTORE_FAILED', 'TUN_NOT_AUTHORIZED', 'TUN_START_FAILED', 'TUN_STOP_FAILED', 'TUN_IN_USE'];

// The English text of each error of a failed start (the Chinese is in public/js/i18n-zh-ui.js).
export const ERROR_TEXT = {
  PROXY_UNSUPPORTED: 'This computer is not supported',
  PROXY_DOWNLOAD_FAILED: 'Could not download the proxy program',
  PROXY_START_FAILED: 'Could not start the proxy',
  PROXY_PORT_BUSY: 'The port is in use',
  PROXY_SUBSCRIPTION_MISSING: 'The subscription this engine uses was deleted. Choose another one.',
  PROXY_SUBSCRIPTION_FAILED: 'Could not fetch the subscription this engine uses',
};
export const MODE_ERROR_TEXT = {
  SYSTEM_PROXY_FAILED: 'Could not change the network proxy settings of this computer',
  SYSTEM_PROXY_RESTORE_FAILED: 'Could not put the previous network proxy settings back',
  TUN_NOT_AUTHORIZED: 'The administrator password was not entered, so the VPN (TUN) was not started',
  TUN_START_FAILED: 'Could not start the VPN (TUN)',
  TUN_STOP_FAILED: 'Could not stop the VPN (TUN)',
  TUN_IN_USE: 'Another VPN or tunnel already carries the traffic of this computer',
};
// The short line under a failed start or stop of the TUN: the step that failed (an engine that sends none, an older one, has no line).
export const TUN_STEP_TEXT = {
  port: 'Failed at: finding a free port',
  excludes: 'Failed at: reading the addresses to leave outside',
  config: 'Failed at: building the configuration',
  program: 'Failed at: finding the proxy program',
  stage: 'Failed at: writing the temporary configuration',
  authorization: 'Failed at: the administrator password window',
  script: 'Failed at: the start or stop commands run as administrator',
  verify: 'Failed at: checking the result',
  ready: 'Failed at: waiting for the proxy program to answer',
  internal: 'Failed at: an internal error',
};
export const TUN_ERROR_NUMBER_TEXT = 'AppleScript error {1}';
export const MODE_LABEL = { process: 'This engine and its terminals only', system: 'System proxy', tun: 'VPN (TUN)' };
export const MODE_HELP = {
  process: 'Only this engine and the programs it starts use the proxy.',
  system: 'Sets the network proxy of this computer (HTTP, HTTPS and SOCKS) for every network service, so programs that follow the system proxy use it. The previous settings are put back when you turn this off, change the mode or the proxy stops.',
  tun: 'Sends all traffic of this computer through the proxy rules with a virtual network device (TUN). A real macOS VPN needs Apple permissions that T-Agent does not have, so this is how the VPN mode works.',
};
export const MODE_TITLE = 'How this computer uses the proxy';
export const TUN_WARNING = 'macOS asks for your administrator password when the VPN (TUN) starts and when it stops. It may disturb other VPN apps. Connections to linked engines, tunnels and the local network stay outside the tunnel.';
export const SYSTEM_ON_TEXT = 'The network proxy settings of this computer point at the proxy.';
export const TUN_STARTING_TEXT = 'Starting the VPN (TUN): macOS may ask for your administrator password.';
export const TUN_READY_TEXT = 'The VPN (TUN) is on: the traffic of this computer goes through the proxy rules.';
export const IN_USE_TITLE = 'Replace the network proxy?';
export const IN_USE_BODY = 'This computer already has a network proxy set (maybe by another proxy app). If you continue, it is replaced while this is on and put back when you turn this off.';
export const IN_USE_CONFIRM = 'Replace';
export const NO_PROFILE_TEXT = 'Set up your VPN profile in the Android app first: the proxy uses it.';
export const UNSUPPORTED_TEXT = 'Not available on this engine.';
export const STARTING_TEXT = 'Starting…';
export const UNREADABLE_TEXT = 'The status of the proxy could not be read.';
export const SWITCH_LABEL = 'Use the proxy for this engine and its terminals';
export const EXPLANATION = 'The engine’s own requests and the programs it starts use this proxy. Terminals that are already open keep their old settings; new terminals use it. Programs that ignore proxy settings are not covered. A terminal’s own startup file (such as .zshrc) that sets proxy variables takes priority in that terminal.';
export const PROFILE_NOTE = 'It uses the subscription chosen above and runs only on this computer (127.0.0.1).';
export const SUBSCRIPTION_LABEL = 'Subscription for this engine';
export const SUBSCRIPTION_HELP = 'The default subscription is the one the Android app uses. Each engine chooses its own.';
export const SUBSCRIPTION_DELETED_OPTION = 'A deleted subscription';
export const SUBSCRIPTIONS_MANAGE = 'Manage subscriptions';

// The status of the answer of the route, or `{ ...unsupported }` for an engine that sends no `proxy` (an older version, or a route it does not have).
export function normalizeProxy(answer) {
  const proxy = answer && typeof answer === 'object' && answer.proxy && typeof answer.proxy === 'object' ? answer.proxy : null;
  if (!proxy) return { available: false, enabled: false, state: 'unsupported', port: null, error: null, since: null, profile: false, subscription: chosenOf(null), other: null, mode: 'process', systemProxy: modeState(null), tun: modeState(null) };
  const port = Number.isInteger(proxy.port) && proxy.port > 0 && proxy.port < 65536 ? proxy.port : null;
  return {
    available: proxy.available === true,
    enabled: proxy.enabled === true,
    state: STATES.includes(proxy.state) ? proxy.state : 'off',
    port,
    error: ERRORS.includes(proxy.error) ? proxy.error : null,
    since: typeof proxy.since === 'string' ? proxy.since : null,
    profile: proxy.profile === true,
    subscription: chosenOf(proxy.subscription), // an older engine sends none: the default
    other: OTHERS.includes(proxy.other) ? proxy.other : null, // an older engine sends none
    mode: MODES.includes(proxy.mode) ? proxy.mode : 'process',
    systemProxy: modeState(proxy.system_proxy), // an older engine sends none: its modes are unsupported
    tun: modeState(proxy.tun),
  };
}

// The subscription this engine's proxy uses: { id, name (null: it was deleted), proxies, groups }.
const SUBSCRIPTION_ID = /^[a-z0-9][a-z0-9-]{1,23}$/;
function chosenOf(value) {
  const count = number => (Number.isInteger(number) && number >= 0 ? number : 0);
  if (!value || typeof value !== 'object' || typeof value.id !== 'string' || (value.id !== DEFAULT_SUBSCRIPTION && !SUBSCRIPTION_ID.test(value.id))) return { id: DEFAULT_SUBSCRIPTION, name: 'Default', proxies: 0, groups: 0 };
  return { id: value.id, name: typeof value.name === 'string' ? value.name.slice(0, SUBSCRIPTION_NAME_MAX) : null, proxies: count(value.proxies), groups: count(value.groups) };
}

// The answer of GET /api/vpn/subscriptions as the page uses it: the default first, then the others as the server sorted them. A bad entry is dropped.
export function normalizeSubscriptions(answer) {
  const list = answer && Array.isArray(answer.subscriptions) ? answer.subscriptions : [];
  const out = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || typeof raw.name !== 'string') continue;
    if (raw.id !== DEFAULT_SUBSCRIPTION && !SUBSCRIPTION_ID.test(raw.id)) continue;
    const profile = raw.profile && typeof raw.profile === 'object' ? raw.profile : {};
    out.push({
      id: raw.id, name: raw.name.slice(0, SUBSCRIPTION_NAME_MAX), isDefault: raw.id === DEFAULT_SUBSCRIPTION, hasUrl: raw.has_url !== false, hint: typeof raw.hint === 'string' ? raw.hint : '',
      proxies: Number.isInteger(profile.proxies) ? profile.proxies : 0, error: typeof profile.error === 'string' && profile.error ? profile.error : null, fetched: Boolean(profile.updated_at), usedByPhone: raw.in_use_by_app === true,
    });
  }
  return { list: out, max: answer && Number.isInteger(answer.max) ? answer.max : 20 };
}

// The options of the select "Subscription for this engine": every subscription by name; when the chosen one is not in the list (deleted) it is shown as a disabled
// option, so the select never claims another subscription. `list` is null until it is read: then only the chosen one.
export function subscriptionChoices(list, proxy) {
  const chosen = proxy ? proxy.subscription : chosenOf(null);
  const options = (list || []).map(item => ({ id: item.id, label: item.name, disabled: false }));
  const present = options.some(option => option.id === chosen.id);
  if (!present) options.push({ id: chosen.id, label: chosen.name === null ? SUBSCRIPTION_DELETED_OPTION : chosen.name, disabled: chosen.name === null });
  return { value: chosen.id, options, missing: chosen.name === null };
}
// The secondary line of a subscription row: { error, hint, template, n } (the template is English with {1} for the count, the page translates it; the error is the
// server's message).
export function subscriptionRowText(item) {
  if (!item.hasUrl) return { error: false, hint: '', template: 'No address yet', n: null };
  if (item.error) return { error: true, hint: item.hint, template: item.error, n: null };
  if (!item.fetched) return { error: false, hint: item.hint, template: 'Not fetched yet', n: null };
  return { error: false, hint: item.hint, template: item.proxies === 1 ? '{1} node' : '{1} nodes', n: item.proxies };
}

function modeState(value) {
  if (!value || typeof value !== 'object') return { state: 'unsupported', error: null };
  return {
    state: MODE_STATES.includes(value.state) ? value.state : 'off',
    error: MODE_ERRORS.includes(value.error) ? value.error : null,
    ...(Object.hasOwn(TUN_STEP_TEXT, value.step) ? { step: value.step } : {}),
    ...(Number.isInteger(value.number) ? { number: value.number } : {}),
    ...(typeof value.detail === 'string' && value.detail ? { detail: value.detail.slice(0, 200) } : {}),
  };
}

// Which modes this engine offers: `process` always; `system` and `tun` only where the engine says they are not unsupported (macOS on the main engine).
export const modeAvailable = (proxy, mode) => mode === 'process' || (Boolean(proxy) && proxy.available && (mode === 'system' ? proxy.systemProxy.state : proxy.tun.state) !== 'unsupported');
export const showModes = proxy => Boolean(proxy) && !isUnavailable(proxy) && (modeAvailable(proxy, 'system') || modeAvailable(proxy, 'tun'));

// The line about the mode that is chosen: { kind: 'none' | 'text', text: English text, error: whether it is drawn as an error }.
export function modeLine(proxy) {
  const none = { kind: 'none', text: '', error: false };
  if (!proxy || !proxy.enabled) return none;
  const part = proxy.mode === 'system' ? proxy.systemProxy : proxy.mode === 'tun' ? proxy.tun : null;
  if (!part) return none;
  if (part.state === 'failed') {
    const text = MODE_ERROR_TEXT[part.error] || (proxy.mode === 'tun' ? MODE_ERROR_TEXT.TUN_START_FAILED : MODE_ERROR_TEXT.SYSTEM_PROXY_FAILED);
    return { kind: 'text', text, error: true, ...(part.step ? { step: TUN_STEP_TEXT[part.step], number: part.number ?? null, ...(part.detail ? { detail: part.detail } : {}) } : {}) };
  }
  if (proxy.mode === 'system' && part.state === 'on') return { kind: 'text', text: SYSTEM_ON_TEXT, error: false };
  if (proxy.mode === 'tun' && part.state === 'starting') return { kind: 'text', text: TUN_STARTING_TEXT, error: false };
  if (proxy.mode === 'tun' && part.state === 'ready') return { kind: 'text', text: TUN_READY_TEXT, error: false };
  return none;
}

// Whether the engine has nothing to offer: it says so itself (`unsupported`), or it says the proxy is not available and no start failed.
export const isUnavailable = proxy => Boolean(proxy) && (proxy.state === 'unsupported' || (!proxy.available && proxy.state !== 'failed'));

// The switch cannot be used: before the status is read, with no profile to use (turning it off stays possible when it is on) and where the engine has no proxy.
export function switchDisabled(proxy, busy = false) {
  if (!proxy || busy) return true;
  if (isUnavailable(proxy)) return true;
  return proxy.state === 'no_profile' && !proxy.enabled;
}

// What the line under the switch says: { kind: 'none' | 'starting' | 'text', text: English text, error: whether it is drawn as an error }.
export function statusLine(proxy) {
  if (!proxy) return { kind: 'none', text: '', error: false };
  if (isUnavailable(proxy)) return { kind: 'text', text: UNSUPPORTED_TEXT, error: false };
  switch (proxy.state) {
    case 'starting': return { kind: 'starting', text: STARTING_TEXT, error: false };
    case 'ready': return { kind: 'text', text: proxy.port ? `Running on 127.0.0.1:${proxy.port}` : 'Running on 127.0.0.1', error: false };
    case 'failed': return { kind: 'text', text: ERROR_TEXT[proxy.error] || ERROR_TEXT.PROXY_START_FAILED, error: true };
    case 'no_profile': return proxy.error === 'PROXY_SUBSCRIPTION_MISSING' ? { kind: 'text', text: ERROR_TEXT.PROXY_SUBSCRIPTION_MISSING, error: true } : { kind: 'text', text: NO_PROFILE_TEXT, error: false };
    default: return { kind: 'none', text: '', error: false };
  }
}

// The wait before the next read of the status.
export const pollDelay = proxy => (proxy && (proxy.state === 'starting' || (proxy.enabled && proxy.mode === 'tun' && proxy.tun.state === 'starting')) ? POLL_STARTING_MS : POLL_IDLE_MS);

// The line about another proxy of this computer, as English text with the kind in it (the page translates both), or '' when there is none.
export const otherLine = proxy => (proxy && OTHERS.includes(proxy.other) ? `This computer already uses a proxy (${OTHER_KIND_TEXT[proxy.other]}). While this is on, T-Agent and new terminals use the engine proxy instead; the other proxy is not changed.` : '');

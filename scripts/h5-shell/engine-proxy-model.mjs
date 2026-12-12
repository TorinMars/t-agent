// The Engine proxy app, as pure functions (no React, no fetch): what the engine answers, the line under the switch and how often the page asks again ("Engine proxy" in
// docs/design/apps-and-navigation.md). The route is the twin status of the VPN core on the engine the page is open on: GET /api/vpn/engine-core answers `proxy`, PUT
// /api/vpn/engine-core { proxy_enabled } answers the same status.

export const ENGINE_CORE_URL = '/api/vpn/engine-core';
// While the proxy is starting the page asks again every 5 s, otherwise every 30 s; it asks nothing while the page is hidden.
export const POLL_STARTING_MS = 5000;
export const POLL_IDLE_MS = 30000;

const STATES = ['off', 'starting', 'ready', 'failed', 'no_profile', 'unsupported'];
// The kinds of another proxy the computer already uses (`proxy.other`, never an address) and how a sentence names them.
const OTHERS = ['env', 'local_app', 'system'];
export const OTHER_KIND_TEXT = { env: 'environment variables', local_app: 'a proxy app', system: 'the system proxy' };
const ERRORS = ['PROXY_UNSUPPORTED', 'PROXY_DOWNLOAD_FAILED', 'PROXY_START_FAILED', 'PROXY_PORT_BUSY'];

// The English text of each error of a failed start (the Chinese is in public/js/i18n-zh-ui.js).
export const ERROR_TEXT = {
  PROXY_UNSUPPORTED: 'This computer is not supported',
  PROXY_DOWNLOAD_FAILED: 'Could not download the proxy program',
  PROXY_START_FAILED: 'Could not start the proxy',
  PROXY_PORT_BUSY: 'The port is in use',
};
export const NO_PROFILE_TEXT = 'Set up your VPN profile in the Android app first: the proxy uses it.';
export const UNSUPPORTED_TEXT = 'Not available on this engine.';
export const STARTING_TEXT = 'Starting…';
export const UNREADABLE_TEXT = 'The status of the proxy could not be read.';
export const SWITCH_LABEL = 'Use the proxy for this engine and its terminals';
export const EXPLANATION = 'The engine’s own requests and the programs it starts use this proxy. Terminals that are already open keep their old settings; new terminals use it. Programs that ignore proxy settings are not covered. A terminal’s own startup file (such as .zshrc) that sets proxy variables takes priority in that terminal.';
export const PROFILE_NOTE = 'It uses the profile of your VPN and runs only on this computer (127.0.0.1).';

// The status of the answer of the route, or `{ ...unsupported }` for an engine that sends no `proxy` (an older version, or a route it does not have).
export function normalizeProxy(answer) {
  const proxy = answer && typeof answer === 'object' && answer.proxy && typeof answer.proxy === 'object' ? answer.proxy : null;
  if (!proxy) return { available: false, enabled: false, state: 'unsupported', port: null, error: null, since: null, profile: false, other: null };
  const port = Number.isInteger(proxy.port) && proxy.port > 0 && proxy.port < 65536 ? proxy.port : null;
  return {
    available: proxy.available === true,
    enabled: proxy.enabled === true,
    state: STATES.includes(proxy.state) ? proxy.state : 'off',
    port,
    error: ERRORS.includes(proxy.error) ? proxy.error : null,
    since: typeof proxy.since === 'string' ? proxy.since : null,
    profile: proxy.profile === true,
    other: OTHERS.includes(proxy.other) ? proxy.other : null, // an older engine sends none
  };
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
    case 'no_profile': return { kind: 'text', text: NO_PROFILE_TEXT, error: false };
    default: return { kind: 'none', text: '', error: false };
  }
}

// The wait before the next read of the status.
export const pollDelay = proxy => (proxy && proxy.state === 'starting' ? POLL_STARTING_MS : POLL_IDLE_MS);

// The line about another proxy of this computer, as English text with the kind in it (the page translates both), or '' when there is none.
export const otherLine = proxy => (proxy && OTHERS.includes(proxy.other) ? `This computer already uses a proxy (${OTHER_KIND_TEXT[proxy.other]}). While this is on, T-Agent and new terminals use the engine proxy instead; the other proxy is not changed.` : '');

import { keep } from './keep.mjs';
// What the page says when an engine's update check failed ("A check that fails" in docs/design/update-check-and-versions.md). The engine reports one of two
// short codes (UPDATE_CHECK_NETWORK: GitHub could not be reached; UPDATE_CHECK_FAILED: anything else); an engine on an older version reports the code of
// the step that failed (GIT_FETCH_FAILED, VERSION_REQUEST_TIMEOUT), and a check that got no answer from the engine in time ends with REMOTE_TIMEOUT.
// The texts never carry a URL or the output of a command: they have the name of the engine and nothing else.

const NETWORK = new Set(['UPDATE_CHECK_NETWORK', 'GIT_FETCH_FAILED', 'VERSION_REQUEST_TIMEOUT']);
const OTHER = new Set(['UPDATE_CHECK_FAILED', 'REMOTE_TIMEOUT', 'UPDATE_CHECK_TIMEOUT']);

// 'network' | 'other' | null (the code is not a failed check: it has its own text).
export function checkFailureKind(code) {
  if (NETWORK.has(code)) return 'network';
  if (OTHER.has(code)) return 'other';
  return null;
}

// `tf(template, ...values)` fills {1}; `name` is the engine's name.
export function checkFailureText(kind, name, tf) {
  return kind === 'network'
    ? tf("Can't reach GitHub from {1}. Check the network or proxy of that computer.", keep(name))
    : tf('Could not check for updates on {1}.', keep(name));
}

// "Last checked 3 h ago" of the last check that worked; '' when there was none.
export function lastCheckedText(value, tf, now = Date.now()) {
  const at = value ? new Date(value).getTime() : NaN;
  if (!Number.isFinite(at)) return '';
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  if (minutes < 1) return tf('Last checked just now');
  if (minutes < 60) return tf('Last checked {1} min ago', minutes);
  if (minutes < 1440) return tf('Last checked {1} h ago', Math.floor(minutes / 60));
  return tf('Last checked {1} days ago', Math.floor(minutes / 1440));
}

// Ends the wait for a check's answer that does not come (the page's own limit, a little over what the server waits): the promise ends with UPDATE_CHECK_TIMEOUT.
export function withinLimit(promise, ms) {
  let timer;
  const limit = new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('UPDATE_CHECK_TIMEOUT')), ms); });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

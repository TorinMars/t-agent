// The pure part of the Shared clipboard page (ClipboardApp.jsx; "Shared clipboard" in docs/design/shared-clipboard.md).
export const CLIPBOARD_URL = 'api/clipboard';
export const APP_URL = 'api/apps/clipboard';
export const entryUrl = id => `${CLIPBOARD_URL}/entries/${encodeURIComponent(id)}`;
export const imageUrl = id => `${entryUrl(id)}/image`;
export const pinUrl = id => `${entryUrl(id)}/pin`;
export const listUrl = ({ q = '', limit = 50 } = {}) => `${CLIPBOARD_URL}?limit=${limit}${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ''}`;
export const changesUrl = after => `${CLIPBOARD_URL}/changes?after=${after}&wait=20`;
export const deviceUrl = id => `${CLIPBOARD_URL}/devices/${encodeURIComponent(id)}`;

// The line under a device's switch, by the state of its watcher.
export const STATE_TEXT = {
  running: 'Sharing its clipboard', paused: 'Paused: nothing is read from or written to its clipboard', off: 'The app is off',
  unsupported: 'Not a Mac: its clipboard is not shared (the history is still here)', 'needs-tools': 'Needs the Xcode command line tools (xcode-select --install)',
  starting: 'Starting…', denied: 'macOS does not allow reading the clipboard: allow it in System Settings, Privacy and Security', error: 'The clipboard helper failed',
  offline: 'Offline', unreachable: 'Cannot be reached', old: 'Needs an update of T-Agent',
};
export const stateText = device => STATE_TEXT[device && device.state] || '';

// Whether a change answer of the long poll means the list should be read again.
export const changed = (answer, seq) => Boolean(answer) && (answer.reset === true || answer.seq !== seq);

// What the page shows about where an entry came from: the current name of the engine when it is known, else the stored one.
export function sourceName(entry, devices) {
  const source = entry.source || {};
  const known = source.kind === 'engine' && (devices || []).find(device => device.instance_id === source.id);
  return known ? known.name : source.name || source.id || '';
}

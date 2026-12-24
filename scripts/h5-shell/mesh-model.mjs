// The Private network app as pure functions (no React, no fetch): what the engine answers and the lines drawn from it ("The page" in docs/design/private-network.md). The route is
// GET /api/mesh on the engine the page is open on; PUT /api/mesh { gateway_routes, proxy_port } changes the settings; the On switch is the app switch (PUT /api/apps/mesh { on }).

export const MESH_URL = '/api/mesh';
export const APP_URL = '/api/apps/mesh';
// While the helper is coming up the page asks again every 3 s, otherwise every 15 s; nothing while the page is hidden.
export const POLL_STARTING_MS = 3000;
export const POLL_IDLE_MS = 15000;

const PHONE_STATES = ['up', 'stopped', 'needs-consent', 'busy-vpn', 'not-registered', 'error'];
const STATES = ['off', 'unsupported', 'needs-key', 'downloading', 'starting', 'running', 'error'];

export const STATE_TEXT = {
  off: 'The private network is off',
  unsupported: 'This computer is not supported yet',
  'needs-key': 'This computer has no control key for the hub, so it cannot join',
  downloading: 'Downloading the helper program',
  starting: 'Joining the network…',
  running: 'Connected to the hub',
  error: 'Could not connect',
};

const text = (value, max = 200) => (typeof value === 'string' ? value.slice(0, max) : '');
const num = value => (Number.isFinite(value) && value >= 0 ? value : 0);
const list = (value, max) => (Array.isArray(value) ? value.filter(item => typeof item === 'string').slice(0, max).map(item => item.slice(0, 64)) : []);

// The status as the page uses it; anything missing or malformed gets a safe value. `null` (no route: an older engine) is an unsupported computer.
export function normalizeMesh(answer) {
  if (!answer || typeof answer !== 'object') return { available: false, enabled: false, state: 'unsupported', error: '', subnet: '', hub: { host: '', port: 0 }, self: { address: '', gatewayRoutes: [], proxy: '', proxyPort: 0, lastHandshake: 0, rxBytes: 0, txBytes: 0, flows: 0 }, members: [], binary: { state: 'missing' } };
  const self = answer.self && typeof answer.self === 'object' ? answer.self : {};
  const hub = answer.hub && typeof answer.hub === 'object' ? answer.hub : {};
  return {
    available: true,
    enabled: answer.enabled === true,
    state: STATES.includes(answer.state) ? answer.state : 'off',
    error: text(answer.error),
    subnet: text(answer.subnet, 32),
    hub: { host: text(hub.host, 64), port: num(hub.port) },
    self: {
      address: text(self.address, 32), gatewayRoutes: list(self.gatewayRoutes, 8), proxy: text(self.proxy, 64), proxyPort: num(self.proxyPort),
      lastHandshake: num(self.lastHandshake), rxBytes: num(self.rxBytes), txBytes: num(self.txBytes), flows: num(self.flows),
    },
    members: (Array.isArray(answer.members) ? answer.members : []).slice(0, 64).map(member => ({
      id: text(member && member.id, 80), name: text(member && member.name, 60), address: text(member && member.address, 32), self: Boolean(member && member.self),
      kind: ['engine', 'phone', 'other'].includes(member && member.kind) ? member.kind : 'other', routes: list(member && member.routes, 8), lastHandshake: num(member && member.lastHandshake),
      phone: member && member.phone && typeof member.phone === 'object' && PHONE_STATES.includes(member.phone.state) ? { state: member.phone.state, reason: text(member.phone.reason, 200), ...(member.phone.via === 'vpn' ? { via: 'vpn' } : {}) } : null,
    })),
    binary: { state: text(answer.binary && answer.binary.state, 20) || 'missing' },
  };
}

// "12 s ago", "3 min ago", "2 h ago" or "never" for a handshake time (seconds since 1970); `nowMs` is the clock.
export function agoText(seconds, nowMs = Date.now()) {
  if (!seconds) return 'never';
  const diff = Math.max(0, Math.round(nowMs / 1000 - seconds));
  if (diff < 90) return `${diff} s ago`;
  if (diff < 5400) return `${Math.round(diff / 60)} min ago`;
  return `${Math.round(diff / 3600)} h ago`;
}

export function pollDelay(mesh) { return mesh && (mesh.state === 'starting' || mesh.state === 'downloading') ? POLL_STARTING_MS : POLL_IDLE_MS; }

// The routes field as the person types them (separated by commas, spaces or lines) to a list; the engine checks each one.
export const parseRoutes = value => String(value || '').split(/[\s,;]+/).map(item => item.trim()).filter(Boolean);

// What the phone last said about its tunnel (the phone is asleep until it is woken; no word yet means it was never woken since this engine started).
export const PHONE_STATE_TEXT = {
  up: 'On',
  stopped: 'Off until woken',
  'needs-consent': 'Needs the VPN permission on the phone',
  'busy-vpn': 'Busy with another VPN',
  'not-registered': 'Not registered',
  error: 'Could not start',
};
// Up beside the phone's T-Agent VPN ("Together with the T-Agent VPN" in docs/design/private-network.md).
export const PHONE_UP_VIA_VPN = 'Up, through the T-Agent VPN';
export const phoneText = member => {
  if (!member || member.kind !== 'phone') return '';
  if (member.phone && member.phone.state === 'up' && member.phone.via === 'vpn') return PHONE_UP_VIA_VPN;
  return PHONE_STATE_TEXT[member.phone ? member.phone.state : ''] || 'Off until woken';
};

// What a wake answers (`POST /api/mesh/wake`): a sentence for the capsule.
export const wakeText = answer => (answer && answer.ok ? 'The phone is on' : (answer && answer.reason) || 'The phone did not answer');
export const WAKE_URL = '/api/mesh/wake';
export const memberUrl = id => `/api/mesh/members/${encodeURIComponent(id)}`;

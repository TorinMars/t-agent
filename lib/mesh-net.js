'use strict';
// The addressing rules of the private network ("Addresses and rules" in docs/design/private-network.md): pure functions, no I/O. The hub script
// (scripts/mesh/tagent-mesh-peer.sh) checks the same rules on the VPS; this is the engine's side, so a bad value never reaches the hub.
const DEFAULT_SUBNET = '10.8.8.0/24';
const HUB_HOST = 1;
const SELF_HOST = 10;
const PHONE_HOST = 20;
const FIRST_FREE_HOST = 30;
const MAX_ROUTES = 8;
// Never part of the mesh subnet or of a route behind a member: the owner's home LAN, the VPS LAN and Clash's fake-IP range.
const RESERVED = Object.freeze(['192.168.1.0/24', '10.2.0.0/22', '198.18.0.0/16', '127.0.0.0/8', '169.254.0.0/16']);
const PRIVATE = Object.freeze(['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16']);

function ipToInt(ip) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(ip));
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some(n => n > 255) || m.slice(1).some(p => p.length > 1 && p.startsWith('0'))) return null;
  return ((parts[0] * 2 ** 24) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}
const intToIp = n => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');

// { start, end, bits, ip } for a canonical CIDR (no host bits set), or null.
function parseCidr(text) {
  const m = /^([0-9.]+)\/(\d{1,2})$/.exec(String(text));
  if (!m) return null;
  const base = ipToInt(m[1]);
  const bits = Number(m[2]);
  if (base === null || bits > 32 || String(bits) !== m[2]) return null;
  const size = 2 ** (32 - bits);
  if (base % size !== 0) return null;
  return { start: base, end: base + size - 1, bits, ip: m[1] };
}
const overlaps = (a, b) => a.start <= b.end && b.start <= a.end;
const inside = (inner, outer) => inner.start >= outer.start && inner.end <= outer.end;
const isPrivate = range => PRIVATE.some(text => inside(range, parseCidr(text)));

// The subnet of the mesh: a private network of /16 to /28 that overlaps none of the reserved ranges (the optional `extra` are the networks behind members).
function validateSubnet(text, extra = []) {
  const range = parseCidr(text);
  if (!range) return { ok: false, error: 'The subnet must be a network like 10.8.8.0/24' };
  if (range.bits < 16 || range.bits > 28) return { ok: false, error: 'The subnet must have between 16 and 28 prefix bits' };
  if (!isPrivate(range)) return { ok: false, error: 'The subnet must be a private network (10.x, 172.16-31.x or 192.168.x)' };
  for (const other of [...RESERVED, ...extra]) {
    const o = parseCidr(other);
    if (o && overlaps(range, o)) return { ok: false, error: `The subnet overlaps ${other}` };
  }
  return { ok: true, range };
}

// A network behind a member (the gateway routes): private, at least /8, outside the mesh subnet, the VPS LAN and Clash's range. The home LAN is allowed here: it is the usual route.
function validateRoute(text, subnet = DEFAULT_SUBNET) {
  const range = parseCidr(text);
  if (!range) return { ok: false, error: `${text} is not a network like 192.168.1.0/24` };
  if (!isPrivate(range)) return { ok: false, error: `${text} is not a private network` };
  for (const other of [subnet, '10.2.0.0/22', '198.18.0.0/16']) if (overlaps(range, parseCidr(other))) return { ok: false, error: `${text} overlaps ${other}` };
  return { ok: true, range };
}

function validateRoutes(list, subnet = DEFAULT_SUBNET) {
  if (!Array.isArray(list)) return { ok: false, error: 'The routes must be a list' };
  if (list.length > MAX_ROUTES) return { ok: false, error: `At most ${MAX_ROUTES} routes` };
  const seen = new Set();
  for (const item of list) {
    const check = validateRoute(item, subnet);
    if (!check.ok) return check;
    if (seen.has(item)) return { ok: false, error: `${item} is listed twice` };
    seen.add(item);
  }
  return { ok: true };
}

const hostOf = (subnet, address) => {
  const range = parseCidr(subnet);
  const n = ipToInt(address);
  return range && n !== null && n >= range.start && n <= range.end ? n - range.start : null;
};
const addressOf = (subnet, host) => intToIp(parseCidr(subnet).start + host);

// A member address is inside the subnet and not the network, the hub or the broadcast address.
function validMemberAddress(subnet, address) {
  const range = parseCidr(subnet);
  const host = hostOf(subnet, address);
  return Boolean(range) && host !== null && host !== 0 && host !== HUB_HOST && range.start + host !== range.end;
}

// The address for a new member. `preferred` is tried first (TM1 .10, the phone .20); otherwise the first free one from .30 on. Addresses are fixed once given.
function allocate(subnet, members, preferred = null) {
  const taken = new Set(members.map(member => member.address));
  if (preferred && validMemberAddress(subnet, preferred) && !taken.has(preferred)) return preferred;
  const range = parseCidr(subnet);
  const last = range.end - range.start - 1;
  for (let host = FIRST_FREE_HOST; host <= last; host += 1) {
    const address = addressOf(subnet, host);
    if (!taken.has(address)) return address;
  }
  return null;
}

module.exports = {
  DEFAULT_SUBNET, HUB_HOST, SELF_HOST, PHONE_HOST, MAX_ROUTES, RESERVED, ipToInt, intToIp, parseCidr, overlaps, validateSubnet, validateRoute, validateRoutes,
  validMemberAddress, allocate, addressOf, hostOf,
};

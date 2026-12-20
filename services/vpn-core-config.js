'use strict';
// The config of the engine's twin core, derived from the profile the engine already holds ("The config" in docs/design/vpn-engine-core.md). Pure: no
// file system, no clock. The twin is the phone's core without a tunnel: the same proxies, proxy providers, groups, rule providers, rules and geo
// settings, so it downloads and tests exactly what the phone's core would; it has no way in at all except the controller on 127.0.0.1 with a secret
// made for each start. The keys it removes are those apps/android/.../core/VpnConfig.kt removes (`DROPPED`, compared by test/vpn-core.test.js), and it
// completes the DNS block the same way, so both cores resolve names alike.
const YAML = require('yaml');

// Removed from the profile: every inbound (proxy ports, listeners, tunnels, the tun, LAN access), every other way to the controller or a UI, the
// interface binding (the engine routes by its own system) and the TCP keep-alive keys. The same list as VpnConfig.DROPPED of the app.
const DROPPED = Object.freeze([
  'port', 'socks-port', 'mixed-port', 'redir-port', 'tproxy-port', 'listeners', 'tunnels', 'authentication', 'skip-auth-prefixes', 'lan-allowed-ips', 'lan-disallowed-ips',
  'bind-address', 'external-controller-unix', 'external-controller-tls', 'external-controller-cors', 'external-controller-pipe', 'external-ui', 'external-ui-name', 'external-ui-url',
  'external-doh-server', 'interface-name', 'routing-mark', 'tun', 'iptables', 'ebpf', 'experimental', 'keep-alive-idle', 'keep-alive-interval',
]);

// The DNS block of a profile that has none (VpnConfig.defaultDns of the app): every key a profile's own block lacks is taken from it.
const defaultDns = () => ({
  enable: true,
  ipv6: false,
  'enhanced-mode': 'fake-ip',
  'fake-ip-range': '198.18.0.1/16',
  'default-nameserver': ['223.5.5.5', '119.29.29.29'],
  nameserver: ['https://dns.alidns.com/dns-query', 'https://doh.pub/dns-query'],
});

// mihomo's default test address (constant.DefaultTestURL) and timeout, and the interval of a url-test or fallback group without one
// (adapter/outboundgroup/parser.go: 0 becomes 300 for a group that lists proxies).
const DEFAULT_TEST_URL = 'https://www.gstatic.com/generate_204';
const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_INTERVAL_S = 300;
const MIN_INTERVAL_S = 60;
// The groups the engine tests and the phone may be told the choice of: mihomo lets a url-test and a fallback group be pinned (`PUT /proxies/<group>`,
// outboundgroup.SelectAble); a load-balance group cannot be pinned, so the phone keeps testing it itself.
const TESTED_TYPES = Object.freeze(['url-test', 'fallback']);

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

class TwinConfigError extends Error {
  constructor(message) { super(message); this.name = 'TwinConfigError'; this.code = 'VPN_CORE_BAD_PROFILE'; }
}

// The profile as a plain object (aliases resolved into copies, merge keys merged), or throws TwinConfigError.
function readProfile(text) {
  let doc;
  try { doc = YAML.parse(String(text || ''), { maxAliasCount: 100, merge: true }); } catch { throw new TwinConfigError('The profile is not valid YAML'); }
  if (!isObject(doc) || (!Array.isArray(doc.proxies) && !isObject(doc['proxy-providers']))) throw new TwinConfigError('The profile is not a Clash profile');
  // A deep copy: the YAML reader shares the objects of an alias, which the writer would turn back into anchors.
  return JSON.parse(JSON.stringify(doc));
}

// The twin's config as YAML text. `port`: the controller's port on 127.0.0.1; `secret`: the controller's secret (never logged). `proxyPort` (optional): the
// engine proxy ("The engine proxy" in docs/design/vpn-engine-proxy.md) adds one inbound, a `mixed-port` (HTTP and SOCKS) on 127.0.0.1 only, with no
// authentication; everything else stays as the twin has it. Without it the config has no inbound at all (the phone's parity).
//
// TUN mode ("The three modes" in docs/design/vpn-engine-proxy.md): `tun` = { cidrs, hosts, stack } adds a `tun` section, so the traffic of the whole computer
// goes through the core's rules. `cidrs` (addresses of linked engines, tunnel servers, the connections of `ssh`) and the private ranges are put in
// `route-exclude-address` (they never enter the device) and in rules before the profile's own (DIRECT); `hosts` are DIRECT by rule and answer with their
// real address (`fake-ip-filter`). The core's own connections use the real interface (`auto-detect-interface`). `interfaceName` (the non-root twin that
// runs next to a TUN) binds the twin's own connections to the real interface, so its node tests do not enter the tunnel.
function twinConfig(text, { port, secret, proxyPort = null, tun = null, interfaceName = null }) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new TypeError('port');
  if (proxyPort !== null && (!Number.isInteger(proxyPort) || proxyPort < 1 || proxyPort > 65535 || proxyPort === port)) throw new TypeError('proxyPort');
  if (typeof secret !== 'string' || secret.length < 16) throw new TypeError('secret');
  const doc = readProfile(text);
  for (const key of DROPPED) delete doc[key];
  doc['allow-lan'] = false;
  if (proxyPort !== null) {
    doc['mixed-port'] = proxyPort;
    doc['bind-address'] = '127.0.0.1';
  }
  if (typeof interfaceName === 'string' && /^[A-Za-z0-9._-]{1,16}$/.test(interfaceName)) doc['interface-name'] = interfaceName;
  doc['external-controller'] = `127.0.0.1:${port}`;
  doc.secret = secret;
  doc['find-process-mode'] = 'off';
  doc['log-level'] = 'warning';
  doc['disable-keep-alive'] = true;
  // The phone runs `rule` unless the person picks another mode on its VPN screen; the twin follows the rules too, so a provider is fetched the way the
  // phone's core would fetch it.
  doc.mode = 'rule';
  // The twin never pins a choice, and keeps none in its cache between runs.
  doc.profile = { ...(isObject(doc.profile) ? doc.profile : {}), 'store-selected': false, 'store-fake-ip': false };
  // Never the engine's own clock.
  if (isObject(doc.ntp)) doc.ntp['write-to-system'] = false;
  if (!isObject(doc.dns)) {
    doc.dns = defaultDns();
  } else {
    doc.dns.enable = true;
    delete doc.dns.listen;
    for (const [key, value] of Object.entries(defaultDns())) {
      const own = doc.dns[key];
      if (own === undefined || own === null || (Array.isArray(own) && own.length === 0) || (typeof own === 'string' && own.trim() === '')) doc.dns[key] = value;
    }
  }
  if (tun) applyTun(doc, tun);
  return YAML.stringify(doc);
}

// Ranges that never enter the tunnel: loopback, the local networks, link-local and carrier-grade NAT (Tailscale and the like), and the multicast range.
const TUN_PRIVATE_RANGES = Object.freeze(['127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16', '100.64.0.0/10', '224.0.0.0/4']);
const CIDR = /^(\d{1,3}\.){3}\d{1,3}(\/\d{1,2})?$/;
const HOST = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;

function applyTun(doc, { cidrs = [], hosts = [], stack = 'mixed' }) {
  const direct = [...new Set(cidrs.filter(value => typeof value === 'string' && CIDR.test(value)).map(value => (value.includes('/') ? value : `${value}/32`)))].filter(value => !TUN_PRIVATE_RANGES.includes(value));
  const names = [...new Set(hosts.filter(value => typeof value === 'string' && HOST.test(value) && !CIDR.test(value)).map(value => value.toLowerCase()))];
  const excluded = [...TUN_PRIVATE_RANGES, ...direct];
  doc.tun = {
    enable: true,
    stack: stack === 'gvisor' ? 'gvisor' : 'mixed',
    'auto-route': true,
    'auto-detect-interface': true,
    'strict-route': false,
    'dns-hijack': ['any:53', 'tcp://any:53'],
    'route-exclude-address': excluded,
  };
  const rules = Array.isArray(doc.rules) ? doc.rules : [];
  doc.rules = [
    ...excluded.map(range => `IP-CIDR,${range},DIRECT,no-resolve`),
    ...names.map(name => `DOMAIN,${name},DIRECT`),
    ...rules,
  ];
  if (names.length && isObject(doc.dns)) {
    const filter = Array.isArray(doc.dns['fake-ip-filter']) ? doc.dns['fake-ip-filter'] : [];
    doc.dns['fake-ip-filter'] = [...new Set([...filter, ...names])];
  }
}

// The groups the engine tests: [{ name, type, url, interval (s), timeout (ms), tolerance (ms) }] in the profile's order. `interval` is the group's own (300 s when unset,
// never under 60 s); `url` is the group's, else the first health-check address of its providers, else mihomo's default (parser.go does the same).
function testedGroups(doc) {
  const providers = isObject(doc['proxy-providers']) ? doc['proxy-providers'] : {};
  const groups = Array.isArray(doc['proxy-groups']) ? doc['proxy-groups'] : [];
  const out = [];
  const seen = new Set();
  for (const group of groups) {
    if (!isObject(group) || typeof group.name !== 'string' || !group.name || seen.has(group.name)) continue;
    if (!TESTED_TYPES.includes(group.type)) continue;
    seen.add(group.name);
    let url = typeof group.url === 'string' && group.url.trim() ? group.url.trim() : '';
    if (!url && Array.isArray(group.use)) {
      for (const name of group.use) {
        const check = isObject(providers[name]) && isObject(providers[name]['health-check']) ? providers[name]['health-check'] : null;
        if (check && typeof check.url === 'string' && check.url.trim()) { url = check.url.trim(); break; }
      }
    }
    const interval = Number(group.interval);
    const timeout = Number(group.timeout);
    const tolerance = Number(group.tolerance);
    out.push({
      name: group.name,
      type: group.type,
      url: url || DEFAULT_TEST_URL,
      interval: Number.isFinite(interval) && interval > 0 ? Math.max(MIN_INTERVAL_S, Math.floor(interval)) : DEFAULT_INTERVAL_S,
      timeout: Number.isFinite(timeout) && timeout > 0 ? Math.floor(timeout) : DEFAULT_TIMEOUT_MS,
      tolerance: Number.isFinite(tolerance) && tolerance > 0 ? Math.floor(tolerance) : 0,
    });
  }
  return out;
}

module.exports = { twinConfig, TUN_PRIVATE_RANGES, readProfile, testedGroups, defaultDns, DROPPED, TESTED_TYPES, DEFAULT_TEST_URL, DEFAULT_TIMEOUT_MS, DEFAULT_INTERVAL_S, MIN_INTERVAL_S, TwinConfigError };

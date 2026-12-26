// What the engine reads of this computer's routing for the engine proxy's modes ("The three modes" in docs/design/vpn-engine-proxy.md): whether another
// tunnel device already carries the traffic (the TUN mode is refused then), and the real interface of the default route (the core that runs next to a
// TUN binds its connections to it). Read only: `route -n get` reads the routing table and sends nothing. macOS only.
const { execFileSync } = require('node:child_process');

const TUN_NAMES = /^(utun|tun|wg|clash|mihomo|meta|sing|tailscale)/i;
// A public address to ask the routing table about (Cloudflare's resolver).
const PROBE_ADDRESS = '1.1.1.1';

const runDefault = (command, args) => {
  try { return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }); } catch { return ''; }
};

// macOS `route -n get <destination>` (default or a public address): the interface the route leaves through.
function defaultInterfaceMac(route) {
  const match = /^\s*interface:\s*(\S+)\s*$/m.exec(String(route || ''));
  return match ? match[1] : null;
}

// macOS: whether a public address (or the default route) leaves through a tunnel device now, i.e. another TUN is active. Many proxy apps leave the default
// route on the real interface and add more specific split routes, so a public address is asked about as well.
function tunActiveMac(run = runDefault) {
  return [PROBE_ADDRESS, 'default'].some(destination => { const iface = defaultInterfaceMac(run('route', ['-n', 'get', destination])); return Boolean(iface && TUN_NAMES.test(iface)); });
}

// macOS: the real interface of the default route (en0 and the like), or null when the default route leaves through a tunnel device or is unknown.
function physicalInterfaceMac(run = runDefault) {
  const iface = defaultInterfaceMac(run('route', ['-n', 'get', 'default']));
  return iface && !TUN_NAMES.test(iface) ? iface : null;
}

module.exports = { tunActiveMac, physicalInterfaceMac, defaultInterfaceMac };

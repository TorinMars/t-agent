// Whether the engine's computer runs a proxy of its own ("Limits" in docs/design/vpn-engine-core.md). The twin's test requests and provider downloads
// leave this computer like any other program's: when a proxy app on it captures the traffic (a TUN device with the default route), the twin's delays
// describe "through that proxy" and a dead node can look alive. That cannot be fixed from here, so the status says what could be seen, best effort and
// read-only:
//   tun            the default route goes through a tunnel interface (macOS `route -n get default`: utun*; Linux /proc/net/route: tun*, utun*, wg*,
//                  clash*, mihomo*, Meta*, sing*): this one changes the twin's measurements;
//   system-proxy   macOS `scutil --proxy` has an HTTP, HTTPS or SOCKS proxy or a PAC file on (mihomo does not read these settings and the twin runs
//                  with a clean environment, so they do not carry its traffic by themselves; they show a proxy app that may also turn TUN on);
//                  Linux: the server's own HTTP(S)_PROXY / ALL_PROXY variables (the desktop's proxy settings are not read);
//   proxy-process  a process named like a proxy core (mihomo, clash, sing-box, v2ray, xray, ...) other than our own twin.
// Never stops, signals or reads the files of any other program. Windows is not checked (the twin does not run there).
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const PROXY_NAMES = /(^|[^a-z])(mihomo|clash|sing-box|v2ray|xray|trojan|shadowsocks|ss-local|sslocal|hysteria|tuic|naive|surge|quantumult|shadowrocket|stash)([^a-z]|$)/i;
const TUN_NAMES = /^(utun|tun|wg|clash|mihomo|meta|sing|tailscale)/i;
const CACHE_MS = 10 * 60 * 1000;

const runDefault = (command, args) => {
  try { return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }); } catch { return ''; }
};
const readDefault = file => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };

// macOS `scutil --proxy`: any of the HTTP, HTTPS, SOCKS proxies or a PAC file on.
function systemProxyOn(scutil) {
  return /^\s*(HTTPEnable|HTTPSEnable|SOCKSEnable|ProxyAutoConfigEnable)\s*:\s*1\s*$/m.test(String(scutil || ''));
}

// macOS `route -n get default`: the interface of the default route.
function defaultInterfaceMac(route) {
  const match = /^\s*interface:\s*(\S+)\s*$/m.exec(String(route || ''));
  return match ? match[1] : null;
}

// Linux /proc/net/route: the interfaces of the default routes (destination 00000000 and mask 00000000).
function defaultInterfacesLinux(table) {
  return String(table || '').split('\n').slice(1).map(line => line.trim().split(/\s+/)).filter(cols => cols.length >= 8 && cols[1] === '00000000' && cols[7] === '00000000').map(cols => cols[0]);
}

// The program names of a process list (one command or path per line), without our own twin's program.
function proxyProcesses(lines, ownPrograms = []) {
  const own = new Set(ownPrograms.filter(Boolean));
  const names = new Set();
  for (const raw of String(lines || '').split('\n')) {
    const line = raw.trim();
    if (!line || own.has(line)) continue;
    const name = path.basename(line);
    if (PROXY_NAMES.test(name)) names.add(name.slice(0, 40));
  }
  return [...names].sort();
}

// One look at this computer. Returns { detected, kinds: [...], processes: [names], checked_at }; never throws.
function detectHostProxy({ platform = process.platform, run = runDefault, read = readDefault, env = process.env, ownPrograms = [], now = Date.now } = {}) {
  const kinds = new Set();
  let processes = [];
  try {
    if (platform === 'darwin') {
      if (systemProxyOn(run('scutil', ['--proxy']))) kinds.add('system-proxy');
      const iface = defaultInterfaceMac(run('route', ['-n', 'get', 'default']));
      if (iface && TUN_NAMES.test(iface)) kinds.add('tun');
      processes = proxyProcesses(run('ps', ['-Ao', 'comm=']), ownPrograms);
    } else if (platform === 'linux') {
      if (['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy'].some(name => env[name])) kinds.add('system-proxy');
      if (defaultInterfacesLinux(read('/proc/net/route')).some(name => TUN_NAMES.test(name))) kinds.add('tun');
      let comms = '';
      try {
        for (const entry of fs.readdirSync('/proc')) {
          if (!/^\d+$/.test(entry)) continue;
          const exe = (() => { try { return fs.readlinkSync(`/proc/${entry}/exe`); } catch { return ''; } })();
          comms += `${exe || read(`/proc/${entry}/comm`).trim()}\n`;
        }
      } catch { /* no /proc */ }
      processes = proxyProcesses(comms, ownPrograms);
    }
  } catch { /* best effort */ }
  if (processes.length) kinds.add('proxy-process');
  const order = ['tun', 'system-proxy', 'proxy-process'];
  return { detected: kinds.size > 0, kinds: order.filter(kind => kinds.has(kind)), processes: processes.slice(0, 5), checked_at: new Date(now()).toISOString() };
}

// A cached look (at most one every 10 minutes): the status route is asked by the VPN screen.
function createHostProxyCheck(options = {}) {
  const now = options.now || Date.now;
  let last = null;
  return () => {
    if (!last || now() - last.at >= CACHE_MS) last = { at: now(), value: detectHostProxy({ ...options, ownPrograms: typeof options.ownPrograms === 'function' ? options.ownPrograms() : options.ownPrograms }) };
    return last.value;
  };
}

module.exports = { detectHostProxy, createHostProxyCheck, systemProxyOn, defaultInterfaceMac, defaultInterfacesLinux, proxyProcesses, CACHE_MS };

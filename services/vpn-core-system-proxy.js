'use strict';
// The system proxy mode of the engine proxy ("The three modes" in docs/design/vpn-engine-proxy.md): while the core is ready, the macOS network proxy
// settings (HTTP, HTTPS and SOCKS) of every enabled network service point at the core's mixed port on 127.0.0.1, with an exclusion list for the local
// networks. Only `networksetup` is used (no administrator rights, no password). Before anything is changed the settings of each service are saved in a
// 0600 file in the data home of the core; `restore()` puts exactly those back (a mode change, the switch off, a core that is not ready, the server's exit)
// and `recover()` does the same at the next start when a file is found (the server ended without restoring). Everything is synchronous so the server's
// exit can restore too. `run(command, args)` returns the output or throws; tests pass a fake, nothing here touches a real network setting by itself.
const fs = require('node:fs');
const path = require('node:path');

const FILE = 'system-proxy.json';
const EXCLUSIONS = Object.freeze(['localhost', '127.0.0.1', '::1', '*.local', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16', '100.64.0.0/10']);
const KINDS = Object.freeze([
  { key: 'web', get: '-getwebproxy', set: '-setwebproxy', state: '-setwebproxystate' },
  { key: 'secure', get: '-getsecurewebproxy', set: '-setsecurewebproxy', state: '-setsecurewebproxystate' },
  { key: 'socks', get: '-getsocksfirewallproxy', set: '-setsocksfirewallproxy', state: '-setsocksfirewallproxystate' },
]);

class SystemProxyError extends Error {
  constructor(code) { super(code); this.name = 'SystemProxyError'; this.code = code; }
}

function runSync(command, args) {
  return require('node:child_process').execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10_000 });
}

// The names of the enabled network services (`networksetup -listallnetworkservices`: a note first, a leading `*` marks a disabled service).
function parseServices(text) {
  return String(text || '').split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('*') && !/^An asterisk/i.test(line));
}

// One proxy of `networksetup -get...`: { enabled, server, port, auth }.
function parseProxy(text) {
  const field = name => { const match = new RegExp(`^${name}:\\s*(.*)$`, 'mi').exec(String(text || '')); return match ? match[1].trim() : ''; };
  const server = field('Server');
  const port = Number.parseInt(field('Port'), 10);
  return {
    enabled: /^yes$/i.test(field('Enabled')),
    server: server && server !== '(null)' ? server : '',
    port: Number.isInteger(port) && port > 0 ? port : 0,
    auth: /^(1|yes)$/i.test(field('Authenticated Proxy Enabled')),
  };
}

// The bypass list of `networksetup -getproxybypassdomains` (one domain a line; a sentence when there is none).
function parseBypass(text) {
  return String(text || '').split('\n').map(line => line.trim()).filter(line => line && !/^There aren't any/i.test(line));
}

function createSystemProxy({ dir, run = runSync, platform = process.platform, log = console } = {}) {
  const file = dir ? path.join(dir, FILE) : null;
  const state = { applied: null }; // the port the settings point at now, or null

  const supported = () => platform === 'darwin';
  const exec = (...args) => run('networksetup', args);

  function readService(name) {
    const out = { name, bypass: parseBypass(exec('-getproxybypassdomains', name)) };
    for (const kind of KINDS) out[kind.key] = parseProxy(exec(kind.get, name));
    out.auto = /^Enabled:\s*yes/mi.test(exec('-getautoproxyurl', name));
    return out;
  }
  const readAll = () => parseServices(exec('-listallnetworkservices')).map(readService);

  // Whether a proxy of someone else is on in any service: { inUse, auth }. `auth`: one of them has a user name, which cannot be given back.
  function inspect() {
    if (!supported()) return { inUse: false, auth: false };
    let inUse = false;
    let auth = false;
    for (const service of readAll()) {
      for (const kind of KINDS) {
        const proxy = service[kind.key];
        if (proxy.enabled && !(state.applied && proxy.server === '127.0.0.1' && proxy.port === state.applied)) { inUse = true; if (proxy.auth) auth = true; }
      }
      if (service.auto) inUse = true;
    }
    return { inUse, auth };
  }

  function point(name, port) {
    for (const kind of KINDS) {
      exec(kind.set, name, '127.0.0.1', String(port), 'off');
      exec(kind.state, name, 'on');
    }
    exec('-setproxybypassdomains', name, ...EXCLUSIONS);
  }

  function put(service) {
    for (const kind of KINDS) {
      const prev = service[kind.key] || {};
      if (prev.server && prev.port) exec(kind.set, service.name, prev.server, String(prev.port), 'off');
      exec(kind.state, service.name, prev.enabled ? 'on' : 'off');
    }
    exec('-setproxybypassdomains', service.name, ...(service.bypass && service.bypass.length ? service.bypass : ['Empty']));
  }

  function save(services, port) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, '', { mode: 0o600 });
    fs.chmodSync(file, 0o600);
    fs.writeFileSync(file, `${JSON.stringify({ port, services })}\n`, { mode: 0o600 });
  }

  const readSaved = () => {
    try { const saved = JSON.parse(fs.readFileSync(file, 'utf8')); return Array.isArray(saved.services) ? saved : null; } catch { return null; }
  };

  // Puts the saved settings back and removes the file. A service that is gone is skipped; the first other failure is thrown after the rest was tried.
  function restore() {
    const saved = file ? readSaved() : null;
    state.applied = null;
    if (!saved) { if (file) fs.rmSync(file, { force: true }); return false; }
    let failure = null;
    for (const service of saved.services) {
      try { put(service); } catch (error) { failure = failure || error; }
    }
    if (failure) throw new SystemProxyError('SYSTEM_PROXY_RESTORE_FAILED'); // the file stays: the next start tries again
    fs.rmSync(file, { force: true });
    return true;
  }

  // Points every enabled service at 127.0.0.1:<port>. The first call saves the previous settings; a call with another port only changes the port.
  // Never replaces another proxy by itself: the caller checked `inspect()` (and `force`) first.
  function apply(port) {
    if (!supported()) throw new SystemProxyError('SYSTEM_PROXY_UNSUPPORTED');
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new TypeError('port');
    if (state.applied === port) return;
    try {
      const services = readAll();
      if (!services.length) throw new SystemProxyError('SYSTEM_PROXY_FAILED');
      if (state.applied === null) save(services, port);
      for (const service of services) point(service.name, port);
      state.applied = port;
    } catch (error) {
      try { restore(); } catch { /* the file stays for the next start */ }
      throw error instanceof SystemProxyError ? error : new SystemProxyError('SYSTEM_PROXY_FAILED');
    }
  }

  // At the start of the server: settings saved by a run that ended without restoring them are put back.
  function recover() {
    if (!supported() || !file || !fs.existsSync(file)) return false;
    try { return restore(); } catch (error) { log.warn(`VPN core: ${error && error.message}`); return false; }
  }

  return { inspect, apply, restore, recover, supported, get applied() { return state.applied; }, file };
}

module.exports = { createSystemProxy, SystemProxyError, EXCLUSIONS, parseServices, parseProxy, parseBypass, FILE };

'use strict';
// The hub's control channel ("The hub script" in docs/design/private-network.md): ssh with the restricted control key to the hub's `tagent-mesh-peer`, which runs only
// info, list, add and remove. The key, the pinned host key and everything about the hub live in <data home>/mesh/ (modes 600); nothing here is logged but the verb.
const path = require('node:path');
const { execFile } = require('node:child_process');

const PUBKEY = /^[A-Za-z0-9+/]{43}=$/;
const TIMEOUT_MS = 20_000;

class HubError extends Error {
  constructor(code, message, statusCode = 502) { super(message); this.name = 'HubError'; this.code = code; this.statusCode = statusCode; }
}

const defaultExec = (file, args) => new Promise((resolve, reject) => {
  execFile(file, args, { timeout: TIMEOUT_MS, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => (error ? reject(Object.assign(error, { stderr })) : resolve(stdout)));
});

// `dir`: <data home>/mesh. `host`: the hub's address (the SSH user is root; the key is restricted to the hub script).
function createHub({ dir, host, exec = defaultExec } = {}) {
  const files = { key: path.join(dir, 'control_key'), known: path.join(dir, 'known_hosts') };
  async function call(...words) {
    const args = ['-i', files.key, '-o', `UserKnownHostsFile=${files.known}`, '-o', 'StrictHostKeyChecking=yes', '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes',
      '-o', 'ConnectTimeout=10', `root@${host}`, words.join(' ')];
    let out;
    try { out = await exec('ssh', args); } catch (error) {
      const text = String((error && error.stderr) || '').trim().split('\n').pop() || 'The hub did not answer';
      throw new HubError('MESH_HUB_FAILED', text.replace(/^error: /, ''));
    }
    try { return JSON.parse(out); } catch { throw new HubError('MESH_HUB_BAD_ANSWER', 'The hub gave an answer that is not JSON'); }
  }
  return {
    files,
    info: () => call('info'),
    list: async () => { const rows = await call('list'); return Array.isArray(rows) ? rows : []; },
    add: (publicKey, address, routes = []) => {
      if (!PUBKEY.test(publicKey)) throw new HubError('MESH_BAD_KEY', 'The public key is not valid', 400);
      return call('add', publicKey, `${address}/32`, ...routes);
    },
    remove: publicKey => {
      if (!PUBKEY.test(publicKey)) throw new HubError('MESH_BAD_KEY', 'The public key is not valid', 400);
      return call('remove', publicKey);
    },
  };
}

module.exports = { createHub, HubError, PUBKEY };

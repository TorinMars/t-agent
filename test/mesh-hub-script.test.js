// The hub script (scripts/mesh/tagent-mesh-peer.sh, "The hub script" in docs/design/private-network.md) in a throwaway folder with fake wg, wg-quick, ip and logger programs: what it
// allows (info, list, add, remove), what it refuses (every other word, bad keys, addresses outside the subnet or reserved, bad or overlapping routes, a used address, too many
// routes), the files it writes (peers file, generated config, mode 600) and the commands it runs (syncconf, route replace and del). It runs under bash 3.2 as well as 5.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'mesh', 'tagent-mesh-peer.sh');
const KEY_A = `${'A'.repeat(43)}=`;
const KEY_B = `${'B'.repeat(43)}=`;
const HUB_KEY = `${'H'.repeat(43)}=`;

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tagent-hub-script-'));
  const bin = path.join(dir, 'bin');
  const conf = path.join(dir, 'wireguard');
  fs.mkdirSync(bin); fs.mkdirSync(conf);
  const log = path.join(dir, 'calls.log');
  const fake = (name, body) => { fs.writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 }); };
  fake('wg', `echo "wg $*" >> "${log}"
case "$1 $2 $3" in
  "show tagent0 public-key") echo "${HUB_KEY}";;
  "show tagent0 dump") printf 'priv\\t${HUB_KEY}\\t13820\\toff\\n${KEY_A}\\t(none)\\t1.2.3.4:5555\\t10.8.8.10/32\\t1700000000\\t111\\t222\\t25\\n';;
  "syncconf tagent0 "*) cat "$4" > /dev/null 2>&1 || true;;
esac`);
  fake('wg-quick', `echo "wg-quick $*" >> "${log}"; cat "${conf}/tagent0.conf"`);
  fake('ip', `echo "ip $*" >> "${log}"`);
  fake('logger', `echo "logger $*" >> "${log}"`);
  fs.writeFileSync(path.join(conf, 'tagent0.base'), '[Interface]\nAddress = 10.8.8.1/24\nListenPort = 13820\nPrivateKey = SECRET\n', { mode: 0o600 });
  const run = (...words) => spawnSync('bash', [SCRIPT], {
    encoding: 'utf8',
    env: { PATH: `${bin}:/usr/bin:/bin`, SSH_ORIGINAL_COMMAND: words.join(' '), MESH_CONF_DIR: conf, MESH_NO_LOCK: '1' },
  });
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '');
  return { dir, conf, run, calls, peers: () => (fs.existsSync(path.join(conf, 'tagent0.peers')) ? fs.readFileSync(path.join(conf, 'tagent0.peers'), 'utf8') : '') };
}
const ok = result => { assert.equal(result.status, 0, result.stderr); return result.stdout; };
const refused = (result, pattern) => { assert.equal(result.status, 2, `${result.stdout}${result.stderr}`); assert.match(result.stderr, pattern); };

test('info answers the hub key, port and subnet as JSON', () => {
  const box = sandbox();
  assert.deepEqual(JSON.parse(ok(box.run('info'))), { publicKey: HUB_KEY, port: 13820, subnet: '10.8.8.0/24', address: '10.8.8.1' });
});

test('add writes the peers file and the config, syncs, adds the routes and logs one line without keys', () => {
  const box = sandbox();
  assert.deepEqual(JSON.parse(ok(box.run('add', KEY_A, '10.8.8.10/32', '192.168.1.0/24'))), { ok: true });
  assert.equal(box.peers(), `${KEY_A} 10.8.8.10/32 192.168.1.0/24\n`);
  const config = fs.readFileSync(path.join(box.conf, 'tagent0.conf'), 'utf8');
  assert.match(config, /PrivateKey = SECRET/);
  assert.match(config, new RegExp(`\\[Peer\\]\\n# tagent-mesh member\\nPublicKey = ${KEY_A.replace(/\+/g, '\\+')}\\nAllowedIPs = 10.8.8.10/32, 192.168.1.0/24`));
  assert.equal(fs.statSync(path.join(box.conf, 'tagent0.conf')).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.join(box.conf, 'tagent0.peers')).mode & 0o777, 0o600);
  const calls = box.calls();
  assert.match(calls, /wg syncconf tagent0 /);
  assert.match(calls, /ip route replace 192\.168\.1\.0\/24 dev tagent0/);
  assert.match(calls, /logger -t tagent-mesh add peer AAAAAAAA 10\.8\.8\.10 routes=1/);
  assert.doesNotMatch(calls, new RegExp(KEY_A.replace(/\+/g, '\\+')), 'a log line never holds the whole key');
});

test('add again with the same key replaces the peer; remove deletes it and its routes', () => {
  const box = sandbox();
  ok(box.run('add', KEY_A, '10.8.8.10/32', '192.168.1.0/24'));
  ok(box.run('add', KEY_A, '10.8.8.10/32', '192.168.50.0/24'));
  assert.equal(box.peers(), `${KEY_A} 10.8.8.10/32 192.168.50.0/24\n`);
  assert.match(box.calls(), /ip route del 192\.168\.1\.0\/24 dev tagent0/);
  ok(box.run('add', KEY_B, '10.8.8.20/32'));
  ok(box.run('remove', KEY_A));
  assert.equal(box.peers(), `${KEY_B} 10.8.8.20/32\n`);
  assert.match(box.calls(), /ip route del 192\.168\.50\.0\/24 dev tagent0/);
  assert.match(box.calls(), /logger -t tagent-mesh remove peer AAAAAAAA/);
});

test('list gives the peers with their handshake and counters', () => {
  const box = sandbox();
  ok(box.run('add', KEY_A, '10.8.8.10/32', '192.168.1.0/24'));
  const rows = JSON.parse(ok(box.run('list')));
  assert.deepEqual(rows, [{ publicKey: KEY_A, address: '10.8.8.10', routes: ['192.168.1.0/24'], latestHandshake: 1700000000, rx: 111, tx: 222, endpoint: '1.2.3.4:5555' }]);
  assert.deepEqual(JSON.parse(ok(sandbox().run('list'))), []);
});

test('an address used by another member, or outside the rules, is refused', () => {
  const box = sandbox();
  ok(box.run('add', KEY_A, '10.8.8.10/32'));
  refused(box.run('add', KEY_B, '10.8.8.10/32'), /used by another member/);
  for (const bad of ['10.8.8.0/32', '10.8.8.1/32', '10.8.8.255/32', '10.8.9.5/32', '192.168.1.5/32', '10.8.8.10/24', '10.8.8.10', '10.8.8.010/32', '10.8.8.300/32']) {
    refused(box.run('add', KEY_B, bad), /address/);
  }
  assert.equal(box.peers(), `${KEY_A} 10.8.8.10/32\n`, 'nothing changed');
});

test('bad keys, bad routes, overlapping routes and too many routes are refused', () => {
  const box = sandbox();
  refused(box.run('add', 'short', '10.8.8.10/32'), /bad public key/);
  refused(box.run('add', `${'A'.repeat(43)}x`, '10.8.8.10/32'), /bad public key/);
  for (const route of ['8.8.8.0/24', '0.0.0.0/0', '10.8.8.0/25', '10.8.0.0/16', '10.2.0.0/24', '10.2.0.0/22', '198.18.0.0/16', '192.168.1.5/24', '192.168.1.0/33', '172.32.0.0/16', '127.0.0.0/8', 'abc']) {
    refused(box.run('add', KEY_A, '10.8.8.10/32', route), /bad route/);
  }
  const nine = Array.from({ length: 9 }, (_, i) => `192.168.${i + 10}.0/24`);
  refused(box.run('add', KEY_A, '10.8.8.10/32', ...nine), /at most 8 routes/);
  refused(box.run('add', KEY_A, '10.8.8.10/32', '192.168.1.0/24', '192.168.1.0/24'), /duplicate route/);
  ok(box.run('add', KEY_A, '10.8.8.10/32', '172.16.0.0/12', '192.168.0.0/16', '10.9.0.0/16'));
  assert.equal(box.peers(), `${KEY_A} 10.8.8.10/32 172.16.0.0/12 192.168.0.0/16 10.9.0.0/16\n`);
});

test('only the four verbs run, and no shell word ever gets through', () => {
  const box = sandbox();
  refused(box.run('id'), /unknown command/);
  refused(box.run('info', 'extra'), /no arguments/);
  refused(box.run('list;', 'id'), /bad characters/);
  refused(box.run('add', KEY_A, '10.8.8.10/32', '$(id)'), /bad characters/);
  refused(box.run('remove', '`id`'), /bad characters/);
  refused(box.run('remove'), /usage/);
  refused(box.run(''), /no command/);
  assert.equal(box.calls(), '');
});

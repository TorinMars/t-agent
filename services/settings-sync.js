// Settings sync across linked devices: the settings in the registry below are one set for every service link, kept the same on each device. See
// "Settings sync across linked devices" in docs/design/settings-sync.md.
//
// - Registry: one entry per setting group, { key, read(owner) -> value | null, write(owner, value | null), secret }. Each adapts the store of its own
//   service (exportForSync / importFromSync there). Settings that belong to one device (working directory, access mode, authenticator, device name,
//   the desktop window switch, peer file access, restart) are not in it, and Telegram keeps its own settings per device.
// - Metadata: system_state `settings_sync_v1` { keys: { <key>: { updated_at, updated_by, hash } } }. updated_at is a hybrid clock in milliseconds
//   (never behind the newest time seen, always ahead of it for a local change), updated_by the instance id of the device that made the value, hash an
//   HMAC of the value under a key from the session secret (so the table never holds a plain hash of a secret), null when there is no value. A value
//   that existed before this feature gets updated_at 0.
// - A local change: the save paths call settingChanged (services/settings-sync-store.js); 2 s later the hash is compared and, when it changed, the key
//   gets a new time and every online linked peer is synced. The hashes are also compared before every round, so a change no hook saw is not lost.
// - A round with one peer (on a local change, when a link comes online, at start and every 5 minutes): /v1/info must list `settings:sync` (an older
//   peer is skipped), GET /v1/settings-sync gives its metadata, the keys where it is newer are fetched (POST /v1/settings-sync/pull) and the keys where
//   we are newer are sent (PUT /v1/settings-sync). The receiver applies a value only when it is newer, so nothing loops; what it applied is sent on to
//   its other peers, so a chain of links reaches every device.
// - Newer: a value beats a key that never had one (updated_at 0, no value) whatever the times; otherwise the later updated_at wins and a tie goes to
//   the greater instance id. A cleared value is a tombstone (no value, a real time) and travels like any other.
// - Payloads: the values travel only inside AES-256-GCM envelopes. The key is per link: HKDF-SHA256 over an X25519 agreement between the two
//   devices' sync key pairs (made on first use, the private key encrypted with the session secret), salted with both link tokens' hashes, so only the
//   two ends of that link can open it, also when the link runs over plain HTTP. The additional data names the direction, the sender and the link, so
//   an envelope cannot be replayed the other way. A wrong key or a changed byte fails closed: nothing is applied. No value, key or hash of a secret is
//   ever logged or put in an error.
// - Main engine ("Main engine" in docs/design/settings-sync.md): once the group `main-engine` names one engine, the registry entries marked `core` (the
//   configuration: translator, voice, OSS, ...) are that engine's: it never takes a core value from a peer (unless it never had one), every other
//   engine takes its value whatever the times, and engines that are not linked to it only relay values it made. The other groups are unchanged.
const crypto = require('crypto');
const { encryptToken, decryptToken } = require('../lib/token-crypto');
const syncStore = require('./settings-sync-store');

const STATE_KEY = 'settings_sync_v1';
const PEERS_KEY = 'settings_sync_peers_v1';
const KEYPAIR_KEY = 'settings_sync_keypair_v1';
const CAPABILITY = 'settings:sync';
const MAIN_CAPABILITY = 'settings:main';
const MARK_GROUP = 'main-engine';
const ROUTE = '/v1/settings-sync';
const REQUEST_TIMEOUT_MS = 10_000;
const SYNC_INTERVAL_MS = 5 * 60 * 1000;
const DEBOUNCE_MS = 2000;
const MAX_PAYLOAD_BYTES = 4 * 1024 * 1024;
const PUBLIC_KEY = /^[A-Za-z0-9_-]{43}$/;
const INSTANCE_ID = /^[A-Za-z0-9-]{1,64}$/;
const B64URL = /^[A-Za-z0-9_-]*$/;
const NEVER = Object.freeze({ updated_at: 0, updated_by: '', hash: null });

// The setting groups the page shows, and where each one lives: 'shared' (this registry), 'device' (never synced), 'telegram' (its own plugin).
const SCOPES = Object.freeze({
  translate: 'shared', voice: 'shared', oss: 'shared', 'oss-agent-access': 'shared', 'agent-config': 'shared',
  'attention-summary': 'shared', 'attention-guide': 'shared', 'notify-rules': 'shared',
  'notifier-plugins': 'shared', 'widget-language': 'shared', 'task-list-devices': 'shared', 'browser-sites': 'shared', 'browser-workflows': 'shared', 'browser-bookmarks': 'shared', 'android-skip-rules': 'shared', vpn: 'shared', 'agent-reports': 'shared', 'usage-record': 'shared',
  'usage-time-record': 'shared', 'usage-memories-digest': 'shared', 'access-alerts': 'shared', 'restart-continue': 'shared', 'linked-answers': 'shared', 'learn-enabled': 'shared', 'learn-voice': 'shared', 'claude-backends': 'shared', 'agent-backends': 'shared',
  'agent-skills-wanted': 'shared', 'shared-rules': 'shared', 'plugins-installed': 'shared', 'apps-enabled': 'shared', 'attention-assignees': 'shared', 'attention-steward': 'shared', 'main-engine': 'shared',
  workdir: 'device', access: 'device', authenticator: 'device', 'engine-name': 'device', 'widget-enabled': 'device', 'peer-fs': 'device', 'engine-exec': 'device',
  restart: 'device',
  telegram: 'telegram',
});

const fault = (code, statusCode = 400) => Object.assign(new Error(code), { statusCode });
const errorCode = error => (error && /^[A-Z0-9_]{1,64}$/.test(error.message || '') ? error.message : 'SETTINGS_SYNC_FAILED');
const sha256 = value => crypto.createHash('sha256').update(value).digest();

// JSON with sorted object keys, so the same value always has the same hash.
function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  return JSON.stringify(value === undefined ? null : value);
}

// Whether version `a` beats version `b` (both { updated_at, updated_by, hash }; a null hash is "no value").
function isNewer(a, b) {
  const aEmpty = a.hash === null || a.hash === undefined;
  const bEmpty = b.hash === null || b.hash === undefined;
  if (aEmpty && bEmpty && a.updated_at === 0 && b.updated_at === 0) return false; // neither ever had a value: nothing to send
  if (!aEmpty && bEmpty && b.updated_at === 0) return true;
  if (aEmpty && a.updated_at === 0 && !bEmpty) return false;
  if (a.updated_at !== b.updated_at) return a.updated_at > b.updated_at;
  return String(a.updated_by || '') > String(b.updated_by || '');
}

// A version of a group that never had a value (nothing was ever saved: no value and time 0).
const isNever = version => (version.hash === null || version.hash === undefined) && version.updated_at === 0;
const sameVersion = (a, b) => a.updated_at === b.updated_at && String(a.updated_by || '') === String(b.updated_by || '');

function versionOf(value) {
  if (!value || typeof value !== 'object') return { ...NEVER };
  return {
    updated_at: Number.isSafeInteger(value.updated_at) && value.updated_at >= 0 ? value.updated_at : 0,
    updated_by: typeof value.updated_by === 'string' && INSTANCE_ID.test(value.updated_by) ? value.updated_by : '',
    hash: typeof value.hash === 'string' && value.hash ? value.hash : null,
  };
}

// ---- Envelopes ----
const aadOf = (direction, sender, linkId) => Buffer.from(`t-agent settings-sync v1|${direction}|${sender}|${linkId}`);

function seal(key, payload, aad) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  const data = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  return { v: 1, alg: 'A256GCM', iv: iv.toString('base64url'), data: data.toString('base64url'), tag: cipher.getAuthTag().toString('base64url') };
}

// Throws SETTINGS_SYNC_DECRYPT_FAILED for anything that is not an envelope this key and these additional data made.
function open(key, envelope, aad) {
  const broken = () => fault('SETTINGS_SYNC_DECRYPT_FAILED', 400);
  if (!envelope || typeof envelope !== 'object' || envelope.v !== 1 || envelope.alg !== 'A256GCM') throw broken();
  const { iv, data, tag } = envelope;
  if (![iv, data, tag].every(part => typeof part === 'string' && B64URL.test(part))) throw broken();
  if (data.length > MAX_PAYLOAD_BYTES * 2) throw fault('SETTINGS_SYNC_TOO_LARGE', 413);
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
    decipher.setAAD(aad);
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    const text = Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
    const value = JSON.parse(text);
    if (!syncStore.isPlainObject(value)) throw Error();
    return value;
  } catch { throw broken(); }
}

// The key of one link: X25519(our private, their public), salted with the hashes of both link tokens (each side holds one token and the other's hash).
function deriveLinkKey({ privateKey, publicKey, linkId, tokenHashes }) {
  if (typeof publicKey !== 'string' || !PUBLIC_KEY.test(publicKey)) throw fault('SETTINGS_SYNC_BAD_KEY', 400);
  let shared;
  try { shared = crypto.diffieHellman({ privateKey, publicKey: crypto.createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: publicKey }, format: 'jwk' }) }); }
  catch { throw fault('SETTINGS_SYNC_BAD_KEY', 400); }
  const salt = sha256([...tokenHashes].sort().join('|'));
  return Buffer.from(crypto.hkdfSync('sha256', shared, salt, Buffer.from(`t-agent settings-sync v1|${linkId}`), 32));
}

function createSettingsSync(options) {
  const {
    db, sessionSecret, serviceLinks = null, request = null, registry,
    identity, // () => { instance_id, name }
    owner = () => require('./single-user').ensureSingleUser().login,
    // The hash this device stores for the token it issued to the link's peer (engine_access_tokens), or null.
    issuedTokenHash = peer => {
      const link = serviceLinks && typeof serviceLinks.linkForServer === 'function' ? serviceLinks.linkForServer(peer.remoteServerId) : null;
      if (!link || link.id !== peer.id) return null;
      const row = db.prepare('SELECT token_hash FROM engine_access_tokens WHERE id = ?').get(link.issued_token_id);
      return row ? row.token_hash : null;
    },
    // A name for an instance id that is not a peer (a third device reached through a chain of links), or null.
    nameOfInstance = () => null,
    now = Date.now, log = console, intervalMs = SYNC_INTERVAL_MS, debounceMs = DEBOUNCE_MS, timeoutMs = REQUEST_TIMEOUT_MS,
  } = options;
  const byKey = new Map(registry.map(entry => [entry.key, entry]));
  const hashKey = sha256(`t-agent settings-sync hash|${sessionSecret}`);
  const hashOf = value => (value === null || value === undefined ? null : crypto.createHmac('sha256', hashKey).update(stableJson(value)).digest('hex').slice(0, 32));
  const me = () => identity().instance_id;

  // ---- Stored state ----
  function readMeta() {
    const value = syncStore.readState(db, STATE_KEY);
    const keys = value && syncStore.isPlainObject(value.keys) ? value.keys : {};
    return Object.fromEntries(Object.entries(keys).filter(([key]) => byKey.has(key)).map(([key, entry]) => [key, versionOf(entry)]));
  }
  const saveMeta = keys => syncStore.writeState(db, STATE_KEY, { keys });
  function readPeers() {
    const value = syncStore.readState(db, PEERS_KEY);
    return syncStore.isPlainObject(value) ? value : {};
  }
  const savePeers = peers => syncStore.writeState(db, PEERS_KEY, peers);
  function updatePeer(id, change) {
    const peers = readPeers();
    const current = syncStore.isPlainObject(peers[id]) ? peers[id] : {};
    peers[id] = { ...current, ...change(current) };
    // Links that are gone leave the table.
    if (serviceLinks) {
      const live = new Set(serviceLinks.peers().map(peer => peer.id));
      for (const key of Object.keys(peers)) if (!live.has(key)) delete peers[key];
    }
    savePeers(peers);
  }

  // The sync key pair of this device: made on first use, the private key kept encrypted with the session secret.
  let keyPair = null;
  function ownKeys() {
    if (keyPair) return keyPair;
    const stored = syncStore.readState(db, KEYPAIR_KEY);
    if (stored && typeof stored.private_key === 'string' && PUBLIC_KEY.test(stored.public_key || '')) {
      try {
        const d = decryptToken(stored.private_key, sessionSecret);
        keyPair = { publicKey: stored.public_key, privateKey: crypto.createPrivateKey({ key: { kty: 'OKP', crv: 'X25519', x: stored.public_key, d }, format: 'jwk' }) };
        return keyPair;
      } catch { /* a key that cannot be read (another session secret) is replaced */ }
    }
    const { privateKey } = crypto.generateKeyPairSync('x25519');
    const jwk = privateKey.export({ format: 'jwk' });
    syncStore.writeState(db, KEYPAIR_KEY, { public_key: jwk.x, private_key: encryptToken(jwk.d, sessionSecret) });
    keyPair = { publicKey: jwk.x, privateKey };
    return keyPair;
  }

  let started = false;

  // ---- Clock ----
  let clock = 0;
  const observe = time => { if (Number.isSafeInteger(time) && time > clock) clock = time; };
  const tick = () => { clock = Math.max(now(), clock + 1); return clock; };

  // ---- Local values ----
  function readValue(key) {
    try { const value = byKey.get(key).read(owner()); return value === undefined ? null : value; } catch { return null; }
  }
  // Every key gets metadata once: a value that is already there counts as made at time 0, so it never beats a real change.
  let prepared = false;
  function prepare() {
    if (prepared) return;
    const keys = readMeta();
    let changed = false;
    for (const key of byKey.keys()) {
      if (keys[key]) continue;
      keys[key] = { updated_at: 0, updated_by: me(), hash: hashOf(readValue(key)) };
      changed = true;
    }
    for (const entry of Object.values(keys)) observe(entry.updated_at);
    if (changed) saveMeta(keys);
    prepared = true;
  }
  // Compares the hashes of the given keys with the stored values; a change gets a new time. Returns the keys that changed. A change found here that no
  // save hook reported is sent to the peers like one that was (`announce`), except where a round is already on its way.
  function reconcile(keys = [...byKey.keys()], { announce = true } = {}) {
    prepare();
    const meta = readMeta();
    const changed = [];
    for (const key of keys) {
      if (!byKey.has(key)) continue;
      const hash = hashOf(readValue(key));
      const current = meta[key] || { ...NEVER };
      if (current.hash === hash) continue;
      meta[key] = { updated_at: tick(), updated_by: me(), hash };
      changed.push(key);
    }
    if (changed.length) saveMeta(meta);
    if (changed.length && announce && started) fanOut();
    return changed;
  }
  const metaOf = key => { prepare(); return readMeta()[key] || { ...NEVER }; };

  // ---- The main engine ----
  // Core groups: the configuration that lives on the main engine once one is marked ("Main engine" in docs/design/settings-sync.md).
  const isCore = key => Boolean(byKey.get(key) && byKey.get(key).core);
  // The instance id the group `main-engine` names, or null (no main marked, or a registry without the group).
  function mainId() {
    if (!byKey.has(MARK_GROUP)) return null;
    const value = readValue(MARK_GROUP);
    return value && typeof value === 'object' && typeof value.instance_id === 'string' && INSTANCE_ID.test(value.instance_id) ? value.instance_id : null;
  }

  // A value from a peer: written only when it is newer than ours (a core group once a main is marked follows the rules of "Main engine"). `sender` is the
  // instance id of the peer it came from. Returns true when it was applied.
  function applyRemote(key, entry, sender = null) {
    if (!byKey.has(key) || !entry || typeof entry !== 'object') return false;
    if (!Number.isSafeInteger(entry.updated_at) || entry.updated_at < 0 || typeof entry.updated_by !== 'string' || !INSTANCE_ID.test(entry.updated_by)) return false;
    const value = entry.value === undefined ? null : entry.value;
    reconcile([key]);
    const incoming = { updated_at: entry.updated_at, updated_by: entry.updated_by, hash: value === null ? null : 'value' };
    observe(entry.updated_at);
    const mine = metaOf(key);
    const main = isCore(key) ? mainId() : null;
    let restamp = false;
    if (!main) {
      if (!isNewer(incoming, mine)) return false;
    } else if (main === me()) {
      // This engine is the truth for core groups: a value from a peer is taken only while it has never had one, and is then made its own value.
      if (!(isNever(mine) && value !== null)) return false;
      restamp = true;
    } else if (sender === main) {
      // The main's value is the truth, whatever the times; the same version or the same value changes nothing.
      if (value === null && entry.updated_at === 0) return false;
      if (sameVersion(incoming, mine)) return false;
      if (value !== null && hashOf(value) === mine.hash) {
        const meta = readMeta();
        meta[key] = { updated_at: entry.updated_at, updated_by: entry.updated_by, hash: mine.hash };
        saveMeta(meta);
        return true;
      }
    } else if (entry.updated_by !== main || sameVersion(incoming, mine) || (mine.updated_by === main && !isNewer(incoming, mine))) {
      return false; // another engine (not linked to the main, or relaying): only what the main made, over a value the main did not make or an older one
    }
    try { byKey.get(key).write(owner(), value); }
    catch (error) { log.warn(`[settings-sync] a value for ${key} was refused: ${errorCode(error)}`); return false; }
    // A group merged per entry (`ahead`): when this device holds an entry that the peer's value lacks or has older, the merge is a new version of
    // its own, so it goes back to the peer (and on) instead of waiting for the next local change.
    let ahead = false;
    if (!restamp && typeof byKey.get(key).ahead === 'function') {
      try { ahead = Boolean(byKey.get(key).ahead(owner(), value)); } catch { ahead = false; }
    }
    const meta = readMeta();
    meta[key] = restamp || ahead
      ? { updated_at: tick(), updated_by: me(), hash: hashOf(readValue(key)) }
      : { updated_at: entry.updated_at, updated_by: entry.updated_by, hash: hashOf(readValue(key)) };
    saveMeta(meta);
    return true;
  }

  // ---- Links ----
  const livePeers = () => {
    if (!serviceLinks) return [];
    try { return serviceLinks.peers(); } catch { return []; }
  };
  const onlinePeers = () => livePeers().filter(peer => peer.online);
  function linkKeyFor(peer, publicKey) {
    const own = issuedTokenHash(peer);
    if (!own || typeof peer.token !== 'string') throw fault('SETTINGS_SYNC_LINK_UNUSABLE', 409);
    return deriveLinkKey({ privateKey: ownKeys().privateKey, publicKey, linkId: peer.id, tokenHashes: [own, sha256(peer.token).toString('hex')] });
  }
  // The metadata a peer sees: hashes are bound to the link key, so they say "same value" to the peer and nothing to anyone else.
  function describe(peer, publicKey) {
    prepare();
    reconcile();
    let linkKey = null;
    if (publicKey) { try { linkKey = linkKeyFor(peer, publicKey); } catch { linkKey = null; } }
    const meta = readMeta();
    const keys = {};
    for (const key of byKey.keys()) {
      const entry = meta[key] || { ...NEVER };
      keys[key] = {
        updated_at: entry.updated_at, updated_by: entry.updated_by,
        hash: entry.hash === null ? null : (linkKey ? crypto.createHmac('sha256', linkKey).update(`hash|${entry.hash}`).digest('hex').slice(0, 32) : 'value'),
      };
    }
    return { instance_id: me(), public_key: ownKeys().publicKey, keys };
  }
  const peerForLink = link => livePeers().find(peer => peer.id === link.id) || null;
  function requirePeer(link) {
    const peer = peerForLink(link);
    if (!peer) throw fault('LINKED_ONLY', 403);
    return peer;
  }
  function checkSender(link, body) {
    const given = body && typeof body === 'object' ? body : {};
    if (typeof given.public_key !== 'string' || !PUBLIC_KEY.test(given.public_key)) throw fault('SETTINGS_SYNC_BAD_KEY', 400);
    if (typeof given.instance_id !== 'string' || !INSTANCE_ID.test(given.instance_id)) throw fault('INVALID_SETTINGS_SYNC', 400);
    if (link.peer_instance_id && link.peer_instance_id !== given.instance_id) throw fault('INVALID_SETTINGS_SYNC', 400);
    return given;
  }

  // GET /v1/settings-sync from a peer.
  function engineDescribe(link, publicKey) {
    const peer = requirePeer(link);
    return describe(peer, typeof publicKey === 'string' && PUBLIC_KEY.test(publicKey) ? publicKey : null);
  }
  // POST /v1/settings-sync/pull: our values of the asked keys, sealed for the peer.
  function enginePull(link, body) {
    const peer = requirePeer(link);
    const given = checkSender(link, body);
    if (!Array.isArray(given.keys) || given.keys.length > byKey.size * 2 || !given.keys.every(key => typeof key === 'string')) throw fault('INVALID_SETTINGS_SYNC', 400);
    const key = linkKeyFor(peer, given.public_key);
    reconcile();
    const values = {};
    for (const name of new Set(given.keys)) {
      if (!byKey.has(name)) continue;
      const meta = metaOf(name);
      values[name] = { value: readValue(name), updated_at: meta.updated_at, updated_by: meta.updated_by };
    }
    // The peer asked for these because ours are newer, so it will hold them in a moment.
    updatePeer(peer.id, current => ({
      supported: true, instance_id: given.instance_id,
      versions: { ...(syncStore.isPlainObject(current.versions) ? current.versions : {}), ...Object.fromEntries(Object.entries(values).map(([name, entry]) => [name, { updated_at: entry.updated_at, updated_by: entry.updated_by }])) },
    }));
    return { instance_id: me(), sealed: seal(key, { values }, aadOf('pull', me(), link.id)) };
  }
  // PUT /v1/settings-sync: the peer's newer values. Each is applied only when it is newer than ours.
  function enginePush(link, body) {
    const peer = requirePeer(link);
    const given = checkSender(link, body);
    const key = linkKeyFor(peer, given.public_key);
    const payload = open(key, given.sealed, aadOf('push', given.instance_id, link.id));
    const values = syncStore.isPlainObject(payload.values) ? payload.values : {};
    const applied = [];
    const ignored = [];
    // The group `main-engine` first, so that the rules for the core groups that follow are the sender's.
    const names = Object.keys(values).sort((a, b) => (b === MARK_GROUP) - (a === MARK_GROUP));
    for (const name of names) (applyRemote(name, values[name], given.instance_id) ? applied : ignored).push(name);
    const meta = readMeta();
    updatePeer(peer.id, current => ({
      supported: true, instance_id: given.instance_id,
      versions: { ...(syncStore.isPlainObject(current.versions) ? current.versions : {}), ...Object.fromEntries(applied.map(name => [name, { updated_at: meta[name].updated_at, updated_by: meta[name].updated_by }])) },
    }));
    if (applied.length) fanOut();
    return { applied, ignored };
  }

  // ---- Failures in the log ----
  // A failure is logged when it starts and when its reason changes, and once more when it is over, so a peer that stays broken does not fill the log
  // and nothing fails silently. Only codes are logged (the error's code-shaped message, else its `code` or class name): a free-text message could
  // quote a value.
  const reported = new Map(); // what failed (a link id, 'rounds') -> the reason last logged
  function reasonOf(error) {
    const code = errorCode(error);
    if (code !== 'SETTINGS_SYNC_FAILED' || !error) return code;
    const detail = [error.code, error.name].find(part => typeof part === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(part) && part !== 'Error');
    return detail ? `${code} (${detail})` : code;
  }
  function report(key, what, error = null) {
    const reason = error ? reasonOf(error) : null;
    const before = reported.get(key) || null;
    if (reason === before) return;
    if (reason) {
      reported.set(key, reason);
      log.warn(`[settings-sync] ${what} failed: ${reason}`);
    } else {
      reported.delete(key);
      (log.info || log.warn).call(log, `[settings-sync] ${what} works again (it failed with ${before})`);
    }
  }

  // ---- Rounds ----
  const running = new Map(); // link id -> the round running for it
  const again = new Set(); // link ids to run once more when their round ends

  async function round(peer) {
    const call = (route, opts = {}) => request(peer.baseUrl, route, peer.token, { timeoutMs, ...opts });
    let applied = 0;
    try {
      const info = await call('/v1/info');
      if (!info || !Array.isArray(info.capabilities) || !info.capabilities.includes(CAPABILITY)) {
        updatePeer(peer.id, () => ({ supported: false, last_error: null }));
        report(peer.id, `sync with ${peer.name}`);
        return 0;
      }
      reconcile(undefined, { announce: false });
      const mine = ownKeys().publicKey;
      const theirs = await call(`${ROUTE}?public_key=${encodeURIComponent(mine)}`);
      if (!theirs || typeof theirs.instance_id !== 'string' || !INSTANCE_ID.test(theirs.instance_id) || !syncStore.isPlainObject(theirs.keys)) throw fault('SETTINGS_SYNC_BAD_ANSWER', 502);
      const linkKey = linkKeyFor(peer, theirs.public_key);
      const versions = {};
      const self = me();
      const peerKnowsMain = info.capabilities.includes(MAIN_CAPABILITY);
      // Another version than the peer's, and not both without a value. (The hashes cannot be compared across devices: each device keys its own under its
      // session secret. The receiver compares the value with its own, see applyRemote.)
      const differs = (local, remote) => !sameVersion(local, remote) && !(local.hash === null && remote.hash === null);
      // What to do with one group: 'pull', 'push' or null. Without a main, or for a group that is not core, the later version wins ("Conflict rule");
      // for a core group the main is the truth ("Main engine").
      function plan(key) {
        const remote = versionOf(theirs.keys[key]);
        const local = metaOf(key);
        const main = isCore(key) ? mainId() : null;
        if (!main) return isNewer(remote, local) ? 'pull' : isNewer(local, remote) ? 'push' : null;
        if (main === self) {
          if (isNever(local)) return remote.hash !== null ? 'pull' : null; // a value beats never having had one
          if (!peerKnowsMain) return isNewer(local, remote) ? 'push' : null;
          return differs(local, remote) ? 'push' : null;
        }
        if (main === theirs.instance_id) {
          if (isNever(remote)) return local.hash !== null ? 'push' : null; // the main has none yet: ours is taken
          return differs(local, remote) ? 'pull' : null;
        }
        // Another engine: only what the main made travels, over a value the main did not make or an older one of its own.
        const fromMain = (from, to) => !isNever(from) && from.updated_by === main && !sameVersion(from, to) && (to.updated_by !== main || isNewer(from, to));
        if (fromMain(remote, local)) return 'pull';
        if (fromMain(local, remote)) return 'push';
        return null;
      }
      // Pulls the named groups and applies them; `versions` follows what this device holds afterwards.
      async function pullKeys(keys) {
        const answer = await call(`${ROUTE}/pull`, { method: 'POST', body: { instance_id: self, public_key: mine, keys } });
        const payload = open(linkKey, answer && answer.sealed, aadOf('pull', theirs.instance_id, peer.id));
        const values = syncStore.isPlainObject(payload.values) ? payload.values : {};
        for (const key of keys) {
          if (applyRemote(key, values[key], theirs.instance_id)) applied += 1;
          const meta = metaOf(key);
          if (values[key] && meta.updated_at === values[key].updated_at && meta.updated_by === values[key].updated_by) versions[key] = { updated_at: meta.updated_at, updated_by: meta.updated_by };
        }
      }
      // A peer without the group does not know it (an older version): nothing is sent for it.
      const known = key => key !== MARK_GROUP || Object.hasOwn(theirs.keys, MARK_GROUP);
      // A group that another sync carries between the two (`replacedBy`: the capability of that sync) is left out here.
      const replaced = key => Boolean(byKey.get(key).replacedBy) && info.capabilities.includes(byKey.get(key).replacedBy);
      for (const key of byKey.keys()) {
        const remote = versionOf(theirs.keys[key]);
        versions[key] = { updated_at: remote.updated_at, updated_by: remote.updated_by };
        observe(remote.updated_at);
      }
      // The mark first: who is the main decides what happens to the other groups.
      if (byKey.has(MARK_GROUP) && known(MARK_GROUP) && plan(MARK_GROUP) === 'pull') await pullKeys([MARK_GROUP]);
      const toPull = [];
      const toPush = [];
      for (const key of byKey.keys()) {
        if (key === MARK_GROUP && !known(key)) continue;
        if (replaced(key)) {
          const local = metaOf(key);
          versions[key] = { updated_at: local.updated_at, updated_by: local.updated_by };
          continue;
        }
        const action = plan(key);
        if (action === 'pull' && key !== MARK_GROUP) toPull.push(key);
        else if (action === 'push') toPush.push(key);
      }
      if (toPull.length) await pullKeys(toPull);
      if (toPush.length) {
        const values = {};
        for (const key of toPush.sort((a, b) => (b === MARK_GROUP) - (a === MARK_GROUP))) { const meta = metaOf(key); values[key] = { value: readValue(key), updated_at: meta.updated_at, updated_by: meta.updated_by }; }
        const answer = await call(ROUTE, { method: 'PUT', body: { instance_id: self, public_key: mine, sealed: seal(linkKey, { values }, aadOf('push', self, peer.id)) } });
        for (const key of Array.isArray(answer && answer.applied) ? answer.applied : []) {
          if (values[key]) versions[key] = { updated_at: values[key].updated_at, updated_by: values[key].updated_by };
        }
      }
      // A core group that holds the same value as the main's is in step, whatever the version says.
      for (const key of byKey.keys()) {
        if (!isCore(key) || !known(key)) continue;
        const local = metaOf(key);
        if (!differs(local, versionOf(theirs.keys[key]))) versions[key] = { updated_at: local.updated_at, updated_by: local.updated_by };
      }
      updatePeer(peer.id, () => ({ supported: true, instance_id: theirs.instance_id, last_sync_at: new Date(now()).toISOString(), last_error: null, versions }));
      report(peer.id, `sync with ${peer.name}`);
    } catch (error) {
      if (error && error.statusCode === 401 && typeof serviceLinks.noteUnauthorized === 'function') {
        try { serviceLinks.noteUnauthorized(peer.remoteServerId); } catch { /* the next call tries again */ }
      }
      // Logged before the state is written: when the write is what fails, the failure is still in the log.
      report(peer.id, `sync with ${peer.name}`, error);
      const code = errorCode(error);
      updatePeer(peer.id, () => ({ last_error: code, last_error_at: new Date(now()).toISOString() }));
    }
    return applied;
  }

  // One round per link at a time; a request during a round runs one more round after it. Never rejects.
  function syncPeer(peer) {
    if (running.has(peer.id)) { again.add(peer.id); return running.get(peer.id); }
    const work = (async () => {
      let applied = 0;
      do {
        again.delete(peer.id);
        const current = onlinePeers().find(candidate => candidate.id === peer.id) || peer;
        applied += await round(current);
      } while (again.has(peer.id));
      return applied;
    })().catch(error => { report(peer.id, `sync with ${peer.name}`, error); return 0; }).finally(() => running.delete(peer.id));
    running.set(peer.id, work);
    return work;
  }

  async function syncAll() {
    const results = await Promise.all(onlinePeers().map(syncPeer));
    // What came from one peer goes on to the others.
    if (results.some(count => count > 0)) fanOut();
  }
  // The rounds nobody waits for (the timer, the start, a local change): a failure is logged (see report), never thrown.
  const syncInBackground = () => syncAll().then(() => report('rounds', 'a sync round'), error => report('rounds', 'a sync round', error))
    .catch(() => { /* only a logger that throws gets here */ });

  // ---- Local changes, debounced ----
  let timer = null;
  const dirty = new Set();
  let forward = false;
  function flush() {
    timer = null;
    const keys = [...dirty];
    dirty.clear();
    const changed = keys.length ? reconcile(keys, { announce: false }) : [];
    const go = changed.length > 0 || forward;
    forward = false;
    if (go) syncInBackground();
  }
  function schedule() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, debounceMs);
    if (timer.unref) timer.unref();
  }
  function noteLocalChange(key) {
    if (!byKey.has(key)) return;
    dirty.add(key);
    schedule();
  }
  function fanOut() {
    forward = true;
    schedule();
  }

  // ---- The page ----
  function nameOf(instanceId, peers, states) {
    if (!instanceId) return null;
    if (instanceId === me()) return identity().name;
    const peer = peers.find(candidate => candidate.instanceId === instanceId || (states[candidate.id] && states[candidate.id].instance_id === instanceId));
    if (peer) return peer.name;
    try { return nameOfInstance(instanceId); } catch { return null; }
  }
  // The engine marked as the main one: { instance_id, name, self, online } or null. The name is the engine's own when it is known here, else the one kept
  // in the mark.
  function mainView(peers, states) {
    const id = mainId();
    if (!id) return null;
    if (id === me()) return { instance_id: id, name: identity().name, self: true, online: true };
    const peer = peers.find(candidate => candidate.instanceId === id || (states[candidate.id] && states[candidate.id].instance_id === id));
    const mark = readValue(MARK_GROUP);
    return { instance_id: id, name: (peer && peer.name) || nameOf(id, peers, states) || (mark && typeof mark.name === 'string' ? mark.name : id), self: false, online: Boolean(peer && peer.online) };
  }
  function view() {
    prepare();
    reconcile();
    const meta = readMeta();
    const peers = livePeers();
    const states = readPeers();
    const keys = [...byKey.keys()].map(key => {
      const local = meta[key] || { ...NEVER };
      const synced = [];
      const pending = [];
      for (const peer of peers) {
        const state = states[peer.id] || {};
        if (state.supported === false) continue;
        const theirs = syncStore.isPlainObject(state.versions) ? state.versions[key] : null;
        const same = theirs ? theirs.updated_at === local.updated_at && theirs.updated_by === local.updated_by : (local.updated_at === 0 && local.hash === null && state.supported === true);
        (same ? synced : pending).push(peer.name);
      }
      return { key, scope: 'shared', core: isCore(key), updated_at: local.updated_at, updated_by_name: local.updated_at || local.hash !== null ? nameOf(local.updated_by, peers, states) : null, synced_peers: synced, pending_peers: pending };
    });
    return {
      supported: true,
      scopes: { ...SCOPES },
      main: mainView(peers, states),
      keys,
      peers: peers.map(peer => {
        const state = states[peer.id] || {};
        return { name: peer.name, online: Boolean(peer.online), supported: typeof state.supported === 'boolean' ? state.supported : null, last_sync_at: state.last_sync_at || null, last_error: state.last_error || null };
      }),
    };
  }

  // ---- Life ----
  let interval = null;
  let unsubscribeLinks = null;
  let unsubscribeChanges = null;
  function start() {
    if (unsubscribeChanges) return;
    started = true;
    try { prepare(); } catch (error) { log.warn(`[settings-sync] the metadata could not be prepared: ${errorCode(error)}`); }
    unsubscribeChanges = syncStore.onSettingChanged(noteLocalChange);
    if (serviceLinks && request) {
      unsubscribeLinks = serviceLinks.onChange(id => {
        const peer = onlinePeers().find(candidate => candidate.id === id);
        if (peer) syncPeer(peer);
      });
      if (intervalMs > 0) {
        interval = setInterval(syncInBackground, intervalMs);
        if (interval.unref) interval.unref();
      }
      setImmediate(syncInBackground);
    }
  }
  function stop() {
    started = false;
    if (unsubscribeChanges) unsubscribeChanges();
    if (unsubscribeLinks) unsubscribeLinks();
    unsubscribeChanges = null;
    unsubscribeLinks = null;
    if (interval) clearInterval(interval);
    interval = null;
    if (timer) clearTimeout(timer);
    timer = null;
  }

  return {
    start, stop, syncAll, syncPeer, view, reconcile, noteLocalChange, applyRemote, mainId, isCore,
    engineDescribe, enginePull, enginePush,
    meta: () => { prepare(); return readMeta(); },
    peerStates: readPeers,
    publicKey: () => ownKeys().publicKey,
    // The key of one link for another sync over the same links (services/learn-sync.js derives its own key from it).
    linkKey: (peer, publicKey) => linkKeyFor(peer, publicKey),
    keys: () => [...byKey.keys()],
  };
}

// The registry of this server: every setting that linked devices keep as one set, adapting each service's own store.
function defaultRegistry({ db, sessionSecret }) {
  const deps = { db, sessionSecret };
  // `core`: the configuration that lives on the main engine once one is marked ("Main engine" in docs/design/settings-sync.md): a preference or a key
  // that the person sets. Groups merged per entry, written by the machines themselves, or about what was done on a machine are not core.
  const entry = (key, module, { secret = false, core = false, exportName = 'exportForSync', importName = 'importFromSync', aheadName = null, replacedBy = null } = {}) => ({
    key, secret, core, replacedBy,
    read: owner => module()[exportName](deps, owner),
    write: (owner, value) => module()[importName](deps, owner, value),
    ...(aheadName ? { ahead: (owner, value) => module()[aheadName](deps, owner, value) } : {}),
  });
  return [
    entry('translate', () => require('./translator'), { secret: true, core: true }),
    entry('voice', () => require('./speech'), { secret: true, core: true }),
    entry('oss', () => require('./oss-images'), { secret: true, core: true, aheadName: 'aheadFromSync' }),
    entry('oss-agent-access', () => require('./oss-agent-settings'), { core: true }),
    // The Claude defaults (services/agent-config.js); the per-server overrides and push results stay on each machine.
    entry('agent-config', () => require('./agent-config'), { core: true }),
    entry('attention-summary', () => require('./attention-summary'), { core: true }),
    // The T-Attention first-run guide: closed and "This page only" (services/attention-guide.js); paired and tested stay on each machine.
    entry('attention-guide', () => require('./attention-guide')),
    entry('notify-rules', () => require('./attention-notify'), { core: true, exportName: 'exportRulesForSync', importName: 'importRulesFromSync' }),
    entry('notifier-plugins', () => require('./attention-notify'), { secret: true, core: true, exportName: 'exportPluginsForSync', importName: 'importPluginsFromSync' }),
    entry('widget-language', () => require('./attention-widget'), { core: true }),
    entry('task-list-devices', () => require('../routes/task-list-prefs')),
    // The site capability library (services/browser-sites.js): the whole shared set travels, merged per site on import (last-writer-wins with
    // tombstones), so two devices that each edit a different site keep both. It holds no raw secrets, so syncing it is safe. Merge semantics, not
    // replace: a null from a peer is a no-op (deletions travel as per-site tombstones inside the value), so it is not cleared by write(null).
    entry('browser-sites', () => require('./browser-sites')),
    // The browser workflows (services/browser-workflows.js): the workflows, their tombstones and the run records travel as one value and are merged
    // per workflow on import (newest wins, a deletion beats an older edit); a null from a peer is a no-op.
    entry('browser-workflows', () => require('./browser-workflows')),
    // The bookmarks of T-Browser (services/browser-bookmarks.js): every record with its tombstones, merged per record (the newer wins);
    // a null from a peer is a no-op. The app of each engine reads and writes its engine's set.
    // Between two engines with `bookmarks:chunks` it is left out: services/bookmark-chunk-sync.js carries the whole set there, and this value is only
    // the bounded part for engines without it.
    entry('browser-bookmarks', () => require('./browser-bookmarks'), { aheadName: 'aheadOfSync', replacedBy: 'bookmarks:chunks' }),
    // The rule sets of "Skipping splash ads and pop-ups" in the Android app (services/android-skip-rules.js): the sets, their switches and the apps where it is
    // off travel as one value, merged per set, per app and for the built-in switch on import (the newer wins, a deleted set is a tombstone); a null from a
    // peer is a no-op. The phone fetches the merged rules from its engine.
    entry('android-skip-rules', () => require('./android-skip-rules')),
    // The subscription of the Android app's VPN (services/vpn.js): the address and the update interval, encrypted like the translator's keys. The newer value wins
    // as a whole, except the added subscriptions, which are merged per entry (newest edit wins, a deletion is a tombstone; an engine that holds a newer entry sends
    // the merge back: `aheadOfSync`); each engine fetches the profile on its own, so the profile is not in it.
    entry('vpn', () => require('./vpn'), { secret: true, aheadName: 'aheadOfSync' }),
    // The agent reports (services/agent-reports.js, `tcli report`): problems with T-Agent and missing features that agents report from any engine. The whole
    // set travels as one value and is merged per report on import (newest wins, a removal beats an older edit); a null from a peer is a no-op.
    entry('agent-reports', () => require('./agent-reports'), { aheadName: 'aheadOfSync' }),
    // The switch "Record button use" of the usage data (services/ui-events.js): one choice for every linked engine.
    entry('usage-record', () => require('./ui-events')),
    // The switches "Record time" and "Write a weekly digest" of the usage time and memories (services/usage-time.js); the rows have their own sync.
    entry('usage-time-record', () => require('./usage-time').recordSync),
    entry('usage-memories-digest', () => require('./usage-time').digestSync),
    // The switch "Alert me about new devices" of the access log (services/access-log.js); the log itself stays on each machine.
    entry('access-alerts', () => require('./access-log'), { core: true }),
    // The switch "Continue interrupted sessions after a restart" (services/restart-continue.js): one choice for every engine; not core (each engine keeps the choice it
    // has and the newer one wins, like the usage switches).
    entry('restart-continue', () => require('./restart-continue')),
    // The switch "Accept answers to requests from linked devices" (services/linked-answers.js): one choice for every engine; not core, like the one above.
    entry('linked-answers', () => require('./linked-answers')),
    // The switch "English learning" (services/learn-enabled.js): Learn on or off for every engine and device; the learning data is not in it.
    entry('learn-enabled', () => require('./learn-enabled'), { core: true }),
    // The Bailian key of the Learn voice (services/learn-voice-keys.js), encrypted like the translator's keys; set in Learn settings, not on this page.
    entry('learn-voice', () => require('./learn-voice-keys'), { secret: true, core: true }),
    // The DeepSeek key and the models of the Claude terminals that run on another backend (services/claude-backends.js), encrypted like the translator's keys.
    entry('claude-backends', () => require('./claude-backends'), { secret: true, core: true }),
    // The key, region and models of GLM (services/agent-backends.js); the DeepSeek key stays in the group above.
    entry('agent-backends', () => require('./agent-backends'), { secret: true, core: true }),
    // Which of T-Agent's own skills every engine installs (services/agent-skills-wanted.js); each engine applies the value to itself when it arrives.
    entry('agent-skills-wanted', () => require('./agent-skills-wanted'), { core: true }),
    // The Claude rules shared by every engine (services/shared-rules.js); each engine writes the text to its shared rules file when it arrives.
    entry('shared-rules', () => require('./shared-rules'), { core: true }),
    // The plugins of the market every engine installs (services/plugins-everywhere.js): core (a change is made on the main engine), merged per plugin on
    // import while no main engine is marked (the later entry wins, a removal is a tombstone); each engine installs or removes them itself when the list arrives.
    entry('plugins-installed', () => require('./plugins-everywhere'), { core: true, aheadName: 'aheadOfSync' }),
    // Which apps of the registry are on (services/apps-enabled.js): core like the plugins above (a change is made on the main engine), merged per app on import while
    // no main engine is marked (the later entry wins). Its entry `learn` and the group learn-enabled are one choice, written together. The pins are the page state's.
    entry('apps-enabled', () => require('./apps-enabled'), { core: true, aheadName: 'aheadOfSync' }),
    // The assignees of T-Attention (services/attention-assignees.js): merged per assignee (the later change wins, a removal is a tombstone); not core, so any
    // engine writes them. An engine that holds a newer entry sends the merge back (`aheadOfSync`).
    entry('attention-assignees', () => require('./attention-assignees'), { aheadName: 'aheadOfSync' }),
    // The steward of T-Attention (services/attention-steward.js): which session it is and its switches; one record, the later change wins.
    entry('attention-steward', () => require('./attention-steward'), { aheadName: 'aheadOfSync' }),
    // Which engine holds the core groups above (services/main-engine.js). Travels with the plain rules in every round, so all engines agree on the main.
    entry('main-engine', () => require('./main-engine')),
  ];
}

// Off only when SETTINGS_SYNC_ENABLED=false (config.settingsSyncEnabled): then /v1/info does not list the capability and nothing starts.
const syncEnabled = () => require('../config').settingsSyncEnabled !== false;

let singleton = null;
function getSettingsSync() {
  if (singleton) return singleton;
  const db = require('../db');
  const config = require('../config');
  const serviceLinks = require('./service-links').getServiceLinks();
  singleton = createSettingsSync({
    db, sessionSecret: config.sessionSecret, serviceLinks,
    request: (...args) => require('./remote-client').request(...args),
    registry: defaultRegistry({ db, sessionSecret: config.sessionSecret }),
    identity: () => { const { engine_id: instanceId, name } = require('./engine-identity').getEngineIdentity(); return { instance_id: instanceId, name }; },
    nameOfInstance: instanceId => {
      const { remoteInstanceIds } = require('./engine-name');
      for (const [serverId, id] of remoteInstanceIds(db)) {
        if (id !== instanceId) continue;
        const row = db.prepare('SELECT name FROM remote_servers WHERE id = ?').get(serverId);
        if (row) return row.name;
      }
      return null;
    },
  });
  return singleton;
}

module.exports = {
  createSettingsSync, getSettingsSync, syncEnabled, defaultRegistry, isNewer, stableJson, seal, open, deriveLinkKey, aadOf,
  STATE_KEY, PEERS_KEY, KEYPAIR_KEY, CAPABILITY, MAIN_CAPABILITY, MARK_GROUP, ROUTE, SCOPES, SYNC_INTERVAL_MS, DEBOUNCE_MS,
};

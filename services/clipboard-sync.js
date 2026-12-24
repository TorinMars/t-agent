'use strict';
// The shared clipboard between linked engines ("Sync between engines" in docs/design/shared-clipboard.md): pull and poke. An engine pulls a peer's
// rows after the highest change number it has from it, fetches the images it lacks in pieces, and merges them (services/clipboard-store.js). After a
// local change it pokes its peers, which pull at once. Link tokens only; rows and image pieces travel in the settings sync's AES-256-GCM envelopes.
const crypto = require('node:crypto');
const { seal, open } = require('./settings-sync');
const { readState, writeState, isPlainObject } = require('./settings-sync-store');

const CAPABILITY = 'clipboard:sync';
const ROUTE = '/v1/clipboard';
const PEERS_KEY = 'clipboard_sync_peers_v1';
const PIECE_BYTES = 1024 * 1024;
const PAGE = 200;
const MAX_PAGES_PER_ROUND = 500;
const INTERVAL_MS = 60_000;
const DEBOUNCE_MS = 150;
const TIMEOUT_MS = 30_000;
const MAX_BYTES = 16 * 1024 * 1024;
const PUBLIC_KEY = /^[A-Za-z0-9_-]{43}$/;
const INSTANCE_ID = /^[A-Za-z0-9-]{1,64}$/;
const SHA = /^[a-f0-9]{64}$/;

const fault = (code, statusCode = 400) => Object.assign(new Error(code), { statusCode });
const errorCode = error => (error && /^[A-Z0-9_]{1,64}$/.test(error.message || '') ? error.message : 'CLIPBOARD_SYNC_FAILED');
const aadOf = (direction, sender, linkId) => Buffer.from(`t-agent clipboard v1|${direction}|${sender}|${linkId}`);
const keyFrom = linkKey => Buffer.from(crypto.hkdfSync('sha256', linkKey, Buffer.alloc(0), Buffer.from('t-agent clipboard v1'), 32));
const int = value => (Number.isSafeInteger(value) && value > 0 ? value : 0);

// options: db, clipboard (services/shared-clipboard.js), serviceLinks, request(baseUrl, path, token, options), identity(), linkKeys.
function createClipboardSync({
  db, clipboard, serviceLinks = null, request = null, identity, linkKeys, now = Date.now, log = console,
  intervalMs = INTERVAL_MS, debounceMs = DEBOUNCE_MS, timeoutMs = TIMEOUT_MS,
}) {
  const { store } = clipboard;
  const me = () => identity().instance_id;
  const enabled = () => clipboard.enabled();
  const livePeers = () => { if (!serviceLinks) return []; try { return serviceLinks.peers(); } catch { return []; } };
  const onlinePeers = () => livePeers().filter(peer => peer.online);
  const readPeers = () => { const value = readState(db, PEERS_KEY); return isPlainObject(value) ? value : {}; };
  function updatePeer(id, patch) {
    const peers = readPeers();
    peers[id] = { ...(isPlainObject(peers[id]) ? peers[id] : {}), ...patch };
    const live = new Set(livePeers().map(peer => peer.id));
    for (const key of Object.keys(peers)) if (!live.has(key)) delete peers[key];
    writeState(db, PEERS_KEY, peers);
  }
  const sealKey = (peer, publicKey) => {
    if (typeof publicKey !== 'string' || !PUBLIC_KEY.test(publicKey)) throw fault('CLIPBOARD_SYNC_BAD_KEY');
    return keyFrom(linkKeys.linkKey(peer, publicKey));
  };
  const call = (peer, route, options = {}) => request(peer.baseUrl, route, peer.token, { timeoutMs, maxBytes: MAX_BYTES, ...options });

  // ---- Pulling ----
  // Fetches one image from a peer. -> false when the peer no longer has it (its entry was deleted meanwhile).
  async function fetchBlob(peer, key, theirId, sha) {
    const pieces = [];
    let offset = 0;
    for (;;) {
      let answer;
      try { answer = await call(peer, `${ROUTE}/blob`, { method: 'POST', body: { instance_id: me(), public_key: linkKeys.publicKey(), sha256: sha, offset } }); }
      catch (error) { if (error && error.statusCode === 404) return false; throw error; }
      const piece = open(key, answer && answer.sealed, aadOf('blob', theirId, peer.id));
      pieces.push(Buffer.from(String(piece.data || ''), 'base64'));
      const next = int(piece.next);
      if (!next) break;
      if (next <= offset || pieces.length > 16) throw fault('CLIPBOARD_SYNC_BAD_ANSWER', 502);
      offset = next;
    }
    const bytes = Buffer.concat(pieces);
    if (crypto.createHash('sha256').update(bytes).digest('hex') !== sha) throw fault('CLIPBOARD_SYNC_BAD_ANSWER', 502);
    store.writeBlob(bytes);
    return true;
  }

  async function round(peer) {
    let applied = 0;
    const rows = [];
    try {
      const status = await call(peer, `${ROUTE}/status`);
      if (!status || !INSTANCE_ID.test(String(status.instance_id || ''))) throw fault('CLIPBOARD_SYNC_BAD_ANSWER', 502);
      if (status.device && status.device.state === 'off') return 0; // the app is not on there yet
      const key = sealKey(peer, status.public_key);
      const saved = readPeers()[peer.id];
      let after = isPlainObject(saved) && saved.instance_id === status.instance_id ? int(saved.seq) : 0;
      // The first time both know pins, the peer's rows are read again: the pins of entries already taken were not in them.
      const pins = status.pins === true;
      if (pins && !(saved && saved.pins)) after = 0;
      if (after > int(status.max_seq)) after = 0;
      let unpinned = null;
      for (let pages = 0; after < int(status.max_seq) && pages < MAX_PAGES_PER_ROUND; pages += 1) {
        const answer = await call(peer, `${ROUTE}/pull`, { method: 'POST', body: { instance_id: me(), public_key: linkKeys.publicKey(), after, limit: PAGE } });
        const page = open(key, answer && answer.sealed, aadOf('pull', status.instance_id, peer.id));
        if (store.mergeClear(page.clear)) applied += 1;
        if (page.clear_unpinned) unpinned = page.clear_unpinned;
        const mark = store.clearMark();
        for (const row of Array.isArray(page.entries) ? page.entries : []) {
          if (isPlainObject(row) && !row.deleted && row.kind === 'image' && SHA.test(String(row.blob || '')) && !(mark && row.created_at <= mark.at) && !store.hasBlob(row.blob)) {
            if (!await fetchBlob(peer, key, status.instance_id, row.blob)) continue;
          }
          const stored = store.mergeRow(row);
          if (stored) { rows.push(stored); applied += 1; }
        }
        const next = int(page.next);
        if (next <= after) break;
        after = next;
        updatePeer(peer.id, { instance_id: status.instance_id, seq: after, pins });
        if (!page.more) break;
      }
      // Both after all pages: the pins decide what a "Clear unpinned" takes, and which of two entries keeps a letter.
      if (store.mergeClearUnpinned(unpinned)) applied += 1;
      applied += store.settlePins();
      updatePeer(peer.id, { instance_id: status.instance_id, supported: true, last_error: null, last_sync_at: now(), pins });
    } catch (error) {
      if (error && error.statusCode === 404) updatePeer(peer.id, { supported: false, last_error: null });
      else {
        if (error && error.statusCode === 401 && serviceLinks && serviceLinks.noteUnauthorized) serviceLinks.noteUnauthorized(peer.remoteServerId);
        const before = (readPeers()[peer.id] || {}).last_error;
        if (before !== errorCode(error)) log.warn(`[clipboard-sync] sync with ${peer.name} failed: ${errorCode(error)}`);
        updatePeer(peer.id, { last_error: errorCode(error) });
      }
    }
    store.announce(rows);
    if (applied) poke(peer.id);
    return applied;
  }

  const running = new Map();
  const again = new Set();
  function syncPeer(peer) {
    if (running.has(peer.id)) { again.add(peer.id); return running.get(peer.id); }
    const work = (async () => {
      let applied = 0;
      do {
        again.delete(peer.id);
        applied += await round(onlinePeers().find(candidate => candidate.id === peer.id) || peer);
      } while (again.has(peer.id));
      return applied;
    })().catch(error => { log.warn(`[clipboard-sync] ${error.message}`); return 0; }).finally(() => running.delete(peer.id));
    running.set(peer.id, work);
    return work;
  }
  async function syncAll() {
    if (!enabled() || !request) return 0;
    const results = await Promise.all(onlinePeers().map(syncPeer));
    return results.reduce((sum, count) => sum + count, 0);
  }

  // ---- Poking ----
  let pokeTimer = null;
  let skip = new Set();
  function poke(except = null) {
    if (!started || !request) return;
    if (!pokeTimer) { skip = new Set(except ? [except] : []); }
    else if (!except) skip.clear();
    if (pokeTimer) return;
    pokeTimer = setTimeout(() => {
      pokeTimer = null;
      for (const peer of onlinePeers()) {
        if (skip.has(peer.id) || (readPeers()[peer.id] || {}).supported === false) continue;
        call(peer, `${ROUTE}/poke`, { method: 'POST', body: { instance_id: me() } }).catch(() => { /* the peer's own round follows */ });
      }
    }, debounceMs);
    if (pokeTimer.unref) pokeTimer.unref();
  }

  // ---- The engine side ----
  // `whileOff`: the status and the switch are answered while the app is off too (the setting may not have arrived on this engine yet); rows are not.
  function requirePeer(link, { whileOff = false } = {}) {
    if (!whileOff && !enabled()) throw fault('NOT_FOUND', 404);
    const peer = livePeers().find(candidate => candidate.id === link.id);
    if (!peer) throw fault('LINKED_ONLY', 403);
    return peer;
  }
  function checkSender(link, body) {
    const given = isPlainObject(body) ? body : {};
    if (typeof given.instance_id !== 'string' || !INSTANCE_ID.test(given.instance_id) || (link.peer_instance_id && link.peer_instance_id !== given.instance_id)) throw fault('INVALID_CLIPBOARD_SYNC');
    return given;
  }
  function engineStatus(link) {
    requirePeer(link, { whileOff: true });
    const self = identity();
    return { instance_id: self.instance_id, name: self.name, public_key: linkKeys.publicKey(), max_seq: store.maxSeq(), device: clipboard.device(), pins: true };
  }
  function enginePull(link, body) {
    const peer = requirePeer(link);
    const given = checkSender(link, body);
    const page = store.exportPage(int(given.after), Math.min(PAGE, int(given.limit) || PAGE));
    return { instance_id: me(), sealed: seal(sealKey(peer, given.public_key), page, aadOf('pull', me(), link.id)) };
  }
  function engineBlob(link, body) {
    const peer = requirePeer(link);
    const given = checkSender(link, body);
    if (typeof given.sha256 !== 'string' || !SHA.test(given.sha256)) throw fault('INVALID_CLIPBOARD_SYNC');
    if (!store.hasBlob(given.sha256)) throw fault('NOT_FOUND', 404);
    const bytes = store.readBlob(given.sha256);
    const offset = int(given.offset);
    const piece = bytes.subarray(offset, offset + PIECE_BYTES);
    const next = offset + piece.length < bytes.length ? offset + piece.length : 0;
    return { sealed: seal(sealKey(peer, given.public_key), { data: piece.toString('base64'), next }, aadOf('blob', me(), link.id)) };
  }
  function enginePoke(link, body) {
    const peer = requirePeer(link);
    checkSender(link, body);
    void syncPeer(peer);
    return { ok: true };
  }
  function engineDevice(link, body) {
    requirePeer(link, { whileOff: true });
    clipboard.setShare(isPlainObject(body) ? body.share : undefined);
    return clipboard.device();
  }

  // ---- The list of devices, for the page ----
  async function devices() {
    const self = identity();
    const own = { instance_id: self.instance_id, name: self.name, self: true, online: true, supported: true, ...clipboard.device() };
    const others = await Promise.all(livePeers().map(async peer => {
      const base = { instance_id: peer.instanceId || (readPeers()[peer.id] || {}).instance_id || '', name: peer.name, self: false, online: Boolean(peer.online), supported: null, share: null, state: 'offline', error: '' };
      if (!peer.online || !request) return base;
      try {
        const status = await call(peer, `${ROUTE}/status`, { timeoutMs: 4000 });
        return { ...base, instance_id: status.instance_id, supported: true, ...status.device };
      } catch (error) {
        return { ...base, supported: error && error.statusCode === 404 ? false : null, state: error && error.statusCode === 404 ? 'old' : 'unreachable' };
      }
    }));
    return [own, ...others].map(({ error, ...rest }) => ({ ...rest, error: error || '' }));
  }
  async function setDevice(instanceId, share) {
    if (typeof share !== 'boolean') throw fault('VALIDATION_FAILED');
    if (instanceId === me()) clipboard.setShare(share);
    else {
      const peer = livePeers().find(candidate => (candidate.instanceId || (readPeers()[candidate.id] || {}).instance_id) === instanceId);
      if (!peer) throw fault('CLIPBOARD_DEVICE_UNKNOWN', 404);
      try { await call(peer, `${ROUTE}/device`, { method: 'PUT', body: { share }, timeoutMs: 8000 }); } catch { throw fault('CLIPBOARD_DEVICE_UNREACHABLE', 502); }
    }
    return devices();
  }

  // ---- Life ----
  let started = false;
  let interval = null;
  const unsubscribe = [];
  function start() {
    if (started) return;
    started = true;
    unsubscribe.push(store.onChange(({ local }) => { if (local) poke(); }));
    if (serviceLinks && request) {
      unsubscribe.push(serviceLinks.onChange(id => { const peer = onlinePeers().find(candidate => candidate.id === id); if (peer && enabled()) void syncPeer(peer); }));
      interval = setInterval(() => { void syncAll(); }, intervalMs);
      if (interval.unref) interval.unref();
      setImmediate(() => { void syncAll(); });
    }
  }
  function stop() {
    started = false;
    while (unsubscribe.length) unsubscribe.pop()();
    if (interval) clearInterval(interval);
    if (pokeTimer) clearTimeout(pokeTimer);
    interval = null;
    pokeTimer = null;
  }

  return { start, stop, syncAll, syncPeer, poke, devices, setDevice, engineStatus, enginePull, engineBlob, enginePoke, engineDevice };
}

// Off with SETTINGS_SYNC_ENABLED=false, like the other syncs.
const syncEnabled = () => require('../config').settingsSyncEnabled !== false;

let singleton = null;
function getClipboardSync() {
  if (singleton) return singleton;
  const settingsSync = require('./settings-sync').getSettingsSync();
  singleton = createClipboardSync({
    db: require('../db'), clipboard: require('./shared-clipboard').getSharedClipboard(),
    serviceLinks: require('./service-links').getServiceLinks(),
    request: (...args) => require('./remote-client').request(...args),
    identity: () => { const { engine_id: instanceId, name } = require('./engine-identity').getEngineIdentity(); return { instance_id: instanceId, name }; },
    linkKeys: { publicKey: () => settingsSync.publicKey(), linkKey: (peer, publicKey) => settingsSync.linkKey(peer, publicKey) },
  });
  return singleton;
}

module.exports = { createClipboardSync, getClipboardSync, syncEnabled, CAPABILITY, ROUTE, PEERS_KEY, PIECE_BYTES };

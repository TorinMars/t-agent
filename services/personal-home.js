// The home of the person's own data: the main engine ("The home of personal data" in docs/design/settings-sync.md).
//
// The person's own data (mind maps, the English learning progress, the T-Attention tasks) lives only on the one engine marked as the main engine
// ("Main engine" in docs/design/settings-sync.md, services/main-engine.js). Every other engine keeps no copy of it and reads and writes through the
// main one over the service link. This module is what every such feature builds on:
//   - the answer to "where is my data": no main marked (the feature keeps its current behaviour), this engine is the main, or another engine is (and
//     whether the live link to it works, or why not: not linked, offline, an older engine without the feature);
//   - `call(feature, { method, path, body })`: a request to the main engine's page routes of that feature, sealed, with its answer { status, body };
//   - `register(feature, { allow })` (on every engine, at start): which requests of that feature the main engine runs for a linked engine;
//   - `outbox(feature, ...)`: a persisted, ordered list of writes that did not reach the main engine yet, retried with a growing delay when it comes
//     back and deleted once it confirms. It holds no copy of the data, only writes on their way.
//
// Transport: `POST /v1/personal-home { instance_id, public_key, sealed }` on the main engine (routes/personal-home.js, capability `personal:home`,
// link tokens only). The request { feature, method, path, body } and the answer { status, body } travel only inside AES-256-GCM envelopes under a key
// derived (HKDF, own info) from the link key of the settings sync, with additional data that names the direction, the sender and the link: another
// key, another direction or another link fails closed. Nothing of a body is ever logged, only codes. The main engine runs an allowed request through
// the page's own routers (routes/main-settings.js `runLocal`), so a feature has one set of rules whoever asks.
const crypto = require('crypto');
const syncStore = require('./settings-sync-store');
const mainEngineModule = require('./main-engine');

const CAPABILITY = 'personal:home';
const ROUTE = '/v1/personal-home';
const OUTBOX_KEY = 'personal_outbox_v1';
const FEATURE = /^[a-z][a-z0-9-]{0,40}$/;
const CODE = /^[A-Z0-9_]{1,64}$/;
const PUBLIC_KEY = /^[A-Za-z0-9_-]{43}$/;
const INSTANCE_ID = /^[A-Za-z0-9-]{1,64}$/;
const B64URL = /^[A-Za-z0-9_-]*$/;
const INFO_TIMEOUT_MS = 3_000;
const KEY_TIMEOUT_MS = 10_000;
const CALL_TIMEOUT_MS = 60_000;
const INFO_TTL_MS = 60_000;
const KEY_TTL_MS = 60_000;
// An envelope holds a request or an answer: a map of up to 8 MB always fits as JSON, encrypted and in base64url.
const MAX_ENVELOPE_CHARS = 40 * 1024 * 1024;
const MAX_ANSWER_BYTES = 48 * 1024 * 1024;
const OUTBOX_MAX = 1000;
const OUTBOX_ENTRY_BYTES = 1024 * 1024;
const BACKOFF_BASE_MS = 1_000;
const BACKOFF_MAX_MS = 5 * 60 * 1000;

const fault = (code, statusCode) => Object.assign(new Error(code), { statusCode, local: true });
const keyFrom = linkKey => Buffer.from(crypto.hkdfSync('sha256', linkKey, Buffer.alloc(0), Buffer.from('t-agent personal-home v1'), 32));
const aadOf = (direction, sender, linkId) => Buffer.from(`t-agent personal-home v1|${direction}|${sender}|${linkId}`);

function seal(key, payload, aad) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  const data = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  return { v: 1, alg: 'A256GCM', iv: iv.toString('base64url'), data: data.toString('base64url'), tag: cipher.getAuthTag().toString('base64url') };
}
function open(key, envelope, aad) {
  const broken = () => fault('PERSONAL_HOME_DECRYPT_FAILED', 400);
  if (!envelope || typeof envelope !== 'object' || envelope.v !== 1 || envelope.alg !== 'A256GCM') throw broken();
  const { iv, data, tag } = envelope;
  if (![iv, data, tag].every(part => typeof part === 'string' && B64URL.test(part))) throw broken();
  if (data.length > MAX_ENVELOPE_CHARS) throw fault('PERSONAL_HOME_TOO_LARGE', 413);
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
    decipher.setAAD(aad);
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    const value = JSON.parse(Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8'));
    if (!syncStore.isPlainObject(value)) throw Error();
    return value;
  } catch { throw broken(); }
}

// What an outbox does with the main engine's answer to one write: 'done' (confirmed: delete it), 'retry' (try again later) or 'drop' (the main refused it
// for good: a request that can never succeed must not block the ones behind it). The default: 2xx is done; 408, 425, 429 and 5xx retry; any other 4xx drops.
function defaultAccept(result) {
  const status = result.status;
  if (status >= 200 && status < 300) return 'done';
  if (status === 408 || status === 425 || status === 429 || status >= 500) return 'retry';
  return 'drop';
}

function createPersonalHome(options) {
  const {
    db, mainEngine, settingsSync, serviceLinks, request, identity, // identity: () => { instance_id, name }
    syncEnabled = () => true,
    // The /v1/info of a peer: (peer) => Promise<info>
    readInfo = peer => require('./remote-info').readRemoteInfo({ baseUrl: peer.baseUrl, token: peer.token, serverId: peer.remoteServerId }, { timeoutMs: INFO_TIMEOUT_MS }),
    runLocal = null, // ({ method, path, body }) => Promise<{ status, body }>: the page's own routers
    now = Date.now, log = console,
    backoffBaseMs = BACKOFF_BASE_MS, backoffMaxMs = BACKOFF_MAX_MS,
  } = options;
  const me = () => identity().instance_id;
  const features = new Map(); // feature -> { allow(method, path) => boolean }

  // ---- Where the data is ----
  const peers = () => { try { return serviceLinks.peers(); } catch { return []; } };
  // peer id -> { at, caps } from the last /v1/info that answered (kept past its time: it only tells an older engine from a newer one).
  const infos = new Map();

  // The answer to "where is my data", without the network: { mode, instance_id, name, reason, peer }.
  //   mode `none`: no main marked, or the settings sync is off: the feature keeps its current behaviour.
  //   mode `self`: this engine is the main one: the data is here.
  //   mode `other`: another engine is: `reason` is null when it can be called, else NOT_LINKED (no live link to it here), OFFLINE (its link is down) or
  //   UNSUPPORTED (it is an older engine, or lacks what `needs` names; known from its last /v1/info).
  function home({ needs = [] } = {}) {
    if (!syncEnabled()) return { mode: 'none', instance_id: null, name: null, reason: null, peer: null };
    const named = mainEngine.named();
    if (!named) return { mode: 'none', instance_id: null, name: null, reason: null, peer: null };
    if (mainEngine.isMainSelf()) return { mode: 'self', instance_id: named.instance_id, name: named.name, reason: null, peer: null };
    const base = { mode: 'other', instance_id: named.instance_id, name: named.name };
    const peer = mainEngine.peerFor(named.instance_id);
    if (!peer) return { ...base, reason: 'NOT_LINKED', peer: null };
    const info = infos.get(peer.id);
    if (info && ![CAPABILITY, ...needs].every(capability => info.caps.includes(capability))) return { ...base, reason: 'UNSUPPORTED', peer };
    return { ...base, reason: peer.online ? null : 'OFFLINE', peer };
  }
  const mode = args => home(args).mode;
  const isMain = () => home().mode === 'self';
  const hasMain = () => home().mode !== 'none';

  // The same, after reading the main engine's /v1/info when it is linked and online (so an older engine is told from a newer one). `ok`: it can be called.
  async function reach({ needs = [] } = {}) {
    let answer = home({ needs });
    if (answer.mode === 'other' && answer.peer && answer.peer.online && !(infos.get(answer.peer.id) && now() - infos.get(answer.peer.id).at < INFO_TTL_MS)) {
      try {
        const info = await readInfo(answer.peer);
        infos.set(answer.peer.id, { at: now(), caps: info && Array.isArray(info.capabilities) ? info.capabilities.filter(item => typeof item === 'string') : [] });
        answer = home({ needs });
      } catch { answer = { ...answer, reason: 'OFFLINE' }; }
    }
    return { ...answer, ok: answer.mode === 'self' || (answer.mode === 'other' && answer.reason === null) };
  }

  // ---- Events: the main changed, or a link came or went ----
  const listeners = new Set();
  const onChange = listener => { listeners.add(listener); return () => listeners.delete(listener); };
  const changed = reason => { for (const listener of [...listeners]) { try { listener(reason); } catch { /* a listener's own failure */ } } };
  const unsubscribe = [];
  let started = false;
  function start() {
    if (started) return;
    started = true;
    unsubscribe.push(mainEngineModule.onMarkChange(changedDb => { if (!changedDb || changedDb === db) changed('mark'); }));
    try {
      unsubscribe.push(serviceLinks.onChange(() => { changed('link'); }));
    } catch { /* a test without link events */ }
    for (const box of boxes.values()) box.kick();
  }
  function stop() {
    started = false;
    while (unsubscribe.length) unsubscribe.pop()();
    for (const box of boxes.values()) box.stop();
  }

  // ---- Features (the main engine's side) ----
  // `timeoutMs(method, path)` (optional): how long the main engine lets one request of the feature run (a request that asks a model needs more than the 30 s default).
  function register(feature, { allow, timeoutMs = null }) {
    if (typeof feature !== 'string' || !FEATURE.test(feature) || typeof allow !== 'function') throw new Error('register needs a feature name and an allow function');
    features.set(feature, { allow, timeoutMs });
  }
  // Runs one request of a feature in this process, if the feature allows it.
  async function execute(feature, { method, path, body }) {
    const entry = features.get(feature);
    if (!entry || typeof method !== 'string' || typeof path !== 'string' || !entry.allow(method, path)) return { status: 404, body: { error: 'PERSONAL_HOME_NOT_ALLOWED' } };
    if (typeof runLocal !== 'function') throw fault('PERSONAL_HOME_UNAVAILABLE', 503);
    const timeoutMs = typeof entry.timeoutMs === 'function' ? entry.timeoutMs(method, path) : null;
    return runLocal({ method, path, body, ...(Number.isInteger(timeoutMs) && timeoutMs > 0 ? { timeoutMs } : {}) });
  }

  // ---- A request to the main engine (the engine that asks) ----
  // Never throws anything but a fault { statusCode, message: CODE }: PERSONAL_HOME_NOT_SET (409, no main), PERSONAL_HOME_NOT_LINKED (409), REMOTE_OFFLINE
  // (502), PERSONAL_HOME_UNSUPPORTED (501, an older main engine), ENGINE_UNAUTHORIZED / ENGINE_OFFLINE / REMOTE_TIMEOUT (502, the link), or the main
  // engine's own refusal with its status and code. { status, body } is the main's answer, whatever its status.
  const theirKeys = new Map(); // peer id -> { at, instance_id, public_key }
  async function call(feature, { method, path, body }, { timeoutMs = CALL_TIMEOUT_MS } = {}) {
    if (typeof feature !== 'string' || !FEATURE.test(feature)) throw fault('VALIDATION_FAILED', 400);
    const where = home();
    if (where.mode === 'none') throw fault('PERSONAL_HOME_NOT_SET', 409);
    if (where.mode === 'self') return execute(feature, { method, path, body });
    if (where.reason === 'NOT_LINKED') throw fault('PERSONAL_HOME_NOT_LINKED', 409);
    if (where.reason === 'UNSUPPORTED') throw fault('PERSONAL_HOME_UNSUPPORTED', 501);
    const peer = where.peer;
    if (!peer.online) throw fault('REMOTE_OFFLINE', 502);
    try {
      const mine = settingsSync.publicKey();
      const attempt = async fresh => {
        let theirs = theirKeys.get(peer.id);
        if (fresh || !theirs || now() - theirs.at > KEY_TTL_MS || theirs.instance_id !== where.instance_id) {
          const described = await request(peer.baseUrl, `/v1/settings-sync?public_key=${encodeURIComponent(mine)}`, peer.token, { timeoutMs: KEY_TIMEOUT_MS });
          if (!described || described.instance_id !== where.instance_id || typeof described.public_key !== 'string' || !PUBLIC_KEY.test(described.public_key)) throw fault('PERSONAL_HOME_UNSUPPORTED', 501);
          theirs = { at: now(), instance_id: described.instance_id, public_key: described.public_key };
          theirKeys.set(peer.id, theirs);
        }
        const key = keyFrom(settingsSync.linkKey(peer, theirs.public_key));
        const answer = await request(peer.baseUrl, ROUTE, peer.token, {
          method: 'POST', timeoutMs, maxBytes: MAX_ANSWER_BYTES,
          body: { instance_id: me(), public_key: mine, sealed: seal(key, { feature, method, path, body: body === undefined ? null : body }, aadOf('request', me(), peer.id)) },
        });
        return open(key, answer && answer.sealed, aadOf('response', where.instance_id, peer.id));
      };
      let payload;
      try { payload = await attempt(false); } catch (error) {
        // Their key pair may have changed (the engine was reinstalled): one more try with a fresh key.
        if (error && error.local && error.message === 'PERSONAL_HOME_DECRYPT_FAILED') { theirKeys.delete(peer.id); payload = await attempt(true); } else throw error;
      }
      if (!Number.isInteger(payload.status) || payload.status < 100 || payload.status > 599) throw fault('INVALID_PERSONAL_HOME_ANSWER', 502);
      return { status: payload.status, body: payload.body === undefined ? null : payload.body };
    } catch (error) { throw mapRemoteError(error, peer); }
  }

  // Like the core settings' forwarding (services/main-engine.js): the main's own refusal keeps its status and code.
  function mapRemoteError(error, peer) {
    if (error && error.local) return error;
    const status = error && error.statusCode;
    if (status === 401) {
      try { serviceLinks.noteUnauthorized(peer.remoteServerId); } catch { /* the next call notes it */ }
      return fault('ENGINE_UNAUTHORIZED', 502);
    }
    const peerCode = Boolean(error && error.peerBody && typeof error.peerBody.error === 'string' && CODE.test(error.peerBody.error));
    if (!peerCode && Number.isInteger(status) && (status === 404 || (status >= 300 && status < 400))) return fault('PERSONAL_HOME_UNSUPPORTED', 501);
    if (Number.isInteger(status) && status >= 400 && status < 600) {
      if (status >= 500 && !peerCode) return fault('ENGINE_OFFLINE', 502);
      return fault(peerCode ? error.peerBody.error : CODE.test((error && error.message) || '') ? error.message : 'REMOTE_REQUEST_FAILED', status);
    }
    return fault(CODE.test((error && error.message) || '') ? error.message : 'ENGINE_OFFLINE', 502);
  }

  // ---- The main engine (the engine that answers) ----
  // POST /v1/personal-home { instance_id, public_key, sealed } from a linked engine.
  async function serve(link, given) {
    if (!syncEnabled()) throw fault('NOT_FOUND', 404);
    const peer = peers().find(candidate => candidate.id === link.id);
    if (!peer) throw fault('LINKED_ONLY', 403);
    if (!given || typeof given !== 'object') throw fault('INVALID_PERSONAL_HOME', 400);
    if (typeof given.public_key !== 'string' || !PUBLIC_KEY.test(given.public_key)) throw fault('SETTINGS_SYNC_BAD_KEY', 400);
    if (typeof given.instance_id !== 'string' || !INSTANCE_ID.test(given.instance_id) || (link.peer_instance_id && link.peer_instance_id !== given.instance_id)) throw fault('INVALID_PERSONAL_HOME', 400);
    const key = keyFrom(settingsSync.linkKey(peer, given.public_key));
    const payload = open(key, given.sealed, aadOf('request', given.instance_id, link.id));
    // Only the main engine does this; the peer's page sends it to the engine it believes is the main one.
    if (!mainEngine.isMainSelf()) throw fault('NOT_MAIN_ENGINE', 409);
    const answer = result => ({ instance_id: me(), sealed: seal(key, result, aadOf('response', me(), link.id)) });
    const feature = typeof payload.feature === 'string' && FEATURE.test(payload.feature) ? payload.feature : '';
    const result = await execute(feature, { method: payload.method, path: payload.path, body: payload.body === null ? undefined : payload.body });
    return answer({ status: result.status, body: result.body === undefined ? null : result.body });
  }

  // ---- The outbox: writes that did not reach the main engine yet ----
  const boxes = new Map();
  const readBoxes = () => { const value = syncStore.readState(db, OUTBOX_KEY); return syncStore.isPlainObject(value) ? value : {}; };
  function writeBox(feature, list) {
    const all = readBoxes();
    if (list.length) all[feature] = list; else delete all[feature];
    syncStore.writeState(db, OUTBOX_KEY, Object.keys(all).length ? all : null);
  }
  const listOf = feature => { const list = readBoxes()[feature]; return Array.isArray(list) ? list : []; };

  // `accept(result, write)` decides what an answer means (see defaultAccept); `onDelivered(write, result)` is told about each confirmed write.
  function outbox(feature, { accept = defaultAccept, onDelivered = null } = {}) {
    if (boxes.has(feature)) return boxes.get(feature);
    if (typeof feature !== 'string' || !FEATURE.test(feature)) throw new Error('outbox needs a feature name');
    let flushing = null;
    let again = false;
    let tries = 0;
    let timer = null;
    const clear = () => { if (timer) clearTimeout(timer); timer = null; };
    const later = () => {
      clear();
      if (!started) return;
      const delay = Math.min(backoffMaxMs, backoffBaseMs * (2 ** Math.min(tries, 20)));
      tries += 1;
      timer = setTimeout(() => { timer = null; void flush(); }, delay);
      if (timer.unref) timer.unref();
    };

    async function run() {
      let delivered = 0;
      for (;;) {
        const head = listOf(feature)[0];
        if (!head) { tries = 0; break; }
        let result;
        try { result = await call(feature, head); } catch (error) {
          // The main engine did not answer (no main yet, offline, not linked, an older engine): the write stays, in its place.
          log.warn(`[personal-home] ${feature}: a write waits (${CODE.test((error && error.message) || '') ? error.message : 'FAILED'})`);
          later();
          break;
        }
        const verdict = accept(result, head);
        if (verdict === 'retry') { log.warn(`[personal-home] ${feature}: the main engine asked to try again (${result.status})`); later(); break; }
        // Confirmed, or refused for good: out of the outbox, then the next one.
        writeBox(feature, listOf(feature).filter(entry => entry.id !== head.id));
        tries = 0;
        if (verdict === 'drop') log.warn(`[personal-home] ${feature}: a write was refused for good (${result.status})`);
        else { delivered += 1; if (onDelivered) { try { onDelivered(head, result); } catch { /* the owner's own failure */ } } }
      }
      return { delivered, left: listOf(feature).length };
    }
    // One flush at a time; a call while one runs makes it look once more (a write added meanwhile is not missed).
    function flush() {
      clear();
      if (flushing) { again = true; return flushing; }
      flushing = (async () => {
        let total = { delivered: 0, left: 0 };
        do {
          again = false;
          const part = await run();
          total = { delivered: total.delivered + part.delivered, left: part.left };
        } while (again);
        return total;
      })().finally(() => { flushing = null; });
      return flushing;
    }
    const box = {
      // Appends a write { method, path, body } and tries to deliver it now. Returns its id.
      add(write) {
        if (!write || typeof write.method !== 'string' || typeof write.path !== 'string') throw fault('VALIDATION_FAILED', 400);
        const entry = { id: crypto.randomUUID(), at: new Date(now()).toISOString(), method: write.method, path: write.path, body: write.body === undefined ? null : write.body };
        if (Buffer.byteLength(JSON.stringify(entry)) > OUTBOX_ENTRY_BYTES) throw fault('PERSONAL_OUTBOX_ENTRY_TOO_LARGE', 413);
        const list = listOf(feature);
        if (list.length >= OUTBOX_MAX) throw fault('PERSONAL_OUTBOX_FULL', 507);
        writeBox(feature, [...list, entry]);
        void flush().catch(() => {});
        return entry.id;
      },
      pending: () => listOf(feature).map(entry => ({ ...entry })),
      // Changes the writes that wait: `mapper(entry)` returns the entry to keep (the same object when nothing changes). Used when a later write names
      // something that an earlier one has just created on the main engine (a provisional id of a new task).
      rewrite(mapper) {
        const list = listOf(feature);
        let changed = false;
        const next = list.map(entry => { const out = mapper({ ...entry }); if (out && JSON.stringify(out) !== JSON.stringify(entry)) { changed = true; return { ...out, id: entry.id }; } return entry; });
        if (changed) writeBox(feature, next);
        return changed;
      },
      size: () => listOf(feature).length,
      flush,
      kick() { if (listOf(feature).length) { tries = 0; void flush().catch(() => {}); } },
      stop: clear,
    };
    boxes.set(feature, box);
    return box;
  }
  // A link came up or the main changed: every outbox tries again at once (the growing delay starts over).
  onChange(() => { for (const box of boxes.values()) box.kick(); });

  return { CAPABILITY, home, mode, isMain, hasMain, reach, call, register, execute, serve, outbox, onChange, start, stop, changed };
}

let singleton = null;
function getPersonalHome() {
  if (singleton) return singleton;
  const settingsSync = require('./settings-sync');
  singleton = createPersonalHome({
    db: require('../db'), mainEngine: mainEngineModule.getMainEngine(), settingsSync: settingsSync.getSettingsSync(),
    serviceLinks: require('./service-links').getServiceLinks(),
    request: (...args) => require('./remote-client').request(...args),
    identity: () => { const { engine_id: instanceId, name } = require('./engine-identity').getEngineIdentity(); return { instance_id: instanceId, name }; },
    syncEnabled: settingsSync.syncEnabled,
    runLocal: call => require('../routes/main-settings').runLocal(call),
  });
  return singleton;
}

module.exports = { createPersonalHome, getPersonalHome, defaultAccept, seal, open, keyFrom, aadOf, CAPABILITY, ROUTE, OUTBOX_KEY };

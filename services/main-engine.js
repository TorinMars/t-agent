// The main engine of the linked engines ("Main engine" in docs/design/settings-sync.md).
//
// One engine of the links is marked as the main one. Once it is, the core configuration (the groups of services/settings-sync.js marked `core`)
// lives on it: a change is made on the main engine, which then distributes it, and the other engines hold copies. The rules of the sync itself are in
// services/settings-sync.js; this module holds:
//   - the mark: system_state `main_engine_v1` { instance_id, name }, a registry group (`main-engine`) of the settings sync, so every engine agrees on it;
//   - the page's view of it (this engine and the linked devices as candidates, and why one cannot be chosen) and the choice;
//   - the forwarding of a write to the main engine: the request { method, path, query, body } and its answer { status, body } carry secrets (API keys), so
//     they travel only inside AES-256-GCM envelopes under a key derived (HKDF, own info) from the link key of the settings sync, with additional data
//     that names the direction, the sender and the link. A wrong key, another direction or another link fails closed. Nothing of a body is logged.
const crypto = require('crypto');
const syncStore = require('./settings-sync-store');
const { seal, open } = require('./settings-sync');

const STATE_KEY = 'main_engine_v1';
const CAPABILITY = 'settings:main';
const INSTANCE_ID = /^[A-Za-z0-9-]{1,64}$/;
const PUBLIC_KEY = /^[A-Za-z0-9_-]{43}$/;
const NAME_MAX = 60;
const INFO_TTL_MS = 60_000;
const INFO_TIMEOUT_MS = 3_000;
const SYNC_TIMEOUT_MS = 10_000;
const FORWARD_TIMEOUT_MS = 30_000;
const CODE = /^[A-Z0-9_]{1,64}$/;

// `local`: a refusal of this module, which a page gets as it is.
const fault = (code, statusCode) => Object.assign(new Error(code), { statusCode, local: true });
const mainKeyFrom = linkKey => Buffer.from(crypto.hkdfSync('sha256', linkKey, Buffer.alloc(0), Buffer.from('t-agent main-settings v1'), 32));
const aadOf = (direction, sender, linkId) => Buffer.from(`t-agent main-settings v1|${direction}|${sender}|${linkId}`);

// A mark read from the database or from a peer: { instance_id, name }, or null for anything else.
function cleanMark(value) {
  if (!syncStore.isPlainObject(value) || typeof value.instance_id !== 'string' || !INSTANCE_ID.test(value.instance_id)) return null;
  const name = typeof value.name === 'string' ? [...value.name.trim()].slice(0, NAME_MAX).join('') : '';
  return { instance_id: value.instance_id, name };
}

// The registry adapters of the group `main-engine` (services/settings-sync.js defaultRegistry): the stored row as it is, null for none.
const exportForSync = ({ db }) => cleanMark(syncStore.readState(db, STATE_KEY));
function importFromSync({ db }, owner, value) {
  const object = syncStore.objectOrNull(value);
  const mark = object === null ? null : cleanMark(object);
  if (object !== null && !mark) throw fault('INVALID_SYNC_VALUE', 400);
  const before = cleanMark(syncStore.readState(db, STATE_KEY));
  syncStore.writeState(db, STATE_KEY, mark);
  if ((before && before.instance_id) !== (mark && mark.instance_id)) notifyMarkChange(db);
}

// Listeners of a change of WHICH engine is the main one (the mark came in from a peer, or this engine chose): the features whose data lives on the main
// engine ("The home of personal data" in docs/design/settings-sync.md) move or look again. `db` tells a test's database from the real one.
const markListeners = new Set();
const onMarkChange = listener => { markListeners.add(listener); return () => markListeners.delete(listener); };
function notifyMarkChange(db) { for (const listener of [...markListeners]) { try { listener(db); } catch { /* a listener's own failure */ } } }

function createMainEngine(options) {
  const {
    db, settingsSync, serviceLinks, request, identity, // identity: () => { instance_id, name }
    isCompany = () => false,
    syncEnabled = () => true,
    // The /v1/info of a peer: (peer) => Promise<info>
    readInfo = peer => require('./remote-info').readRemoteInfo({ baseUrl: peer.baseUrl, token: peer.token, serverId: peer.remoteServerId }, { timeoutMs: INFO_TIMEOUT_MS }),
    // The instance id a peer's remote_servers row reported, for a link whose record does not hold it yet.
    reportedInstance = peer => { try { return require('./engine-name').remoteInstanceIds(db).get(Number(peer.remoteServerId)) || null; } catch { return null; } },
    runLocal = null, // ({ method, path, body }) => Promise<{ status, body }>: the page's own routers, for a request that came for this engine
    // The web addresses another browser may open of the linked engines, as they told them (services/sign-in-handover.js): [{ instance_id, urls }].
    linkedAddresses = () => require('./sign-in-handover').getSignInHandover().linkedAddresses(),
    now = Date.now,
  } = options;
  const me = () => identity().instance_id;

  // ---- The mark ----
  const mark = () => (syncEnabled() ? cleanMark(syncStore.readState(db, STATE_KEY)) : null);
  const isMainSelf = () => { const current = mark(); return Boolean(current && current.instance_id === me()); };
  // The mark with the engine's name as this engine knows it now (the one kept in the mark is for when the engine is not known here).
  function named() {
    const current = mark();
    if (!current) return null;
    if (current.instance_id === me()) return { instance_id: current.instance_id, name: identity().name };
    const peer = peerFor(current.instance_id);
    return { instance_id: current.instance_id, name: (peer && peer.name) || current.name || current.instance_id };
  }

  // ---- The links ----
  const peers = () => { try { return serviceLinks.peers(); } catch { return []; } };
  function instanceOf(peer) {
    if (peer.instanceId) return peer.instanceId;
    try {
      const state = settingsSync.peerStates()[peer.id];
      if (state && typeof state.instance_id === 'string' && INSTANCE_ID.test(state.instance_id)) return state.instance_id;
    } catch { /* the next source */ }
    return reportedInstance(peer);
  }
  const peerFor = instanceId => peers().find(peer => instanceOf(peer) === instanceId) || null;

  // peer id -> { at, supported, company } from the last /v1/info that answered. Unknown parts are null.
  const known = new Map();
  async function infoOf(peer) {
    const cached = known.get(peer.id);
    if (cached && now() - cached.at < INFO_TTL_MS) return cached;
    if (!peer.online) return cached || { supported: null, company: null };
    try {
      const info = await readInfo(peer);
      const capabilities = info && Array.isArray(info.capabilities) ? info.capabilities : [];
      const entry = {
        at: now(), supported: capabilities.includes(CAPABILITY),
        company: capabilities.includes(require('./device-tier').CAPABILITY) ? info.company_computer === true : false,
      };
      known.set(peer.id, entry);
      return entry;
    } catch { return cached || { supported: null, company: null }; }
  }

  // This engine and the linked devices: { instance_id, name, self, online, supported, company_computer, reason }. `supported`: the engine lists
  // `settings:main` (null: not known, it is offline and was never read). `reason`: null, or why it cannot be chosen.
  async function candidates() {
    const reasonOf = (supported, company) => (company ? 'company_computer' : supported === false ? 'unsupported' : null);
    const self = { instance_id: me(), name: identity().name, self: true, online: true, supported: syncEnabled(), company_computer: Boolean(isCompany()) };
    self.reason = reasonOf(self.supported, self.company_computer);
    const others = await Promise.all(peers().map(async peer => {
      const id = instanceOf(peer);
      if (!id || id === me()) return null;
      const info = await infoOf(peer);
      const entry = { instance_id: id, name: peer.name, self: false, online: Boolean(peer.online), supported: info.supported, company_computer: info.company === true };
      entry.reason = reasonOf(entry.supported, entry.company_computer);
      return entry;
    }));
    return [self, ...others.filter(Boolean)];
  }

  // ---- The phone apps ("Phone apps" in "Main engine" of docs/design/settings-sync.md) ----
  // The Android and iPhone apps are paired with and served by the main engine only. null: this engine serves them (it is the main one, no main is
  // marked, or this device has the sync off and ignores the mark, so a single engine works as before); else the main engine { instance_id, name, url }
  // (`url`: a web address of it that this engine knows, or null). The one place of the rule: the pairing code, the sign-in with a code, the app's own
  // routes (middleware/phone-apps-main-only.js) and the page (`apps_main` of GET /api/main-engine) all ask this.
  function appsMain() {
    const current = mark();
    if (!current || current.instance_id === me()) return null;
    const main = named();
    return { instance_id: main.instance_id, name: main.name, url: addressOf(main.instance_id) };
  }
  function addressOf(instanceId) {
    try {
      const entry = (linkedAddresses() || []).find(item => item && item.instance_id === instanceId);
      const url = entry && Array.isArray(entry.urls) ? entry.urls.find(value => typeof value === 'string' && /^https?:\/\/[^/?#@\s]+$/.test(value)) : null;
      return url || null;
    } catch { return null; }
  }

  // GET /api/main-engine
  async function view() {
    const list = await candidates();
    const current = mark();
    let main = null;
    if (current) {
      const found = list.find(entry => entry.instance_id === current.instance_id);
      main = found
        ? { instance_id: found.instance_id, name: found.name, self: found.self, online: found.online, linked: true, supported: found.supported }
        : { instance_id: current.instance_id, name: current.name || current.instance_id, self: false, online: false, linked: false, supported: null };
    }
    return { main, candidates: list, apps_main: appsMain() };
  }

  // PUT /api/main-engine { instance_id }
  async function choose(instanceId) {
    if (typeof instanceId !== 'string' || !INSTANCE_ID.test(instanceId)) throw fault('VALIDATION_FAILED', 400);
    const found = (await candidates()).find(entry => entry.instance_id === instanceId);
    if (!found) throw fault('VALIDATION_FAILED', 400);
    if (found.company_computer) throw fault('MAIN_ENGINE_COMPANY', 400);
    if (found.supported === false) throw fault('MAIN_ENGINE_UNSUPPORTED', 400);
    const before = mark();
    syncStore.writeState(db, STATE_KEY, cleanMark({ instance_id: found.instance_id, name: found.name }));
    if (!before || before.instance_id !== found.instance_id) notifyMarkChange(db);
    // The mark gets its version at once (a round must not see the old mark as the newer one) and syncs through the normal save hook.
    try { settingsSync.reconcile(['main-engine']); } catch { /* the hook below looks again */ }
    syncStore.settingChanged('main-engine');
    return view();
  }

  // ---- Forwarding a write to the main engine (the device that asks) ----
  // Never throws anything but a fault { statusCode, message: CODE } for the page: { status, body } is the main's answer.
  async function forward({ method, path, query = '', body }) {
    const current = mark();
    if (!current) throw fault('MAIN_ENGINE_NOT_SET', 409);
    if (current.instance_id === me()) return runLocalRequest({ method, path, query, body });
    const peer = peerFor(current.instance_id);
    if (!peer) throw fault('MAIN_ENGINE_NOT_LINKED', 409);
    if (!peer.online) throw fault('REMOTE_OFFLINE', 502);
    try {
      const mine = settingsSync.publicKey();
      const theirs = await request(peer.baseUrl, `/v1/settings-sync?public_key=${encodeURIComponent(mine)}`, peer.token, { timeoutMs: SYNC_TIMEOUT_MS });
      if (!theirs || theirs.instance_id !== current.instance_id || typeof theirs.public_key !== 'string' || !PUBLIC_KEY.test(theirs.public_key)) throw fault('MAIN_ENGINE_UNSUPPORTED', 501);
      const key = mainKeyFrom(settingsSync.linkKey(peer, theirs.public_key));
      const answer = await request(peer.baseUrl, '/v1/main-settings', peer.token, {
        method: 'POST', timeoutMs: FORWARD_TIMEOUT_MS,
        body: { instance_id: me(), public_key: mine, sealed: seal(key, { method, path, query, body: body === undefined ? null : body }, aadOf('request', me(), peer.id)) },
      });
      const payload = open(key, answer && answer.sealed, aadOf('response', current.instance_id, peer.id));
      if (!Number.isInteger(payload.status) || payload.status < 100 || payload.status > 599) throw fault('INVALID_MAIN_SETTINGS_ANSWER', 502);
      return { status: payload.status, body: payload.body === undefined ? null : payload.body };
    } catch (error) { throw mapRemoteError(error, peer); }
  }

  // The same mapping as the settings of a linked device (routes/device-settings.js): the main's own refusal keeps its status and code.
  function mapRemoteError(error, peer) {
    if (error && error.local) return error;
    const status = error && error.statusCode;
    if (status === 401) {
      try { serviceLinks.noteUnauthorized(peer.remoteServerId); } catch { /* the next call notes it */ }
      return fault('ENGINE_UNAUTHORIZED', 502);
    }
    const peerCode = Boolean(error && error.peerBody && typeof error.peerBody.error === 'string' && CODE.test(error.peerBody.error));
    if (!peerCode && Number.isInteger(status) && (status === 404 || (status >= 300 && status < 400))) return fault('MAIN_ENGINE_UNSUPPORTED', 501);
    if (Number.isInteger(status) && status >= 400 && status < 600) {
      if (status >= 500 && !peerCode) return fault('ENGINE_OFFLINE', 502);
      return fault(peerCode ? error.peerBody.error : CODE.test((error && error.message) || '') ? error.message : 'REMOTE_REQUEST_FAILED', status);
    }
    // No status: this engine's own faults (a code with a status of its own) and transport errors (REMOTE_OFFLINE, REMOTE_TIMEOUT ...).
    return fault(CODE.test((error && error.message) || '') ? error.message : 'ENGINE_OFFLINE', 502);
  }

  async function runLocalRequest(call) {
    if (typeof runLocal !== 'function') throw fault('MAIN_SETTINGS_UNAVAILABLE', 503);
    return runLocal(call);
  }

  // ---- The main engine (the device that answers) ----
  // POST /v1/main-settings { instance_id, public_key, sealed } from a linked engine: opens the request, checks the table of routes, runs it through the
  // page's own routers and seals the answer. `table`: (method, path) => entry | null; `bodyFor`: (entry, body) => body.
  async function serve(link, given, { table, bodyFor, queryFor = () => '' }) {
    if (!syncEnabled()) throw fault('NOT_FOUND', 404);
    const peer = peers().find(candidate => candidate.id === link.id);
    if (!peer) throw fault('LINKED_ONLY', 403);
    if (!given || typeof given !== 'object') throw fault('INVALID_MAIN_SETTINGS', 400);
    if (typeof given.public_key !== 'string' || !PUBLIC_KEY.test(given.public_key)) throw fault('SETTINGS_SYNC_BAD_KEY', 400);
    if (typeof given.instance_id !== 'string' || !INSTANCE_ID.test(given.instance_id) || (link.peer_instance_id && link.peer_instance_id !== given.instance_id)) throw fault('INVALID_MAIN_SETTINGS', 400);
    const key = mainKeyFrom(settingsSync.linkKey(peer, given.public_key));
    const payload = open(key, given.sealed, aadOf('request', given.instance_id, link.id));
    // Only a main engine does this; the peer's page sends it to the engine it believes is the main one.
    if (!isMainSelf()) throw fault('NOT_MAIN_ENGINE', 409);
    const sealed = answer => ({ instance_id: me(), sealed: seal(key, answer, aadOf('response', me(), link.id)) });
    const method = typeof payload.method === 'string' ? payload.method : '';
    const path = typeof payload.path === 'string' ? payload.path : '';
    const entry = table(method, path);
    if (!entry) return sealed({ status: 404, body: { error: 'MAIN_SETTING_NOT_ALLOWED' } });
    // The query is checked again here against the entry (only the names it lists), whatever the asking engine sent.
    const query = queryFor(entry, typeof payload.query === 'string' ? payload.query : '');
    const result = await runLocalRequest({ method, path, query, body: bodyFor(entry, payload.body) });
    return sealed({ status: result.status, body: result.body === undefined ? null : result.body });
  }

  return { mark, named, selfId: me, isMainSelf, appsMain, candidates, view, choose, forward, serve, instanceOf, peerFor };
}

let singleton = null;
function getMainEngine() {
  if (singleton) return singleton;
  const db = require('../db');
  const settingsSync = require('./settings-sync');
  singleton = createMainEngine({
    db, settingsSync: settingsSync.getSettingsSync(), serviceLinks: require('./service-links').getServiceLinks(),
    request: (...args) => require('./remote-client').request(...args),
    identity: () => { const { engine_id: instanceId, name } = require('./engine-identity').getEngineIdentity(); return { instance_id: instanceId, name }; },
    isCompany: () => require('./device-tier').getDeviceTier().isCompany(),
    syncEnabled: settingsSync.syncEnabled,
    runLocal: call => require('../routes/main-settings').runLocal(call),
  });
  return singleton;
}

module.exports = { createMainEngine, getMainEngine, exportForSync, importFromSync, cleanMark, mainKeyFrom, aadOf, onMarkChange, STATE_KEY, CAPABILITY };

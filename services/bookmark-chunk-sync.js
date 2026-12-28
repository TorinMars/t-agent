'use strict';
// The sync of T-Agent Browser's bookmarks between linked engines that know buckets ("Bookmark sync" in docs/design/browser-app-data.md). Engines
// without the capability get a bounded part through settings sync instead. A round with one peer compares the digest of every bucket and
// exchanges only the buckets that differ, in requests of a bounded size; the records travel sealed with a key of the link. Both sides merge per
// record, so a round that stops in the middle loses nothing and the next one goes on.
// Routes: routes/bookmark-sync.js (GET /v1/browser-bookmarks, POST /v1/browser-bookmarks/exchange, link tokens only).
const crypto = require('crypto');
const { seal, open } = require('./settings-sync');
const { BUCKETS, parentsFirst } = require('../lib/browser-app-contract/bookmarks');

const CAPABILITY = 'bookmarks:chunks';
const ROUTE = '/v1/browser-bookmarks';
const PART_BYTES = 1024 * 1024; // the records of one request or answer
const PART_BUCKETS = 8;
const SYNC_INTERVAL_MS = 5 * 60 * 1000;
const DEBOUNCE_MS = 2000;
const TIMEOUT_MS = 30_000;
const INSTANCE_ID = /^[A-Za-z0-9-]{1,64}$/;
const PUBLIC_KEY = /^[A-Za-z0-9_-]{43}$/;

const fault = (code, statusCode = 400) => Object.assign(new Error(code), { statusCode });
const keyFrom = linkKey => Buffer.from(crypto.hkdfSync('sha256', linkKey, Buffer.alloc(0), Buffer.from('t-agent bookmark-sync v1'), 32));
const aadOf = (direction, sender, linkId) => Buffer.from(`t-agent bookmark-sync v1|${direction}|${sender}|${linkId}`);

// The first records of `records` that fit one part (one at least), and the rest.
function firstPart(records, limit) {
  let bytes = 0;
  let count = 0;
  for (const record of records) {
    bytes += Buffer.byteLength(JSON.stringify(record)) + 1;
    if (count && bytes > limit) break;
    count++;
  }
  return records.slice(0, count);
}
function parts(records, limit) {
  const out = [];
  for (let rest = records; rest.length;) { const part = firstPart(rest, limit); out.push(part); rest = rest.slice(part.length); }
  return out;
}

function createBookmarkChunkSync({
  bookmarks, serviceLinks = null, request = null,
  linkKeys, // { publicKey(), linkKey(peer, publicKey) }: the settings sync's key pair and link keys
  identity, // () => instance id
  log = console, partBytes = PART_BYTES, intervalMs = SYNC_INTERVAL_MS, debounceMs = DEBOUNCE_MS, timeoutMs = TIMEOUT_MS,
}) {
  const me = () => identity();
  const livePeers = () => { try { return serviceLinks ? serviceLinks.peers() : []; } catch { return []; } };
  const onlinePeers = () => livePeers().filter(peer => peer.online);
  const keyFor = (peer, publicKey) => keyFrom(linkKeys.linkKey(peer, publicKey));

  function requirePeer(link) {
    const peer = livePeers().find(candidate => candidate.id === link.id);
    if (!peer) throw fault('LINKED_ONLY', 403);
    return peer;
  }
  function checkKey(publicKey) {
    if (typeof publicKey !== 'string' || !PUBLIC_KEY.test(publicKey)) throw fault('SETTINGS_SYNC_BAD_KEY');
    return publicKey;
  }

  // GET /v1/browser-bookmarks?public_key= from a peer.
  function engineDigests(link, publicKey) {
    const key = keyFor(requirePeer(link), checkKey(publicKey));
    return { instance_id: me(), public_key: linkKeys.publicKey(), sealed: seal(key, { digests: bookmarks.digests() }, aadOf('digests', me(), link.id)) };
  }

  // POST /v1/browser-bookmarks/exchange: the peer's records are merged; the answer holds this side's records of the asked buckets (`folders`: the
  // folders only), the ids after `after`, one part at a time.
  function engineExchange(link, body) {
    const peer = requirePeer(link);
    const given = body && typeof body === 'object' ? body : {};
    if (typeof given.instance_id !== 'string' || !INSTANCE_ID.test(given.instance_id)) throw fault('INVALID_BOOKMARK_SYNC');
    if (link.peer_instance_id && link.peer_instance_id !== given.instance_id) throw fault('INVALID_BOOKMARK_SYNC');
    const key = keyFor(peer, checkKey(given.public_key));
    const payload = open(key, given.sealed, aadOf('exchange', given.instance_id, link.id));
    const buckets = Array.isArray(payload.buckets) ? payload.buckets.filter(n => Number.isInteger(n) && n >= 0 && n < BUCKETS) : [];
    if (buckets.length > PART_BUCKETS) throw fault('INVALID_BOOKMARK_SYNC');
    bookmarks.receive(payload.records); // a change is announced: it goes on to the other peers (onChange) and to older ones (settings sync)
    let mine = bookmarks.recordsIn(buckets);
    if (payload.folders === true) mine = mine.filter(record => record.kind === 'folder');
    if (typeof payload.after === 'string') mine = mine.filter(record => record.id > payload.after);
    const part = firstPart(mine, partBytes);
    const next = part.length < mine.length ? part[part.length - 1].id : null;
    return { instance_id: me(), sealed: seal(key, { records: part, next }, aadOf('answer', me(), link.id)) };
  }

  // ---- Rounds ----
  async function round(peer) {
    const call = (route, opts = {}) => request(peer.baseUrl, route, peer.token, { timeoutMs, ...opts });
    const info = await call('/v1/info');
    if (!info || !Array.isArray(info.capabilities) || !info.capabilities.includes(CAPABILITY)) return 0;
    const mine = linkKeys.publicKey();
    const theirs = await call(`${ROUTE}?public_key=${encodeURIComponent(mine)}`);
    if (!theirs || typeof theirs.instance_id !== 'string' || !INSTANCE_ID.test(theirs.instance_id)) throw fault('BOOKMARK_SYNC_BAD_ANSWER', 502);
    const key = keyFor(peer, theirs.public_key);
    const { digests } = open(key, theirs.sealed, aadOf('digests', theirs.instance_id, peer.id));
    if (!Array.isArray(digests)) throw fault('BOOKMARK_SYNC_BAD_ANSWER', 502);
    const own = bookmarks.digests();
    const differing = own.map((digest, i) => i).filter(i => own[i] !== (digests[i] || ''));
    if (!differing.length) return 0;

    const post = async payload => {
      const answer = await call(`${ROUTE}/exchange`, { method: 'POST', body: { instance_id: me(), public_key: mine, sealed: seal(key, payload, aadOf('exchange', me(), peer.id)) } });
      return open(key, answer && answer.sealed, aadOf('answer', theirs.instance_id, peer.id));
    };
    let count = 0;
    const merge = records => { count += bookmarks.receive(records).count; };
    // Sends `records` and reads the peer's records of `buckets`; `each` takes every part of the answer.
    async function exchange(buckets, records, folders, each) {
      const sent = parts(records, partBytes);
      for (const part of sent.slice(0, -1)) await post({ buckets: [], records: part });
      let answer = await post({ buckets, folders, records: sent.length ? sent[sent.length - 1] : [] });
      each(Array.isArray(answer.records) ? answer.records : []);
      while (typeof answer.next === 'string') {
        answer = await post({ buckets, folders, records: [], after: answer.next });
        each(Array.isArray(answer.records) ? answer.records : []);
      }
    }
    const groups = [];
    for (let at = 0; at < differing.length; at += PART_BUCKETS) groups.push(differing.slice(at, at + PART_BUCKETS));
    // The folders first, both ways and parents before what they hold, so that neither side holds a record without its folder while the rest is on
    // its way (an app that synced then would move it to "Other bookmarks").
    const folders = [];
    for (const buckets of groups) await exchange(buckets, parentsFirst(bookmarks.recordsIn(buckets), bookmarks.recordById).filter(record => record.kind === 'folder'), true, records => folders.push(...records));
    merge(folders);
    for (const buckets of groups) await exchange(buckets, bookmarks.recordsIn(buckets), false, merge);
    return count;
  }

  const running = new Map();
  const again = new Set();
  const reported = new Map(); // link id -> the reason last logged
  function syncPeer(peer) {
    if (running.has(peer.id)) { again.add(peer.id); return running.get(peer.id); }
    const work = (async () => {
      let count = 0;
      do {
        again.delete(peer.id);
        try {
          count += await round(onlinePeers().find(candidate => candidate.id === peer.id) || peer);
          if (reported.delete(peer.id)) log.warn(`[bookmark-sync] sync with ${peer.name} works again`);
        } catch (error) {
          if (error && error.statusCode === 401 && typeof serviceLinks.noteUnauthorized === 'function') { try { serviceLinks.noteUnauthorized(peer.remoteServerId); } catch { /* the next call tries again */ } }
          const reason = /^[A-Z0-9_]{1,64}$/.test((error && error.message) || '') ? error.message : 'BOOKMARK_SYNC_FAILED';
          if (reported.get(peer.id) !== reason) log.warn(`[bookmark-sync] sync with ${peer.name} failed: ${reason}`);
          reported.set(peer.id, reason);
        }
      } while (again.has(peer.id));
      return count;
    })().finally(() => running.delete(peer.id));
    running.set(peer.id, work);
    return work;
  }

  async function syncAll() { await Promise.all(onlinePeers().map(syncPeer)); }
  const syncInBackground = () => { void syncAll().catch(() => { /* a failed round is logged by syncPeer */ }); };

  let timer = null;
  let interval = null;
  let unsubscribe = [];
  let started = false;
  function schedule() {
    if (!started) return;
    clearTimeout(timer);
    timer = setTimeout(syncInBackground, debounceMs);
    if (timer.unref) timer.unref();
  }

  function start() {
    if (started || !serviceLinks || !request) return;
    started = true;
    unsubscribe = [
      bookmarks.onChange(schedule),
      serviceLinks.onChange(id => { const peer = onlinePeers().find(candidate => candidate.id === id); if (peer) void syncPeer(peer); }),
    ];
    if (intervalMs > 0) {
      interval = setInterval(syncInBackground, intervalMs);
      if (interval.unref) interval.unref();
    }
    setImmediate(syncInBackground);
  }
  function stop() {
    started = false;
    for (const off of unsubscribe) if (typeof off === 'function') off();
    unsubscribe = [];
    clearTimeout(timer);
    clearInterval(interval);
  }

  return { start, stop, syncAll, syncPeer, engineDigests, engineExchange };
}

let singleton = null;
function getBookmarkChunkSync() {
  if (singleton) return singleton;
  const settingsSync = require('./settings-sync').getSettingsSync();
  const { getBrowserBookmarks } = require('./browser-bookmarks');
  singleton = createBookmarkChunkSync({
    bookmarks: getBrowserBookmarks(), serviceLinks: require('./service-links').getServiceLinks(),
    request: (...args) => require('./remote-client').request(...args),
    linkKeys: { publicKey: () => settingsSync.publicKey(), linkKey: (peer, publicKey) => settingsSync.linkKey(peer, publicKey) },
    identity: () => require('./engine-identity').getEngineIdentity().engine_id,
  });
  return singleton;
}

module.exports = { createBookmarkChunkSync, getBookmarkChunkSync, CAPABILITY, ROUTE, PART_BYTES };

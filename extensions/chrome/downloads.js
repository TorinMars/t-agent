// Downloads of a session ("Downloads" in docs/design/browser-downloads.md): the downloads a T-Agent command started are tracked, per session,
// and `downloads.list` / `downloads.wait` report them. The file itself is read from disk by the T-Agent route (routes/browser-downloads.js).
//
// A download is tracked only when a command of T-Agent acted in a tab in the 10 s before it started; the person's own downloads are never
// listed. It belongs to the session of the command (attribution: the tab whose address is the referrer, else the tab on the referrer's or the
// download's site, else the most recent). A session sees only its own entries.
// A tracked download of a session is paused at once and the person is asked through the worker's `ask` hook ("Asking before a download" in
// docs/design/browser-downloads.md): an allowed one resumes, a refused one is cancelled and its entry becomes failed (ACTION_DENIED, or
// ACTION_TIMEOUT when the question expired).
//
// The module registers its own chrome.downloads and chrome.tabs listeners in initDownloads, synchronously, so a restarted service worker
// does not miss the event that woke it. State is in chrome.storage.session (`downloads`: the entries, `download_meta`: the recent acting
// commands and the entries a wait has returned).
import { siteOf } from './site.js';

export const DOWNLOAD_METHODS = ['downloads.list', 'downloads.wait'];

const MAX_ENTRIES = 50;
const WINDOW_MS = 10_000; // an acting command this recent explains a download
const MAX_ACTS = 20;
const DEFAULT_WAIT_MS = 30_000;
const MAX_WAIT_MS = 110_000;
const POLL_MS = 250;
const MAX_URL = 300;
const MAX_NAME = 255;
// Commands that only read (or end a tab): they never start a download.
const READS = new Set(['page.snapshot', 'page.query', 'page.wait', 'page.screenshot', 'page.console', 'page.fetch', 'page.dialog', 'debug.detach',
  'tabs.list', 'tabs.activate', 'tabs.close', 'tabs.reveal']);
const isActing = method => typeof method === 'string' && !READS.has(method) && !/^(net|record|downloads)\./.test(method);

let hooks = { ready: Promise.resolve(), event: () => {}, ask: async () => 'allowed' };
let entries = []; // newest last
let acts = new Map(); // tab id -> { at, session }
let waited = new Set(); // ids a wait has returned
let loaded = null;
let chain = Promise.resolve();
let waiters = [];

const clip = (text, max) => String(text === undefined || text === null ? '' : text).slice(0, max);
const keyOf = session => (typeof session === 'string' ? session : session && typeof session.key === 'string' ? session.key : null);
const fail = (code, message) => { throw new Error(`${code}: ${message}`); };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const baseName = path => String(path).split(/[\\/]/).pop();
const isAbsolute = path => typeof path === 'string' && (path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\'));
const withoutHash = url => String(url || '').split('#')[0];
const idOf = download => `d_${download}`;
const chromeId = id => Number(String(id).slice(2));

// Called for every command that used a tab (after the tab is chosen), with the session of the command or null.
export function noteCommand(tabId, method, session) {
  try {
    if (!Number.isInteger(tabId) || !isActing(method)) return;
    const now = Date.now();
    for (const [id, act] of acts) if (now - act.at > WINDOW_MS) acts.delete(id);
    acts.delete(tabId);
    acts.set(tabId, { at: now, session: keyOf(session) });
    while (acts.size > MAX_ACTS) acts.delete(acts.keys().next().value);
    enqueue(save);
  } catch {/* Tracking must never break a command. */}
}

// Runs downloads.list / downloads.wait; `ctx.session` is the command's session or null.
export async function runDownload(method, p, ctx) {
  const params = p && typeof p === 'object' ? p : {};
  const session = keyOf(ctx && ctx.session);
  const tab = params.tab_id === undefined || params.tab_id === null ? null : params.tab_id; // null: a relay that sends no tab
  if (tab !== null && !Number.isInteger(tab)) fail('BAD_PARAMS', 'tab_id must be an integer');
  const named = params.download_id === undefined || params.download_id === null ? null : params.download_id;
  if (named !== null && !(typeof named === 'string' && /^d_\d{1,12}$/.test(named))) fail('BAD_PARAMS', 'download_id must look like d_17');
  await hooks.ready;
  await load();
  await chain; // the events Chrome sent just before are handled first
  if (method === 'downloads.list') {
    const limit = params.limit === undefined ? MAX_ENTRIES : params.limit;
    if (!Number.isInteger(limit) || limit < 1) fail('BAD_PARAMS', 'limit must be a whole number from 1 to 50');
    const mine = entries.filter(entry => visible(entry, session) && (tab === null || entry.tab_id === tab) && (named === null || entry.download_id === named));
    for (const entry of mine) if (entry.state === 'in_progress') await refresh(entry);
    if (named !== null && !mine.length) fail('DOWNLOAD_NOT_FOUND', 'No such download of this session');
    return { downloads: mine.sort(newestFirst).slice(0, Math.min(limit, MAX_ENTRIES)).map(publicEntry) };
  }
  if (method === 'downloads.wait') {
    const timeout = params.timeout_ms === undefined ? DEFAULT_WAIT_MS : params.timeout_ms;
    if (!Number.isFinite(timeout) || timeout < 0) fail('BAD_PARAMS', 'timeout_ms must be a positive number');
    return wait({ session, tab, named, timeout: Math.min(Math.round(timeout), MAX_WAIT_MS) });
  }
  return fail('UNKNOWN_METHOD', method);
}

// Called once by the worker at start with { ready, event, ask }: `ready` is the promise of the worker's restored state, `event(name, data)` sends
// an event to the bridge, `ask(info)` puts the download question to the person and answers 'allowed' | 'denied' | 'expired' | 'cancelled'. The
// module registers its own chrome.downloads and chrome.tabs listeners here and keeps its state in chrome.storage.session.
export function initDownloads(given) {
  hooks = { ready: Promise.resolve(), event: () => {}, ask: async () => 'allowed', ...(given || {}) };
  entries = [];
  acts = new Map();
  waited = new Set();
  loaded = null;
  chain = Promise.resolve();
  waiters = [];
  if (typeof chrome === 'undefined') return;
  chrome.downloads?.onCreated?.addListener(item => enqueue(() => created(item)));
  chrome.downloads?.onChanged?.addListener(delta => enqueue(() => changed(delta)));
  chrome.downloads?.onErased?.addListener(id => enqueue(() => erased(id)));
  chrome.tabs?.onRemoved?.addListener(tabId => enqueue(() => tabRemoved(tabId)));
  chrome.tabs?.onReplaced?.addListener((added, removed) => enqueue(() => tabReplaced(added, removed)));
}

// ── State ──
// Handlers run one after the other: an onChanged never overtakes the onCreated of the same download.
function enqueue(task) {
  chain = chain.then(async () => { await hooks.ready; await load(); await task(); }).catch(() => {});
  return chain;
}
function load() {
  if (!loaded) {
    loaded = (async () => {
      try {
        const stored = await chrome.storage.session.get(['downloads', 'download_meta']);
        const saved = Array.isArray(stored.downloads) ? stored.downloads : [];
        const merged = new Map(saved.filter(entry => entry && typeof entry.download_id === 'string').map(entry => [entry.download_id, entry]));
        for (const entry of entries) merged.set(entry.download_id, entry);
        entries = [...merged.values()].sort((a, b) => a.started_at - b.started_at).slice(-MAX_ENTRIES);
        const meta = stored.download_meta && typeof stored.download_meta === 'object' ? stored.download_meta : {};
        for (const [tabId, act] of Array.isArray(meta.acts) ? meta.acts : []) if (Number.isInteger(tabId) && act && !acts.has(tabId)) acts.set(tabId, { at: Number(act.at) || 0, session: typeof act.session === 'string' ? act.session : null });
        for (const id of Array.isArray(meta.waited) ? meta.waited : []) if (typeof id === 'string') waited.add(id);
      } catch {/* No saved state. */}
    })();
  }
  return loaded;
}
async function save() {
  const live = new Set(entries.map(entry => entry.download_id));
  for (const id of waited) if (!live.has(id)) waited.delete(id);
  await chrome.storage.session.set({
    downloads: entries,
    download_meta: { acts: [...acts], waited: [...waited] },
  });
}
function notify() {
  const done = waiters;
  waiters = [];
  for (const resolve of done) resolve();
}
const changedSignal = () => new Promise(resolve => waiters.push(resolve));
const visible = (entry, session) => (entry.session_key || null) === session;
const newestFirst = (a, b) => b.started_at - a.started_at || chromeId(b.download_id) - chromeId(a.download_id);
const publicEntry = entry => ({
  download_id: entry.download_id, tab_id: entry.tab_id, session_key: entry.session_key, url: entry.url, filename: entry.filename, path: entry.path,
  mime: entry.mime, bytes_total: entry.bytes_total, bytes_received: entry.bytes_received, state: entry.state, error: entry.error, danger: entry.danger,
  started_at: entry.started_at, ended_at: entry.ended_at,
  ...(entry.asking ? { asking: true } : {}),
});

// At most 50 entries: the oldest finished one goes first, an unfinished one only when every entry is unfinished.
function trim() {
  while (entries.length > MAX_ENTRIES) {
    const index = entries.findIndex(entry => entry.state !== 'in_progress');
    entries.splice(index >= 0 ? index : 0, 1);
  }
}

// ── Chrome's events ──
function stateOf(item) {
  if (item.state === 'complete') return 'complete';
  if (item.state === 'interrupted') return 'failed';
  return 'in_progress';
}
function apply(entry, item) {
  if (item.finalUrl || item.url) entry.url = clip(item.finalUrl || item.url, MAX_URL);
  if (typeof item.filename === 'string' && item.filename) {
    entry.path = isAbsolute(item.filename) ? item.filename : null;
    entry.filename = clip(baseName(item.filename), MAX_NAME);
  }
  if (typeof item.mime === 'string' && item.mime) entry.mime = clip(item.mime, 100);
  entry.state = stateOf(item);
  if (Number.isFinite(item.bytesReceived) && item.bytesReceived >= 0) entry.bytes_received = item.bytesReceived;
  if (Number.isFinite(item.totalBytes) && (item.totalBytes > 0 || (entry.state === 'complete' && item.totalBytes === 0))) entry.bytes_total = item.totalBytes;
  else if (entry.state === 'complete') entry.bytes_total = entry.bytes_received;
  entry.error = entry.state === 'failed' ? clip(item.error || 'UNKNOWN', 60) : null;
  entry.danger = clip(item.danger || 'safe', 40);
  if (entry.state === 'in_progress') entry.ended_at = null;
  else if (entry.ended_at === null) {
    const end = Date.parse(item.endTime || '');
    entry.ended_at = Number.isFinite(end) ? end : Date.now();
  }
}
// The fields of onChanged when the item cannot be searched.
function applyDelta(entry, delta) {
  const item = {};
  if (delta.state) item.state = delta.state.current;
  else item.state = entry.state === 'complete' ? 'complete' : entry.state === 'failed' ? 'interrupted' : 'in_progress';
  for (const name of ['filename', 'mime', 'danger', 'error', 'endTime', 'totalBytes', 'bytesReceived', 'finalUrl']) if (delta[name] && delta[name].current !== undefined) item[name] = delta[name].current;
  if (item.bytesReceived === undefined) item.bytesReceived = entry.bytes_received;
  apply(entry, item);
}
async function search(id) {
  try {
    const [item] = await chrome.downloads.search({ id });
    return item || null;
  } catch { return null; }
}
// Brings an unfinished entry up to date (Chrome sends no event for the bytes received).
async function refresh(entry) {
  const item = await search(chromeId(entry.download_id));
  if (item) { apply(entry, item); await save(); }
}

// The tab a new download belongs to, among the tabs where a command acted in the last 10 s: the one whose address is the referrer, else the
// one on the referrer's or the download's site, else the most recent.
async function attribute(item) {
  const now = Date.now();
  // The map keeps the most recent command last (noteCommand deletes before it sets), so a tie in the clock still has an order.
  const recent = [...acts].filter(([, act]) => now - act.at <= WINDOW_MS).reverse();
  const candidates = [];
  for (const [tabId, act] of recent) {
    let tab = null;
    try { tab = await chrome.tabs.get(tabId); } catch {/* The tab is gone. */}
    if (tab) candidates.push({ tabId, act, url: tab.url || tab.pendingUrl || '' });
  }
  if (!candidates.length) return null;
  const referrer = withoutHash(item.referrer);
  const exact = referrer && candidates.find(c => withoutHash(c.url) === referrer);
  if (exact) return exact;
  const sites = new Set([siteOf(item.referrer), siteOf(item.finalUrl), siteOf(item.url)].filter(Boolean).map(site => site.key));
  const bySite = sites.size && candidates.find(c => { const site = siteOf(c.url); return site && sites.has(site.key); });
  return bySite || candidates[0];
}

async function created(item) {
  if (!item || !Number.isInteger(item.id)) return;
  if (entries.some(entry => entry.download_id === idOf(item.id))) return;
  const owner = await attribute(item);
  if (!owner) return; // the person's own download, or one no command explains
  const start = Date.parse(item.startTime || '');
  const entry = {
    download_id: idOf(item.id), tab_id: owner.tabId, session_key: owner.act.session, url: '', filename: '', path: null, mime: null,
    bytes_total: null, bytes_received: 0, state: 'in_progress', error: null, danger: 'safe',
    started_at: Number.isFinite(start) ? start : Date.now(), ended_at: null,
  };
  apply(entry, item);
  entries.push(entry);
  trim();
  await save();
  notify();
  // Not awaited: the question can stay open for 5 minutes, and the chain must go on handling Chrome's events meanwhile.
  void review(entry, item, owner);
}
// Asks the person about a download of a session ("Asking before a download" in docs/design/browser-downloads.md). The question runs outside
// the event chain; the pause, the resume and the cancel go through the chain, so they never overtake Chrome's own events.
async function review(entry, item, owner) {
  if (entry.state !== 'in_progress' || !entry.session_key) return;
  // A file that is complete already, or a browser that refuses to pause: leave it as it is, and do not ask.
  try { await chrome.downloads.pause(item.id); } catch { return; }
  entry.asking = true;
  await enqueue(save);
  notify();
  let answer = 'allowed';
  try {
    answer = await hooks.ask({
      tab_id: entry.tab_id, session_key: entry.session_key, filename: entry.filename, bytes: entry.bytes_total,
      url: entry.url, site_url: owner.url,
    });
  } catch { answer = 'allowed'; } // A broken hook must not lose the person's file.
  await enqueue(async () => {
    delete entry.asking;
    if (answer === 'allowed') {
      try { await chrome.downloads.resume(item.id); } catch {/* The person can resume it in Chrome. */}
    } else {
      try { await chrome.downloads.cancel(item.id); } catch {/* Erasing it below ends it anyway. */}
      try { await chrome.downloads.erase({ id: item.id }); } catch {/* Chrome keeps its list entry. */}
      entry.state = 'failed';
      entry.error = answer === 'expired' ? 'ACTION_TIMEOUT' : 'ACTION_DENIED';
      entry.ended_at = Date.now();
    }
    await save();
    notify();
  });
}
async function changed(delta) {
  if (!delta || !Number.isInteger(delta.id)) return;
  const entry = entries.find(candidate => candidate.download_id === idOf(delta.id));
  if (!entry) return; // not tracked
  // A download the module refused is erased from Chrome: the interrupted event Chrome sends on the way keeps the answer's error.
  if (entry.error === 'ACTION_DENIED' || entry.error === 'ACTION_TIMEOUT') return;
  const item = await search(delta.id);
  if (item) apply(entry, item);
  else applyDelta(entry, delta);
  await save();
  notify();
}
async function erased(id) {
  const entry = entries.find(candidate => candidate.download_id === idOf(id));
  if (!entry) return;
  // The person removed it from Chrome's list: what was finished stays known (the file may still exist), an unfinished one is over.
  if (entry.state === 'in_progress') { entry.state = 'failed'; entry.error = 'ERASED'; entry.ended_at = Date.now(); }
  await save();
  notify();
}
async function tabRemoved(tabId) {
  // The entries stay: a download often ends after its tab closed.
  if (acts.delete(tabId)) await save();
}
async function tabReplaced(added, removed) {
  const act = acts.get(removed);
  if (act) { acts.delete(removed); acts.set(added, act); }
  for (const entry of entries) if (entry.tab_id === removed) entry.tab_id = added;
  await save();
}

// ── downloads.wait ──
// The newest entry of the session (in the tab when given) that no wait has returned yet, or the named one, until it is complete or failed.
async function wait({ session, tab, named, timeout }) {
  const deadline = Date.now() + timeout;
  let target = null;
  if (named !== null) {
    const entry = entries.find(candidate => candidate.download_id === named && visible(candidate, session));
    if (!entry) fail('DOWNLOAD_NOT_FOUND', 'No such download of this session');
    target = entry.download_id;
  }
  for (;;) {
    if (!target) {
      const pick = entries.filter(entry => visible(entry, session) && (tab === null || entry.tab_id === tab) && !waited.has(entry.download_id)).sort(newestFirst)[0];
      if (pick) target = pick.download_id;
    }
    const entry = target ? entries.find(candidate => candidate.download_id === target) : null;
    if (target && !entry) target = null; // dropped from the list meanwhile
    if (entry) {
      if (entry.state === 'in_progress') await refresh(entry);
      if (entry.state !== 'in_progress') {
        waited.add(entry.download_id);
        await save();
        return { download: publicEntry(entry), done: true };
      }
    }
    const left = deadline - Date.now();
    if (left <= 0) {
      if (entry) return { download: publicEntry(entry), done: false };
      return fail('TIMEOUT', 'No download started in this tab');
    }
    await Promise.race([changedSignal(), sleep(Math.min(left, POLL_MS))]);
  }
}

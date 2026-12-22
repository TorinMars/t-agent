'use strict';
// Item 2.4: the downloads of agent sessions (`downloads.list`, `downloads.wait`), in the entry shape and with the attribution rule of the
// extension (extensions/chrome/downloads.js; "Downloads" in docs/design/browser-downloads.md), fed by Electron's `will-download`. It only
// watches: downloads.js (the person's list) still picks the place and saves the file, and its listener runs first, so getSavePath() is set.
// A download is tracked only when a command acted in a tab in the 10 s before it started, and never when it comes from a tab of the person.
// "Built: net, recordings, downloads (item 2.4)" in docs/design/browser-app-engine-connection.md.
// Item 2.5: a session's download is paused while the person is asked (the gate's `askDownload`), and cancelled unless they allow it.

const MAX_ENTRIES = 50;
const WINDOW_MS = 10_000;
const MAX_ACTS = 20;
const DEFAULT_WAIT_MS = 30_000;
const MAX_WAIT_MS = 110_000;
const MAX_URL = 300;
const MAX_NAME = 255;
// Commands that only read (or end a tab): they never start a download.
const READS = new Set(['page.snapshot', 'page.query', 'page.wait', 'page.screenshot', 'page.console', 'page.fetch', 'page.dialog', 'debug.detach',
  'tabs.list', 'tabs.activate', 'tabs.close', 'tabs.reveal']);
const isActing = method => typeof method === 'string' && !READS.has(method) && !/^(net|record|downloads)\./.test(method);
const failure = (code, message) => Object.assign(new Error(message), { code });
const withoutHash = url => String(url || '').split('#')[0];
const clip = (text, max) => String(text === undefined || text === null ? '' : text).slice(0, max);
const baseName = file => String(file).split(/[\\/]/).pop();

// createDownloadsBridge({ tabOfContents, siteOf, now })
//   tabOfContents(webContents) => { id, owned } | null   which tab of the app started the download, and whether a session uses it
//   ask(info) => Promise<'allowed' | 'denied' | 'expired' | 'cancelled'>   the person's answer for a session's download
function createDownloadsBridge({ tabOfContents = () => null, siteOf, now = Date.now, ask = null }) {
  let entries = []; // newest last
  let serial = 0;
  const acts = new Map(); // tab id -> { at, session, url }
  const waited = new Set();
  let waiters = [];

  const notify = () => { const done = waiters; waiters = []; for (const resolve of done) resolve(); };
  const sessionOf = session => (session && typeof session.key === 'string' ? session.key : typeof session === 'string' && session ? session : null);
  const visible = (entry, session) => (entry.session_key || null) === session;
  const newestFirst = (a, b) => b.started_at - a.started_at || Number(b.download_id.slice(2)) - Number(a.download_id.slice(2));
  const publicEntry = entry => {
    const { item, ...rest } = entry;
    return rest;
  };

  // Called for every command that used a tab; `url` is the tab's address then.
  function noteCommand(tabId, method, session, url = '') {
    if (!Number.isInteger(tabId) || !isActing(method)) return;
    const at = now();
    for (const [id, act] of acts) if (at - act.at > WINDOW_MS) acts.delete(id);
    acts.delete(tabId);
    acts.set(tabId, { at, session: sessionOf(session), url });
    while (acts.size > MAX_ACTS) acts.delete(acts.keys().next().value);
  }

  // The act that explains a download: of the tab it came from, else by the referrer (the page address), the site, else the latest.
  function attribute(download, contents) {
    const recent = [...acts].filter(([, act]) => now() - act.at <= WINDOW_MS).reverse();
    if (!recent.length) return null;
    const from = contents ? tabOfContents(contents) : null;
    const found = from && recent.find(([id]) => id === from.id);
    if (found) return { tabId: found[0], act: found[1] };
    const referrer = withoutHash(contents && !contents.isDestroyed?.() ? contents.getURL() : '');
    // A tab of the person with a page of its own: not ours.
    if (from && !from.owned && /^https?:/i.test(referrer)) return null;
    const exact = referrer && recent.find(([, act]) => withoutHash(act.url) === referrer);
    const sites = new Set([siteOf(referrer), siteOf(download)].filter(Boolean).map(site => site.key));
    const bySite = sites.size && recent.find(([, act]) => { const site = siteOf(act.url || ''); return site && sites.has(site.key); });
    const [tabId, act] = exact || bySite || recent[0];
    return { tabId, act };
  }

  function apply(entry, item, state) {
    const file = item.getSavePath();
    entry.path = file || null;
    if (file) entry.filename = clip(baseName(file), MAX_NAME);
    const mime = item.getMimeType();
    if (mime) entry.mime = clip(mime, 100);
    entry.bytes_received = Math.max(0, item.getReceivedBytes());
    const total = item.getTotalBytes();
    if (total > 0) entry.bytes_total = total;
    entry.state = state === 'completed' ? 'complete' : state === 'progressing' ? 'in_progress' : 'failed';
    if (entry.state === 'complete' && !(total > 0)) entry.bytes_total = entry.bytes_received;
    entry.error = entry.state === 'failed' ? (state === 'cancelled' ? 'USER_CANCELED' : 'NETWORK_FAILED') : null;
    if (entry.state !== 'in_progress' && entry.ended_at === null) entry.ended_at = now();
  }

  // The `will-download` of the profile session.
  function started(item, contents = null) {
    const url = item.getURL();
    const owner = attribute(url, contents);
    if (!owner) return null;
    const entry = {
      download_id: `d_${++serial}`, tab_id: owner.tabId, session_key: owner.act.session, url: clip(url, MAX_URL), filename: clip(baseName(item.getFilename()), MAX_NAME), path: null, mime: null,
      bytes_total: null, bytes_received: 0, state: 'in_progress', error: null, danger: 'safe', started_at: now(), ended_at: null, item,
    };
    apply(entry, item, 'progressing');
    entries.push(entry);
    while (entries.length > MAX_ENTRIES) { const at = entries.findIndex(each => each.state !== 'in_progress'); entries.splice(at >= 0 ? at : 0, 1); }
    item.on('updated', () => { if (entry.state === 'in_progress') { apply(entry, item, 'progressing'); notify(); } });
    item.once('done', (_event, state) => { apply(entry, item, state); delete entry.asking; notify(); });
    if (ask && owner.act.session) hold(entry, item, owner);
    notify();
    return publicEntry(entry);
  }

  // The download waits, paused, for the person's answer.
  function hold(entry, item, owner) {
    item.pause();
    entry.asking = true;
    Promise.resolve(ask({ tab_id: entry.tab_id, session_key: owner.act.session, filename: entry.filename, bytes: entry.bytes_total, url: item.getURL(), site_url: owner.act.url }))
      .catch(() => 'denied')
      .then(outcome => {
        delete entry.asking;
        if (entry.state === 'in_progress') { if (outcome === 'allowed') item.resume(); else item.cancel(); }
        notify();
      });
  }

  async function wait({ session, tab, named, timeout }) {
    const deadline = now() + timeout;
    let target = null;
    if (named !== null) {
      if (!entries.some(e => e.download_id === named && visible(e, session))) throw failure('DOWNLOAD_NOT_FOUND', 'No such download of this session');
      target = named;
    }
    for (;;) {
      if (!target) target = entries.filter(e => visible(e, session) && (tab === null || e.tab_id === tab) && !waited.has(e.download_id)).sort(newestFirst)[0]?.download_id || null;
      const entry = target ? entries.find(e => e.download_id === target) : null;
      if (target && !entry) target = null;
      if (entry && entry.state !== 'in_progress') { waited.add(entry.download_id); return { download: publicEntry(entry), done: true }; }
      const left = deadline - now();
      if (left <= 0) {
        if (entry) return { download: publicEntry(entry), done: false };
        throw failure('TIMEOUT', 'No download started in this tab');
      }
      let timer;
      await Promise.race([new Promise(resolve => waiters.push(resolve)), new Promise(resolve => { timer = setTimeout(resolve, Math.min(left, 250)); })]);
      clearTimeout(timer);
    }
  }

  async function run(method, params, session) {
    const key = sessionOf(session);
    const tab = params.tab_id === undefined || params.tab_id === null ? null : params.tab_id;
    if (tab !== null && !Number.isInteger(tab)) throw failure('BAD_PARAMS', 'tab_id must be an integer');
    const named = params.download_id === undefined || params.download_id === null ? null : params.download_id;
    if (named !== null && !(typeof named === 'string' && /^d_\d{1,12}$/.test(named))) throw failure('BAD_PARAMS', 'download_id must look like d_17');
    if (method === 'downloads.list') {
      const limit = params.limit === undefined ? MAX_ENTRIES : params.limit;
      if (!Number.isInteger(limit) || limit < 1) throw failure('BAD_PARAMS', 'limit must be a whole number from 1 to 50');
      const mine = entries.filter(e => visible(e, key) && (tab === null || e.tab_id === tab) && (named === null || e.download_id === named));
      for (const e of mine) if (e.state === 'in_progress') apply(e, e.item, 'progressing');
      if (named !== null && !mine.length) throw failure('DOWNLOAD_NOT_FOUND', 'No such download of this session');
      return { downloads: mine.sort(newestFirst).slice(0, Math.min(limit, MAX_ENTRIES)).map(publicEntry) };
    }
    const timeout = params.timeout_ms === undefined ? DEFAULT_WAIT_MS : params.timeout_ms;
    if (!Number.isFinite(timeout) || timeout < 0) throw failure('BAD_PARAMS', 'timeout_ms must be a positive number');
    return wait({ session: key, tab, named, timeout: Math.min(Math.round(timeout), MAX_WAIT_MS) });
  }

  const handlers = () => ({
    'downloads.list': (params, session) => run('downloads.list', params, session),
    'downloads.wait': (params, session) => run('downloads.wait', params, session),
  });

  // Whether a download would be an agent session's (the person's list then saves it without a dialog). Reads only.
  const claims = (url, contents = null) => Boolean(attribute(url, contents));

  return { noteCommand, started, handlers, claims };
}

module.exports = { createDownloadsBridge, isActing };

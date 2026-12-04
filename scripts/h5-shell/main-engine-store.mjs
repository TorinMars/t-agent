// What the page knows about the main engine: the answer of GET /api/main-engine and the last failure of a call to it ("The Shared tab and the main engine" in
// docs/design/linked-device-settings.md). A small store outside React (main-engine.mjs has the pure parts): the settings sheet reads it with
// `useSyncExternalStore`, and core-fetch.mjs asks it before a core request goes out. It uses `fetch` directly (common.jsx imports core-fetch.mjs, which
// imports this file). `maxAge`: a read this recent is not made again; an older server (404) or a failed read is "no view" and is tried again later.
import { normalizeView } from './main-engine.mjs';

const URL_MAIN = '/api/main-engine';
const HEADERS = { 'X-Requested-With': 'XMLHttpRequest' };
const FRESH_MS = 20_000; // a read this recent answers a core request without asking again
const MISSING_MS = 60_000; // an older server (404) is not asked again for this long

let fetcher = (...args) => globalThis.fetch(...args);
let clock = () => Date.now();
export const rawFetch = (...args) => fetcher(...args); // the one `fetch` of this store and of core-fetch.mjs
export function configure(options = {}) { // for tests
  if (options.fetch) fetcher = options.fetch;
  if (options.now) clock = options.now;
}

let snapshot = { loaded: false, view: null, block: null, at: 0, missing: false };
const listeners = new Set();
const emit = next => { snapshot = next; for (const listener of listeners) listener(); };
export const subscribe = listener => { listeners.add(listener); return () => listeners.delete(listener); };
export const mainState = () => snapshot;
export function reset() { snapshot = { loaded: false, view: null, block: null, at: 0, missing: false }; reading = null; }

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

let reading = null;
// Reads the route again (two calls at the same time share one request). A failure other than 404 keeps what was known.
export function refreshMainEngine() {
  if (reading) return reading;
  reading = (async () => {
    try {
      const res = await fetcher(URL_MAIN, { headers: HEADERS });
      if (res.status === 404) { emit({ loaded: true, view: null, block: null, at: clock(), missing: true }); return snapshot; }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const view = normalizeView(await res.json());
      emit({ loaded: true, view, block: snapshot.block, at: clock(), missing: view === null });
    } catch {
      // Keep the last view; the next call asks again.
      emit({ ...snapshot, loaded: true, at: snapshot.view ? clock() : 0 });
    }
    return snapshot;
  })().finally(() => { reading = null; });
  return reading;
}

// The view for a core request: the one read recently, else a new read.
export async function ensureMainEngine() {
  const age = clock() - snapshot.at;
  if (snapshot.loaded && (snapshot.missing ? age < MISSING_MS : age < FRESH_MS)) return snapshot.view;
  await refreshMainEngine();
  return snapshot.view;
}

// The failure kind of the last call to the main engine ('offline', 'not-linked', 'unsupported'), or null once a call worked.
export function noteBlock(kind) {
  if (snapshot.block === kind) return;
  emit({ ...snapshot, block: kind });
}
// The page's idea of the main engine is out of date: read it again at the next request.
export function staleView() { emit({ ...snapshot, at: 0 }); }

// PUT /api/main-engine { instance_id }: the new view, or throws an Error with `status`, the server's code as `message` and its body as `data`.
export async function chooseMainEngine(instanceId) {
  const res = await fetcher(URL_MAIN, { method: 'PUT', headers: { ...HEADERS, 'Content-Type': 'application/json' }, body: JSON.stringify({ instance_id: instanceId }) });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (!res.ok) throw Object.assign(new Error((data && data.error) || `HTTP ${res.status}`), { status: res.status, data });
  const view = normalizeView(data);
  if (!same(view, snapshot.view) || snapshot.block) emit({ loaded: true, view, block: null, at: clock(), missing: false });
  return view;
}

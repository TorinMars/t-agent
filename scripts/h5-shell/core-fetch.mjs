// `fetch` for the page's own requests, with the core settings sent where they live ("The Shared tab and the main engine" in docs/design/linked-device-settings.md).
// common.jsx `api` and the Learn voice use it instead of `fetch`, so this is the ONE place that knows the routes of the core groups
// (main-engine.mjs CORE_ROUTES). Once another engine is the main one:
//   - a write of a core route goes to `/api/main-settings/<path>`, which runs it on the main engine; it is never written on this engine. A failure of
//     the main engine (offline, not linked, older) comes back as the same status with the person's words in `error` and `message`, and the kind is
//     kept in the store, so the parts show this engine's copy read-only;
//   - a read goes there too (so the values are the main engine's, not a copy a round behind); when the main engine cannot be reached it reads this
//     engine's copy. A page the main engine answers whole (agent-config, the notifier rules, the window card) keeps this engine's own fields and takes only the
//     shared one from it (main-engine.mjs SHARED_FIELD).
// When this engine is the main one, or no engine is, the request goes out as it is. Anything that is not a core route is `fetch` itself.
import { CORE_ROUTES, SHARED_FIELD, blockLine, coreEntry, isBlock, kindOfCode, mainUrl, mergeShared, ownPageLine, splitUrl, splitWrite } from './main-engine.mjs';
import { ensureMainEngine, noteBlock, rawFetch, staleView } from './main-engine-store.mjs';

const tr = text => (typeof globalThis.I18n !== 'undefined' && globalThis.I18n.t ? globalThis.I18n.t(text) : text);
export const CHANGED_LINE = 'The main engine changed. Try again.';
const jsonResponse = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
const failed = (status, code, text) => jsonResponse({ error: tr(text), message: tr(text), code }, status);
const readJson = async res => { try { return await res.clone().json(); } catch { return null; } };
const withBody = (init, body) => ({ ...init, body: body === undefined ? undefined : JSON.stringify(body) });
const bodyOf = init => { try { return init && typeof init.body === 'string' ? JSON.parse(init.body) : undefined; } catch { return undefined; } };

async function readCore(url, init, main) {
  // Not reachable now (the view says so): this engine's copy, as before; the parts are read-only then (sharedState).
  if (!main.linked || main.supported === false || !main.online) return rawFetch(url, init);
  let res;
  try { res = await rawFetch(mainUrl(url), init); } catch (error) { if (error && error.name === 'AbortError') throw error; return rawFetch(url, init); }
  if (res.ok) {
    noteBlock(null);
    const field = SHARED_FIELD[splitUrl(url).path];
    if (!field) return res;
    const local = await rawFetch(url, init);
    if (!local.ok) return local;
    return jsonResponse(mergeShared(splitUrl(url).path, await readJson(local), await readJson(res)));
  }
  const data = await readJson(res);
  const kind = kindOfCode(data && data.error);
  if (isBlock(kind)) { noteBlock(kind); return rawFetch(url, init); }
  if (kind === 'unset' || kind === 'stale') { staleView(); return rawFetch(url, init); }
  return res;
}

async function writeCore(url, init, entry, main, method) {
  const parts = splitUrl(url);
  const { main: mainBody, rest } = splitWrite(entry, bodyOf(init));
  if (mainBody === null) return rawFetch(url, init); // the device's own part of a mixed route
  // The main engine's route does not carry a query string: removing one storage service (`?provider=`) would remove both there.
  if (method === 'DELETE' && parts.query) return failed(409, 'MAIN_ENGINE_ONLY', ownPageLine(main.name));
  const res = await rawFetch(mainUrl(url), withBody(init, mainBody));
  if (res.ok) {
    noteBlock(null);
    if (!rest) return res;
    const own = await rawFetch(url, withBody(init, rest)); // the device's own fields of the same request
    return own.ok ? res : own;
  }
  const data = await readJson(res);
  const code = data && typeof data.error === 'string' ? data.error : '';
  const kind = kindOfCode(code);
  if (isBlock(kind)) { noteBlock(kind); return failed(res.status, code, blockLine(kind, main.name)); }
  if (kind === 'unset' || kind === 'stale') { staleView(); return failed(res.status, code, CHANGED_LINE); }
  return res;
}

export async function coreFetch(url, init = {}) {
  const method = String((init && init.method) || 'GET').toUpperCase();
  const entry = coreEntry(method, url);
  if (!entry) return rawFetch(url, init);
  let view = null;
  try { view = await ensureMainEngine(); } catch { view = null; }
  const main = view && view.main;
  if (!main || main.self) return rawFetch(url, init);
  return method === 'GET' ? readCore(url, init, main) : writeCore(url, init, entry, main, method);
}

export { CORE_ROUTES };

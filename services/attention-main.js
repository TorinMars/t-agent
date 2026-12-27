// T-Attention tasks on the main engine ("Tasks on the main engine" in docs/design/attention-schedules.md).
//
// The person's tasks live only on the one engine marked as the main engine ("Main engine" in docs/design/settings-sync.md, services/personal-home.js).
// `mode()` says what this engine does:
//   `none`     no main is marked (or it is an older engine without `attention:main`): every engine keeps its own tasks, as before;
//   `main`     this engine is the main one: its tasks are the one store, and it serves the others (`attention-home` routes, routes/attention-home.js);
//   `through`  another engine is: no task is stored here. The page, the `t-attention` command (its local token keeps working here), the Claude listener,
//              the desktop window and the notifications of this engine all read and write through the main engine over the service link.
//
// Reads while the main engine cannot be reached fail with 503 ATTENTION_MAIN_OFFLINE. A write while it cannot be reached (or while earlier writes still
// wait, so that order is kept) goes into the outbox of services/personal-home.js and is answered at once with a provisional answer: a task that is
// created gets a provisional id (TEMP_BASE + n, a whole number the caller can keep using); the outbox maps it to the id the main engine gives when the
// write is delivered, and later writes that wait and name it are rewritten. An id that was a task of this engine before its tasks moved to the main
// engine is sent as `<instance id>:<old id>` (the alias table of services/attention-transfer.js).
const os = require('node:os');
const syncStore = require('./settings-sync-store');

const FEATURE = 'attention';
const CAPABILITY = 'attention:main';
const PREFIX = '/attention-home';
const STATE_KEY = 'attention_main_v1';
const TEMP_BASE = 900_000_000_000_000;
const TEMP_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const CALL_TIMEOUT_MS = 20_000;
const CHANGES_WAIT_S = 20;
const RING = 300;
const MIGRATE_RETRY_MS = 30_000;
const MIGRATE_RETRY_MAX_MS = 5 * 60_000;
const OLD_IDS_MAX = 50_000;
const ID = '(?:\\d{1,15}|[A-Za-z0-9-]{1,64}:\\d{1,15})';
const CODE = /^[A-Z0-9_]{1,64}$/;

// The requests of the item routes that the main engine runs for another engine (feature `attention`, the paths of routes/attention-home.js).
const ALLOWED = [
  ['GET', new RegExp('^$')], ['POST', new RegExp('^$')],
  ['GET', /^\/by-ref\/[^/]+$/], ['PUT', /^\/by-ref\/[^/]+$/],
  ['POST', /^\/schedule\/preview$/],
  ['GET', new RegExp(`^/${ID}$`)], ['PATCH', new RegExp(`^/${ID}$`)], ['DELETE', new RegExp(`^/${ID}$`)],
  ['POST', new RegExp(`^/${ID}/(?:move|run-now|snooze|restore|summarize|pause|resume|stop-waiting|undoable-delete|undo-delete|join|split|instructions|instructions/\\d{1,15}|instructions/\\d{1,15}/remove|report/checks|say/record|handout/record|handout/record/remove|note)$`)],
  // The steward lives where the tasks are (docs/design/attention-steward.md).
  ['GET', /^\/steward$/], ['PATCH', /^\/steward$/], ['POST', /^\/steward\/setup$/],
  // The prompt schedules bound to sessions, and the event of a session that was deleted (the engine of the session tells the main).
  ['GET', /^\/bound$/], ['POST', /^\/session-deleted$/],
  ['GET', new RegExp(`^/${ID}/runs$`)], ['GET', new RegExp(`^/${ID}/runs/\\d{1,15}/log$`)],
  // The permissions of a script (its schedule grant): read, revoke, issue a new one.
  ['GET', new RegExp(`^/${ID}/grant$`)], ['POST', new RegExp(`^/${ID}/grant/(?:revoke|reissue)$`)],
  ['GET', /^\/changes$/], ['POST', /^\/import$/], ['POST', /^\/import\/commit$/],
];
// The first ALLOWED entries are the item routes of /api/attention; the last three are the main's own (changes, import, commit).
const ITEM_ROUTES = ALLOWED.length - 3;
function allowsHomeRequest(method, path) {
  if (typeof path !== 'string' || !path.startsWith(PREFIX)) return false;
  const rest = path.slice(PREFIX.length).split('?')[0].replace(/\/$/, '');
  return ALLOWED.some(([verb, pattern]) => verb === method && pattern.test(rest));
}
// The item routes of /api/attention that go to the main engine: the same list without the prefix, and a request path as Express reads it ('/' or '/5/move').
function ownsRequest(method, path) {
  const rest = String(path || '').replace(/\/$/, '');
  return ALLOWED.slice(0, ITEM_ROUTES).some(([verb, pattern]) => verb === method && pattern.test(rest));
}

const fault = (code, statusCode) => Object.assign(new Error(code), { statusCode });
const codeOf = error => (error && CODE.test(String(error.message || '')) ? error.message : 'FAILED');
const isTemp = value => Number.isSafeInteger(Number(value)) && Number(value) >= TEMP_BASE;

function createAttentionMain({ db, service, transfer, home, identity, now = () => new Date(), log = console, enabled = () => true, call = null, retryMs = MIGRATE_RETRY_MS, changesWaitS = CHANGES_WAIT_S, copies = () => null }) {
  const me = () => identity().instance_id;
  const stamp = () => now().toISOString();

  // ---- Where the tasks are ----
  const where = () => (enabled() ? home.home({ needs: [CAPABILITY] }) : { mode: 'none', reason: null, name: null, instance_id: null });
  function mode() {
    const answer = where();
    if (answer.mode === 'none') return 'none';
    if (answer.mode === 'self') return 'main';
    return answer.reason === 'UNSUPPORTED' ? 'none' : 'through';
  }
  const firesHere = () => mode() !== 'through';

  // ---- Stored state: provisional ids, the ids this engine had before its tasks moved ----
  const readState = () => { const value = syncStore.readState(db, STATE_KEY); return syncStore.isPlainObject(value) ? value : {}; };
  function update(change) {
    const state = readState();
    const next = change(state) || state;
    syncStore.writeState(db, STATE_KEY, next);
    return next;
  }
  const temps = () => (readState().temps && typeof readState().temps === 'object' ? readState().temps : {});
  const oldIds = () => new Set(Array.isArray(readState().migrated && readState().migrated.ids) ? readState().migrated.ids : []);
  function prune() {
    update(state => {
      const cut = now().getTime() - TEMP_KEEP_MS;
      for (const [key, entry] of Object.entries(state.temps || {})) if (entry.id && Date.parse(entry.at) < cut) delete state.temps[key];
      return state;
    });
  }

  // ---- The outbox ----
  let box = null;
  const outbox = () => {
    if (!box) {
      box = home.outbox(FEATURE, {
        // 409 and 404 of a write that waited: the task is gone or changed on the main engine; it cannot succeed later, so it is dropped (the default rule).
        onDelivered: (write, result) => delivered(write, result),
      });
    }
    return box;
  };
  const tmpOf = path => { const match = /[?&]_tmp=(\d+)/.exec(path); return match ? match[1] : null; };
  function delivered(write, result) {
    const tmp = tmpOf(write.path);
    const id = result && result.body && Number.isSafeInteger(result.body.id) ? result.body.id : null;
    if (!tmp || id === null) return;
    update(state => {
      state.temps = state.temps || {};
      state.temps[tmp] = { ...(state.temps[tmp] || {}), id, at: stamp(), item: undefined };
      return state;
    });
    // The writes behind it that name the provisional id now name the real one.
    outbox().rewrite(entry => rewriteEntry(entry, tmp, id));
  }
  function rewriteEntry(entry, tmp, id) {
    const path = entry.path.replace(new RegExp(`^${PREFIX}/${tmp}(?=[/?]|$)`), `${PREFIX}/${id}`);
    const body = entry.body && typeof entry.body === 'object' ? { ...entry.body } : entry.body;
    if (body && typeof body === 'object') for (const key of ['parent_id', 'before', 'after']) if (String(body[key]) === tmp) body[key] = id;
    return { ...entry, path, body };
  }

  // ---- A request to the main engine ----
  function viaOf(auth) {
    const token = auth && auth.kind === 'token';
    const tagent = token && auth.tagent ? { task_id: auth.tagent.task_id, terminal_id: auth.tagent.terminal_id, instance: me() } : null;
    return Buffer.from(JSON.stringify({ k: token ? 'token' : 'session', n: token ? String(auth.name || '').slice(0, 80) : undefined, t: tagent || undefined })).toString('base64url');
  }
  // The id of a path or a body of this engine as the main engine knows it: a provisional id that was delivered, an id of the old tasks of this engine.
  function mapId(value) {
    const text = String(value);
    if (!/^\d{1,15}$/.test(text)) return value;
    const number = Number(text);
    if (isTemp(number)) { const entry = temps()[text]; return entry && entry.id ? entry.id : value; }
    return oldIds().has(number) ? `${me()}:${number}` : value;
  }
  function prepare(method, rest, body) {
    let out = body;
    if (body && typeof body === 'object' && !Array.isArray(body)) {
      out = { ...body };
      const context = out.context;
      if (context && typeof context === 'object' && context.tagent && typeof context.tagent === 'object' && !context.tagent.instance && !context.tagent.moved_to) {
        out.context = { ...context, tagent: { ...context.tagent, instance: me() } };
      }
      const action = out.then_action;
      if (action && typeof action === 'object') {
        // A prompt is typed into a session of this engine, a script runs in a task of it: the main sends them here when their time comes.
        if ((action.kind === 'prompt' || action.kind === 'script') && !action.instance) out.then_action = { ...action, instance: me() };
      }
      for (const key of ['parent_id', 'before', 'after', 'into']) if (out[key] !== undefined && out[key] !== null) out[key] = mapId(out[key]);
    }
    const parts = rest.split('?')[0].split('/');
    if (parts[1] && /^\d{1,15}$/.test(parts[1])) parts[1] = String(mapId(parts[1]));
    return { path: parts.join('/') + (rest.includes('?') ? rest.slice(rest.indexOf('?')) : ''), body: out };
  }
  const offlineAnswer = () => {
    const place = where();
    const name = place.name || 'The main engine';
    const message = place.reason === 'NOT_LINKED' ? `${name}, the main engine, is not linked to this device. Tasks show again when it is linked.` : `${name}, the main engine, is offline. Tasks show again when it is back.`;
    return { status: 503, body: { error: 'ATTENTION_MAIN_OFFLINE', message, main: { mode: 'through', instance_id: place.instance_id, name: place.name, online: false, reason: place.reason || 'OFFLINE' }, pending: pendingList() } };
  };
  const send = async (method, rest, body, via, timeoutMs = CALL_TIMEOUT_MS) => {
    const joiner = rest.includes('?') ? '&' : '?';
    return home.call(FEATURE, { method, path: `${PREFIX}${rest}${joiner}_via=${via}`, body }, { timeoutMs });
  };

  function pendingList() {
    return outbox().pending().map(entry => {
      const parts = entry.path.slice(PREFIX.length).split('?')[0].split('/').filter(Boolean);
      const body = entry.body && typeof entry.body === 'object' ? entry.body : {};
      const kind = entry.method === 'DELETE' ? 'delete' : entry.method === 'POST' && parts.length === 0 ? 'create' : entry.method === 'PUT' ? 'create' : parts[1] || 'update';
      return { at: entry.at, kind, id: parts[0] && /^\d+$/.test(parts[0]) ? Number(parts[0]) : null, title: typeof body.title === 'string' ? body.title.slice(0, 120) : null };
    });
  }

  // ---- The page's, the command's and the listener's request, through the main engine ----
  // `{ method, path (as the router reads it: '/', '/5/move', '/by-ref/x'), query (the raw query string without '?'), body, auth }` -> { status, body, queued? }.
  async function handle({ method, path, query = '', body, auth }) {
    const params = new URLSearchParams(query);
    params.delete('copies');
    const kept = params.toString();
    const clean = path === '/' ? '' : path.replace(/\/$/, '');
    const via = viaOf(auth);
    let prepared;
    try { prepared = prepare(method, `${clean}${kept ? `?${kept}` : ''}`, body); } catch (error) { if (error.body) return { status: error.statusCode, body: error.body }; throw error; }
    const first = clean.split('/')[1];
    const pure = method === 'GET' || (method === 'POST' && clean === '/schedule/preview');
    if (pure) {
      const unsent = first && isTemp(first) && !(temps()[first] && temps()[first].id);
      if (unsent) {
        const entry = temps()[first];
        return entry && entry.item ? { status: 200, body: { item: { ...entry.item }, events: [], pending: true } } : { status: 404, body: { error: 'NOT_FOUND', message: 'Task not found' } };
      }
      try {
        const answer = await send(method, prepared.path, prepared.body, via);
        if (method === 'GET' && clean === '' && answer.status === 200 && answer.body && typeof answer.body === 'object') answer.body = { ...answer.body, host: os.hostname(), main: status() }; // `host`: this machine's own name, as for its own list (the page opens the files of a task only when its session ran here)
        return answer;
      } catch (error) {
        if (clean === '/schedule/preview') return { status: 200, body: service.preview(body && body.schedule) };
        log.warn(`[attention-main] a read failed (${codeOf(error)})`);
        return offlineAnswer();
      }
    }
    if (method === 'POST' && /\/(?:undoable-delete|undo-delete)$/.test(clean)) {
      // Delete with Undo needs the main engine now: never queued. While earlier writes wait (or the task is not on the main engine yet) the delete would
      // pass them, so the page is told to ask and send the plain delete, which waits in order ("Deleting and undo" in docs/design/deleting-and-undo.md).
      if (clean.endsWith('/undoable-delete') && (outbox().size() || (first && isTemp(first)))) return { status: 409, body: { error: 'DELETE_UNDO_UNSUPPORTED', message: 'Ask before this delete', reason: 'waiting' } };
      try { return await send(method, prepared.path, prepared.body, via); } catch (error) { log.warn(`[attention-main] a request failed (${codeOf(error)})`); return offlineAnswer(); }
    }
    if (method === 'POST' && /\/(?:run-now|summarize|stop-waiting|join|split|instructions|instructions\/\d+\/remove|report\/checks|say\/record|handout\/record|handout\/record\/remove|note)$/.test(clean) || (method !== 'GET' && /^\/steward(?:\/setup)?$/.test(clean))) {
      // These act on the main engine's own state (a prompt, the AI summary, the timeline of a command) right now: never queued.
      try { return await send(method, prepared.path, prepared.body, via); } catch (error) { log.warn(`[attention-main] a request failed (${codeOf(error)})`); return offlineAnswer(); }
    }
    return write({ method, rest: prepared.path, body: prepared.body, via, clean, first, original: body });
  }

  // A write: sent now when nothing waits and the main engine answers, else queued with a provisional answer.
  async function write({ method, rest, body, via, clean, first, original }) {
    const queue = outbox();
    const tmpEntry = first && isTemp(first) ? temps()[first] : null;
    const waitingOnTemp = Boolean(tmpEntry && !tmpEntry.id);
    if (!queue.size() && !waitingOnTemp) {
      try {
        return await send(method, rest, body, via);
      } catch (error) { log.warn(`[attention-main] a write waits (${codeOf(error)})`); }
    }
    return enqueue({ method, rest, body, via, clean, first, original });
  }

  function enqueue({ method, rest, body, via, clean, first, original }) {
    const queue = outbox();
    const joiner = rest.includes('?') ? '&' : '?';
    const parts = clean.split('/');
    const creates = (method === 'POST' && clean === '') || (method === 'PUT' && parts[1] === 'by-ref');
    let tmp = null;
    if (creates) {
      const ref = parts[1] === 'by-ref' ? decodeURIComponent(parts[2] || '') : (body && body.external_ref) || null;
      const known = ref ? Object.entries(temps()).find(([, entry]) => entry.ref === ref && !entry.id) : null;
      tmp = known ? known[0] : null;
      if (!tmp) {
        let next = 0;
        update(state => { state.seq = (Number(state.seq) || 0) + 1; next = state.seq; return state; });
        tmp = String(TEMP_BASE + next);
        const item = provisional(Number(tmp), body, ref);
        update(state => { state.temps = { ...(state.temps || {}), [tmp]: { id: null, ref, at: stamp(), item } }; return state; });
      } else {
        update(state => { state.temps[tmp].item = { ...state.temps[tmp].item, ...fieldsOf(body) }; return state; });
      }
    }
    try {
      queue.add({ method, path: `${PREFIX}${rest}${joiner}_via=${via}${creates ? `&_tmp=${tmp}` : ''}`, body });
    } catch (error) {
      const code = codeOf(error);
      return { status: Number(error.statusCode) || 503, body: { error: code, message: code === 'PERSONAL_OUTBOX_FULL' ? 'Too many changes are waiting for the main engine. Try again when it is back.' : 'The change could not be kept for the main engine.' } };
    }
    const queued = queue.size();
    const answer = answerFor({ method, clean, parts, tmp, body });
    return { ...answer, queued };
  }

  const FIELDS = ['title', 'notes', 'status', 'priority', 'due_date', 'source', 'external_ref', 'attention_reason', 'link_url', 'link_label', 'meta', 'parent_id', 'custom_status', 'result', 'context', 'schedule', 'then_action'];
  const fieldsOf = body => Object.fromEntries(FIELDS.filter(key => body && Object.prototype.hasOwnProperty.call(body, key)).map(key => [key, body[key]]));
  function provisional(id, body, ref) {
    const at = stamp();
    const fields = fieldsOf(body);
    return { notes: null, priority: 'none', due_date: null, source: 'cli', attention_reason: null, link_url: null, link_label: null, meta: null, parent_id: null, custom_status: null, result: null, context: null,
      schedule: null, then_action: null, next_at: null, schedule_state: null, sort_order: 0, status: 'todo', ...fields, id, external_ref: ref || fields.external_ref || null, created_at: at, updated_at: at, completed_at: null, pending: true };
  }
  function answerFor({ method, clean, parts, tmp, body }) {
    if (tmp) return { status: method === 'PUT' ? 200 : 201, body: temps()[tmp].item };
    const id = parts[1] && /^\d+$/.test(parts[1]) ? Number(parts[1]) : null;
    const known = id && isTemp(id) && temps()[String(id)] ? temps()[String(id)].item : null;
    if (method === 'DELETE') return { status: 204, body: null };
    if (method === 'PATCH') return { status: 200, body: { ...(known || {}), ...fieldsOf(body), id, pending: true } };
    if (parts[2] === 'move') return { status: 200, body: { item: { ...(known || {}), id, pending: true }, items: [] } };
    return { status: 200, body: { ...(known || {}), ...(body && typeof body === 'object' ? body : {}), id, pending: true } };
  }

  // ---- What the page shows ----
  function status() {
    const place = where();
    const current = mode();
    if (current === 'none') return { mode: 'none' };
    const list = current === 'through' ? pendingList() : [];
    return { mode: current, instance_id: place.instance_id, name: place.name, online: current === 'main' ? true : place.reason === null, reason: place.reason || null, pending: list, migrating: migrating };
  }

  // ---- The main engine: the change feed for the engines that go through it ----
  const epoch = require('node:crypto').randomBytes(6).toString('hex');
  let seq = 0;
  const ring = [];
  const waiters = new Set();
  service.onChange(change => {
    seq += 1;
    ring.push({ seq, change });
    if (ring.length > RING) ring.shift();
    for (const wake of [...waiters]) wake();
  });
  // A change that is not a task's (the updates list, services/attention-updates.js): the engines that go through this one hear of it too.
  const publish = change => { seq += 1; ring.push({ seq, change }); if (ring.length > RING) ring.shift(); for (const wake of [...waiters]) wake(); };
  const announce = () => { seq += 1; ring.push({ seq, change: { kind: 'owners' } }); for (const wake of [...waiters]) wake(); };
  // -> { epoch, seq, changes: [{ seq, change }], reset } after `after`; waits up to `waitS` seconds for the first one.
  async function changes({ after, epoch: given, waitS = 0 }) {
    const reset = Boolean(given) && given !== epoch;
    const cursor = Number.isSafeInteger(Number(after)) ? Number(after) : null;
    const read = () => {
      if (cursor === null) return [];
      if (ring.length && cursor < ring[0].seq - 1) return null; // fell behind the buffer
      return ring.filter(entry => entry.seq > cursor);
    };
    let list = reset ? [] : read();
    if (!reset && list && list.length === 0 && cursor !== null && waitS > 0) {
      await new Promise(resolve => {
        const timer = setTimeout(done, Math.min(CHANGES_WAIT_S, waitS) * 1000);
        function done() { clearTimeout(timer); waiters.delete(done); resolve(); }
        waiters.add(done);
      });
      list = read();
    }
    return { epoch, seq, changes: list || [], reset: reset || list === null };
  }

  // ---- This engine's own page: the change bus of an engine that goes through the main engine ----
  const listeners = new Set();
  let pumping = false;
  let pumpDelay = () => {};
  let cursor = null;
  let pumpEpoch = null;
  let alive = true;
  const emit = change => { for (const listener of [...listeners]) { try { listener(change); } catch { /* the listener's own failure */ } } };
  function onChange(listener) {
    listeners.add(listener);
    void pump();
    return () => { listeners.delete(listener); };
  }
  // A pause of the pump that a change of the links ends at once.
  let wake = null;
  const sleep = ms => new Promise(resolve => {
    const timer = setTimeout(done, ms);
    if (timer.unref) timer.unref();
    function done() { clearTimeout(timer); wake = null; resolve(); }
    wake = done;
  });
  async function pump() {
    if (pumping) return;
    pumping = true;
    let delay = 1000;
    let offline = false;
    pumpDelay = () => { delay = 1000; };
    try {
      while (alive && listeners.size) {
        if (mode() !== 'through') { await sleep(2000); cursor = null; continue; }
        try {
          const query = `/changes?${cursor === null ? 'after=-' : `after=${cursor}&epoch=${pumpEpoch}&wait=${changesWaitS}`}`;
          const answer = await send('GET', query, undefined, viaOf(null), (changesWaitS + 10) * 1000);
          if (answer.status !== 200 || !answer.body) throw fault('ATTENTION_CHANGES_FAILED', 502);
          const body = answer.body;
          const first = cursor === null;
          cursor = body.seq;
          pumpEpoch = body.epoch;
          delay = 1000;
          // A (re)connection, a restart of the main engine or a gap in its buffer: the changes in between are not known, so the page reads again.
          if (offline || first || body.reset) { offline = false; emit({ kind: 'owners' }); }
          if (!body.reset) for (const entry of body.changes || []) emit(entry.change);
        } catch (error) {
          if (!offline) { offline = true; emit({ kind: 'owners' }); }
          cursor = null;
          await sleep(delay);
          delay = Math.min(30_000, delay * 2);
        }
      }
    } finally { pumping = false; }
  }

  // ---- The tasks of this engine from before move to the main engine ----
  let migrating = false;
  let migrateTimer = null;
  let migrateTries = 0;
  const callHome = call || ((feature, request, options) => home.call(feature, request, options));
  async function migrate() {
    if (migrating || mode() !== 'through' || !transfer.count()) return;
    migrating = true;
    let again = false;
    try {
      const reach = await home.reach({ needs: [CAPABILITY] });
      if (!reach.ok) throw fault(reach.reason || 'OFFLINE', 502);
      const origin = me();
      const keep = Boolean(readState().was_main);
      const ids = transfer.plan();
      const via = viaOf(null);
      for (const batch of transfer.batches(ids, origin)) {
        const answer = await callHome(FEATURE, { method: 'POST', path: `${PREFIX}/import?_via=${via}`, body: { origin, keep, items: batch.items } }, { timeoutMs: 60_000 });
        if (answer.status !== 200) throw fault(answer.body && CODE.test(answer.body.error || '') ? answer.body.error : 'ATTENTION_IMPORT_REFUSED', answer.status);
      }
      const aliases = transfer.aliasRows();
      if (aliases.length) {
        const answer = await callHome(FEATURE, { method: 'POST', path: `${PREFIX}/import?_via=${via}`, body: { origin, keep, items: [], aliases } }, { timeoutMs: 60_000 });
        if (answer.status !== 200) throw fault('ATTENTION_IMPORT_REFUSED', answer.status);
      }
      // Confirmed only when the main engine says it has every one; only then are they backed up here and taken out of the tables.
      const confirm = await callHome(FEATURE, { method: 'POST', path: `${PREFIX}/import/commit?_via=${via}`, body: { origin, ids } }, { timeoutMs: 60_000 });
      if (confirm.status !== 200 || !confirm.body || !Array.isArray(confirm.body.missing) || confirm.body.missing.length) throw fault('ATTENTION_IMPORT_UNCONFIRMED', 502);
      const retired = transfer.retire({ ids, main: reach.instance_id });
      update(state => {
        const before = new Set(state.migrated && Array.isArray(state.migrated.ids) ? state.migrated.ids : []);
        for (const id of ids) before.add(id);
        state.migrated = { at: stamp(), main: reach.instance_id, count: ((state.migrated && state.migrated.count) || 0) + retired.count, ids: [...before].slice(-OLD_IDS_MAX) };
        delete state.was_main;
        return state;
      });
      migrateTries = 0;
      log.info(`[attention-main] ${retired.count} tasks moved to the main engine`);
      announce();
      emit({ kind: 'owners' });
      again = true;
    } catch (error) {
      log.warn(`[attention-main] the tasks did not move yet (${codeOf(error)})`);
      migrateTries += 1;
      scheduleMigrate();
    } finally { migrating = false; }
    // Tasks that came in meanwhile (an in-process writer before it knew): one more round.
    if (again && mode() === 'through' && transfer.count()) setTimeout(() => void migrate(), 0).unref();
  }
  function scheduleMigrate() {
    if (migrateTimer) clearTimeout(migrateTimer);
    migrateTimer = setTimeout(() => { migrateTimer = null; void migrate(); }, Math.min(MIGRATE_RETRY_MAX_MS, retryMs * (2 ** Math.min(migrateTries, 6))));
    if (migrateTimer.unref) migrateTimer.unref();
  }
  // The main engine remembers that its tasks are the ids the others hold, so they keep them when the main engine moves.
  function noteMain() {
    if (mode() === 'main' && transfer.count() && !readState().was_main) update(state => { state.was_main = true; return state; });
  }

  // ---- The main engine's own side of an import ----
  function importBatch(body) {
    const result = transfer.importBatch(body);
    announce();
    // The read copies of the tasks just taken over go at once ("Old rows" in docs/design/attention-copies.md). A failure leaves them to the next cleanup.
    try { const copy = copies(); if (copy) copy.retireHandedOver(); } catch (error) { log.warn(`[attention-main] the old copies were not removed yet (${codeOf(error)})`); }
    return result;
  }
  const commit = ({ origin, ids }) => ({ missing: transfer.missing(origin, ids) });

  // ---- In-process writers (the access alert, the learning coach): the service itself, or the outbox while another engine is the main one ----
  function writer(local) {
    const through = () => mode() === 'through';
    const queued = (method, rest, body) => {
      const via = viaOf(null);
      return enqueue({ method, rest, body, via, clean: rest.split('?')[0], first: rest.split('?')[0].split('/')[1], original: body });
    };
    return {
      ...local,
      create: (body, options) => (through() ? queued('POST', '', { ...body, source: (options && options.defaultSource) || body.source }).body : local.create(body, options)),
      update: (id, body, options) => (through() ? queued('PATCH', `/${mapId(id)}`, body).body : local.update(id, body, options)),
      remove: (id, options) => (through() ? (queued('DELETE', `/${mapId(id)}`).body, true) : local.remove(id, options)),
      get: id => (through() ? { id: Number(id), status: 'todo', pending: true } : local.get(id)),
    };
  }

  // ---- The macOS window (routes/attention-widget.js): the service itself, or the main engine's tasks while another engine is the main one ----
  // The calls the window makes, as the person ('user'). While going through, each is a request to the main engine (a failure is a RemoteAttentionError, as
  // for a connected service); the change bus is the main engine's change feed. The window's list is the main engine's, so the page's and the window's agree.
  function reader(local) {
    const through = () => mode() === 'through';
    const { RemoteAttentionError } = require('./remote-attention');
    const call = async (method, rest, body, query = '') => {
      const answer = await handle({ method, path: rest, query, body });
      if (answer.status >= 400) throw new RemoteAttentionError(answer.status, answer.body);
      return answer.body;
    };
    return {
      ...local,
      list: options => (through() ? call('GET', '/', undefined, `limit=${Number(options && options.limit) || 1000}&recent_finished=${Number(options && options.recentFinished) || 0}`).then(body => (body && Array.isArray(body.items) ? body.items : [])) : local.list(options)),
      get: id => (through() ? call('GET', `/${mapId(id)}`).then(body => body && body.item) : local.get(id)),
      create: (body, options) => (through() ? call('POST', '/', { ...body, source: body.source || (options && options.defaultSource) || 'user' }) : local.create(body, options)),
      update: (id, body, options) => (through() ? call('PATCH', `/${mapId(id)}`, body) : local.update(id, body, options)),
      move: (id, body, options) => (through() ? call('POST', `/${mapId(id)}/move`, body) : local.move(id, body, options)),
      remove: (id, options) => (through() ? call('DELETE', `/${mapId(id)}`).then(() => true) : local.remove(id, options)),
      snooze: (id, body, options) => (through() ? call('POST', `/${mapId(id)}/snooze`, body) : local.snooze(id, body, options)),
      onChange: listener => {
        const own = typeof local.onChange === 'function' ? local.onChange(listener) : null;
        const main = onChange(change => { if (through()) listener(change); });
        return () => { if (typeof own === 'function') own(); main(); };
      },
    };
  }

  function start() {
    alive = true;
    prune();
    // Prompts and scripts saved before they named their engine get it now: a task handed over by another engine keeps that engine (its alias), any
    // other one is this engine's. Once every action names one, this finds nothing.
    try { const tagged = transfer.tagActions(me()); if (tagged) log.log(`[attention-main] ${tagged} prompt or script action(s) now name their engine`); } catch (error) { log.warn(`[attention-main] actions not tagged: ${error.message}`); }
    try { outbox().kick(); } catch { /* no outbox yet */ }
    noteMain();
    const onHome = () => { noteMain(); migrateTries = 0; void migrate(); pumpDelay(); if (wake) wake(); };
    unsubscribe = home.onChange(onHome);
    void home.reach({ needs: [CAPABILITY] }).then(() => { noteMain(); void migrate(); }).catch(() => {});
  }
  let unsubscribe = null;
  function stop() {
    alive = false;
    if (unsubscribe) unsubscribe();
    unsubscribe = null;
    if (migrateTimer) clearTimeout(migrateTimer);
    migrateTimer = null;
    for (const wake of [...waiters]) wake();
  }

  return { mode, firesHere, status, handle, owns: ownsRequest, changes, publish, onChange, writer, reader, importBatch, commit, resolve: transfer.resolve, mapId, start, stop, migrate, announce, pending: pendingList, where, FEATURE, CAPABILITY, PREFIX };
}

// The prompt of a scheduled task for a session on another engine (`then_action.instance`): this engine, as the main one, asks that engine to type it, over
// the service link (POST /v1/attention/session-prompt). The check is optimistic (the engine is linked and online); the answer of the send is only logged.
// A script for a task of another engine is started there (POST /v1/attention/script-runs, services/attention-script-host.js) and its end read back with a
// long poll (GET /v1/attention/script-runs/:id?wait=20, the run id or the terminal id of an older engine) until it ends, that engine forgets it (404: it restarted) or `deadlineMs` passes; while
// the engine cannot be reached the poll is tried again every `retryMs`. ("A script on another engine" in docs/design/attention-schedule-runs.md.)
function remotePrompts({ serviceLinks, request, instance, log = console, retryMs = 30_000, waitS = 20, now = () => Date.now(), sleep = ms => new Promise(resolve => { const timer = setTimeout(resolve, ms); timer.unref?.(); }) }) {
  const peerOf = action => { try { return serviceLinks.peers().find(peer => peer.instanceId === action.instance) || null; } catch { return null; } };
  const fail = (code, message) => Object.assign(new Error(message || code), { code });
  // An engine without the routes (an older version) answers 404 without a code of its own, or 409 ATTENTION_ON_MAIN from its list guard.
  const older = error => error && ((error.statusCode === 404 && !/^SCRIPT_/.test(String(error.message))) || error.message === 'ATTENTION_ON_MAIN' || error.statusCode === 405);
  async function startScript(action, { title, remove = [], grant = null }) {
    const peer = peerOf(action);
    if (!peer || !peer.online) throw fail('OFFLINE', 'The engine of the script\'s task cannot be reached');
    try {
      return await request(peer.baseUrl, '/v1/attention/script-runs', peer.token, { method: 'POST', body: { task_id: Number(action.task_id), script: action.script, timeout_min: action.timeout_min, title, remove, background: true, ...(grant ? { grant } : {}) }, timeoutMs: 20_000 });
    } catch (error) {
      log.warn(`[attention-main] a script for another engine was not started (${codeOf(error)})`);
      if (older(error)) throw fail('OLD_ENGINE');
      if (error && (error.message === 'SCRIPT_TASK_NOT_FOUND' || error.message === 'SCRIPT_TASK_ARCHIVED')) throw fail(error.message);
      if (error && error.statusCode) throw fail(codeOf(error));
      throw fail('OFFLINE');
    }
  }
  // The schedule grant of a script that runs on another engine ("Schedule grants" in docs/design/attention-schedule-runs.md): made or brought up to date, read and
  // revoked there. An engine without the routes is OLD_ENGINE, one that cannot be reached OFFLINE (the next firing makes the grant).
  async function grantRequest(action, method, path, body) {
    const peer = peerOf(action);
    if (!peer || !peer.online) throw fail('OFFLINE', 'The engine of the script\'s task cannot be reached');
    try {
      return await request(peer.baseUrl, path, peer.token, { method, ...(body ? { body } : {}), timeoutMs: 15_000 });
    } catch (error) {
      if (older(error)) throw fail('OLD_ENGINE');
      if (error && error.statusCode) throw fail(codeOf(error));
      throw fail('OFFLINE');
    }
  }
  const syncGrant = (action, body, { force = false } = {}) => grantRequest(action, 'PUT', '/v1/attention/schedule-grants', { ...body, ...(force ? { force: true } : {}) });
  const revokeGrant = (action, { owner_instance: owner, item_id: item, reason }) => grantRequest(action, 'POST', '/v1/attention/schedule-grants/revoke', { owner_instance: owner, item_id: item, reason });
  const readGrant = (action, { owner_instance: owner, item_id: item }) => grantRequest(action, 'GET', `/v1/attention/schedule-grants?owner=${encodeURIComponent(owner)}&item=${Number(item)}`);
  // `runId`: the id the engine answered at the start (its run id, or the terminal id of an older engine).
  async function watchScript(action, runId, { deadlineMs }) {
    for (;;) {
      if (now() > deadlineMs) return { state: 'lost' };
      const peer = peerOf(action);
      if (peer && peer.online) {
        try {
          const answer = await request(peer.baseUrl, `/v1/attention/script-runs/${encodeURIComponent(runId)}?wait=${waitS}`, peer.token, { timeoutMs: (waitS + 15) * 1000 });
          if (answer && answer.state === 'ended') return answer;
          if (answer && answer.state === 'running') continue;
        } catch (error) {
          if (error && error.statusCode === 404) return { state: 'lost' };
        }
      }
      await sleep(retryMs);
    }
  }
  // A prompt delivered by another engine ("Delivering a prompt" and "Another engine" in docs/design/attention-prompt-schedules.md): this engine asks it to wait for the
  // session and send (POST /v1/attention/prompt-runs, services/attention-prompt-host.js), then follows the run with a long poll (GET .../prompt-runs/:id?wait=20) and
  // tells its progress and end to `hooks`. An older engine (404) gets the prompt at once, as before. While it cannot be reached the poll is tried again every `retryMs`
  // until the wait is over and ten more minutes have passed. { done, cancel() }: cancel stops the wait there (DELETE).
  const sendNow = action => {
    const peer = peerOf(action);
    if (!peer || !peer.online) return false;
    Promise.resolve(request(peer.baseUrl, '/v1/attention/session-prompt', peer.token, { method: 'POST', body: { task_id: action.task_id, terminal_id: action.terminal_id, text: action.text }, timeoutMs: 15_000 }))
      .catch(error => log.warn(`[attention-main] a prompt for another engine was not sent (${codeOf(error)})`));
    return true;
  };
  function deliver(action, order, hooks) {
    let cancelled = false;
    let remoteId = order.remote_run_id || null;
    let ended = false;
    let seen = '';
    const engineName = () => { const peer = peerOf(action); return peer ? peer.name : null; };
    const end = result => { if (ended) return; ended = true; hooks.onEnd({ engine_name: engineName(), terminal_id: String(order.terminal_id), ...result }); };
    const stop = () => {
      const peer = peerOf(action);
      if (remoteId && peer && peer.online) Promise.resolve(request(peer.baseUrl, `/v1/attention/prompt-runs/${encodeURIComponent(remoteId)}`, peer.token, { method: 'DELETE', timeoutMs: 15_000 })).catch(() => {});
    };
    const done = (async () => {
      if (!remoteId) {
        const peer = peerOf(action);
        if (!peer || !peer.online) return end({ state: 'failed', reason: 'unreachable' });
        try {
          const started = await request(peer.baseUrl, '/v1/attention/prompt-runs', peer.token, {
            method: 'POST', timeoutMs: 20_000,
            body: { task_id: Number(action.task_id), terminal_id: action.terminal_id, text: action.text, agent_session: order.agent_session || undefined, busy_wait_min: order.busy_wait_min, title: order.title || undefined,
              ...(Number.isFinite(order.wait_until_ms) ? { wait_until_ms: order.wait_until_ms } : {}), ...(order.rebound ? { rebound: order.rebound } : {}), ...(order.open === false ? { open: false } : {}) },
          });
          remoteId = started && started.run_id ? String(started.run_id) : null;
        } catch (error) {
          log.warn(`[attention-main] a prompt for another engine was not delivered (${codeOf(error)})`);
          if (error && (error.statusCode === 404 || error.statusCode === 405 || error.message === 'ATTENTION_ON_MAIN')) return end(sendNow(action) ? { state: 'sent', old_engine: true } : { state: 'failed', reason: 'unreachable', old_engine: true });
          // An engine that is older than long messages refuses one over 4000 characters.
          if (error && error.statusCode === 400 && String(action.text).length > 4000) return end({ state: 'failed', reason: 'text_too_long' });
          return end({ state: 'failed', reason: 'unreachable' });
        }
        if (!remoteId) return end({ state: 'failed', reason: 'unreachable' });
        hooks.onProgress({ remote_run_id: remoteId, terminal_id: String(order.terminal_id), wait_until: Number.isFinite(order.wait_until_ms) ? new Date(order.wait_until_ms).toISOString() : undefined });
        if (cancelled) stop();
      }
      const graceUntil = (Number.isFinite(order.wait_until_ms) ? order.wait_until_ms : now()) + 13 * 60_000;
      for (;;) {
        if (now() > graceUntil) return end({ state: 'failed', reason: 'unreachable' });
        const peer = peerOf(action);
        if (peer && peer.online) {
          try {
            const answer = await request(peer.baseUrl, `/v1/attention/prompt-runs/${encodeURIComponent(remoteId)}?wait=${waitS}`, peer.token, { timeoutMs: (waitS + 15) * 1000 });
            if (answer && answer.state === 'waiting') {
              const key = `${answer.terminal_id}|${answer.wait_until}`;
              if (key !== seen) { seen = key; hooks.onProgress({ remote_run_id: remoteId, terminal_id: answer.terminal_id, wait_until: answer.wait_until || undefined, ...(answer.rebound ? { rebound_from: answer.rebound_from, resumed: answer.resumed === true } : {}) }); }
              continue;
            }
            if (answer && answer.state === 'sent') return end({ state: 'sent', terminal_id: answer.terminal_id, rebound: Boolean(answer.rebound), rebound_from: answer.rebound_from || null, resumed: Boolean(answer.resumed), ...(answer.started ? { started: true } : {}), agent_session: answer.agent_session || null });
            if (answer && answer.state === 'failed') {
              return end({ state: answer.reason === 'cancelled' ? 'cancelled' : 'failed', reason: answer.reason || 'open_failed', minutes: answer.minutes, message: answer.message, terminal_id: answer.terminal_id,
                rebound: Boolean(answer.rebound), rebound_from: answer.rebound_from || null, resumed: Boolean(answer.resumed) });
            }
          } catch (error) {
            if (error && error.statusCode === 404) return end({ state: 'failed', reason: 'unreachable' });
          }
        }
        await sleep(retryMs);
      }
    })().catch(error => end({ state: 'failed', reason: 'open_failed', message: String((error && error.message) || error) }));
    return { done, cancel() { cancelled = true; stop(); } };
  }
  return {
    instance,
    adapter: {
      startScript,
      deliver,
      watchScript,
      syncGrant,
      revokeGrant,
      readGrant,
      engineName: action => { const peer = peerOf(action); return peer ? peer.name : null; },
      check: action => { const peer = peerOf(action); return peer && peer.online ? 'idle' : 'gone'; },
      send: sendNow,
      names: action => { const peer = peerOf(action); return { task: `task ${action.task_id}${peer ? ` on ${peer.name}` : ''}`, terminal: action.terminal_id }; },
    },
  };
}

let singleton = null;
function getAttentionMain() {
  if (singleton) return singleton;
  const db = require('../db');
  const service = require('./attention').defaultService();
  const identity = () => { const { engine_id: instanceId, name } = require('./engine-identity').getEngineIdentity(); return { instance_id: instanceId, name }; };
  const transfer = require('./attention-transfer').createTransfer({ db, instance: () => identity().instance_id, dataDir: () => require('../lib/data-home').paths().root });
  singleton = createAttentionMain({ db, service, transfer, home: require('./personal-home').getPersonalHome(), identity, copies: () => require('./attention-copy').sharedCopy() });
  return singleton;
}

module.exports = { createAttentionMain, getAttentionMain, remotePrompts, allowsHomeRequest, ownsRequest, FEATURE, CAPABILITY, PREFIX, TEMP_BASE, STATE_KEY };

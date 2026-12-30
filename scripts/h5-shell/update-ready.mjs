// The one notice of a downloaded update: "T-Agent {version} is ready", sticky, with Restart now, When idle and Later ("Updates are prepared in the
// background" in docs/design/update-check-and-versions.md). A chunk of its own, loaded by the updater (Update.jsx) only when the update status says
// something is prepared, or to take the notice back. Restarting is always the person's choice; nothing here runs without a press.
import { api, t, tfill } from './common.jsx';
import { KEEPS_RUNNING, LATER_KEY, NOTICE_KEY, RESTART_COST, isLater, readyToTell, withLater } from './update-ready-model.mjs';
import { listsEngines, restartNotice } from './restart-all-model.mjs';

const VIEW_MS = 4000; // the engines are read again this often while there is something to say about them
const NOTES_RETRY_MS = 30_000; // no notes yet (the version is not fetched here): asked again after this

const notes = new Map(); // version -> { rows, at }
const asking = new Set();

let last = null; // the status read last
let view = null; // GET /api/system/restart-all, the other engines and the request this engine keeps
let viewTimer = 0;
let reading = null;
let hidden = ''; // "Hide" of a running request, on this page only: `<mode>|<phase>`
let started = false;

const store = () => (typeof globalThis.TAPageState !== 'undefined' ? globalThis.TAPageState : null);
const live = ui => (ui.get().notices || []).find(notice => notice.key === NOTICE_KEY);

// "When idle": this engine and every linked engine restart when their sessions are idle (the "Update all" request; an engine without an update answers
// that nothing was asked for, and one that cannot restart itself refuses).
async function whenIdle(ui) {
  if (ui.actions.expectRestart) ui.actions.expectRestart();
  try {
    await api('POST', '/api/system/update-when-idle', { confirm: true });
  } catch (error) {
    ui.notify(`${t('Update did not start')}: ${t(error.message)}`, 'error');
    return;
  }
  ui.notify(t('Restarts when sessions are idle'), 'success');
  const servers = await api('GET', '/api/remote-servers').catch(() => []);
  await Promise.all((Array.isArray(servers) ? servers : []).map(server => api('POST', `/api/remote-servers/${server.id}/update-when-idle`, { confirm: true }).catch(() => {})));
}

const later = version => { const kept = store(); if (kept) kept.set(LATER_KEY, withLater(kept.get(LATER_KEY), version, Date.now())); };

// One press of the notice that lists the engines. The answer is the new view.
async function press(ui, id) {
  const call = async (method, route, body) => {
    try {
      view = await api(method, route, body);
    } catch (error) {
      const why = { ALREADY_RESTARTING: 'The restarts were sent already', NOTHING_TO_RESTART: 'There is nothing left to restart' }[error.message] || error.message;
      ui.notify(`${t('Could not restart all')}: ${t(why)}`, 'error');
      await readView(ui);
    }
    sync(ui);
  };
  if (id === 'later') { later(view.target); sync(ui); return; }
  if (id === 'hide') { hidden = `${view.request.mode}|${view.request.phase}`; sync(ui); return; }
  if (id === 'only') {
    if (view.request) await call('DELETE', '/api/system/restart-all');
    if (ui.actions.openUpdate) ui.actions.openUpdate(null, { apply: true });
    return;
  }
  if (id === 'cancel') { await call('DELETE', '/api/system/restart-all'); return; }
  if (ui.actions.expectRestart) ui.actions.expectRestart();
  hidden = '';
  if (id === 'anyway') await call('POST', '/api/system/restart-all/anyway', { confirm: true });
  else await call('POST', '/api/system/restart-all', { confirm: true, mode: id === 'idle' ? 'idle' : 'now' });
}

// What the versions up to `version` bring; null until the first answer, so the notice is not drawn and then grown.
function notesOf(ui, version) {
  const known = notes.get(version);
  if (!asking.has(version) && !(known && (known.rows.length || Date.now() - known.at < NOTES_RETRY_MS))) {
    asking.add(version);
    api('GET', `/api/system/update-notes?version=${encodeURIComponent(version)}`)
      .then(answer => (Array.isArray(answer.notes) ? answer.notes : []), () => [])
      .then(rows => { notes.set(version, { rows, at: Date.now() }); asking.delete(version); sync(ui); });
  }
  return known ? known.rows : null;
}

// The notice that lists the engines; false when the plain one is the right one.
function syncEngines(ui) {
  const page = store();
  const kept = page ? page.get(LATER_KEY) : null;
  const where = {
    dialogOpen: Boolean(ui.get().updateDialogOpen), updatedNotice: ui.get().updatedNotice, hidden,
    known: !page || page.answered() || page.supported() === false, later: version => isLater(kept, version),
  };
  const shown = live(ui);
  if (!view || !(view.request || view.multi)) return false;
  if (!listsEngines(view, where)) { if (shown) ui.dismissNotices(NOTICE_KEY); return true; }
  const rows = view.target ? notesOf(ui, view.target) : [];
  if (rows === null) return true;
  const notice = restartNotice(view, { t, tfill });
  const sign = JSON.stringify([notice, rows.map(row => row.version)]);
  if (shown && shown.sign === sign) return true;
  ui.notifyEvent({
    title: notice.title, message: notice.message, kind: 'update', key: NOTICE_KEY, sticky: true, rows: notice.rows, status: notice.status, notes: rows, sign,
    actions: notice.actions.map(action => ({ ...action, raw: true, run: () => { void press(ui, action.id); } })),
  });
  return true;
}

function sync(ui) {
  if (syncEngines(ui)) return;
  const page = store();
  const prepared = readyToTell(last, {
    dialogOpen: Boolean(ui.get().updateDialogOpen), updatedNotice: ui.get().updatedNotice,
    kept: page ? page.get(LATER_KEY) : null, known: !page || page.answered() || page.supported() === false,
  });
  const shown = live(ui);
  if (!prepared) { if (shown) ui.dismissNotices(NOTICE_KEY); return; }
  const title = tfill('T-Agent {1} is ready', prepared.version);
  const brings = notesOf(ui, prepared.version);
  if (brings === null) return;
  const sign = JSON.stringify([title, brings.map(row => row.version)]);
  if (shown && shown.sign === sign && !shown.rows) return;
  const restart = prepared.restart_required !== false;
  const actions = [{ label: restart ? 'Restart now' : 'Install now', tone: 'primary', run: () => ui.actions.openUpdate && ui.actions.openUpdate(null, { apply: true }) }];
  if (restart && last.update_when_idle && last.update_when_idle.supported) actions.push({ label: 'When idle', run: () => { void whenIdle(ui); } });
  actions.push({ label: 'Later', run: () => later(prepared.version) });
  const message = tfill(restart ? 'Restart to use it. {1}' : 'Install it to use it. {1}', t(restart ? RESTART_COST : KEEPS_RUNNING));
  ui.notifyEvent({ title, message, kind: 'update', key: NOTICE_KEY, sticky: true, actions, notes: brings, sign });
}

// The engines are read while something is prepared, or a request runs, and then again every few seconds as long as the notice has something to follow.
// A server without the feature answers 404: the plain notice.
function readView(ui) {
  clearTimeout(viewTimer);
  if (!reading) {
    reading = (async () => {
      try { view = await api('GET', '/api/system/restart-all'); }
      catch { if (!view || !view.request) view = null; } // the service may be restarting: what is shown stays
      sync(ui);
      const relevant = last && last.is_update_admin && (view ? view.request || view.multi : false);
      if (relevant) viewTimer = setTimeout(() => { void readView(ui); }, VIEW_MS);
    })().finally(() => { reading = null; });
  }
  return reading;
}

// Called by the updater with every status it reads that names something prepared, or while the notice is live.
export function syncUpdateReady(ui, status) {
  if (window.top !== window || !ui.notifyEvent) return;
  last = status;
  if (!started) {
    started = true;
    let seen = '';
    ui.subscribe(() => {
      const next = `${Boolean(ui.get().updateDialogOpen)}|${ui.get().updatedNotice || ''}`;
      if (next !== seen) { seen = next; sync(ui); }
    });
    // "Later" on another device, and the first read of the shared state.
    const page = store();
    if (page) page.subscribe(() => sync(ui));
  }
  // The plain notice waits for the first look at the engines, so it is never drawn and replaced at once.
  const wanted = Boolean(status.is_update_admin && (status.prepared || status.restart_all));
  if (!wanted) { view = null; clearTimeout(viewTimer); sync(ui); return; }
  if (view) { sync(ui); if (!viewTimer && !reading) void readView(ui); return; }
  void readView(ui);
}

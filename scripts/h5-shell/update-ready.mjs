// The one notice of a downloaded update: "T-Agent {version} is ready", sticky, with Restart now, When idle and Later ("Updates are prepared in the
// background" in docs/design/update-check-and-versions.md). A chunk of its own, loaded by the updater (Update.jsx) only when the update status says
// something is prepared, or to take the notice back. Restarting is always the person's choice; nothing here runs without a press.
import { api, t, tfill } from './common.jsx';
import { LATER_KEY, NOTICE_KEY, readyToTell, withLater } from './update-ready-model.mjs';

let last = null; // the status read last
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

function sync(ui) {
  const page = store();
  const prepared = readyToTell(last, {
    dialogOpen: Boolean(ui.get().updateDialogOpen), updatedNotice: ui.get().updatedNotice,
    kept: page ? page.get(LATER_KEY) : null, known: !page || page.answered() || page.supported() === false,
  });
  const shown = live(ui);
  if (!prepared) { if (shown) ui.dismissNotices(NOTICE_KEY); return; }
  const title = tfill('T-Agent {1} is ready', prepared.version);
  if (shown && shown.title === title) return;
  const restart = prepared.restart_required !== false;
  const actions = [{ label: restart ? 'Restart now' : 'Install now', tone: 'primary', run: () => ui.actions.openUpdate && ui.actions.openUpdate(null, { apply: true }) }];
  if (restart && last.update_when_idle && last.update_when_idle.supported) actions.push({ label: 'When idle', run: () => { void whenIdle(ui); } });
  actions.push({ label: 'Later', run: () => { const kept = store(); if (kept) kept.set(LATER_KEY, withLater(kept.get(LATER_KEY), prepared.version, Date.now())); } });
  const message = t(restart
    ? 'Restart to use it. Sessions restart: agent conversations resume, but running commands and terminal history are lost.'
    : 'Install it to use it. Running sessions keep running.');
  ui.notifyEvent({ title, message, kind: 'update', key: NOTICE_KEY, sticky: true, actions });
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
  sync(ui);
}

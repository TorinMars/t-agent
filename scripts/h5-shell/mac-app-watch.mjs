// The page side of "the running T-Agent.app is not the installed one" ("Running app" in docs/design/mac-app.md; the rule is mac-app-reopen.mjs).
// Reads GET /api/system/app-info at start and again when the page learns that the service restarted (the updater's minute read, Update.jsx), while
// an automatic rebuild is running, and when a recording starts; no loop of its own. Tells the person with one notice that stays until Reopen or
// Later, and words the no-sound message of a recording for this case. Only in the Mac app on this Mac's own server.
import { LATER_KEY, NOTICE_KEY, REOPEN_TITLE, REOPEN_TEXT, QUIT_TEXT, NO_SOUND_REOPEN, isOwnServer, reopenHandler, reopenState, runningApp } from './mac-app-reopen.mjs';

const RECORDING_CHECK_MS = 10000; // a recording asks again at most this often

export function startMacAppWatch(ui, { api, t, get, set, win = window, doc = document, now = Date.now }) {
  const userAgent = win.navigator.userAgent;
  const hostname = win.location.hostname;
  if (!runningApp(userAgent) || !isOwnServer(hostname)) return null;
  let state = { needed: false, build: null };
  let building = false; // an automatic rebuild is waiting or running
  let boot = null;
  let lastCheck = 0;

  const live = () => (ui.get().notices || []).some(notice => notice.key === NOTICE_KEY);
  function raise() {
    const handler = reopenHandler(win);
    const build = state.build;
    const later = { label: 'Later', run: () => { set(LATER_KEY, build); } };
    const actions = handler ? [{ label: 'Reopen', tone: 'primary', run: () => handler.postMessage('reopen') }, later] : [later];
    const message = handler ? t(REOPEN_TEXT) : `${t(REOPEN_TEXT)} ${t(QUIT_TEXT)}`;
    ui.notifyEvent({ title: t(REOPEN_TITLE), message, kind: 'update', key: NOTICE_KEY, sticky: true, actions });
  }

  // Takes a fresh answer of app-info (also the Settings card's, so the card and the notice never disagree).
  function apply(info) {
    building = Boolean(info && info.autobuild && ['waiting', 'building'].includes(info.autobuild.state));
    const next = reopenState({ userAgent, hostname, info });
    const changed = next.build !== state.build;
    state = next;
    if (!state.needed) { ui.dismissNotices(NOTICE_KEY); return; }
    if (get(LATER_KEY) !== state.build && (changed || !live())) raise();
  }
  function check() {
    lastCheck = now();
    return api('GET', '/api/system/app-info').then(apply).catch(() => { /* an older server or offline: nothing to say */ });
  }

  // The updater's read of the update status: another boot id (the service restarted), or a rebuild that was not finished at the last read.
  function onStatus(status) {
    const id = status && status.boot_id;
    const restarted = Boolean(id && boot && id !== boot);
    if (id) boot = id;
    if (restarted || building) void check();
  }

  // A recording reads again, so that what is known is fresh when it ends without sound. The listeners run on the document in the capture phase, before
  // the input line and the page's notice take the message, and only change the sentence.
  doc.addEventListener('voice-state', event => {
    if (event.detail && event.detail.state === 'connecting' && now() - lastCheck >= RECORDING_CHECK_MS) void check();
  }, true);
  doc.addEventListener('voice-fail', event => {
    if (!event.detail || !event.detail.silent || !state.needed) return;
    event.detail.message = NO_SOUND_REOPEN;
    if (!live()) raise(); // shown again even after "Later"
  }, true);

  void check();
  return { apply, check, onStatus };
}

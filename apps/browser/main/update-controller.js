'use strict';
// What the app does about a waiting update, without Electron: when to ask, what the dialog shows, the steps of "Restart and update" and the notice
// after the restart. "Asking to restart, with progress" in docs/design/browser-app-updates.md. update-host.js gives it the window, the hand-over
// with the update service and the restart.
const RETRY_MS = 2000; // a full-screen video, or no window: ask again
const NOTICE_MS = 10 * 1000;
const START_MS = 10 * 1000; // the service answers a request at once
const SILENT_MS = 2 * 60 * 1000; // and says something while it works

// createUpdateController({ send, ownHash, view, blocked, downloads, restart, onChange, timers })
//   send(action, hash)  a request to the service: 'install', 'cancel', 'quitting'
//   ownHash             the source hash of the running app: a state that names it is nothing new
//   view                { show(model), close() }: the dialog
//   blocked()           true while a dialog may not come up (a full-screen video, no window)
//   downloads()         how many downloads run now
//   restart             { confirm(): pages with unsaved changes may be left, run({ hash, version }): quit and come back }
//   onChange()          the toolbar button, the menu item or the notice changed
// pushed(state) takes each state of the service: { state, version, source_hash, step, percent, reason }.
function createUpdateController({ send, ownHash = null, view, blocked = () => false, downloads = () => 0, restart, onChange = () => {}, timers = { setTimeout, clearTimeout } }) {
  let waiting = null; // { version, hash }
  let dialog = null; // the model on screen: { view: 'ask'|'progress'|'failed', ... }
  let notice = null; // { ok, version, reason } after a restart for an update
  let latest = null; // the service's last state
  let seenInstalling = false;
  let quitting = false;
  let retryTimer = null;
  let silentTimer = null;
  let noticeTimer = null;
  const prompted = new Set();

  const show = () => view.show({ ...dialog });
  const close = () => { timers.clearTimeout(silentTimer); dialog = null; view.close(); };
  const later = (ms, fn) => { const timer = timers.setTimeout(fn, ms); timer?.unref?.(); return timer; };

  function failed(reason) {
    timers.clearTimeout(silentTimer);
    quitting = false;
    dialog = { view: 'failed', reason: reason || 'The update stopped' };
    show();
    onChange();
  }
  function expect(ms) {
    timers.clearTimeout(silentTimer);
    silentTimer = later(ms, () => failed('T-Agent did not answer'));
  }
  function request(action) {
    try { send(action, waiting && waiting.hash); return true; } catch (error) { failed(error.message); return false; }
  }

  function open() {
    if (dialog) { show(); return; }
    if (!waiting) return;
    prompted.add(waiting.version);
    dialog = { view: 'ask', version: waiting.version, downloads: downloads() };
    show();
  }

  function prompt() {
    timers.clearTimeout(retryTimer);
    if (!waiting || dialog || prompted.has(waiting.version)) return;
    if (blocked()) { retryTimer = later(RETRY_MS, prompt); return; }
    open();
  }

  // The app quits for the update: from here nothing can be cancelled.
  async function proceed() {
    timers.clearTimeout(silentTimer);
    quitting = true;
    dialog = { view: 'progress', step: 'restarting', percent: 100, cancellable: false };
    show();
    try {
      if (!await restart.confirm()) {
        quitting = false;
        request('cancel');
        close();
        onChange();
        return;
      }
      // The question about unsaved pages can stay open for long: the service may have given up.
      if (!latest || latest.state !== 'installing') { failed(latest && latest.reason); return; }
      if (!request('quitting')) return;
      await restart.run({ hash: waiting.hash, version: waiting.version });
    } catch (error) { failed(error.message); }
  }

  return {
    pushed(state) {
      if (!state || typeof state.state !== 'string') return;
      latest = state;
      if (notice && !notice.ok && state.reason) { notice = { ...notice, reason: state.reason }; onChange(); }
      const fresh = state.source_hash && state.source_hash !== ownHash;
      if (state.state === 'ready' && fresh) waiting = { version: state.version || '', hash: state.source_hash };
      if (dialog && dialog.view === 'progress') {
        if (quitting) return;
        if (state.state === 'installing') {
          seenInstalling = true;
          if (dialog.cancelling) return;
          if (state.step === 'restarting') { void proceed(); return; }
          dialog = { view: 'progress', step: state.step, percent: state.percent || 0, cancellable: true };
          show();
          expect(SILENT_MS);
        } else if (dialog.cancelling) { close(); onChange(); }
        else if (seenInstalling || state.reason) failed(state.reason);
        return;
      }
      if (state.state === 'ready' && fresh) { onChange(); prompt(); return; }
      if (state.state !== 'installing') {
        waiting = null;
        timers.clearTimeout(retryTimer);
        if (dialog && dialog.view === 'ask') close();
      }
      onChange();
    },
    open,
    later() {
      if (!dialog || dialog.view === 'progress') return;
      close();
      onChange();
    },
    restartNow() {
      if (!dialog || dialog.view !== 'ask' || !waiting) return;
      seenInstalling = false;
      dialog = { view: 'progress', step: 'checking', percent: 0, cancellable: true };
      show();
      expect(START_MS);
      request('install');
    },
    cancel() {
      if (!dialog || dialog.view !== 'progress' || !dialog.cancellable || dialog.cancelling || quitting) return;
      dialog = { ...dialog, cancelling: true };
      show();
      expect(START_MS);
      request('cancel');
    },
    // After the restart: ok = the app now runs the version the update named.
    restarted({ ok, version }) {
      notice = { ok, version, reason: ok ? null : (latest && latest.reason) || null };
      if (ok) noticeTimer = later(NOTICE_MS, () => { notice = null; onChange(); });
      onChange();
    },
    // The failure notice of the toolbar: its reason in the dialog, and the notice goes.
    openNotice() {
      if (!notice || notice.ok) return;
      const reason = notice.reason || 'T-Agent Browser is still the old version';
      notice = null;
      dialog = { view: 'failed', reason };
      show();
      onChange();
    },
    state: () => ({ waiting: waiting ? waiting.version : null, notice: notice ? { ...notice } : null }),
    model: () => (dialog ? { ...dialog } : null),
    stop() { for (const timer of [retryTimer, silentTimer, noticeTimer]) timers.clearTimeout(timer); },
  };
}

module.exports = { createUpdateController, RETRY_MS, NOTICE_MS, START_MS, SILENT_MS };

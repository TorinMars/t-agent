// What the notice and the Update dialog say about "Restart all" ("Restart all engines together" in docs/design/update-check-and-versions.md), from the
// answer of GET /api/system/restart-all. Pure, so it is tested alone (test/restart-all-model.test.js): `words` is { t, tfill }.
import { KEEPS_RUNNING, RESTART_COST } from './update-ready-model.mjs';

const WAITING_ON = ['downloading', 'checking', 'updating', 'error'];
const LEFT_OUT = ['offline', 'unsupported'];

const names = list => list.map(row => row.name).join(', ');

// The words of one reason an engine is busy (the codes of lib/update-idle.js).
export function busyText(reasons, { t, tfill }) {
  const first = (Array.isArray(reasons) ? reasons : [])[0];
  if (!first) return t('Cannot tell whether it is idle');
  if (first.code === 'terminal_running') return first.count > 1 ? tfill('{1} terminals running', first.count) : t('1 terminal running');
  if (first.code === 'terminal_program') return t('An open program such as vim or ssh');
  if (first.code === 'recent_input') return t('Recent typing');
  return t('Cannot tell whether it is idle');
}

// Why an engine is left out or failed, from its codes.
export function reasonText(reason, { t }) {
  return t({
    TOO_OLD: 'Too old for this: update it there',
    DOCKER: 'This engine is managed by Docker. Update the image on the host',
    NO_PROCESS_MANAGER: 'Cannot restart itself: needs a process manager such as PM2',
    CHECKS_DISABLED: 'Cannot restart itself: version checks are turned off',
    DID_NOT_COME_BACK: 'It did not come back',
    UPDATE_NOT_FOUND: 'It did not find the new version',
    WORKTREE_DIRTY: 'Local uncommitted changes',
    BRANCH_DIVERGED: 'Local branch has diverged',
    NPM_INSTALLING_FAILED: 'Dependency install failed. Check the Node/npm environment',
    NODE_PTY_LOAD_FAILED: 'Terminal native module install failed',
  }[reason] || reason || 'Update failed');
}

// One engine's line: { key, name, note, state, tone }. `idleMode`: the request (or the person's next choice) waits for idle engines.
export function engineRow(row, view, words) {
  const { t, tfill } = words;
  const self = row.id === 'local';
  const idleMode = view.request?.mode === 'idle';
  const note = self ? t('This machine · last') : t('First');
  const line = (text, state, tone) => ({ key: String(row.id), name: row.name, note: text, state: t(state), tone });
  if (view.request?.failed && String(view.request.failed.id) === String(row.id)) return line(reasonText(view.request.failed.reason, words), 'Failed', 'error');
  if (row.state === 'offline') return line(t('Not in this restart'), 'Offline', 'off');
  if (row.state === 'done') return line(self ? t('This machine') : '', 'Already updated', 'done');
  if (row.state === 'dependent') return line(tfill('Waits for {1}, updated right after', view.self.name), 'Waiting', 'wait');
  if (row.state === 'unsupported') return line(reasonText(row.reason, words), 'Left out', 'off');
  if (row.state === 'failed') return line(reasonText(row.reason, words), 'Failed', 'error');
  if (row.state === 'restarting' || row.state === 'updating') return line(note, 'Restarting…', 'wait');
  if (row.state === 'downloading') return line(note, 'Downloading…', 'wait');
  if (row.state === 'checking') return line(note, 'Checking…', 'wait');
  if (row.state === 'error') return line(note, 'Not answering', 'wait');
  if (idleMode && row.restart !== false) {
    if (row.idle === 'old') return line(t('Too old to tell when it is idle'), 'Left out', 'off');
    if (row.idle !== true) return line(busyText(row.busy, words), 'Busy', 'wait');
    return line(self ? t('This machine · idle') : t('Idle'), 'Ready', 'ready');
  }
  return line(note, 'Ready', 'ready');
}

// The notice: { title, message, rows, status, actions: [{ id, label, detail?, tone? }] }. `hidden` is the person's own "Hide" of a running request.
export function restartNotice(view, words) {
  const { t, tfill } = words;
  const { self, engines } = view;
  const request = view.request;
  const all = [self, ...engines];
  const rows = all.map(row => engineRow(row, view, words));
  const title = tfill('T-Agent {1} is ready', view.target || '');
  const restarts = all.some(row => row.state === 'ready' && row.restart !== false) || all.some(row => ['downloading', 'checking', 'restarting', 'dependent'].includes(row.state));
  const notice = { title, message: t(restarts ? RESTART_COST : KEEPS_RUNNING), rows, status: '', actions: [] };
  const others = engines.filter(row => row.state !== 'done');
  const leftOut = others.filter(row => LEFT_OUT.includes(row.state));
  const taking = others.filter(row => !LEFT_OUT.includes(row.state) && row.state !== 'failed');
  const action = (id, label, detail, tone) => ({ id, label, ...(detail ? { detail } : {}), ...(tone ? { tone } : {}) });
  const onlyThis = () => (self.state === 'ready' && taking.length ? [action('only', t('Only this one'), t('Some features may not work until the others restart'))] : []);

  if (!request) {
    const online = !taking.length;
    const first = taking.filter(row => row.state !== 'dependent');
    const coming = taking.filter(row => ['downloading', 'checking'].includes(row.state));
    const after = taking.filter(row => row.state === 'dependent');
    let detail;
    if (online) detail = tfill('Only {1} needs a restart; {2} is told when online', self.name, names(leftOut));
    else if (coming.length) detail = tfill('{1} restarts when its download is done', names(coming));
    else if (self.state !== 'ready') detail = tfill('Only {1} restarts', names(first));
    else if (after.length && !first.length) detail = tfill('{1} first, then {2} is updated', self.name, names(after));
    else detail = tfill('{1} together: {2} first, {3} last', first.length + 1, names(first), self.name);
    notice.actions = [
      action('all', online ? t('Restart online engines') : t('Restart all'), detail, 'primary'),
      ...(restarts ? [action('idle', t('When all idle'), leftOut.length ? tfill('{1} is not included', names(leftOut)) : '')] : []),
      ...(online ? [] : onlyThis()),
      action('later', t('Later')),
    ];
    return notice;
  }

  const waitingOn = all.filter(row => WAITING_ON.includes(row.state));
  if (request.phase === 'waiting') {
    if (request.mode === 'idle') {
      notice.message = tfill('Restarts all together about {1} minutes after every engine is idle.', view.quiet_minutes);
      const busy = all.filter(row => row.state === 'ready' && row.restart !== false && row.idle !== true && row.idle !== 'old');
      notice.status = waitingOn.length ? tfill('Waiting for {1} to download it.', names(waitingOn)) : busy.length ? tfill('Waiting for {1} to be idle.', names(busy)) : t('Every engine is idle; restarting soon.');
      notice.actions = [action('now', t('Restart all now'), t('Interrupts running commands'), 'primary'), action('cancel', t('Cancel waiting')), action('hide', t('Hide'))];
    } else {
      notice.status = waitingOn.length ? tfill('Noted: restarts together once {1} has downloaded it.', names(waitingOn)) : t('Noted: restarting soon.');
      notice.actions = [action('cancel', t('Cancel Restart all'), '', 'primary'), ...onlyThis(), action('hide', t('Hide'))];
    }
    return notice;
  }
  if (request.phase === 'stopped') {
    const failed = request.failed || {};
    const mine = String(failed.id) === 'local';
    notice.status = mine ? tfill('{1} did not update: {2}', failed.name, reasonText(failed.reason, words)) : tfill('{1} failed: {2}. {3} was not restarted.', failed.name, reasonText(failed.reason, words), self.name);
    notice.actions = [
      ...(!mine && self.state === 'ready' ? [action('anyway', tfill('Restart {1} anyway', self.name), '', 'primary')] : []),
      action('cancel', t('Cancel Restart all')),
    ];
    return notice;
  }
  const going = all.filter(row => row.state === 'restarting' || row.state === 'updating');
  const dependents = engines.filter(row => (request.dependents || []).includes(row.id));
  notice.status = request.phase === 'dependents' ? tfill('Updating {1}…', names(dependents)) : going.length ? tfill('Restarting {1}…', names(going)) : t('Restarting…');
  notice.actions = [action('hide', t('Hide'))];
  return notice;
}

// Whether the notice lists the engines: an administrator, not over the Update dialog or the "Updated to v…" capsule, and either a request of this engine
// or other engines that have something to do. "Later" covers it like the plain notice; a request shows whatever was answered before.
export function listsEngines(view, page) {
  if (!view || !view.is_update_admin || page.dialogOpen || page.updatedNotice === 'pending') return false;
  if (view.request) return page.hidden !== `${view.request.mode}|${view.request.phase}`;
  if (!view.multi || !view.target || !page.known) return false;
  // A version that needs no restart installs by itself (services/update-manager.js): nothing to ask for.
  const todo = [view.self, ...view.engines].some(row => ['ready', 'downloading', 'dependent'].includes(row.state) && row.restart !== false);
  return todo && !page.later(view.target);
}

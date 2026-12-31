import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import CircularProgress from '@mui/material/CircularProgress';
import Typography from '@mui/material/Typography';
import { api, t, tfill, Pill, keep } from './common.jsx';
import { errorLabel as engineErrorLabel } from './engine-errors.mjs';
import { readLinks } from './service-links-read.mjs';
import { checkFailureKind, checkFailureText, lastCheckedText, withinLimit } from './update-check-failure.mjs';
import { blockedText, mainErrorText } from './update-source-text.mjs';
import { KEEPS_RUNNING, RESTART_COST } from './update-ready-model.mjs';
import { reasonText } from './restart-all-model.mjs';
import { HIT_44, TOUCH, PRESS } from './theme.mjs';

// "Also update" in the Update dialog (Update.jsx): the connected services (the rows of /api/remote-servers) updated together with this machine.
// Each is checked when the dialog opens (`POST /api/remote-servers/:id/check-update`, all at once, apart from this machine's check). A service with an
// update gets a checkbox, ticked when it is a linked service (`remote_server_id` of /api/service-links) and not ticked for a plain remote Engine. Every
// other service stays in the list, greyed, with the reason and no checkbox: offline, up to date, a Docker install, blocked, or an error.
// "Restart all now" (`start()`: this machine and the ticked services, the others first) and "Update all" (`startAll`: every engine with an update, once
// all are ready and idle) both ask this machine's server to restart them together (`POST /api/system/restart-all`; "Restart all engines together" in
// docs/design/update-check-and-versions.md). The request lives there, so closing the dialog changes nothing; while it is open each row follows it.
// The list also has this machine's row (`here`), in name order.
// A check that fails ends the row's "Checking…" with a line that says whether GitHub could be reached from that engine, and a "Try again" button that checks that
// engine alone (`retry`); the versions and "Update available" of its last good result stay ("A check that fails" in docs/design/update-check-and-versions.md).
// The page also stops waiting for the answer of a check after CHECK_WAIT_MS, so no row can stay on "Checking…" for ever.
// "Update now" / "Restart now" of one row (`now`): a row that waits for idle sessions, a restart that is left, or (while this machine has no update of its own) an
// update that is available. It asks once, then starts that engine at once (`apply-update`, or `restart-update` for code already on disk).

const WAIT_MS = 12 * 60_000;
const CHECK_WAIT_MS = 160_000; // a little more than the 150 s the server waits for an engine's check
const POLL_MS = 2000;
const IDLE_POLL_MS = 5000; // "Update all": an engine may wait for idle terminals for hours, so its row reads less often (and only while the dialog is open)
const LOCAL = 'local';
// Why an engine cannot update by itself: the codes of POST .../update-when-idle.
const UNSUPPORTED_WHY = { NO_PROCESS_MANAGER: 'Needs a process manager such as PM2 to restart the service', CHECKS_DISABLED: 'Version checks are turned off on this service' };
// The words of the row's button and of its question, by what a press does.
const NOW = {
  update: { button: 'Update now', title: 'Update {1} now?' },
  install: { button: 'Install now', title: 'Install the update on {1} now?' },
  restart: { button: 'Restart now', title: 'Restart {1} now?' },
};
// The codes of a service that does not answer (remote-client.js, the service-link tunnel): "Offline" says it better than the technical text.
const OFFLINE = /^(REMOTE_CONNECTION_FAILED|REMOTE_TIMEOUT|TUNNEL_(CLOSED|CONNECT_FAILED|DROPPED|STOPPED|REPLACED))$/;
const failedReason = error => {
  const code = (error && error.message) || '';
  if (OFFLINE.test(code)) return 'Offline';
  return engineErrorLabel(code);
};
const statusError = status => mainErrorText(status.error, status.source_engine, tfill)
  || `${t(engineErrorLabel(status.error))}${status.error_details ? `: ${status.error_details}` : ''}`;
const versionOf = status => (status && (status.local_version || (status.local_manifest && status.local_manifest.app_version))) || '';

// How many terminals the engine says are running (the idle reasons of `blocked_by` / `waiting_for`); 0 when it does not say.
const runningTerminals = reasons => Number(((Array.isArray(reasons) ? reasons : []).find(reason => reason && reason.code === 'terminal_running') || {}).count) || 0;

// The row for the answer of check-update.
export function classify(status) {
  const current = versionOf(status);
  const target = (status && status.remote_version) || '';
  const base = { current, target };
  if (!status) return { ...base, phase: 'unavailable', reason: 'Check failed' };
  if (status.status === 'available') {
    if (status.install_type === 'docker') return { ...base, phase: 'unavailable', reason: 'This engine is managed by Docker. Update the image on the host' };
    const blocked = status.update_when_idle && status.update_when_idle.blocked_by;
    // Downloaded ahead: what is left for it to do, a restart or (a frontend-only version) only the install.
    const downloaded = status.prepared && status.prepared.version === target ? (status.prepared.restart_required === false ? 'install' : 'restart') : null;
    const keeps = status.restart_required === false;
    return { ...base, phase: 'ready', ...(downloaded ? { downloaded } : {}), ...(blocked && blocked.length ? { blocked } : {}), keeps, busyCount: runningTerminals(blocked) };
  }
  if (status.status === 'current') return { ...base, phase: 'unavailable', reason: 'Up to date' };
  if (status.status === 'local_newer') return { ...base, phase: 'unavailable', reason: 'Current version is newer' };
  if (status.status === 'updating') return { ...base, phase: 'unavailable', reason: 'Already updating' };
  if (status.status === 'restart_pending') return { ...base, phase: 'unavailable', reason: 'Service restart needed' };
  const kind = status.status === 'failed' ? checkFailureKind(status.error) : null;
  if (kind) return checkFailedRow(base, kind, status);
  if (status.status === 'blocked' || status.status === 'failed') return { ...base, phase: 'unavailable', reason: status.error ? statusError(status) : status.status === 'blocked' ? 'Update blocked' : 'Check failed' };
  return { ...base, phase: 'unavailable', reason: 'Check failed' };
}

// The row of an engine whose check failed. `status` is what the engine kept of its last good result, when it sent it.
function checkFailedRow(base, kind, status) {
  const good = (status && status.last_good_status) || '';
  return {
    ...base, phase: 'check_failed', kind, available: good === 'available', checkedAt: (status && status.last_checked_at) || null,
    current: base.current || versionOf(status), target: base.target || (status && status.remote_version) || '',
  };
}
// A check that ended with an error of the request: the engine's own code (a 502 with the code), or no answer in time.
function failedCheckRow(error) {
  const code = (error && error.message) || '';
  const kind = checkFailureKind(code);
  const left = error && error.data && error.data.status;
  if (kind) return checkFailedRow({ current: '', target: '' }, kind, left);
  if (left && /^UPDATE_MAIN_/.test(code)) return { phase: 'unavailable', reason: statusError(left), checked: false };
  return { phase: 'unavailable', reason: failedReason(error), checked: false };
}

// "Update all": the row of an engine that was asked to update when idle, from its update-status; null when it was not asked (or nothing is left).
// `describe(idle)` is the Update dialog's line for an engine that waits for idle sessions ("Waiting: 1 terminal running", "Will update at about 14:20"), already translated.
export function idleProgress(status, target, describe) {
  if (!status) return null;
  if (status.status === 'blocked' || status.status === 'failed') return { phase: 'failed', reason: status.error ? statusError(status) : 'Remote engine update failed' };
  // Code that waits for a restart is on disk already, so its version is the target before the restart: not done yet.
  if (target && versionOf(status) === target && status.status !== 'updating' && status.status !== 'restart_pending') return { phase: 'done', current: target };
  // `update_when_idle` of this version; an engine on the previous version still reports the same answer as `auto_update` (its switch is ignored here).
  const auto = status.update_when_idle || status.auto_update || {};
  if (status.status === 'updating' || auto.state === 'applying') return { phase: 'updating', message: 'Engine updating…' };
  if (!auto.requested) return null;
  if (auto.state === 'gave_up') return { phase: 'failed', line: describe(auto) || t('Update stopped for this version') };
  return { phase: 'waiting', line: describe(auto) || t('Waiting for the service to be idle'), restart: auto.action === 'restart', busyCount: runningTerminals(auto.waiting_for) };
}
// The row of an engine of this machine's "Restart all" request, from the answer of GET /api/system/restart-all. `describe` words what a busy engine
// waits for.
export function restartProgress(engine, view, describe) {
  const failed = view.request && view.request.failed;
  if (failed && String(failed.id) === String(engine.id)) return { phase: 'failed', reason: reasonText(failed.reason, { t }) };
  const idleMode = view.request && view.request.mode === 'idle';
  const waiting = line => ({ phase: 'waiting', line, restart: false });
  switch (engine.state) {
    case 'done': return { phase: 'done', current: engine.version };
    case 'restarting': return { phase: 'updating', message: 'Engine restarting…' };
    case 'updating': return { phase: 'updating', message: 'Engine updating…' };
    case 'dependent': return { phase: 'held', current: engine.version, target: view.target, after: view.self.name };
    case 'offline': return { phase: 'unavailable', reason: 'Offline' };
    case 'unsupported': case 'failed': return { phase: 'failed', reason: reasonText(engine.reason, { t }) };
    case 'downloading': return waiting(t('Downloading in the background'));
    case 'checking': return waiting(t('Checking…'));
    case 'error': return waiting(t('Not answering'));
    default:
      if (!idleMode || engine.restart === false) return waiting(t('Waiting for the other engines'));
      if (engine.idle === 'old') return { phase: 'failed', reason: 'Too old to tell when it is idle' };
      if (engine.idle === true) return waiting(t('Idle, waiting for the other engines'));
      return { ...waiting((describe && describe({ state: 'waiting', waiting_for: engine.busy })) || t('Waiting for the service to be idle')), busyCount: runningTerminals(engine.busy) };
  }
}

// The state of the list. `rows` is null until the list was read, and [] when there is no other service. `open`: the dialog is open (the rows of
// "Update all" read their engine only then). `local`: this machine's row after "Update all", or null while it shows the dialog's own check.
export function useLinkedUpdates(open = true, describe = () => '') {
  const [rows, setRows] = useState(null);
  const [local, setLocal] = useState(null);
  const shown = useRef(open);
  shown.current = open;
  const describeRef = useRef(describe);
  describeRef.current = describe;
  const generation = useRef(0); // a new reading of the list ends everything the previous one started
  const timers = useRef(new Set());
  const alive = useRef(true);
  const taken = useRef(new Set()); // engines a row button took over: their wait for idle sessions is not followed any more
  const asking = useRef(new Set()); // one question and one start at a time for each engine
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  useEffect(() => () => { alive.current = false; for (const timer of timers.current) clearTimeout(timer); }, []);
  const later = (run, ms) => { const timer = setTimeout(() => { timers.current.delete(timer); run(); }, ms); timers.current.add(timer); };
  const setRow = (gen, id, change) => {
    if (!alive.current || gen !== generation.current) return;
    setRows(all => (all ? all.map(row => (row.id === id ? { ...row, ...(typeof change === 'function' ? change(row) : change) } : row)) : all));
  };

  const load = async () => {
    generation.current += 1;
    const gen = generation.current;
    for (const timer of timers.current) clearTimeout(timer);
    timers.current.clear();
    taken.current.clear();
    setRows(null);
    setLocal(null);
    const [servers, links] = await Promise.all([api('GET', '/api/remote-servers').catch(() => null), readLinks().catch(() => null)]);
    if (!alive.current || gen !== generation.current) return;
    const list = Array.isArray(servers) ? servers.filter(server => server && server.id !== undefined && server.id !== null) : [];
    const linked = new Set((links || []).filter(link => link.state !== 'revoked').map(link => link.remote_server_id));
    setRows(list.map(server => ({ id: server.id, name: server.name || `#${server.id}`, instance_id: server.instance_id || null, linked: linked.has(server.id), phase: 'checking', checked: false })));
    await Promise.all(list.map(server => checkOne(gen, server.id)));
    // A request made before (here, on another page or in the notice) is followed.
    const view = await api('GET', '/api/system/restart-all').catch(() => null);
    if (view && view.request && alive.current && gen === generation.current) { applyView(gen, view); followRestart(gen); }
  };

  // Puts the request's progress on the rows it is about; `ids`: only those (null: every engine of the request).
  const applyView = (gen, view) => {
    if (!alive.current || gen !== generation.current) return;
    const describe = describeRef.current;
    const change = engine => (taken.current.has(engine.id) ? null : restartProgress(engine, view, describe));
    for (const engine of view.engines) {
      if (!view.request && engine.state !== 'done') continue;
      const next = change(engine);
      if (next) setRow(gen, engine.id, row => (row.phase === 'ready' && !view.request ? {} : { ...next, checked: false }));
    }
    if (view.request || view.self.state === 'done') {
      const next = view.request ? restartProgress({ ...view.self, id: 'local' }, view, describe) : { phase: 'done', current: view.self.version };
      setLocal(previous => (previous || view.request ? { ...previous, ...next } : previous));
    }
  };

  // Follows this machine's request while the dialog is open, until there is none.
  const following = useRef(0);
  const followRestart = gen => {
    if (following.current === gen) return;
    following.current = gen;
    const poll = async () => {
      if (!alive.current || gen !== generation.current) return;
      if (shown.current) {
        const view = await api('GET', '/api/system/restart-all').catch(() => null); // the service may be restarting
        if (!alive.current || gen !== generation.current) return;
        if (view) applyView(gen, view);
        if (view && (!view.request || view.request.phase === 'stopped')) { following.current = 0; return; }
      }
      later(poll, POLL_MS);
    };
    later(poll, POLL_MS);
  };

  // One engine's check; its row ends in "ready", "unavailable" or "check_failed" whatever the answer (or the lack of it).
  const checkOne = async (gen, id) => {
    try {
      const status = await withinLimit(api('POST', `/api/remote-servers/${id}/check-update`, {}), CHECK_WAIT_MS);
      const row = classify(status);
      // Asked to update when idle before (here or on another device): the row shows how far it is, from the engine's own state.
      // Only a restart is left: the code is on disk. `restart_now`: the engine can be asked to restart for it at once.
      const restartOnly = Boolean(status && status.status === 'restart_pending');
      const target = restartOnly ? row.current : row.target;
      const asked = row.phase === 'ready' || restartOnly ? idleProgress(status, target, describeRef.current) : null;
      const extra = restartOnly ? { target, restartNow: Boolean(status.restart_now), ...(status.restart_now ? { phase: 'restart' } : {}) } : { restartNow: Boolean(status && status.restart_now) };
      setRow(gen, id, previous => ({ ...row, ...extra, ...(asked || {}), checked: row.phase === 'ready' && !asked && previous.linked }));
      if (asked && asked.phase === 'waiting') followIdle(gen, id, target);
    } catch (error) {
      setRow(gen, id, failedCheckRow(error));
    }
  };

  // "Try again" of a row whose check failed: that engine alone is checked again.
  const retry = id => {
    const gen = generation.current;
    setRow(gen, id, { phase: 'checking', kind: null, available: false, checked: false });
    void checkOne(gen, id);
  };

  const toggle = (id, checked) => setRows(all => all.map(row => (row.id === id && row.phase === 'ready' ? { ...row, checked } : row)));

  // Follows one service after its update was accepted, like the remote update of Engines.jsx.
  const follow = (gen, row, restart = false) => {
    const deadline = Date.now() + WAIT_MS;
    const poll = async () => {
      if (!alive.current || gen !== generation.current) return;
      try {
        const status = await api('GET', `/api/remote-servers/${row.id}/update-status`);
        if (status.status === 'blocked' || status.status === 'failed') { setRow(gen, row.id, { phase: 'failed', reason: status.error ? statusError(status) : 'Remote engine update failed' }); return; }
        // A restart that could not run leaves the engine waiting for it, with the reason.
        if (restart && status.status === 'restart_pending' && status.error) { setRow(gen, row.id, { phase: 'failed', reason: statusError(status) }); return; }
        if (versionOf(status) === row.target && status.status !== 'updating' && status.status !== 'restart_pending') { setRow(gen, row.id, { phase: 'done', current: row.target }); return; }
        setRow(gen, row.id, { phase: 'updating', message: status.stage === 'restarting' ? 'Engine restarting…' : 'Engine updating…' });
      } catch {
        setRow(gen, row.id, { phase: 'updating', message: 'Engine is offline for now, waiting for it to restart…' });
      }
      if (Date.now() >= deadline) { setRow(gen, row.id, { phase: 'timeout', reason: 'Timed out waiting for the engine to recover' }); return; }
      later(poll, POLL_MS);
    };
    later(poll, 1000);
  };

  // "Update all": follows an engine that updates when idle, every 5 s while the dialog is open, until it reports the new version or fails.
  const followIdle = (gen, id, target) => {
    const poll = async () => {
      if (!alive.current || gen !== generation.current || taken.current.has(id)) return;
      if (shown.current) {
        let next;
        try {
          const status = await api('GET', id === LOCAL ? '/api/system/update-status' : `/api/remote-servers/${id}/update-status`);
          // The request is gone and a restart is still left: not "Updated to".
          next = idleProgress(status, target, describeRef.current)
            || (status.status === 'restart_pending' ? { phase: 'unavailable', reason: 'Service restart needed' } : { phase: 'done', current: versionOf(status) || target });
        } catch {
          next = { phase: 'updating', message: 'Engine is offline for now, waiting for it to restart…' };
        }
        if (!alive.current || gen !== generation.current || taken.current.has(id)) return;
        if (id === LOCAL) setLocal(previous => ({ ...previous, ...next })); else setRow(gen, id, next);
        if (next.phase === 'done' || next.phase === 'failed' || next.phase === 'unavailable') return;
      }
      later(poll, IDLE_POLL_MS);
    };
    later(poll, IDLE_POLL_MS);
  };

  // Asks this machine to restart the engines together (`mode` 'idle' or 'now') and follows it. `chosen`: the rows it is about; `here`: this machine
  // has an update of its own. Resolves true once the request was taken (it never throws).
  const restartAll = async ({ mode, chosen, here }) => {
    const gen = generation.current;
    const ids = new Set(chosen.map(row => row.id));
    // The linked engines take part unless left unticked; other engines only when chosen.
    const add = chosen.filter(row => !row.linked).map(row => row.id);
    const skip = mode === 'now' ? (rows || []).filter(row => row.linked && row.phase === 'ready' && !ids.has(row.id)).map(row => row.id) : [];
    setRows(all => (all || []).map(row => (ids.has(row.id) ? { ...row, phase: 'asking', checked: false } : row)));
    if (here) setLocal({ phase: 'asking', target: here.target });
    try {
      const view = await api('POST', '/api/system/restart-all', { confirm: true, mode, add, skip });
      if (!alive.current || gen !== generation.current) return true;
      applyView(gen, view);
      if (!view.request) {
        for (const row of chosen) setRow(gen, row.id, previous => (previous.phase === 'asking' ? { phase: 'unavailable', reason: 'Up to date' } : {}));
        if (here) setLocal(null);
      } else followRestart(gen);
      return true;
    } catch (error) {
      if (!alive.current || gen !== generation.current) return false;
      const failed = { phase: 'failed', reason: `${t('Update did not start')}: ${t(failedReason(error))}` };
      for (const row of chosen) setRow(gen, row.id, failed);
      if (here) setLocal(previous => ({ ...previous, ...failed }));
      return false;
    }
  };

  // "Update all": every engine with an update (`here`: this machine's { target } when it has one and this person may update it).
  const startAll = ({ here }) => restartAll({ mode: 'idle', here, chosen: (rows || []).filter(row => row.phase === 'ready' && !row.note) });

  // "Restart all now": this machine and the ticked services, at once, the others first.
  const start = ({ here }) => restartAll({ mode: 'now', here, chosen: (rows || []).filter(row => row.phase === 'ready' && row.checked) });

  // "Update now" / "Restart now" of one row, after the question `confirm(row, kind)`. `choose`: see nowKind. It never throws.
  const now = async (id, choose, confirm) => {
    if (asking.current.has(id)) return;
    const gen = generation.current;
    const find = () => (rowsRef.current || []).find(row => row.id === id);
    const first = find();
    const kind = first && nowKind(first, choose);
    if (!kind) return;
    asking.current.add(id);
    try {
      if (!await confirm(first, kind)) return;
      // The row may have moved on while the question was open (the engine updated by itself).
      const row = find();
      if (!alive.current || gen !== generation.current || !row || !nowKind(row, choose)) return;
      const restart = row.phase === 'restart' || Boolean(row.restart);
      taken.current.add(id); // an idle request that is still open ends with this update or restart
      setRow(gen, id, { phase: 'starting', checked: false, line: null, note: null }); // the line of the wait goes with it
      try {
        await api('POST', `/api/remote-servers/${id}/${restart ? 'restart-update' : 'apply-update'}`, {});
        setRow(gen, id, { phase: 'accepted' });
        follow(gen, row, restart);
      } catch (error) {
        const why = UNSUPPORTED_WHY[error && error.message] || failedReason(error);
        setRow(gen, id, { phase: 'failed', reason: `${t(restart ? 'Restart did not start' : 'Update did not start')}: ${t(why)}` });
      }
    } finally {
      asking.current.delete(id);
    }
  };

  const selected = (rows || []).filter(row => row.phase === 'ready' && row.checked).length;
  // Engines "Update all" would ask: the other ones here (this machine is the dialog's to count).
  const updatable = (rows || []).filter(row => row.phase === 'ready' && !row.note).length;
  return { rows, local, load, retry, toggle, start, startAll, now, selected, updatable };
}

// What the row's own button does: 'update', 'install', 'restart', or null for no button. `choose`: this machine has an update, so a row with an update available
// has the checkbox of the dialog's "Update now" instead.
export function nowKind(row, choose) {
  const downloaded = row.downloaded === 'restart' ? 'restart' : row.downloaded === 'install' ? 'install' : 'update';
  if (row.phase === 'restart') return 'restart';
  if (row.phase === 'waiting') return row.restart ? (row.restartNow ? 'restart' : null) : downloaded;
  if (row.phase === 'ready' && !choose) return downloaded;
  return null;
}

// The question before a row's button starts: what it costs, and how many terminals run there when the engine said so.
export function nowQuestion(row, kind) {
  const keeps = !row.restart && row.phase !== 'restart' && row.keeps;
  const count = keeps ? 0 : row.busyCount || 0;
  return {
    title: tfill(NOW[kind].title, keep(row.name)),
    body: [t(keeps ? KEEPS_RUNNING : RESTART_COST), count === 1 ? t('1 terminal is running there now.') : count > 1 ? tfill('{1} terminals are running there now.', count) : ''],
    confirmLabel: t(NOW[kind].button),
    destructive: !keeps,
  };
}

// The text of a row after "Update now".
function progressText(row) {
  if (row.phase === 'starting') return t('Starting the remote update…');
  if (row.phase === 'accepted') return t('Update accepted');
  if (row.phase === 'updating') return t(row.message || 'Engine updating…');
  if (row.phase === 'asking') return t('Asking it to update when idle…');
  if (row.phase === 'waiting') return row.line;
  if (row.phase === 'done') return t(`Updated to ${row.current || row.target}`);
  if (row.phase === 'held') return [`${row.current} → ${row.target}`, tfill('Waits for {1} to update first', keep(row.after))].join(' · ');
  if (row.line) return row.line;
  if (row.phase === 'restart') return [t(row.reason), row.current].filter(Boolean).join(' · ');
  return t(row.reason || 'Remote engine update failed');
}
const BOX = 44; // the checkbox and the spinner take the same room, so every name lines up

// The pill at the right of a row (as in Settings → Connection): what the engine's version is, before anything was started.
function pillOf(row) {
  if (row.phase === 'check_failed') return row.available ? { tone: 'warning', label: 'Update available' } : null; // the last good result stays
  // One chip for one state: a version that is downloaded already says what is left to do instead of "Update available".
  if (row.phase === 'ready') return { tone: 'warning', label: row.downloaded === 'restart' ? 'Ready to restart' : row.downloaded === 'install' ? 'Ready to install' : 'Update available' };
  if (row.phase === 'unavailable' && row.reason === 'Up to date') return { tone: 'success', label: 'Up to date' };
  if (row.phase === 'done') return { tone: 'success', label: 'Up to date' };
  return null;
}

// `choose`: the checkbox of "Update now" (only while this machine has an update of its own to take the others along).
function LinkedRow({ row, locked, choose, onToggle, onRetry, onNow }) {
  const inputId = `h5-update-linked-${row.id}`;
  const greyed = row.phase === 'unavailable';
  const versions = row.current && row.target && row.current !== row.target ? `${row.current} → ${row.target}` : row.current || '';
  const action = onNow ? nowKind(row, choose) : null;
  const pill = action && row.phase === 'ready' ? null : pillOf(row); // the button says it, and a phone has no room for both
  const failed = row.phase === 'check_failed';
  // The last good result of an engine whose check failed: its versions and the time of that check.
  const last = failed ? [versions, lastCheckedText(row.checkedAt, tfill)].filter(Boolean).join(' · ') : '';
  const line = failed ? checkFailureText(row.kind, row.name, tfill)
    : row.phase === 'checking' ? t('Checking…')
    : row.phase === 'ready' ? [versions, row.note ? t(row.note) : blockedText(row.blocked, tfill)].filter(Boolean).join(' · ')
      : greyed ? [pill ? '' : t(row.reason), row.current].filter(Boolean).join(' · ') // the pill already says "Up to date"
        : progressText(row);
  const tone = row.phase === 'done' ? 'success.main' : row.phase === 'failed' || row.phase === 'timeout' || failed ? 'error' : 'text.secondary';
  const busy = row.phase === 'checking' || row.phase === 'starting' || row.phase === 'accepted' || row.phase === 'updating' || row.phase === 'asking' || row.phase === 'waiting';
  const box = row.phase === 'ready' && choose;
  return (
    <Box
      component="li" className="h5-update-linked-row" data-engine={row.id} data-state={row.phase} data-linked={row.linked ? 'true' : 'false'}
      sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minHeight: BOX, ml: '-10px', color: greyed ? 'text.disabled' : 'text.primary' }}
    >
      <Box sx={{ width: BOX, flex: `0 0 ${BOX}px`, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        {box ? (
          <Checkbox checked={row.checked} disabled={locked} onChange={event => onToggle(row.id, event.target.checked)} slotProps={{ input: { id: inputId, className: 'h5-update-linked-check' } }} />
        ) : busy ? <CircularProgress size={18} aria-hidden="true" /> : null}
      </Box>
      <Box component={box ? 'label' : 'div'} htmlFor={box ? inputId : undefined} sx={{ flex: '1 1 auto', minWidth: 0, py: 0.5, cursor: box ? 'pointer' : 'default', borderRadius: 1, ...(box && !locked ? PRESS : null) }}>
        <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 0.75, minWidth: 0 }}>
          <Box component="span" className="h5-update-linked-name" translate="no" title={row.name} sx={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>{row.name}</Box>
          {row.linked ? <Typography component="span" variant="caption" color={greyed ? 'text.disabled' : 'text.secondary'} sx={{ flexShrink: 0 }}>{t('Linked')}</Typography> : null}
        </Box>
        <Typography className="h5-update-linked-state" variant="body2" color={greyed ? 'text.disabled' : tone} sx={{ overflowWrap: 'anywhere' }} translate={row.phase === 'ready' && !row.note && !row.blocked ? 'no' : undefined}>{line}</Typography>
        {last ? <Typography className="h5-update-linked-last" variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{last}</Typography> : null}
      </Box>
      {failed && onRetry ? <Button className="h5-update-linked-retry" size="small" onClick={() => onRetry(row.id)} sx={{ flexShrink: 0 }}>{t('Try again')}</Button> : null}
      {action ? <Button className="h5-update-linked-now" size="small" disabled={locked} onClick={() => onNow(row.id)} sx={{ flexShrink: 0, [TOUCH]: HIT_44 }}>{t(NOW[action].button)}</Button> : null}
      {pill ? <Pill className="h5-update-linked-pill" tone={pill.tone} label={t(pill.label)} sx={{ flexShrink: 0, ml: 1 }} /> : null}
    </Box>
  );
}

// This machine's row: from the dialog's own check (`here.status`) until "Update all" asked it (`local` of the hook).
function localRow(here, local) {
  const status = here.status || {};
  const base = { id: LOCAL, name: here.name, linked: false, current: status.local_version || '', target: status.remote_version || '' };
  if (local) return { ...base, ...local };
  if (here.updating) return { ...base, phase: 'updating', message: 'Updating…' };
  if (!here.status && here.error) return { ...base, phase: 'check_failed', kind: here.error, available: false }; // the check failed and left no state: never "Checking…" for ever
  if (!here.status) return { ...base, phase: 'checking' };
  const asked = status.status === 'available' ? idleProgress(status, base.target, here.describe || (() => '')) : null;
  if (asked) return { ...base, ...asked };
  // The main engine has a newer version than it gives this engine: not "Up to date" (mainAhead of update-source-text.mjs).
  if (here.pending) return { ...base, phase: 'checking' };
  if (here.waiting) return { ...base, phase: 'held', target: here.waiting.version, after: here.waiting.name };
  const row = classify(status);
  return { ...base, ...row, current: base.current, target: base.target };
}

// The list in the dialog; nothing when there is no other service. `here`: { name, status, updating, describe, waiting, pending } of this machine, drawn in name order.
// `choose`: the rows of services with an update have the checkbox of "Update now". `ui`: asks the question of a row's own button.
export function LinkedList({ linked, locked, here = null, choose = true, ui }) {
  const { rows, toggle, retry, now } = linked;
  if (!rows || !rows.length) return null;
  const all = here ? [...rows, localRow(here, linked.local)].sort((a, b) => String(a.name).localeCompare(String(b.name))) : rows;
  const onNow = id => void now(id, choose, (row, kind) => ui.confirm(nowQuestion(row, kind)));
  return (
    <Box id="h5-update-linked" component="section" aria-labelledby="h5-update-linked-title" sx={{ mt: 1.5, pt: 1, borderTop: 1, borderColor: 'divider' }}>
      <Typography id="h5-update-linked-title" variant="subtitle2" component="h3" sx={{ m: 0 }}>{t(here ? 'Engines' : 'Also update')}</Typography>
      <Box component="ul" aria-live="polite" sx={{ listStyle: 'none', m: 0, p: 0 }}>
        {all.map(row => <LinkedRow key={row.id} row={row} locked={locked} choose={choose && row.id !== LOCAL} onToggle={toggle} onRetry={row.id === LOCAL ? null : retry} onNow={row.id === LOCAL ? null : onNow} />)}
      </Box>
    </Box>
  );
}

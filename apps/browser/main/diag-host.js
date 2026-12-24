'use strict';
// The Electron side of the diagnostics of T-Agent Browser ("Diagnostics" in docs/design/browser-app-diagnostics.md): it listens where errors
// appear and hands them to diag-recorder.js, which scrubs, counts and keeps them until the engine has them. It only listens: no listener here
// changes what the browser does. What it does not listen to is not recorded: the pages of web sites, the content scripts of extensions (their
// lines belong to the site's page), and the log, info and debug lines of anything. The person's debug log (debug-log-host.js) is told of what is
// recorded here and, only while it is on, of more lines (setSink); those stay on this computer and never enter this record.
const path = require('node:path');
const { createRecorder, createUploader } = require('./diag-recorder');
const { cleanEvent } = require('./diag-scrub');

const UI_DIR = path.join(__dirname, '..', 'ui');
const SNAPSHOT_MS = 15_000;
const SERVICE_WORKER_LEVELS = Object.freeze({ 2: 'warning', 3: 'error' });
const WORKER_DEBUG_LEVELS = Object.freeze({ 0: 'debug', 1: 'info' }); // only for the debug log
const EXTENSION = /^chrome-extension:\/\/([a-p]{32})(\/|$)/;

// Where the lines of a web contents come from: 'ui' (the browser's windows and own pages), 'extension:<id>', or null (a web page: not ours).
function sourceOfUrl(url, uiDir = UI_DIR) {
  const value = String(url || '');
  if (value.startsWith('tagent-browser:')) return 'ui';
  const extension = EXTENSION.exec(value);
  if (extension) return `extension:${extension[1]}`;
  if (value.startsWith('file:')) {
    try { return require('node:url').fileURLToPath(value.split(/[?#]/)[0]).startsWith(`${uiDir}${path.sep}`) ? 'ui' : null; } catch { return null; }
  }
  return null;
}

// The argument facts of one call of an extension: fixed words only.
function shapeOfCall(extensionId, details) {
  if (!details || typeof details !== 'object' || Array.isArray(details)) return null;
  const shape = {};
  for (const key of ['type', 'state']) if (typeof details[key] === 'string') shape[key] = details[key];
  for (const key of ['focused', 'incognito']) if (typeof details[key] === 'boolean') shape[key] = details[key];
  if (Array.isArray(details.reasons)) shape.reasons = details.reasons.filter(item => typeof item === 'string').slice(0, 3).join(',');
  const address = Array.isArray(details.url) ? details.url[0] : details.url;
  if (typeof address === 'string' && address) {
    const found = EXTENSION.exec(address);
    if (found) shape.url = found[1] === extensionId ? 'own page' : 'another extension';
    else if (/^[a-z][a-z0-9+.-]*:/i.test(address)) shape.url = /^https?:/i.test(address) ? 'web' : address.split(':')[0].toLowerCase();
    else shape.url = 'own page';
  } else if ('url' in details) shape.url = 'none';
  return shape;
}

// What changed between two looks at the installed extensions: { events: [{ id, name, version, message, failed? }], next }. The first look says
// nothing but the extensions that fail to load.
function lifeEvents(before, list) {
  const next = {};
  const events = [];
  for (const entry of list) {
    if (!entry || typeof entry.id !== 'string') continue;
    next[entry.key] = { id: entry.id, name: entry.name, version: entry.version, enabled: entry.enabled === true, error: entry.error || null };
    const old = before ? before[entry.key] : null;
    const about = { id: entry.id, name: entry.name, version: entry.version };
    if (before && !old) events.push({ ...about, message: 'installed' });
    else if (old && old.version !== entry.version) events.push({ ...about, message: `updated from ${old.version}` });
    else if (old && old.enabled !== (entry.enabled === true)) events.push({ ...about, message: entry.enabled ? 'enabled' : 'disabled' });
    if (entry.error && (!old || old.error !== entry.error)) events.push({ ...about, message: `failed to load: ${entry.error}`, failed: true });
  }
  if (before) for (const [key, old] of Object.entries(before)) if (!next[key]) events.push({ id: old.id, name: old.name, version: old.version, message: 'removed' });
  return { events, next };
}

function createDiagnostics({ app, fs = require('node:fs'), userData, enabled = true, version, processRef = process, uiDir = UI_DIR, limits, log = console }) {
  const recorder = createRecorder({
    fs, dir: userData, enabled, limits,
    versions: { app: version || app.getVersion(), electron: processRef.versions.electron, chrome: processRef.versions.chrome },
  });
  let session = null;
  let extensionHost = null;
  let uploader = null;
  let snapshotTimer = null;
  let snapshotSoon = null;

  // Nothing here may throw into the browser: a diagnostic that fails is lost, the browser goes on.
  const safe = fn => (...args) => { try { fn(...args); } catch (error) { log.warn(`Diagnostics: ${error && error.message}`); } };

  const extensionOf = id => {
    try {
      const found = session && (session.extensions || session).getExtension(id);
      if (found) return { name: found.name, version: found.version };
    } catch { /* not loaded */ }
    const known = Object.values(recorder.known() || {}).find(entry => entry.id === id);
    return known ? { name: known.name, version: known.version } : {};
  };
  let sink = null; // the debug log, while it is on
  const record = safe(event => {
    const id = /^extension:(.*)$/.exec(event.source || '');
    const whole = id ? { ...event, ext: event.ext || extensionOf(id[1]) } : event;
    recorder.record(whole);
    // Each occurrence, also while nothing is recorded for the engine; scrubbed by the same function.
    const at = new Date().toISOString();
    const cleaned = sink && cleanEvent({ ...whole, id: '0'.repeat(16), t: at });
    if (cleaned) sink.event(cleaned);
  });

  // ---- The main process ----
  const described = error => ({ message: error && error.message ? `${error.name || 'Error'}: ${error.message}` : String(error), detail: error && error.stack ? String(error.stack) : undefined });
  const onException = safe((error, origin) => {
    record({ kind: 'main-error', source: 'main', level: 'error', ...described(error), api: origin === 'unhandledRejection' ? 'process.unhandledRejection' : 'process.uncaughtException' });
    recorder.save(); // the process may end now
  });
  const onRejection = safe(reason => {
    log.warn('Unhandled rejection:', reason); // a listener takes over Node's own warning
    record({ kind: 'main-error', source: 'main', level: 'error', ...described(reason), api: 'process.unhandledRejection' });
  });

  // ---- Windows, pages and processes ----
  const onContents = safe((_event, contents) => {
    contents.on('console-message', safe(details => {
      const level = details.level;
      const serious = level === 'warning' || level === 'error';
      if (!serious && !sink) return;
      const url = contents.getURL();
      const source = sourceOfUrl(url, uiDir);
      const extension = Boolean(source) && source.startsWith('extension:');
      if (sink && !serious && extension) sink.extensionLine(source, level, details.message, extensionOf(source.slice('extension:'.length)));
      if (sink && serious && !source && /^https?:/i.test(url)) sink.pageLine(url, level, details.message);
      if (!serious || !source) return;
      const uncaught = level === 'error' && /^Uncaught/.test(details.message);
      record({
        kind: extension ? (uncaught ? 'ext-error' : 'ext-console') : 'console', source, level, message: details.message,
        detail: details.sourceId ? `${details.sourceId}:${details.lineNumber}` : undefined,
      });
    }));
    contents.on('preload-error', safe((_preload, preloadPath, error) => {
      record({ kind: 'preload-error', source: 'main', level: 'error', message: `Unable to load preload script ${path.basename(String(preloadPath))}: ${error && error.message}`, detail: error && error.stack });
    }));
  });
  const onRenderGone = safe((_event, contents, details) => {
    if (!details || details.reason === 'clean-exit') return;
    let source = null;
    try { source = sourceOfUrl(contents.getURL(), uiDir); } catch { source = null; }
    record({ kind: 'render-gone', source: source || 'main', level: 'error', message: `The process of ${source ? 'a browser or extension page' : 'a web page'} ended: ${details.reason} (exit code ${details.exitCode})` });
  });
  const onChildGone = safe((_event, details) => {
    if (!details || details.reason === 'clean-exit') return;
    record({ kind: 'render-gone', source: 'main', level: 'error', message: `A ${details.type} process ended: ${details.reason} (exit code ${details.exitCode})` });
  });

  // ---- The extensions' background workers ----
  const workers = new Map(); // versionId -> extension id
  const idOfScope = scope => { const found = EXTENSION.exec(String(scope || '')); return found ? found[1] : null; };
  const workerId = (versionId, sourceUrl) => {
    if (workers.has(versionId)) return workers.get(versionId);
    let id = null;
    try { id = idOfScope(session.serviceWorkers.getInfoFromVersionID(versionId).scope); } catch { id = null; }
    return id || idOfScope(sourceUrl);
  };
  const onWorkerLine = safe((_event, details) => {
    const level = SERVICE_WORKER_LEVELS[details.level];
    if (!level) {
      const quiet = sink && WORKER_DEBUG_LEVELS[details.level];
      const owner = quiet && workerId(details.versionId, details.sourceUrl);
      if (owner) sink.extensionLine(`extension:${owner}`, quiet, details.message, extensionOf(owner));
      return;
    }
    const id = workerId(details.versionId, details.sourceUrl);
    if (!id) return; // a web site's own worker
    const uncaught = level === 'error' && /^Uncaught/.test(details.message);
    record({ kind: uncaught ? 'ext-error' : 'ext-console', source: `extension:${id}`, level, message: details.message, detail: details.sourceUrl ? `${details.sourceUrl}:${details.lineNumber}` : undefined });
  });
  const onWorkerStatus = safe(({ runningStatus, versionId }) => {
    if (runningStatus === 'starting') {
      let id = null;
      try { id = idOfScope(session.serviceWorkers.getWorkerFromVersionID(versionId).scope); } catch { id = null; }
      if (id) workers.set(versionId, id);
      return;
    }
    if (runningStatus !== 'running' && runningStatus !== 'stopped') return;
    const id = workerId(versionId);
    if (!id) return;
    record({ kind: 'ext-life', source: `extension:${id}`, level: 'info', message: runningStatus === 'running' ? 'background started' : 'background stopped' });
    if (runningStatus === 'stopped') workers.delete(versionId);
  });

  // ---- Installed, updated, enabled, disabled, removed, failed to load ----
  let seen = null; // the last look, for the debug log while the record is off
  const look = safe(() => {
    if (!extensionHost || (!recorder.isEnabled() && !sink)) return;
    const before = recorder.isEnabled() ? recorder.known() : seen;
    const { events, next } = lifeEvents(before, extensionHost.state().extensions);
    seen = next;
    if (JSON.stringify(before) !== JSON.stringify(next)) recorder.setKnown(next);
    for (const item of events) record({ kind: 'ext-life', source: `extension:${item.id}`, level: item.failed ? 'error' : 'info', message: item.message, ext: { name: item.name, version: item.version } });
  });
  const lookSoon = () => {
    clearTimeout(snapshotSoon);
    snapshotSoon = setTimeout(look, 300);
    if (snapshotSoon.unref) snapshotSoon.unref();
  };

  // One failed or unsupported call of an extension.
  function apiCall(extensionId, api, details, error) {
    if (!/^[a-p]{32}$/.test(String(extensionId))) return;
    record({ kind: 'ext-api', source: `extension:${extensionId}`, level: 'error', api, shape: shapeOfCall(extensionId, details), message: String((error && error.message) || error || 'The call failed') });
  }

  processRef.on('uncaughtExceptionMonitor', onException);
  processRef.on('unhandledRejection', onRejection);
  app.on('web-contents-created', onContents);
  app.on('render-process-gone', onRenderGone);
  app.on('child-process-gone', onChildGone);

  return {
    recorder,
    record,
    apiCall,
    // { event(cleaned), extensionLine(source, level, message, ext), pageLine(url, level, message) } or null: the debug log.
    setSink(next) { sink = next; },
    // The profile session: the lines and the life of the extensions' workers.
    watchSession(target) {
      session = target;
      session.serviceWorkers.on('console-message', onWorkerLine);
      session.serviceWorkers.on('running-status-changed', onWorkerStatus);
      for (const name of ['extension-loaded', 'extension-unloaded', 'extension-ready']) (session.extensions || session).on(name, lookSoon);
    },
    // The extension host of extensions.js: its list is looked at now, on every load or unload and every 15 s.
    watchExtensions(host) {
      extensionHost = host;
      this.watchRouter(host.router?.());
      look();
      clearInterval(snapshotTimer);
      snapshotTimer = setInterval(look, SNAPSHOT_MS);
      if (snapshotTimer.unref) snapshotTimer.unref();
    },
    // The router of the extension library: a call of chrome.* it could not answer, with the name of the call and the fixed facts of its first
    // argument. The answer and the error go on to the extension unchanged.
    watchRouter(router) {
      const original = router && router.onExtensionMessage;
      if (typeof original !== 'function') return;
      router.onExtensionMessage = async function watched(event, extensionId, handlerName, ...args) {
        try { return await original.call(this, event, extensionId, handlerName, ...args); } catch (error) {
          apiCall(extensionId, `chrome.${handlerName}`, args[0], error);
          throw error;
        }
      };
    },
    // The sending: over the bridge of this app's engine (bridge-host.js).
    connect(bridge) {
      uploader = createUploader({
        recorder,
        online: () => bridge.isOnline(),
        // Events recorded from now on name the engine; the engine stamps every upload with its own id as well.
        send: events => { recorder.setEngine(bridge.engineId()); return bridge.upload(events); },
      });
      uploader.start();
    },
    setEnabled(value) {
      recorder.setEnabled(value);
      if (value) { uploader?.reset(); look(); }
    },
    tick: () => (uploader ? uploader.tick() : Promise.resolve(false)),
    stop() {
      clearInterval(snapshotTimer);
      clearTimeout(snapshotSoon);
      uploader?.stop();
      recorder.save();
    },
  };
}

module.exports = { createDiagnostics, sourceOfUrl, shapeOfCall, lifeEvents };

'use strict';
// The Electron side of the debug log ("The debug log" in docs/design/browser-app-diagnostics.md): while the person's switch is on it writes what
// the diagnostics record, the console lines of extensions at every level, warnings and errors of pages and of the main process, and the passkey
// requests of pages (webauthn-preload.js, registered only then). Everything stays in the local files (debug-log.js); nothing here is uploaded.
// It turns itself off after 24 hours.
const path = require('node:path');
const util = require('node:util');
const { PASSKEY_CHANNEL } = require('./ipc-surface');
const { scrubUrl } = require('./diag-scrub');
const { createDebugLogFiles } = require('./debug-log');
const { shapeObservation, passkeyLine } = require('./webauthn-shape');

const PRELOAD_ID = 'ta-passkeys';
const LIFE_MS = 24 * 3_600_000;
const CHECK_MS = 60_000;
const COPIED = 200;
const PASSKEYS_PER_MINUTE = 60; // a page that calls in a loop does not push everything else out

const nameOf = (id, ext) => [ext?.name || id, ext?.version].filter(Boolean).join(' ');
const extensionId = source => /^extension:(.*)$/.exec(source || '')?.[1] || null;

// The line of one event of the diagnostics: who, the call and its arguments, the message.
function eventText(event) {
  const id = extensionId(event.source);
  const who = id ? `${nameOf(id, event.ext)}` : event.source;
  const shape = event.shape ? ` (${Object.entries(event.shape).map(([key, value]) => `${key}=${value}`).join(', ')})` : '';
  return `${who}${event.level ? ` ${event.level}` : ''}${event.api ? ` ${event.api}${shape}` : ''}: ${event.message || ''}${event.detail ? ` @ ${String(event.detail).split('\n').slice(0, 4).join(' ')}` : ''}`;
}

// createDebugLog({ electron, session, browser, userData, settings, saveSettings, diagnostics, headless, changed })
//   settings   the app's settings object; `debugLog` is { enabled, since }
//   changed    () => the Settings page asks for the state again (the log turned itself off)
//   clipboard, shell   what Copy and Show in Finder act on (a test hands in stand-ins)
// Returns { apply, copy, show, path, stop }.
function createDebugLog({ electron, clipboard = electron.clipboard, shell = electron.shell, session, browser, userData, settings, saveSettings, diagnostics, headless = false, changed = () => {}, fs = require('node:fs'), now = Date.now, timers = { setTimeout, clearTimeout, setInterval, clearInterval }, consoleRef = console, limits }) {
  const { ipcMain } = electron;
  const files = createDebugLogFiles({ fs, userData, now, timers, limits });
  let running = false;
  let ticker = null;
  let stamps = [];
  let wrapped = [];

  const write = (kind, text) => { if (running) files.write(kind, text); };
  const sink = {
    event: event => write(event.kind, eventText(event)),
    extensionLine: (source, level, message, ext) => write('ext-log', `${nameOf(extensionId(source), ext)} ${level}: ${message}`),
    pageLine: (url, level, message) => write('page', `${scrubUrl(url)} ${level}: ${message}`),
  };

  // The main process's own warnings and errors: written, then printed as before.
  function watchConsole() {
    for (const level of ['warn', 'error']) {
      const original = consoleRef[level];
      const replacement = function (...args) {
        try { write('main', `${level}: ${util.format(...args)}`); } catch { /* printed all the same */ }
        return original.apply(this, args);
      };
      consoleRef[level] = replacement;
      wrapped.push([level, replacement, original]);
    }
  }
  function unwatchConsole() {
    for (const [level, replacement, original] of wrapped) if (consoleRef[level] === replacement) consoleRef[level] = original;
    wrapped = [];
  }

  function start() {
    running = true;
    files.roll();
    write('log', 'debug log on');
    watchConsole();
    diagnostics.setSink(sink);
    session.registerPreloadScript({ id: PRELOAD_ID, type: 'frame', filePath: path.join(__dirname, 'webauthn-preload.js') });
    ticker = timers.setInterval(check, CHECK_MS);
    if (ticker && ticker.unref) ticker.unref();
  }
  function end() {
    running = false;
    timers.clearInterval(ticker);
    ticker = null;
    unwatchConsole();
    diagnostics.setSink(null);
    session.unregisterPreloadScript(PRELOAD_ID);
  }

  // Makes what runs agree with the setting: on, off, or off because 24 hours are over. Called at start, on every change and every minute.
  function apply() {
    const wanted = settings.debugLog;
    if (wanted.enabled) {
      const since = wanted.since || now();
      if (now() - since >= LIFE_MS) {
        settings.debugLog = { enabled: false, since: 0 };
        try { saveSettings(settings); } catch { /* asked again at the next start */ }
        changed();
      } else if (since !== wanted.since) {
        settings.debugLog = { enabled: true, since };
        try { saveSettings(settings); } catch { /* the 24 hours count from this start */ }
      }
    } else if (wanted.since) {
      settings.debugLog = { enabled: false, since: 0 };
      try { saveSettings(settings); } catch { /* harmless */ }
    }
    if (settings.debugLog.enabled) { if (!running) start(); return; }
    if (running) end();
    files.remove(); // switched off: the files go, also ones an earlier run left
  }
  function check() {
    apply();
    if (running) files.roll();
  }

  ipcMain.on(PASSKEY_CHANNEL, (event, seen) => {
    try {
      if (!running || event.sender.session !== session || !event.senderFrame || event.senderFrame !== event.sender.mainFrame) return;
      if (![...browser.allShells()].some(each => each.tabs.ownsContents(event.sender))) return;
      const url = event.senderFrame.url;
      if (!/^https?:/i.test(url)) return;
      stamps = stamps.filter(time => now() - time < 60_000);
      if (stamps.length >= PASSKEYS_PER_MINUTE) return;
      const request = shapeObservation(seen, url);
      if (!request) return;
      stamps.push(now());
      write('webauthn', passkeyLine(request));
    } catch (error) { consoleRef.warn(`Debug log: ${error && error.message}`); }
  });

  apply();
  return {
    apply,
    path: () => files.current,
    // The person's buttons on the Settings page.
    copy() {
      if (!running) return 0;
      const lines = files.tail(COPIED);
      if (lines.length) clipboard.writeText(`${lines.join('\n')}\n`);
      return lines.length;
    },
    show() {
      if (!running) return;
      files.flush();
      if (!headless) shell.showItemInFolder(files.current);
    },
    stop() {
      timers.clearInterval(ticker);
      files.flush();
    },
  };
}

module.exports = { PRELOAD_ID, LIFE_MS, createDebugLog, eventText };

'use strict';
// The files of the debug log ("The debug log" in docs/design/browser-app-diagnostics.md): `current.log` holds the lines of this clock hour,
// `previous.log` those of the hour before (or what `current.log` held when it grew past `maxBytes`). Lines are buffered and appended together; a
// failure to write loses lines and nothing else. Every line goes through the scrub rules. No Electron here.
const path = require('node:path');
const { scrubText } = require('./diag-scrub');

const DIR = 'debug-log';
const CURRENT = 'current.log';
const PREVIOUS = 'previous.log';
const HOUR_MS = 3_600_000;
const DEFAULTS = Object.freeze({ maxBytes: 5 * 1024 * 1024, line: 1000, flushMs: 500, bufferBytes: 64 * 1024 });

function createDebugLogFiles({ fs, userData, now = Date.now, timers = { setTimeout, clearTimeout }, limits = {} }) {
  const max = { ...DEFAULTS, ...limits };
  const dir = path.join(userData, DIR);
  const current = path.join(dir, CURRENT);
  const previous = path.join(dir, PREVIOUS);
  const hourOf = ms => Math.floor(ms / HOUR_MS);
  let buffer = '';
  let timer = null;
  let hour = null; // the hour of the lines of current.log and of the buffer

  const stat = file => { try { return fs.statSync(file); } catch { return null; } };
  const drop = file => { try { fs.rmSync(file, { force: true }); } catch { /* nothing to remove */ } };
  const move = () => { try { fs.renameSync(current, previous); } catch { drop(previous); } };

  function flush() {
    timers.clearTimeout(timer);
    timer = null;
    if (!buffer) return;
    const text = buffer;
    buffer = '';
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.chmodSync(dir, 0o700);
      const size = stat(current)?.size || 0;
      if (size && size + Buffer.byteLength(text) > max.maxBytes) move();
      fs.appendFileSync(current, text, { mode: 0o600 });
    } catch { /* these lines are lost, the browser goes on */ }
  }

  // At a new hour current.log becomes previous.log; anything older than the hour before is removed.
  function roll() {
    const present = hourOf(now());
    if (hour === null) {
      const found = stat(current);
      hour = found ? hourOf(found.mtimeMs) : present;
    }
    if (hour !== present) {
      flush();
      if (present - hour === 1 && stat(current)) move(); else { drop(current); drop(previous); }
      hour = present;
    }
    const old = stat(previous);
    if (old && present - hourOf(old.mtimeMs) > 1) drop(previous);
  }

  function write(kind, text) {
    try {
      roll();
      const clean = scrubText(String(text ?? ''), max.line).replace(/\s+/g, ' ').trim();
      buffer += `${new Date(now()).toISOString()} ${kind} ${clean}\n`;
      if (buffer.length >= max.bufferBytes) flush();
      else if (!timer) {
        timer = timers.setTimeout(flush, max.flushMs);
        if (timer && timer.unref) timer.unref();
      }
    } catch { /* never into the caller */ }
  }

  // The last `count` lines, the oldest first.
  function tail(count) {
    roll();
    flush();
    const text = [previous, current].map(file => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } }).join('');
    return text.split('\n').filter(Boolean).slice(-count);
  }

  function remove() {
    timers.clearTimeout(timer);
    timer = null;
    buffer = '';
    hour = null;
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* nothing to remove */ }
  }

  return { dir, current, previous, write, flush, roll, tail, remove };
}

module.exports = { DIR, CURRENT, PREVIOUS, DEFAULTS, createDebugLogFiles };

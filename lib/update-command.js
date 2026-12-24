const { execFile } = require('child_process');

function redact(value) {
  return String(value)
    .replace(/(https?:\/\/)[^\s/@]+(?::[^\s/@]*)?@/gi, '$1[redacted]@')
    .replace(/((?:token|password|_authToken|authorization)\s*[=:]\s*)[^\s]+/gi, '$1[redacted]');
}

// Recent update log lines; the UI uses them to scroll the update progress like a terminal. Only the latest lines are kept in memory.
const MAX_LOG_LINES = 300;
const MAX_LOG_LINE = 400;
let recent = [];
function recentLog() { return recent.map(entry => ({ ...entry })); }
function clearLog() { recent = []; }

// Two places. Every line goes to the in-memory buffer above, which the Update dialog reads. The service log (stdout, the PM2 log) gets a line
// unless `print` is false: stage starts and ends, durations, warnings and errors are printed; the progress chatter of a command is not (see printable).
function logUpdate(stage, message, { print = true } = {}) {
  const text = redact(message);
  const at = new Date().toISOString();
  if (print) console.log(`[update] ${at} [${stage}] ${text}`);
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.trim()) continue;
    recent.push({ at, stage, text: line.slice(0, MAX_LOG_LINE) });
  }
  if (recent.length > MAX_LOG_LINES) recent = recent.slice(-MAX_LOG_LINES);
}

// Whether one output line of a command belongs in the service log: only a warning or an error does. npm names the level at the start of its lines,
// and that decides alone ("npm http fetch GET 200 .../error-ex" is not an error); `npm ci` at the http level prints such a line for every download,
// about 660 of them, and they were two thirds of a PM2 log. Other output is judged by its words. What is left out is still in the buffer, and the
// last lines of a command that fails are in its "Failed after" line.
const NPM_LEVEL = /^npm\s+([a-z]+!?)(?=\s|$)/i;
const NPM_PRINTED_LEVELS = new Set(['warn', 'error', 'err!']);
const NOTABLE_WORDS = /\b(?:warn(?:ing)?|err(?:or)?|fail(?:ed|ure)?|fatal)\b/i;
function printable(line) {
  const text = String(line).trim();
  const npm = NPM_LEVEL.exec(text);
  if (npm) return NPM_PRINTED_LEVELS.has(npm[1].toLowerCase());
  return NOTABLE_WORDS.test(text);
}

// `quiet` is for a command that runs all the time with nothing to report (the Git commands of the periodic version check): its start and its end
// stay out of the service log, a failure is always printed. `streamOutput` records the output line by line while the command runs (and hands each
// line to onOutput, for the progress text); only the lines that printable() accepts reach the service log.
// `silent` is for the commands of a background download: nothing in either place, not even a failure (its caller says so in one line with a code), so the
// update log the page reads never gets the ref or a temporary path of it.
function runUpdateCommand(file, args, options, { stage, errorCode, streamOutput = false, onOutput, quiet = false, silent = false } = {}) {
  const started = Date.now();
  let unprinted = 0;
  if (!silent) logUpdate(stage, `Started: ${file} ${args.join(' ')}`, { print: !quiet });
  return new Promise((resolve, reject) => {
    const flushers = [];
    const child = execFile(file, args, options, (error, stdout, stderr) => {
      flushers.forEach(flush => flush());
      const elapsed = Date.now() - started;
      if (error) {
        const wrapped = new Error(errorCode);
        wrapped.details = redact([
          `code=${error.code ?? 'unknown'} signal=${error.signal || 'none'} killed=${Boolean(error.killed)}`,
          error.message, stderr, stdout,
        ].filter(Boolean).join('\n')).slice(-2000);
        if (!silent) logUpdate(stage, `Failed after ${elapsed}ms: ${wrapped.details}`);
        reject(wrapped);
      } else {
        // The count says that there was more than what the service log shows.
        if (!silent) logUpdate(stage, `Finished in ${elapsed}ms${unprinted ? ` (${unprinted} progress ${unprinted === 1 ? 'line' : 'lines'} not printed)` : ''}`, { print: !quiet });
        resolve(String(stdout).trim());
      }
    });
    if (streamOutput) {
      const record = (name, line) => {
        const print = printable(line);
        if (!print) unprinted += 1;
        logUpdate(stage, `${name}: ${line}`, { print });
        if (onOutput) onOutput(redact(line.trim()));
      };
      for (const [name, stream] of [['stdout', child.stdout], ['stderr', child.stderr]]) {
        let pending = '';
        const flush = () => {
          if (pending.trim()) record(name, pending);
          pending = '';
        };
        flushers.push(flush);
        stream?.setEncoding('utf8');
        stream?.on('data', chunk => {
          pending += chunk;
          const lines = pending.split(/[\r\n]+/);
          pending = lines.pop();
          for (const line of lines) if (line.trim()) record(name, line);
        });
      }
    }
  });
}

function formatDuration(ms) {
  const seconds = Math.floor(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)} min ${seconds % 60}s`;
}

// Progress text shown in the UI: elapsed time + the latest output line; when there is no output for a long time it says so, so it does not look hung.
const QUIET_WARNING_MS = 30_000;
function formatProgress(label, elapsedMs, lastLine, quietMs) {
  let text = `${label} · elapsed ${formatDuration(elapsedMs)}`;
  if (lastLine) text += ` · ${String(lastLine).slice(0, 100)}`;
  if (quietMs >= QUIET_WARNING_MS) text += ` (no output for ${formatDuration(quietMs)}; the network may be down or it may be compiling)`;
  else if (!lastLine) text += ' · waiting for output';
  return text;
}

// Long-running child command: periodically hand progress to report, and stop the timer once the command ends (success or failure).
// run(onOutput) returns the command's Promise and calls onOutput(line) for every output line.
function runWithProgress(label, run, report, { intervalMs = 2000 } = {}) {
  const started = Date.now();
  let lastLine = '';
  let lastOutputAt = started;
  const tick = () => report(formatProgress(label, Date.now() - started, lastLine, Date.now() - lastOutputAt));
  tick();
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  return Promise.resolve(run(line => { lastLine = line; lastOutputAt = Date.now(); })).finally(() => clearInterval(timer));
}

module.exports = { recentLog, clearLog, logUpdate, printable, runUpdateCommand, runWithProgress, formatProgress };

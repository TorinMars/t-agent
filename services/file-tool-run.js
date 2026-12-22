// Runs one request of the editor's file tools in scripts/file-tools-child.js: its own process (as the terminal user when the service drops), so a long
// search or a slow regular expression neither runs as root nor holds the server. The child writes JSON lines: { item } for each result as it is
// found, then { done } or { error, status }. It is killed at its time limit plus a margin; the items before that are kept.
const path = require('node:path');
const { failure } = require('./file-content');
const { dropUser, cleanEnv, run } = require('./file-run');

const CHILD_SCRIPT = path.join(__dirname, '..', 'scripts', 'file-tools-child.js');
const MARGIN_MS = 2000;
const MAX_OUTPUT_BYTES = 24 * 1024 * 1024;

// -> { items, done } (`done` is null when the child was stopped before it finished).
async function runTool(request, { timeMs, signal, user = dropUser() } = {}) {
  const result = await run(process.execPath, [CHILD_SCRIPT], {
    env: cleanEnv(user, { LANG: 'en_US.UTF-8' }), user, input: JSON.stringify(request), timeoutMs: timeMs + MARGIN_MS, maxBytes: MAX_OUTPUT_BYTES, signal,
  });
  if (result.error) throw failure('FILE_OPERATION_FAILED', 500, result.error);
  const items = [];
  let done = null;
  for (const line of result.stdout.toString('utf8').split('\n')) {
    if (!line) continue;
    let message;
    try { message = JSON.parse(line); } catch { continue; } // the last line of a killed child
    if (message.error) throw failure(String(message.error), Number(message.status) || 500);
    if (message.item) items.push(message.item);
    if (message.done) done = message.done;
  }
  if (!done && !result.timedOut && !result.aborted) throw failure('FILE_OPERATION_FAILED', 500);
  return { items, done };
}

module.exports = { CHILD_SCRIPT, runTool };

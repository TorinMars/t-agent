// Delivering what was said over a tile of the Recent row, and the capsules that say how it went ("Recent row" in docs/design/session-switcher.md). The
// session takes it through the message service (routes/session-voice.js), which waits for a busy one; the page follows the run until it ends, so a message
// that never arrives is said too.
import { runReason } from './attention-assignees-model.mjs';

export const VOICE_ROUTE = '/api/session-voice';
export const TEXT_LIMIT = 4000; // the message service's limit
const FOLLOW_WAIT = 20; // seconds of one long poll
const RETRY_MS = 5000;

// -> true when the server took the message. `say`: { t, tfill, keep, errorText } of common.jsx.
export async function sendSpoken({ api, ui, say, target, name, text, pause = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  const { t, tfill, keep, errorText } = say;
  const failed = run => ui.notify(`${tfill('Not sent to {1}', keep(name))}: ${t(runReason(run))}`, 'error');
  const sent = () => ui.notify(tfill('Sent to {1}', keep(name)), 'success');
  let run;
  try { run = await api('POST', `${VOICE_ROUTE}/send`, { target, text: text.slice(0, TEXT_LIMIT) }); } catch (error) { ui.notify(errorText(error), 'error'); return false; }
  if (run.state === 'sent') { sent(); return true; }
  if (run.state !== 'waiting') { failed(run); return true; }
  ui.notify(tfill('{1} is busy: it gets the message when it is free', keep(name)), 'info');
  for (;;) {
    let next = null;
    try { next = await api('GET', `${VOICE_ROUTE}/runs/${encodeURIComponent(run.run_id)}?wait=${FOLLOW_WAIT}`); } catch (error) {
      if (error && error.status === 404) return true; // the server restarted or forgot the run: nothing more can be said about it
      await pause(RETRY_MS);
      continue;
    }
    if (next.state === 'waiting') continue;
    if (next.state === 'sent') sent(); else failed(next);
    return true;
  }
}

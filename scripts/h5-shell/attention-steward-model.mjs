// The pure rules of the steward of T-Attention (docs/design/attention-steward.md, "The page"): the key the desk selects it with, its tile's state, its state
// in words, the row of the daily brief and the engine its session is on. No DOM and no requests (test/attention-steward-model.test.js);
// attention-steward-feed.mjs asks the server, AttentionSteward.jsx draws.
export const STEWARD = 'steward'; // what the desk's selection holds for it (no task has this key)
export const BRIEF_REF = 'steward:brief'; // the `external_ref` of the daily brief's scheduled task
export const BRIEF_TIME = '09:00';
// The permission modes of its session the person can choose (the server's list), in the chat's own words. No plan mode: its wake-ups could never act.
export const PERMISSIONS = Object.freeze([['default', 'Default'], ['acceptEdits', 'Accept edits'], ['auto', 'Auto'], ['bypassPermissions', 'Skip permissions']]);
export const FULL = 'bypassPermissions';
export const BLOCKED_WORDS = Object.freeze({ root: 'Claude Code does not skip permissions when it runs as root', disabled: 'Skipping permissions is turned off in this computer\u2019s Claude settings' });

// What the steward may approve for the person ("Approving for the person" in docs/design/attention-steward.md): the server's levels, and what each
// does in one sentence.
export const APPROVAL_LEVELS = Object.freeze([['off', 'Off'], ['safe', 'Reading and tests'], ['most', 'All but what always asks me']]);
export const APPROVAL_WORDS = Object.freeze({
  off: 'The steward approves nothing: every request asks you.',
  safe: 'It may allow reading in the session\u2019s folder and commands that read, test or build.',
  most: 'It may allow anything that is not on the list of what always asks you, on its own judgement.',
});
// The line of a decision: { words, detail, raw }. `raw`: the detail is the request's or the steward's own words.
export function approvalWords({ decision, tool, command, reason } = {}) {
  if (decision === 'allow') return { words: 'The steward allowed:', detail: [tool, command].filter(Boolean).join(' '), raw: true };
  if (decision === 'leave') return reason ? { words: 'The steward left it to you:', detail: reason, raw: false } : { words: 'The steward left it to you', detail: '', raw: false };
  return { words: 'The steward did not decide in time', detail: '', raw: false };
}

// A message T-Agent made of the person's words to the steward: its header line, then the words. -> { text, voice } without the line, or null for any
// other message (lib/steward-rules.js writes the lines; a line it writes for a wake-up of its own is not hidden).
const HEADERS = [
  [/^\[T-Attention: the user said this by voice; your answer is read aloud\.\]$/, () => true],
  [/^\[T-Attention: the user asks about task #\d+ ".*"( by voice; your answer is read aloud)?\. Answer with: t-attention note \d+ "<your answer>", and say it here too\.\]$/, match => Boolean(match[1])],
  [/^\[T-Attention: the user gave this to "Auto"(, tag ".*")?\. File it: decide whose it is and whether it continues an open task\.\]$/, () => false],
];
export function personWords(message) {
  const value = String(message || '');
  const cut = value.indexOf('\n');
  if (cut < 0 || !value.startsWith('[T-Attention: the user ')) return null;
  const line = value.slice(0, cut).trim();
  for (const [form, voice] of HEADERS) {
    const match = form.exec(line);
    if (match) return { text: value.slice(cut + 1).trim(), voice: voice(match) };
  }
  return null;
}

// Whether something can be given to it now ("Auto", a question about a task).
export const canAsk = steward => Boolean(steward && steward.set_up && steward.enabled && steward.state !== 'missing');

// The row of Planned that is its daily brief: its click opens the steward's settings.
export const isBrief = item => Boolean(item) && item.external_ref === BRIEF_REF;

// The tile and the header: { look, word, dim }. `look` as the border of a session's state (session-look.mjs), `word` English. `found`: what the page knows of
// its session (map-session-links.mjs `resolve`), which is newer than the state of the last answer of GET /api/attention/steward. `asking`: the
// conversation on this page shows a request that waits for the person.
export function stewardLook(steward, found = null, asking = false) {
  if (!steward) return { look: null, word: 'loading', dim: false };
  if (!steward.set_up) return { look: null, word: 'not set up', dim: false };
  if (steward.state === 'missing') return { look: 'off', word: 'session not found', dim: true };
  const session = found && found.state === 'ok' ? found.item : null;
  const state = session ? (session.activity === 'needs' ? 'waiting' : session.activity === 'working' ? 'working' : session.running ? 'idle' : 'stopped') : steward.state;
  if (asking || state === 'waiting') return { look: 'need', word: 'needs you', dim: false };
  if (state === 'working') return { look: 'run', word: 'working', dim: false };
  if (state === 'stopped') return { look: 'off', word: 'stopped', dim: false };
  return { look: 'open', word: 'idle', dim: false };
}

// The page's source key and task list base of the engine that holds the session, or null when this page does not know it.
export function chatBaseOf(session, sources) {
  if (!session) return null;
  const source = (Array.isArray(sources) ? sources : []).find(entry => entry && entry.instanceId === session.instance);
  if (!source) return null;
  const tasks = source.key === 'local' ? '/api/tasks' : `/api/remote-servers/${String(source.key).replace(/^remote:/, '')}/tasks`;
  return { sourceKey: source.key, base: `${tasks}/${encodeURIComponent(session.task)}/terminals/${encodeURIComponent(session.terminal)}/chat` };
}

export const isTime = value => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(value || ''));

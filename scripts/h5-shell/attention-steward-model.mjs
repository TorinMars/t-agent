// The pure rules of the steward of T-Attention (docs/design/attention-steward.md, "The page"): the key the desk selects it with, its tile's state, its state
// in words, the row of the daily brief and the engine its session is on. No DOM and no requests (test/attention-steward-model.test.js);
// attention-steward-feed.mjs asks the server, AttentionSteward.jsx draws.
import { contextOf, thenOf } from './attention-model.mjs';

export const STEWARD = 'steward'; // what the desk's selection holds for it (no task has this key)
export const BRIEF_PROMPT = '[T-Attention: write the daily brief.]';
export const BRIEF_TIME = '09:00';

// Whether something can be given to it now ("Auto", a question about a task).
export const canAsk = steward => Boolean(steward && steward.set_up && steward.enabled && steward.state !== 'missing');

// The row of Planned that is its daily brief: its click opens the steward's settings.
export function isBrief(item) {
  const then = thenOf(item);
  if (then.kind !== 'prompt') return false;
  return contextOf(item).steward === true || String(then.text || '').trim() === BRIEF_PROMPT;
}

// The tile and the header: { look, word, dim }. `look` as the border of a session's state (session-look.mjs), `word` English. `found`: what the page knows of
// its session (map-session-links.mjs `resolve`), which is newer than the state of the last answer of GET /api/attention/steward.
export function stewardLook(steward, found = null) {
  if (!steward) return { look: null, word: 'loading', dim: false };
  if (!steward.set_up) return { look: null, word: 'not set up', dim: false };
  if (steward.state === 'missing') return { look: 'off', word: 'session not found', dim: true };
  const session = found && found.state === 'ok' ? found.item : null;
  const state = session ? (session.activity === 'needs' ? 'waiting' : session.activity === 'working' ? 'working' : session.running ? 'idle' : 'stopped') : steward.state;
  if (state === 'waiting') return { look: 'need', word: 'needs you', dim: false };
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

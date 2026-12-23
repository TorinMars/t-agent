// The state of a session as the page shows it (the header's dot, the Recent list, the switcher, the study bubble): running, needs you or idle, with the
// kind of question a session waits at, and the words for each. The name `columnStatus` is from the time the multi-column view drew a tile per column;
// it is kept because many tests and scripts use it.
// The state of a column's tile: 'running' (green: the terminal runs, or a sub-agent of it), 'waiting' (orange: the terminal waits at a question, a
// T-Attention task of that terminal waits for the person, or the terminal finished and was not seen yet), 'idle' (grey: anything else, a column with
// no terminal). `kind` names the question the terminal waits at, 'select' or 'accept' ("Two waiting kinds" in docs/design/terminals.md), else null.
// `activity` is the top page's terminal activity, { sourceKey: { taskId: { terminalId: 'running' | 'select' | 'accept' | 'done' } } } (h5.js
// `terminalActivity`); `items` the T-Attention items of the top page (`state.attention.items`, tagged with their engine). `count` is the number of items
// that need the person, and `question` the pending text of the newest of them ('' when none).
export function columnStatus(info, { activity, items } = {}) {
  const target = info ? info.target : null;
  if (!target) return { state: 'idle', kind: null, count: 0, question: '' };
  const needs = (Array.isArray(items) ? items : []).filter(item => item && item.status === 'waiting_user' && (item.engine || 'local') === target.sourceKey && matchesTarget(item, target));
  needs.sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
  const ran = ((((activity || {})[target.sourceKey] || {})[target.taskId]) || {})[target.terminalId];
  const kind = WAITING_WORDS[ran] ? ran : null;
  const state = needs.length || kind || ran === 'done' ? 'waiting' : ran === 'running' ? 'running' : 'idle';
  return { state, kind, count: needs.length, question: needs.length ? pendingText(needs[0]) : '' };
}
const contextOfItem = item => {
  const raw = item && item.context;
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try { const value = JSON.parse(raw); return value && typeof value === 'object' ? value : {}; } catch { return {}; }
};
const matchesTarget = (item, target) => {
  const tagent = contextOfItem(item).tagent;
  return Boolean(tagent && String(tagent.task_id) === String(target.taskId) && String(tagent.terminal_id) === target.terminalId);
};
const pendingText = item => {
  const pending = contextOfItem(item).pending;
  const text = pending && pending.text ? String(pending.text) : item.attention_reason ? String(item.attention_reason) : '';
  return text.trim().slice(0, 400);
};
// The English words of a tile's state (the page translates them): the label of the tile is "<name>, <agent> <state>".
export const STATE_WORDS = { running: 'running', waiting: 'needs you', idle: 'idle' };
// In the session header a wait at a question says which kind it is, in the same colour: "Needs selection" (the agent asks the person to choose or enter
// something) or "Needs acceptance" (it waits for an approval); "Needs you" stays for a finished turn not seen yet and a T-Attention task. The lists
// (task list, Recent, command bar) say "Needs you" for every wait ("Two waiting kinds" in docs/design/terminals.md).
export const WAITING_WORDS = { select: 'Needs selection', accept: 'Needs acceptance' };
// The words of a state from one of the word tables (capitalized like TaskDrawer.jsx `STATE_WORDS`, or lower case like the ones here), with the kind.
export const stateWord = (words, state, kind) => {
  const named = state === 'waiting' && WAITING_WORDS[kind];
  if (!named) return words[state];
  return words.waiting === 'needs you' ? named.toLowerCase() : named;
};
export const AGENT_NAMES = { claude: 'Claude', notebook: 'Notebook' };

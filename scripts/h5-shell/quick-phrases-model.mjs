// The rules of the chat view's quick phrases ("Quick phrases" in docs/design/claude-chat-composer.md). Pure; the order and scope rules are in
// public/js/page-state.js, shared with the server.

export const PHRASE_MAX = 100;
export const PHRASE_TEXT_MAX = 500;

// What a tap inserts after `before` (the text in front of the caret): a space first, unless the text is empty or ends in white space or punctuation
// (Chinese punctuation is punctuation too). Nothing is added after the phrase.
const ENDS = /(?:\s|\p{P})$/u;
export const phrasePiece = (before, text) => (before && !ENDS.test(before) ? ` ${text}` : text);

// The phrases shown in a session of `task` ({ instance, task }, or null when the page cannot name it): this task's first, then those for all
// sessions, each group in its order. `list` is sorted already.
export function phrasesFor(list, task) {
  const own = task ? list.filter(entry => entry.task && entry.instance === task.instance && String(entry.task) === String(task.task)) : [];
  const all = list.filter(entry => !entry.task);
  return { task: own, all };
}

// The identity of the task of the shown session: `sources` are the page's devices [{ key, instanceId }], `target` is { sourceKey, taskId }.
export function taskIdentity(target, sources) {
  if (!target) return null;
  const from = (sources || []).find(entry => entry.key === target.sourceKey);
  return from && from.instanceId ? { instance: from.instanceId, task: String(target.taskId) } : null;
}

export const newPhraseId = () => `p-${Math.random().toString(36).slice(2, 12).padEnd(10, '0')}`;
export const nextOrder = list => list.reduce((most, entry) => Math.max(most, entry.order), 0) + 1;

// "Start with" of the New task dialog ("New task starts with a session" in docs/design/page-task-list.md): the kind of session a new task opens with.
// Pure, so test/h5-start-with.test.js can run it. The choice is the shared page state key `h5-create-start`, the same on every device.
export const START_KEY = 'h5-create-start';
export const START_DEFAULT = 'claude';
// [value, label]: the order of the select. The agent kinds mirror the New session dialog (h5.js `SESSION_KINDS`); 'terminal' is a plain terminal.
export const START_CHOICES = [['claude', 'Claude session'], ['terminal', 'Terminal'], ['none', 'Nothing']];

// The choices the target engine offers: `runs(agent)` says whether it can run an agent kind (h5.js `runsAgent`). Terminal and Nothing are always offered.
// `chats`: the Claude session starts in the chat view there, and its choice says so.
export function offeredStarts(runs, chats = false) {
  return START_CHOICES.filter(([value]) => value === 'terminal' || value === 'none' || runs(value))
    .map(([value, label]) => [value, value === 'claude' && chats ? 'Claude session (chat)' : label]);
}

// The kind to use: the remembered one when this engine offers it, else the default (a kind this page no longer offers, such as a saved 'opencode', falls back to Claude).
export function resolveStart(saved, offered) {
  const values = new Set(offered.map(([value]) => value));
  return typeof saved === 'string' && values.has(saved) ? saved : values.has(START_DEFAULT) ? START_DEFAULT : 'terminal';
}

// What is written to the shared state: nothing for the default, so a person who never changed it stores nothing.
export const startToStore = value => (value === START_DEFAULT ? null : value);

// The options of the terminal request for a kind: an agent session, a plain terminal, or null for Nothing.
export function startOptions(kind) {
  if (kind === 'none' || !kind) return null;
  return kind === 'terminal' ? {} : { agent: kind };
}

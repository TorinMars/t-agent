// The backend chips of the New session dialog ("New session" in docs/design/agent-backends.md): Official, DeepSeek, GLM above the list, for the Claude and
// Codex rows. Pure, so test/h5-new-session-backend.test.js can run it. The chip chosen last is the shared page state key `new-session-backend`, the same on
// every device; it is read when the dialog opens and written when a session was created from a chip row.
import { AGENTS, BACKENDS, CHOICES, CHOICE_LABELS, backendOf, pairRuns } from './agent-backend.mjs';

export const CHOICE_KEY = 'new-session-backend';
export const CHOICE_DEFAULT = 'official';

// The chip to start on: the remembered one, else Official (also for a value this page does not know).
export const choiceOf = saved => (typeof saved === 'string' && CHOICES.includes(saved) ? saved : CHOICE_DEFAULT);
// The chip next to `choice` (wrapping), `delta` 1 or -1.
export const stepChoice = (choice, delta) => CHOICES[(CHOICES.indexOf(choiceOf(choice)) + delta + CHOICES.length) % CHOICES.length];
// What a ←/→ press does in the dialog: the step, or 0 when the key is not one (or carries a modifier).
export const choiceStep = event => (event && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey ? (event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0) : 0);
// The chips as the dialog draws them: [{ id, label, on }].
export const chipsOf = choice => CHOICES.map(id => ({ id, label: CHOICE_LABELS[id], on: id === choiceOf(choice) }));

// The tag and the caption of the row of `agent` under the chip `choice`: Official shows neither (the caption is the kind's own, if any).
export const rowBackend = (agent, choice) => (AGENTS.includes(agent) && Object.hasOwn(BACKENDS, choice) ? choice : null);
export const rowCaption = (agent, choice) => (rowBackend(agent, choice) ? BACKENDS[choice].via[agent] : '');
// OpenCode (own provider settings) while a provider chip is chosen.
export const OPENCODE_NOTE = 'Uses its own provider settings';
// Whether the row of `agent` under the chip can start on the engine `from` (OpenCode, terminals and notebooks never depend on the chip).
export const rowRuns = (from, agent, choice) => !rowBackend(agent, choice) || pairRuns(from, agent, choice);
// Whether an earlier session (an entry of agent-sessions) can be resumed on the engine: it continues on its own backend, whatever chip is chosen.
export const resumeRuns = (from, agent, row) => !AGENTS.includes(agent) || pairRuns(from, agent, backendOf(row));

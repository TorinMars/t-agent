// The old names of "Claude backends" (docs/design/claude-backends.md), kept so every importer and test of them keeps working until its package moves to
// agent-backend.mjs ("Agent backends" in docs/design/agent-backends.md). The rules live there; this file only keeps the shapes the old callers know:
// one backend (DeepSeek), Claude only, and the settings card of one backend with two models.
import * as agent from './agent-backend.mjs';

// The old shape of a backend: `row` is the label of its New session row, `note` its caption.
export const BACKENDS = Object.freeze({
  deepseek: Object.freeze({ badge: agent.BACKENDS.deepseek.badge, row: 'Claude · DeepSeek', note: agent.BACKENDS.deepseek.via.claude }),
});
export const CAPABILITY = agent.capabilityOf('claude', 'deepseek');

export const { backendOf, badgeOf, keyMissingBackend, isBackendMismatch, MISMATCH_TEXT, UNSUPPORTED_TEXT, failureText } = agent;

// `createOptions('deepseek')` (one argument: the old call) is a Claude session on that backend; `createOptions(agent, choice)` is the new one.
export const createOptions = (first, choice) => (choice === undefined && Object.hasOwn(agent.BACKENDS, first) ? agent.createOptions('claude', first) : agent.createOptions(first, choice));
// The old rule: only a Claude session carries its backend, and only DeepSeek.
export const resumeOptions = (name, row) => (name === 'claude' && backendOf(row) === 'deepseek' ? agent.resumeOptions(name, row) : { agent: name, session_id: row.id });
export const backendRuns = from => agent.pairRuns(from, 'claude', 'deepseek');

// The settings card of the DeepSeek key: the flat shape of GET /api/claude-backends/settings `.deepseek` ({ keySet, keySource, model, small_model, default_model,
// default_small_model }) and the draft { key, model, small }, mapped onto the card rules of agent-backend.mjs.
const adapt = saved => (saved ? { keySet: saved.keySet, keySource: saved.keySource, claude: { model: saved.model, small_model: saved.small_model, default_model: saved.default_model, default_small_model: saved.default_small_model } } : saved);
const toDraft = draft => ({ key: draft.key, region: '', claudeModel: draft.model, claudeSmall: draft.small, codexModel: '' });
export const emptyDraft = saved => { const next = agent.emptyDraft(adapt(saved)); return { key: next.key, model: next.claudeModel, small: next.claudeSmall }; };
export const cardState = (saved, draft) => agent.cardState(adapt(saved), toDraft(draft));
export const saveBody = draft => ({ backend: 'deepseek', ...(draft.key.trim() ? { api_key: draft.key.trim() } : {}), model: draft.model.trim(), small_model: draft.small.trim() });

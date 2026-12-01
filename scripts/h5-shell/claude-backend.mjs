// The page side of "Claude backends" ("Claude backends" in docs/design/claude-backends.md): a Claude terminal that runs on DeepSeek. Pure functions, so
// test/h5-claude-backend.test.js can run them. The server is lib/claude-backends.js; the words of its errors are the codes below.

// The backends a Claude terminal can run on besides Anthropic. `badge` is the tag drawn on a session of it, `row` the label of its New session row.
export const BACKENDS = Object.freeze({
  deepseek: Object.freeze({ badge: 'DeepSeek', row: 'Claude · DeepSeek', note: 'Claude Code through the DeepSeek API' }),
});
// The capability of an Engine that takes `backend` on the create and lists it (routes/engine-v1.js); an older one would start Anthropic's Claude.
export const CAPABILITY = 'terminal:claude-backend';

// The backend a terminal row (or a Recent entry, or an agent-sessions row) names, else null (Anthropic, and every other kind of session).
export const backendOf = row => (row && typeof row.backend === 'string' && Object.hasOwn(BACKENDS, row.backend) ? row.backend : null);
export const badgeOf = row => { const backend = backendOf(row); return backend ? BACKENDS[backend].badge : ''; };

// The request body of a new session on a backend, and of a resume that keeps the backend of the session it continues.
export const createOptions = backend => ({ agent: 'claude', backend });
export const resumeOptions = (agent, row) => ({ agent, session_id: row.id, ...(agent === 'claude' && backendOf(row) ? { backend: backendOf(row) } : {}) });

// What the server answers on a refused create: the code is in the body (`error`), 409 for both.
const errorCode = error => (error && error.data && typeof error.data.error === 'string' ? error.data.error : error && typeof error.message === 'string' ? error.message : '');
// A create refused because no key is saved: the backend it was for, or null.
export function keyMissingBackend(error) {
  const code = errorCode(error);
  const found = /^([A-Z]+)_KEY_MISSING$/.exec(code);
  const backend = found ? found[1].toLowerCase() : '';
  return backend && Object.hasOwn(BACKENDS, backend) ? backend : null;
}
export const isBackendMismatch = error => errorCode(error) === 'BACKEND_MISMATCH';
export const MISMATCH_TEXT = 'This session ran on another backend and can only continue there.';
export const UNSUPPORTED_TEXT = 'This engine needs an update before it can run Claude on another backend.';
// The text of the failure line of the New session dialog for an error that is not the missing key.
export function failureText(error) {
  if (isBackendMismatch(error)) return MISMATCH_TEXT;
  if (errorCode(error) === 'CLAUDE_BACKEND_UNSUPPORTED') return UNSUPPORTED_TEXT;
  return null;
}

// The row of the New session list: whether the engine can run it (this machine always; a linked one when its `/info` lists the capability).
export const backendRuns = from => Boolean(from && (from.key === 'local' || (Array.isArray(from.capabilities) && from.capabilities.includes(CAPABILITY))));

// ── The settings card ──
// `saved`: GET /api/claude-backends/settings `.deepseek` ({ keySet, keySource, model, small_model, default_model, default_small_model }); `draft`: { key, model, small }.
export const emptyDraft = saved => ({ key: '', model: (saved && saved.model !== saved.default_model ? saved.model : '') || '', small: (saved && saved.small_model !== saved.default_small_model ? saved.small_model : '') || '' });
// The text a model field shows when empty is the server's default; the value kept is '' (the default again).
export const cardState = (saved, draft) => {
  const own = Boolean(saved && saved.keySet && saved.keySource === 'own');
  const translator = Boolean(saved && saved.keySet && saved.keySource === 'translator');
  const base = emptyDraft(saved);
  const changed = draft.key.trim() !== '' || draft.model.trim() !== base.model || draft.small.trim() !== base.small;
  // line: 'own' (an own key is saved), 'translator' (the Chinese-to-English key is used), 'none' (no key anywhere).
  return { own, translator, line: own ? 'own' : translator ? 'translator' : 'none', changed, canClear: own };
};
// The body of the PUT: the key only when typed (an empty one keeps the saved key), both models always (empty is the default).
export const saveBody = draft => ({ backend: 'deepseek', ...(draft.key.trim() ? { api_key: draft.key.trim() } : {}), model: draft.model.trim(), small_model: draft.small.trim() });

// The page side of "Agent backends" ("Agent backends" in docs/design/agent-backends.md): Claude sessions on Official, DeepSeek or GLM. Pure
// functions, so test/h5-agent-backend.test.js can run them. The server is lib/agent-backends.js; the words of its errors are the codes below.

// The backends besides Official. `badge` is the name the tag of a session of it stands for (tooltip, screen readers,
// messages), `tag` the short text drawn in it; `via` the caption of the agent's row in the New session list.
export const BACKENDS = Object.freeze({
  deepseek: Object.freeze({ badge: 'DeepSeek', tag: 'DS', via: Object.freeze({ claude: 'Claude Code through the DeepSeek API' }) }),
  glm: Object.freeze({ badge: 'GLM', tag: 'GLM', via: Object.freeze({ claude: 'Claude Code through the GLM API' }) }),
});
// The choice chips of the New session dialog, in order, and their labels. 'official' is a choice, never a value of `backend` in a request.
export const CHOICES = Object.freeze(['official', 'deepseek', 'glm']);
export const CHOICE_LABELS = Object.freeze({ official: 'Official', deepseek: 'DeepSeek', glm: 'GLM' });
// The agents that have backends (a plain terminal and a notebook have none).
export const AGENTS = Object.freeze(['claude']);

// The capability of an Engine that starts `agent` on `backend` (the same names as lib/agent-backends.js `capabilityOf`), and the one for the two switch routes.
export const capabilityOf = (agent, backend) => (agent === 'claude' && backend === 'deepseek' ? 'terminal:claude-backend' : `terminal:backend:${agent}:${backend}`);
export const SWITCH_CAPABILITY = 'terminal:backend-switch';
export const FORK_CAPABILITY = 'terminal:fork';

const isLocal = from => Boolean(from && from.key === 'local');
const lists = (from, capability) => Boolean(from && Array.isArray(from.capabilities) && from.capabilities.includes(capability));

// The backend a terminal row (or a Recent entry, or an agent-sessions row) names, else null (Official, 'official', an unknown id, and every other kind of session).
export const backendOf = row => (row && typeof row.backend === 'string' && Object.hasOwn(BACKENDS, row.backend) ? row.backend : null);
export const badgeOf = row => { const backend = backendOf(row); return backend ? BACKENDS[backend].badge : ''; };
export const tagOf = row => { const backend = backendOf(row); return backend ? BACKENDS[backend].tag : ''; };

// Whether the engine `from` can start `agent` on `backend` (this machine always; a linked one when its `/info` lists the pair's capability). Official always runs.
export function pairRuns(from, agent, backend) {
  if (!from) return false;
  if (!backend || backend === 'official') return true;
  return isLocal(from) || lists(from, capabilityOf(agent, backend));
}
// Whether the engine has the two switch routes (this machine always; a linked one when its `/info` lists `terminal:backend-switch`).
export const switchRuns = from => Boolean(from && (isLocal(from) || lists(from, SWITCH_CAPABILITY)));
// Whether the engine can fork a session into a new terminal (this machine always; a linked one when its `/info` lists `terminal:fork`).
export const forkRuns = from => Boolean(from && (isLocal(from) || lists(from, FORK_CAPABILITY)));

// The request body of a new session for the chip `choice`: no `backend` field for Official (or an agent without backends).
export const createOptions = (agent, choice) => ({ agent, ...(AGENTS.includes(agent) && Object.hasOwn(BACKENDS, choice) ? { backend: choice } : {}) });
// The request body of a resume: it continues on the backend the session last ran on (its tag). `from` is the engine of the row; the body does not depend on it
// (an engine without the pair's capability is refused by the proxy, never silently started on Official).
export const resumeOptions = (agent, row, from) => ({ agent, session_id: row.id, ...(AGENTS.includes(agent) && backendOf(row) ? { backend: backendOf(row) } : {}) });

// What the server answers on a refused request: the code is in the body (`error`).
export const errorCode = error => (error && error.data && typeof error.data.error === 'string' ? error.data.error : error && typeof error.message === 'string' ? error.message : '');
// A create or switch refused because no key is saved: the backend it was for, or null.
export function keyMissingBackend(error) {
  const found = /^([A-Z]+)_KEY_MISSING$/.exec(errorCode(error));
  const backend = found ? found[1].toLowerCase() : '';
  return backend && Object.hasOwn(BACKENDS, backend) ? backend : null;
}
export const isBackendMismatch = error => errorCode(error) === 'BACKEND_MISMATCH';
export const MISMATCH_TEXT = 'This session ran on another backend and can only continue there.';
export const UNSUPPORTED_TEXT = 'This engine needs an update before it can run Claude on another backend.';
export const BACKEND_UNSUPPORTED_TEXT = 'This engine needs an update before it can run this backend.';
export const SWITCH_UNSUPPORTED_TEXT = 'This engine needs an update before a session can switch its backend.';
export const FORK_UNSUPPORTED_TEXT = 'This engine needs an update before a session can be forked.';
export const BUSY_TEXT = 'The agent is working. Switching stops the current turn.';
const serverMessage = error => (error && error.data && typeof error.data.message === 'string' && error.data.message ? error.data.message : null);
// The text of the failure line of the New session or the Switch dialog for an error that is not the missing key; null for one the caller does not know.
export function failureText(error) {
  const code = errorCode(error);
  if (code === 'BACKEND_MISMATCH') return MISMATCH_TEXT;
  if (code === 'CLAUDE_BACKEND_UNSUPPORTED') return UNSUPPORTED_TEXT;
  if (code === 'BACKEND_UNSUPPORTED') return BACKEND_UNSUPPORTED_TEXT;
  if (code === 'BACKEND_SWITCH_UNSUPPORTED') return SWITCH_UNSUPPORTED_TEXT;
  if (code === 'FORK_UNSUPPORTED') return FORK_UNSUPPORTED_TEXT;
  if (code === 'AGENT_BUSY') return serverMessage(error) || BUSY_TEXT;
  if (code === 'BACKEND_UNAVAILABLE' || code === 'BACKEND_SWITCH_FAILED' || code === 'NOTHING_TO_FORK') return serverMessage(error);
  return null;
}

// ── The Switch backend dialog ──
// `info`: GET …/terminals/:id/backends ({ agent, current, state, session, options }); `picked`: the option id the person chose (null or 'official' for Official,
// undefined for none yet); `activity`: the page's activity state of the terminal ('running', 'waiting', anything else is idle), when it knows a newer one.
// canSwitch: something other than the current backend is chosen, it is available, and a provider has its key. working: the agent runs or waits for an answer
// (the dialog warns and the button reads "Stop and switch"). body: the POST body; `backend` is null for Official; `force: true` only when working.
export function switchState(info, picked, activity) {
  const options = info && Array.isArray(info.options) ? info.options : [];
  const wanted = picked === undefined ? undefined : picked === 'official' ? null : picked;
  const option = wanted === undefined ? null : options.find(item => (item.id === undefined ? null : item.id) === wanted) || null;
  const current = info && info.current ? info.current : null;
  const state = typeof activity === 'string' && activity ? activity : info && info.state;
  const working = state === 'running' || state === 'waiting';
  const usable = Boolean(option && option.available !== false && (option.id === null || option.id === undefined || option.key_set !== false));
  const canSwitch = usable && wanted !== current;
  return { canSwitch, working, label: working ? 'Stop and switch' : 'Switch', body: { backend: wanted === undefined ? null : wanted, ...(working ? { force: true } : {}) } };
}
// ── The Fork dialog (the Switch dialog in fork mode; "Fork" in docs/design/agent-backends.md) ──
// A copy of the conversation continues in a NEW session on the chosen backend; this session is not touched. Same `info` and `picked` as switchState. The current backend
// can be chosen too (a plain copy). `info.session === 'fresh'`: no message was sent yet, there is nothing to copy.
// -> { canSwitch, working: false, label: 'Fork', body }: the shape of switchState, so the dialog and the button read one decision. `body` is the POST …/terminals body.
export function forkState(info, picked, terminalId) {
  const options = info && Array.isArray(info.options) ? info.options : [];
  const wanted = picked === undefined ? undefined : picked === 'official' ? null : picked;
  const option = wanted === undefined ? null : options.find(item => (item.id === undefined ? null : item.id) === wanted) || null;
  const usable = Boolean(option && option.available !== false && (option.id === null || option.id === undefined || option.key_set !== false));
  return {
    canSwitch: usable && Boolean(info) && info.session !== 'fresh',
    working: false,
    label: 'Fork',
    body: { agent: info && info.agent ? info.agent : 'claude', ...(wanted ? { backend: wanted } : {}), fork_from: String(terminalId) },
  };
}
// The option the Fork dialog starts on: the first one other than the current backend that can be used (Official, DeepSeek, GLM in that order), else the current one.
export function forkDefault(info) {
  const options = info && Array.isArray(info.options) ? info.options : [];
  const current = info && info.current ? info.current : null;
  const usable = option => option.available !== false && (option.id === null || option.id === undefined || option.key_set !== false);
  const found = options.find(option => (option.id === undefined ? null : option.id) !== current && usable(option)) || options.find(option => (option.id === undefined ? null : option.id) === current);
  return found && found.id ? found.id : 'official';
}
// The line under an option of the Switch dialog: why it cannot be chosen, or the model and the key state. `engineName`: the engine, for an older one.
export function optionNote(option, engineName) {
  if (!option) return '';
  if (option.available === false) return serverMessage({ data: option }) || `${engineName || 'This engine'} needs an update first`;
  if (option.id === null || option.id === undefined) return 'Your own login';
  if (option.key_set === false) return 'No key yet';
  return `${option.model} · key saved`;
}

// ── The settings card of a backend ──
// `saved`: one entry of GET /api/agent-backends/settings `.backends` ({ keySet, keySource, codingPlanKeySet? (GLM), region?, claude: { model, small_model, default_model, default_small_model } });
// `draft`: { key, planKey (GLM), region, claudeModel, claudeSmall }.
const shown = (value, fallback) => (value && value !== fallback ? value : '');
export const emptyDraft = saved => ({
  key: '',
  planKey: '',
  region: saved && saved.region ? saved.region : '',
  claudeModel: shown(saved && saved.claude && saved.claude.model, saved && saved.claude && saved.claude.default_model),
  claudeSmall: shown(saved && saved.claude && saved.claude.small_model, saved && saved.claude && saved.claude.default_small_model),
});
// The text a model field shows when empty is the server's default; the value kept is '' (the default again).
export function cardState(saved, draft) {
  const own = Boolean(saved && saved.keySet && saved.keySource === 'own');
  const translator = Boolean(saved && saved.keySet && saved.keySource === 'translator');
  const plan = Boolean(saved && saved.codingPlanKeySet);
  const base = emptyDraft(saved);
  const changed = draft.key.trim() !== '' || (draft.planKey || '').trim() !== '' || (draft.region || '') !== base.region || draft.claudeModel.trim() !== base.claudeModel
    || draft.claudeSmall.trim() !== base.claudeSmall;
  // line: 'plan' (a Coding Plan key is saved, GLM only: Claude sessions use it first), 'own' (an own key is saved), 'translator' (the Chinese-to-English
  // key is used, DeepSeek only), 'none' (no key anywhere).
  return { own, plan, translator, line: plan ? 'plan' : own ? 'own' : translator ? 'translator' : 'none', changed, canClear: own, canClearPlan: plan };
}
// The body of the PUT: the keys only when typed (an empty one keeps the saved key), the region when there is one, the two models always (empty is the default).
export const saveBody = (backend, draft) => ({
  backend, ...(draft.key.trim() ? { api_key: draft.key.trim() } : {}), ...(backend === 'glm' && (draft.planKey || '').trim() ? { coding_plan_key: draft.planKey.trim() } : {}), ...(draft.region ? { region: draft.region } : {}),
  claude_model: draft.claudeModel.trim(), claude_small_model: draft.claudeSmall.trim(),
});

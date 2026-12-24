// The rules of "Defaults for new sessions" in Settings ("Defaults for new Claude sessions" in docs/design/agent-backends.md). Pure, so test/h5-session-defaults.test.js
// can run it. The three choices are the `model`, `effort` and `permission` keys of the shared agent-config defaults (GET and PUT /api/agent-config); "" is
// "Claude Code's default": T-Agent passes nothing and Claude Code decides.
export const NONE = '';
export const OTHER = '__other';
export const DANGEROUS = 'bypassPermissions';
// The model aliases of Claude Code's own `--model` (as in the types of the Agent SDK for 2.1.355); a full model name is typed under "Other".
export const MODELS = [[NONE, 'Claude Code’s default'], ['fable', 'Fable'], ['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku'], [OTHER, 'Other model ID…']];
export const EFFORTS = [[NONE, 'Claude Code’s default'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['xhigh', 'Extra high'], ['max', 'Max']];
export const PERMISSIONS = [[NONE, 'Claude Code’s default'], ['acceptEdits', 'Accept edits automatically'], ['plan', 'Plan mode'], ['auto', 'Auto'], ['dontAsk', 'Don’t ask'], [DANGEROUS, 'Skip all permission checks']];
export const MODEL_EXAMPLE = 'claude-opus-4-5'; // a model name, shown as it is
export const WARNING = 'New sessions will run commands and change files without asking. Use this only on a machine where nothing can be lost.';
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/\-[\]]{0,79}$/;

// The older value `default` of the approval level means "ask for each one": the same as no value.
const permissionOf = value => (typeof value === 'string' && value !== 'default' ? value : NONE);
const text = value => (typeof value === 'string' ? value : NONE);

// What the form starts from, for the saved `claude` defaults (or nothing): { model, custom, effort, permission }. A model that is not one of the aliases is
// shown as "Other" with its name in the field.
export function draftOf(saved) {
  const given = saved && typeof saved === 'object' ? saved : {};
  const model = text(given.model);
  const alias = MODELS.some(([value]) => value === model && value !== OTHER);
  return { model, custom: Boolean(model) && !alias, effort: text(given.effort), permission: permissionOf(given.permission) };
}

// The value of the model select for a draft.
export const modelChoice = draft => (draft.custom ? OTHER : draft.model);

// The draft after the model select was changed to `choice`: "Other" keeps what was typed (or the alias that was chosen before, as a starting text).
export function chooseModel(draft, choice) {
  if (choice === OTHER) return { ...draft, custom: true, model: draft.custom ? draft.model : '' };
  return { ...draft, custom: false, model: choice };
}

// The values to save: the other saved keys of the defaults stay as they were (the status line and the like of an older version), the three choices
// replace theirs.
export function saveValues(saved, draft) {
  const base = saved && typeof saved === 'object' ? saved : {};
  return { ...base, model: draft.model.trim(), effort: draft.effort, permission: draft.permission };
}

// Whether the draft differs from the saved defaults.
export function changed(saved, draft) {
  const was = draftOf(saved);
  return was.model !== draft.model.trim() || was.effort !== draft.effort || was.permission !== draft.permission;
}

// null when the draft can be saved, else the English text for the model field.
export const modelProblem = draft => (draft.model.trim() && !MODEL_NAME.test(draft.model.trim()) ? 'Use letters, digits and . _ : / - [ ] only (up to 80 characters).' : null);
// Whether saving needs the person to confirm first: the dangerous level, and only when it is new.
export const needsConfirm = (saved, draft) => draft.permission === DANGEROUS && draftOf(saved).permission !== DANGEROUS;

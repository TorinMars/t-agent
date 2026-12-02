// The Switch backend dialog's one decision, shared by the dialog (BackendSwitch.jsx) and h5.js (`backendSwitchGo`), so the button and the request can never disagree
// ("Switch backend" in docs/design/page-dialogs.md). Pure; the rules of the options and the body are `switchState` of agent-backend.mjs.
import { switchState } from './agent-backend.mjs';

// The page's activity state of a terminal in the words of `switchState`: 'running', 'waiting' (a question waits, whatever its kind) or 'idle'; undefined when the
// feed says nothing about it (then the answer's own `state` counts).
export function activityOf(terminalActivity, sourceKey, taskId, terminalId) {
  const raw = ((((terminalActivity || {})[sourceKey] || {})[String(taskId)]) || {})[String(terminalId)];
  if (raw === undefined) return undefined;
  return raw === 'running' ? 'running' : raw === 'waiting' || raw === 'select' || raw === 'accept' ? 'waiting' : 'idle';
}

// `dialog`: state.backendSwitch { sourceKey, taskId, terminalId, info (the answer of GET …/backends, null while it loads), blocked (provider ids the engine's
// `/info` does not list for this agent), picked ('official' | id | undefined), busyState (the state a 409 AGENT_BUSY reported, newer than anything else) }.
// -> { options (the answer's options, a blocked provider marked unavailable), activity, decision (switchState) }.
export function switchView(dialog, terminalActivity) {
  const info = dialog && dialog.info ? dialog.info : null;
  const blocked = dialog && Array.isArray(dialog.blocked) ? dialog.blocked : [];
  const options = info && Array.isArray(info.options) ? info.options.map(option => (option.id && blocked.includes(option.id) ? { ...option, available: false } : option)) : [];
  const feed = dialog ? activityOf(terminalActivity, dialog.sourceKey, dialog.taskId, dialog.terminalId) : undefined;
  const activity = (dialog && dialog.busyState) || (info ? feed : undefined);
  return { options, activity, decision: switchState(info ? { ...info, options } : null, dialog ? dialog.picked : undefined, activity) };
}

// What the picked choice does with a Codex conversation ("Codex across providers" in docs/design/agent-backends.md): 'fork' (onto DeepSeek or GLM the conversation goes on
// as a copy in a new thread) or 'fresh' (back on Official a new conversation starts). null for Claude, for no choice, for the current backend and for an answer that does
// not say (an older engine). The answer's own `session` of each option decides; the dialog says it before the person switches.
export function codexCarry(info, picked) {
  if (!info || info.agent !== 'codex' || picked === undefined) return null;
  const id = picked && picked !== 'official' ? String(picked) : null;
  if (id === (info.current || null)) return null;
  const option = (Array.isArray(info.options) ? info.options : []).find(entry => (entry.id || null) === id);
  return option && (option.session === 'fork' || option.session === 'fresh') ? option.session : null;
}

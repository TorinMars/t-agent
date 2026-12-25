// "When to tell me" and "Staying calm" of T-Attention's page (NotifyRules.jsx; "T-Attention's page" in docs/design/settings-rows.md): the rules of
// GET /api/attention-notify/config as the page shows them, and the body of PUT /config after one change. The body is always the whole set of rules, as
// the server takes it, built from the last answer. Pure functions, no React (test/h5-notify-rules.test.js).

// "Finished" is the review status: the agent ended its turn and the result is ready to look at.
export const STATUS_LABELS = { waiting_user: 'Needs you', review: 'Finished (ready for review)', failed: 'Failed', working: 'Working', todo: 'To do', done: 'Done', cancelled: 'Cancelled' };
export const STATUS_ORDER = ['waiting_user', 'failed', 'review', 'working', 'todo', 'done', 'cancelled'];
export const MODE_LABELS = { off: 'Off', message: 'Message', call: 'Call' };
// The column names of the built-in notifiers; another one goes by its own label.
export const SHORT_NAMES = { widget: 'Window', android: 'Android', telegram: 'Telegram', email: 'Email' };

// The modes one notifier allows (`modes` of each notifier in GET /config, from its manifest; email has no call), else every mode.
export const modesFor = (data, notifier) => (Array.isArray(notifier.modes) && notifier.modes.length ? notifier.modes : data.modes || ['message', 'call', 'off']);

// The rules as the page edits them. `messageDelay` / `agentMessages` / `updates` are null on a server without them: not shown and not sent.
export function formOf(data) {
  const rules = data && data.rules;
  if (!rules) return null;
  const modes = {};
  for (const notifier of data.notifiers || []) {
    modes[notifier.name] = {};
    const allowed = modesFor(data, notifier);
    for (const status of STATUS_ORDER) {
      const mode = rules.statuses.includes(status) ? ((rules.modes[notifier.name] || {})[status] || 'message') : 'off';
      modes[notifier.name][status] = allowed.includes(mode) ? mode : allowed.includes('message') ? 'message' : 'off';
    }
  }
  return {
    modes, messageDelay: rules.messageDelayMinutes === undefined ? null : String(rules.messageDelayMinutes),
    delay: String(rules.callDelayMinutes), quiet: Boolean(rules.quietHours.enabled), start: rules.quietHours.start, end: rules.quietHours.end,
    messages: String(rules.rateLimit.message), calls: String(rules.rateLimit.call), publicUrl: rules.publicUrl || '',
    agentMessages: rules.agentMessages === undefined ? null : rules.agentMessages !== false,
    updates: rules.updates === undefined ? null : rules.updates,
  };
}

// The body of PUT /config for a form. A status notifies when at least one notifier is not off for it.
export function bodyOf(data, form, timeZone = '') {
  const statuses = STATUS_ORDER.filter(status => (data.notifiers || []).some(notifier => form.modes[notifier.name][status] !== 'off'));
  return {
    statuses, modes: form.modes, ...(form.messageDelay === null ? {} : { messageDelayMinutes: String(form.messageDelay).trim() }), callDelayMinutes: String(form.delay).trim(), publicUrl: form.publicUrl.trim(),
    quietHours: { enabled: form.quiet, start: form.start, end: form.end, timeZone },
    rateLimit: { message: String(form.messages).trim(), call: String(form.calls).trim() },
    ...(form.agentMessages === null ? {} : { agentMessages: form.agentMessages }),
    ...(form.updates === null ? {} : { updates: form.updates }),
  };
}

// The patches of one change.
export const withMode = (name, status, mode) => form => ({ ...form, modes: { ...form.modes, [name]: { ...form.modes[name], [status]: mode } } });
export const withValue = (key, value) => form => ({ ...form, [key]: value });

// Which notifiers have a column: those that are set up. `overview`: the notifiers of GET /api/attention/plugins (null or a server without them: every
// notifier of GET /config). Answers { columns, missing }, both in the order of GET /config.
export function columnsOf(data, overview) {
  const all = (data && data.notifiers) || [];
  if (!overview || !overview.length) return { columns: all, missing: [] };
  const ready = name => { const item = overview.find(entry => entry.name === name); return !item || (item.loaded !== false && item.configured !== false); };
  return { columns: all.filter(notifier => ready(notifier.name)), missing: all.filter(notifier => !ready(notifier.name)) };
}

// The dim line of an event on a phone: "Call: Android · Message: Window, Telegram", or "Off". `nameOf(notifier)` and `t` translate.
export function eventSummary(form, columns, status, { t, nameOf }) {
  const parts = ['call', 'message'].map(mode => {
    const who = columns.filter(notifier => form.modes[notifier.name][status] === mode).map(nameOf);
    return who.length ? `${t(MODE_LABELS[mode])}: ${who.join(', ')}` : '';
  }).filter(Boolean);
  return parts.join(' · ') || t('Off');
}

// The state at the end of a notifier's row: { tone, label (English) }. `loggingIn`: a Telegram login was left half way.
export function notifierState(notifier, { loggingIn = false } = {}) {
  if (loggingIn) return { tone: 'warning', label: 'Login in progress' };
  if (notifier.loaded === false) return { tone: 'error', label: 'Failed to load' };
  if (notifier.enabled === false) return { tone: 'default', label: 'Disabled' };
  if (notifier.configured === false) return { tone: 'default', label: 'Not configured' };
  if (notifier.name === 'widget') return { tone: 'success', label: 'Running' };
  if (notifier.name === 'android') return { tone: 'success', label: 'Connected' };
  return { tone: 'success', label: 'Configured' };
}

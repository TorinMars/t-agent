// What a T-Attention item asks of the person: its kind, the whole ask and the actions, the same words on every client ("The ask" in
// docs/design/attention-updates.md). Pure: no imports and no Node APIs, so the server, the page bundle and the tests load it.
//
// askOf(item, { session }) -> null for an item that does not wait for the person, else
//   { kind, label, text, detail, detail_kind, actions: [{ id, label, primary?: true, tone?: 'danger' | 'quiet' }] }
// `item`: an item as the routes give it (`context` an object or a JSON string). `session`: what the caller knows about the item's session,
// { open: it can be opened, live: it takes a typed reply }; without it the session actions are left out.
// The labels and the default texts are English; a client translates them.

export const ASK_KINDS = Object.freeze(['reminder', 'review', 'signin', 'restart', 'error', 'permission', 'question']);
export const ASK_ACTION_IDS = Object.freeze(['done', 'later', 'confirm', 'send_back', 'open_session', 'open_link', 'reply', 'handled', 'security', 'sessions']);
export const ASK_LIMITS = Object.freeze({ text: 500, detail: 1000 });

// "Not me" of a sign-in check: the item update that the access log of the engine that made the item acts on (services/access-log.js). It is never status
// `done`: an older engine takes any `done` for "It was me". An engine that acts on it lists NOT_ME_CAPABILITY.
export const NOT_ME_STATUS = 'cancelled';
export const NOT_ME_RESULT = 'Not me';
export const NOT_ME_CAPABILITY = 'access:not-me';
// The access log's alert about wrong codes: nothing signed in, so there is no device to sign out.
export const isCodesAlert = item => Boolean(item) && item.source === 'access-log' && /^\d+ wrong codes from IP /.test(String(item.title || ''));

const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

function clean(value, max) {
  if (typeof value !== 'string') return '';
  const text = value.replace(LONE_SURROGATE, '').replace(/\r\n?/g, '\n').replace(/\t/g, ' ').replace(CONTROL, '')
    .split('\n').map(line => line.trimEnd()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (text.length <= max) return text;
  const end = /[\ud800-\udbff]/.test(text[max - 2] || '') ? max - 2 : max - 1;
  return `${text.slice(0, end).trimEnd()}\u2026`;
}

function objectOf(value) {
  let found = value;
  if (typeof found === 'string') { try { found = JSON.parse(found); } catch { return null; } }
  return found && typeof found === 'object' && !Array.isArray(found) ? found : null;
}

const action = (id, label, extra = {}) => ({ id, label, ...extra });
const PRIMARY = { primary: true };
const QUIET = { tone: 'quiet' };

function build(kind, label, text, actions, detail = '', detailKind = 'text') {
  const shown = clean(detail, ASK_LIMITS.detail);
  return { kind, label, text: clean(text, ASK_LIMITS.text), detail: shown || null, detail_kind: shown ? detailKind : null, actions };
}

// The first text that is not empty once it is cleaned.
const first = (...values) => values.find(value => clean(value, ASK_LIMITS.text)) || '';

export function askOf(item, { session } = {}) {
  if (!item || typeof item !== 'object') return null;
  const link = typeof item.link_url === 'string' && item.link_url ? item.link_url : '';
  const open = Boolean(session && session.open);
  const live = Boolean(session && session.live);

  if (item.status === 'todo' && item.schedule_state === 'due') {
    const line = clean(item.notes, ASK_LIMITS.detail).split('\n')[0];
    return build('reminder', 'Reminder', first(line, 'It is time.'), [action('done', 'Mark as done', PRIMARY), action('later', 'Later')]);
  }

  if (item.status === 'review') {
    const text = first(item.attention_reason, 'Finished. Check it and confirm.');
    const result = clean(item.result, ASK_LIMITS.detail);
    const actions = [action('confirm', 'Confirm', PRIMARY), action('send_back', 'Send back')];
    if (open) actions.push(action('open_session', 'Open session', QUIET));
    else if (link) actions.push(action('open_link', 'Open link', QUIET));
    return build('review', 'Check and confirm', text, actions, result && result !== clean(text, ASK_LIMITS.detail) ? result : '');
  }

  if (item.status !== 'waiting_user') return null;

  if (item.source === 'access-log') {
    return build('signin', 'Sign-in check', 'Was it you? If not, sign that device out.', [action('done', 'It was me', PRIMARY), action('security', 'Not me', { tone: 'danger' })]);
  }
  if (item.source === 'restart') {
    return build('restart', 'Interrupted sessions', first(item.attention_reason, 'A restart interrupted sessions.'), [action('sessions', 'Show sessions', PRIMARY), action('done', 'Mark as done', QUIET)]);
  }

  const context = objectOf(item.context) || {};
  const pending = objectOf(context.pending) || {};
  // No agent session stands behind the item: "Handled" would move it back to Working, where nobody would finish it.
  const alone = !context.tagent && !session;
  // Without a session to open, the link (when there is one) or closing the item is the one primary action.
  const closing = extra => (alone ? action('done', 'Mark as done', extra) : action('handled', 'Handled', extra));
  const answerActions = () => {
    const actions = [];
    if (open) actions.push(action('open_session', 'Open session', PRIMARY));
    else if (link) actions.push(action('open_link', 'Open link', PRIMARY));
    if (live && pending.kind !== 'error') actions.push(action('reply', 'Reply'));
    actions.push(closing(open || link ? QUIET : PRIMARY));
    return actions;
  };

  // A stored ask ("The stored ask and report" in docs/design/attention-desk.md): the question itself; the page reads the other parts from context.ask.
  const stored = objectOf(context.ask);
  if (stored && clean(stored.question, ASK_LIMITS.text)) return build('question', clean(stored.plan, ASK_LIMITS.detail) ? 'Plan' : 'Question', stored.question, answerActions());

  // A scheduled prompt that was not sent, or a scheduled script that failed: an error, not a question.
  const then = item.schedule_state === 'due' ? objectOf(item.then_action) : null;
  const failedRun = Boolean(then && (then.kind === 'prompt' || then.kind === 'script'));
  if (failedRun || pending.kind === 'error') {
    const actions = open ? [action('open_session', 'Open session', PRIMARY), closing(QUIET)] : [closing(PRIMARY)];
    return build('error', 'Stopped with an error', first(failedRun ? '' : pending.text, item.attention_reason, 'It stopped with an error.'), actions);
  }
  if (pending.kind === 'permission') {
    return build('permission', 'Permission', first(pending.text, item.attention_reason, 'It asks for a permission.'), answerActions(), pending.command, 'command');
  }
  return build('question', 'Question', first(pending.text, item.attention_reason, 'Open it to see what it asks.'), answerActions());
}

// An ask that came from another engine, cleaned and cut again; null when it is not one.
export function cleanAsk(value) {
  if (!value || typeof value !== 'object' || !ASK_KINDS.includes(value.kind)) return null;
  const label = clean(value.label, 80);
  const text = clean(value.text, ASK_LIMITS.text);
  const actions = (Array.isArray(value.actions) ? value.actions : []).filter(entry => entry && ASK_ACTION_IDS.includes(entry.id) && clean(entry.label, 80)).slice(0, 6)
    .map(entry => action(entry.id, clean(entry.label, 80), { ...(entry.primary === true ? PRIMARY : {}), ...(entry.tone === 'danger' || entry.tone === 'quiet' ? { tone: entry.tone } : {}) }));
  if (!label || !text || !actions.length) return null;
  return build(value.kind, label, text, actions, typeof value.detail === 'string' ? value.detail : '', value.detail_kind === 'command' ? 'command' : 'text');
}

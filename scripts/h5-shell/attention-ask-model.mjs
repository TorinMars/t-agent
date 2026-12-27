// What the page does with the ask of an item (lib/attention-ask.mjs), as pure decisions (test/attention-ask-page.test.js): which ask a row has from what
// the page knows of the item's session, and which buttons it draws ("The page" in docs/design/attention-updates.md). AskCard.jsx draws them.
import { askOf, cleanAsk } from '../../lib/attention-ask.mjs';
import { SNOOZE_CAPABILITY, engineHas, engineOf, isDueReminder, readOnlyOf, safeLink } from './attention-model.mjs';

// The texts lib/attention-ask.mjs writes itself. Only these (and the restart task's, keep.mjs) are translated; every other text is the person's or the agent's.
export const ASK_DEFAULT_TEXTS = Object.freeze([
  'It is time.', 'Finished. Check it and confirm.', 'Was it you? If not, sign that device out.', 'A restart interrupted sessions.',
  'It stopped with an error.', 'It asks for a permission.', 'Open it to see what it asks.',
]);
// A report's reason, written by the server with the number of its steps (i18n-zh-extra.js).
const CHECK_STEPS = /^Check (1 step|\d+ steps) and confirm\.$/;
export const isDefaultText = text => ASK_DEFAULT_TEXTS.includes(text) || CHECK_STEPS.test(text);
// The actions of the page's rows. There is no inline reply in a row, so `reply` is never drawn.
const NOT_ON_PAGE = new Set(['reply']);
// The actions that need the session: left out of an ask another engine made when the page does not find that session.
const NEEDS_SESSION = new Set(['open_session', 'reply']);

// What an ask of a read-only copy keeps: the actions that change nothing.
const READS = new Set(['open_session', 'open_link']);

// Later (the page's snooze of a due reminder): not for the copy of another device, nor on an engine without it.
export const canLater = (item, sources) => Boolean(item && isDueReminder(item) && !item.copy && engineHas(sources, engineOf(item), SNOOZE_CAPABILITY) !== false);

// The first action left stands in when the primary one was left out.
function withPrimary(actions) {
  if (actions.some(action => action.primary) || !actions.length) return actions;
  const [first, ...rest] = actions;
  return [{ id: first.id, label: first.label, primary: true }, ...rest];
}

// `session`: the session the page found for the item (sessionOf) or null. `later`: whether Later can run (canLater).
export function pageAsk(item, { session = null, later = false } = {}) {
  if (!item) return null;
  let ask;
  if (session) ask = askOf(item, { session: { open: true, live: false } });
  else {
    const given = item.ask ? cleanAsk(item.ask) : null;
    const kept = given ? given.actions.filter(action => !NEEDS_SESSION.has(action.id)) : [];
    ask = kept.length ? { ...given, actions: kept } : askOf(item);
  }
  // A due reminder that is not To do any more is still a row of the Needs you sheet.
  if (!ask && isDueReminder(item)) ask = askOf({ ...item, status: 'todo' });
  if (!ask) return null;
  const actions = ask.actions.filter(action => !NOT_ON_PAGE.has(action.id) && (READS.has(action.id) || !readOnlyOf(item))
    && (action.id !== 'later' || later) && (action.id !== 'open_link' || Boolean(safeLink(item.link_url))));
  return { ...ask, actions: withPrimary(actions) };
}

// The data-action of each button: the names the rows had before stay.
const DATA_ACTION = { done: 'mark-as-done', send_back: 'reject', open_session: 'open-session', open_link: 'open-link' };
// -> [{ id, action, label, variant: 'contained' | 'text', color: 'primary' | 'error' | 'inherit', quiet }]; `label` is the English key.
export function askButtons(ask) {
  return ((ask && ask.actions) || []).map(entry => ({
    id: entry.id,
    action: DATA_ACTION[entry.id] || entry.id,
    label: entry.id === 'send_back' ? 'Send back\u2026' : entry.label,
    variant: entry.primary ? 'contained' : 'text',
    color: entry.tone === 'danger' ? 'error' : entry.tone === 'quiet' && !entry.primary ? 'inherit' : 'primary',
    quiet: entry.tone === 'quiet' && !entry.primary,
  }));
}

// A scheduled task's retry (retryActions, attention-schedule.mjs) is what the row asks for: the one contained button, first.
const RETRY = new Set(['Send now', 'Run again']);
export const retryOf = names => (names || []).find(name => RETRY.has(name)) || null;
// The buttons of an ask's card: with a retry, that one is contained and the ask's own are all text.
export function cardButtons(ask, retry = null) {
  const own = askButtons(ask);
  if (!retry) return own;
  const lead = { id: 'retry', action: retry.toLowerCase().replace(/ /g, '-'), label: retry, variant: 'contained', color: 'primary', quiet: false };
  return [lead, ...own.map(button => ({ ...button, variant: 'text' }))];
}

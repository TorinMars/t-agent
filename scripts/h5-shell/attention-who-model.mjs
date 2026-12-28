// The pure rules of "Who is working" in the steward's pane (docs/design/attention-steward.md): one row for each assignee from what the column of
// assignees already loads (the assignees, the tasks of every engine, what the page knows of the sessions). Nothing is computed that the data does not
// say. No DOM and no requests (test/attention-who-model.test.js); AttentionWho.jsx draws.
import { CLOSED_STATUSES, contextOf, keyOf, needsCount } from './attention-model.mjs';
import { tasksOf, tileState } from './attention-assignees-model.mjs';
import { cardText, storedAsk, storedReport } from './attention-desk-model.mjs';

const timeOf = value => Date.parse(value || '') || 0;
const newest = (a, b) => timeOf(b.updated_at) - timeOf(a.updated_at);
// Since when the task waits for the person: the time of its ask or report, else of its last change.
const waitsSince = item => (storedAsk(item) || {}).at || (storedReport(item) || {}).at || item.updated_at || null;
// The longest first; one without a time after those with one.
const longestFirst = (a, b) => (timeOf(a.since) || Infinity) - (timeOf(b.since) || Infinity);
// The words of the folded ones: what the tile says, except that an open session with nothing to do is "idle".
const restWord = look => (look.word === 'session open' ? 'idle' : look.word);

// `resolve(session)`: map-session-links.mjs, or null. -> { working: [row], waiting: [row], rest: [row] }, a row being
// { id, name, short, look, dim, group: 'need' | 'run' | 'rest', word, task: { key, id, title } | null, ask: { text, translate } | null, step, more, since }.
export function whoRows(assignees, items, instanceOf, resolve = () => null, steward = null) {
  const out = { waiting: [], working: [], rest: [] };
  const itself = session => Boolean(steward && session) && session.instance === steward.instance && String(session.task) === String(steward.task) && session.terminal === steward.terminal;
  for (const assignee of assignees || []) {
    if (itself(assignee.session)) continue;
    const found = resolve(assignee.session);
    const look = tileState(assignee, items, instanceOf, found);
    const session = found && found.item;
    const open = tasksOf(assignee, items, instanceOf).filter(item => !CLOSED_STATUSES.includes(item.status));
    const group = look.look === 'need' ? 'need' : look.look === 'run' ? 'run' : 'rest';
    let task = null;
    let since = null;
    if (group === 'need') {
      task = open.filter(item => needsCount([item])).sort((a, b) => longestFirst({ since: waitsSince(a) }, { since: waitsSince(b) }))[0] || null;
      since = task ? waitsSince(task) : (session && session.activity === 'needs' && session.since) || null;
    } else {
      task = open.filter(item => item.status === 'working').sort(newest)[0] || null;
      // The session's own state time; else when its turn began; else the task's last change.
      if (group === 'run') since = (session && session.activity === 'working' && session.since) || (task && (contextOf(task).turn_started_at || task.updated_at)) || null;
    }
    const said = group === 'need' && task ? cardText(task) : null;
    const row = {
      id: assignee.id, name: assignee.name, short: assignee.short, look: look.look, dim: look.dim, group,
      word: group === 'need' ? 'waits for you' : group === 'run' ? 'at work' : restWord(look),
      task: task ? { key: keyOf(task), id: task.id, title: task.title } : null,
      ask: said && said.text ? said : null,
      step: group !== 'need' && task && task.custom_status ? String(task.custom_status) : '',
      more: task ? open.length - 1 : 0,
      since,
    };
    out[group === 'need' ? 'waiting' : group === 'run' ? 'working' : 'rest'].push(row);
  }
  out.waiting.sort(longestFirst);
  out.working.sort(longestFirst);
  return out;
}

// The fold choices, kept in the shared page state as one text: { folded, rest }.
export function foldOf(text) {
  try { const value = JSON.parse(text) || {}; return { folded: value.folded === true, rest: value.rest === true }; } catch { return { folded: false, rest: false }; }
}
export const foldText = fold => (fold.folded || fold.rest ? JSON.stringify({ folded: Boolean(fold.folded), rest: Boolean(fold.rest) }) : null);

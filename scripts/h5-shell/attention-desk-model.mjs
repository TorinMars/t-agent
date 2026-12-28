// The pure rules of the Desk view of T-Attention ("The desk on the page" in docs/design/attention-desk.md): which section a task is in and which of its
// parts speaks for it, the words of a row, the thread of a task and the choices of the capture box. No DOM and no requests
// (test/attention-desk-model.test.js); AttentionDesk.jsx and its files draw, attention-desk-feed.mjs asks the server.
import {
  CLOSED_STATUSES, compareItems, contextOf, dayOf, engineOf, eventSentence, isDueReminder, isWaiting, keyOf, today,
} from './attention-model.mjs';
import { isDefaultText, pageAsk } from './attention-ask-model.mjs';

export const SECTIONS = Object.freeze([
  Object.freeze({ key: 'turn', label: 'Your turn' }),
  Object.freeze({ key: 'progress', label: 'In progress' }),
  Object.freeze({ key: 'mine', label: 'Mine' }),
  Object.freeze({ key: 'scheduled', label: 'Planned' }),
  Object.freeze({ key: 'done', label: 'Done today' }),
]);
export const EVENT_LIMIT = 100; // what GET <engine>/:id answers at most
export const REPLY_LINES = 12;
const ASKED_SKEW_MS = 5 * 60000;

const parentKeyOf = item => {
  const raw = item && item.parent_id;
  if (raw === null || raw === undefined || raw === '') return null;
  return item.key != null ? `${engineOf(item)}:${Number(raw)}` : Number(raw);
};
const ENDED = ['done', 'cancelled'];
const timeOf = value => { const at = Date.parse(value || ''); return Number.isFinite(at) ? at : 0; };

// Whether a line, a tick or a hand out can be sent for it: the routes are this machine's, not another engine's and not a read copy's.
export const canSend = item => engineOf(item) === 'local' && !item.copy;
export const hasSession = item => { const context = contextOf(item); return Boolean(context.assignee || context.tagent); };

// How urgent an open member of a tree is (the lowest speaks for the tree): what waits for the person first, as the Home view orders it.
function urgency(item) {
  if (item.status === 'waiting_user') return 0;
  if (item.status === 'review') return 1;
  if (isDueReminder(item)) return 2;
  if (item.status === 'failed') return 3;
  if (item.status === 'working') return 4;
  return hasSession(item) ? 5 : 6;
}
const sectionOfRank = rank => (rank <= 3 ? 'turn' : rank <= 5 ? 'progress' : 'mine');
// The steward's own listener task (`context.steward`, set by the server; docs/design/attention-steward.md): the desk does not list it. A task it added for
// the person (`steward_made`) is the person's and is listed as any other.
export const isStewards = item => contextOf(item).steward === true;

// The tree under a root, depth first, as [{ item, depth }] without the root. Never loops.
function descendants(root, kids) {
  const out = [];
  const seen = new Set([keyOf(root)]);
  const walk = (item, depth) => {
    for (const child of kids.get(keyOf(item)) || []) {
      if (seen.has(keyOf(child))) continue;
      seen.add(keyOf(child));
      out.push({ item: child, depth });
      walk(child, depth + 1);
    }
  };
  walk(root, 0);
  return out;
}

const engineRank = engines => {
  const at = new Map((engines || ['local']).map((key, index) => [key, index]));
  return item => (at.has(engineOf(item)) ? at.get(engineOf(item)) : at.size);
};

// The desk: { turn: [row], progress: [row], mine: [row], scheduled: [row], done: [row], earlier: [row] }. A row is { key, item, lead, parts, section }:
// `item` the top-level task, `lead` the member of its tree that speaks for it (the ask or the report is its), `parts` its sub-tasks [{ item, depth }].
export function deskSections(items, { engines = null, now = new Date() } = {}) {
  const list = (items || []).filter(item => item && item.id != null && !isStewards(item));
  const known = new Set(list.map(keyOf));
  const rank = engineRank(engines);
  const compare = (a, b) => rank(a) - rank(b) || compareItems(a, b);
  const kids = new Map();
  const roots = [];
  for (const item of list) {
    const parent = parentKeyOf(item);
    if (parent !== null && parent !== keyOf(item) && known.has(parent)) {
      if (!kids.has(parent)) kids.set(parent, []);
      kids.get(parent).push(item);
    } else roots.push(item);
  }
  for (const children of kids.values()) children.sort(compare);
  const out = { turn: [], progress: [], mine: [], scheduled: [], done: [], earlier: [] };
  const day = today(now);
  for (const root of roots) {
    const parts = descendants(root, kids);
    const members = [root, ...parts.map(part => part.item)];
    const ended = ENDED.includes(root.status);
    let lead = null;
    let best = Infinity;
    let timed = null;
    for (const member of members) {
      if (isWaiting(member)) {
        if (!CLOSED_STATUSES.includes(member.status) && (!timed || nextAt(member) < nextAt(timed))) timed = member;
        continue;
      }
      // A failed task asks for the person; one under a task that is over does not any more.
      if (ENDED.includes(member.status) || (member.status === 'failed' && ended)) continue;
      const value = urgency(member);
      if (value < best || (value === best && lead && compare(member, lead) < 0)) { best = value; lead = member; }
    }
    const base = { key: keyOf(root), item: root, parts };
    if (lead) out[sectionOfRank(best)].push({ ...base, lead, section: sectionOfRank(best), rank: best });
    else if (timed) out.scheduled.push({ ...base, lead: timed, section: 'scheduled' });
    else {
      const changed = members.reduce((latest, member) => (timeOf(member.updated_at) > timeOf(latest) ? member.updated_at : latest), root.updated_at);
      out[dayOf(changed) === day ? 'done' : 'earlier'].push({ ...base, lead: root, section: 'done', changed });
    }
  }
  out.turn.sort((a, b) => a.rank - b.rank || compare(a.item, b.item));
  out.progress.sort((a, b) => a.rank - b.rank || compare(a.item, b.item));
  out.mine.sort((a, b) => compare(a.item, b.item));
  out.scheduled.sort((a, b) => (nextAt(a.lead) - nextAt(b.lead)) || compare(a.item, b.item));
  const newest = (a, b) => timeOf(b.changed) - timeOf(a.changed) || compare(a.item, b.item);
  out.done.sort(newest);
  out.earlier.sort(newest);
  return out;
}
function nextAt(item) {
  const at = Date.parse(item.snoozed_until || item.next_at || '');
  return Number.isFinite(at) ? at : Infinity;
}

// The rows that are drawn, top to bottom (J and K walk them).
export function visibleKeys(sections, { done = false, earlier = false } = {}) {
  return [...sections.turn, ...sections.progress, ...sections.mine, ...sections.scheduled, ...(done ? sections.done : []), ...(done && earlier ? sections.earlier : [])].map(row => row.key);
}
export function stepKey(keys, current, step) {
  if (!keys.length) return null;
  const at = keys.indexOf(current);
  if (at < 0) return keys[0];
  return keys[Math.max(0, Math.min(keys.length - 1, at + step))];
}
export const rowOf = (sections, key) => [sections.turn, sections.progress, sections.mine, sections.scheduled, sections.done, sections.earlier].flat().find(row => row.key === key) || null;
// The row of the task `key` names (a root or a part of one).
export const rowHolding = (sections, key) => [sections.turn, sections.progress, sections.mine, sections.scheduled, sections.done, sections.earlier].flat()
  .find(row => row.key === key || row.parts.some(part => keyOf(part.item) === key)) || null;
// The row of Your turn that follows `key` once it leaves: the one after it, else the one before it, else none.
export function nextTurn(turn, key) {
  const at = turn.findIndex(row => row.key === key);
  if (at < 0) return null;
  const next = turn[at + 1] || turn[at - 1];
  return next ? next.key : null;
}

// ---- The ask and the report as they are stored ----
export function storedAsk(item) {
  const ask = item && item.status === 'waiting_user' ? contextOf(item).ask : null;
  if (!ask || !ask.question) return null;
  return { ...ask, options: Array.isArray(ask.options) ? ask.options : [] };
}
export function storedReport(item) {
  const report = item ? contextOf(item).report : null;
  if (!report || !report.conclusion) return null;
  const list = value => (Array.isArray(value) ? value : []);
  return { ...report, did: list(report.did), verified: list(report.verified), unverified: list(report.unverified), needs: list(report.needs), outputs: list(report.outputs) };
}
// The option that is drawn contained: the recommended one, else the first.
export const leadOption = options => Math.max(0, (options || []).findIndex(option => option.recommended));

// The small outlined label of a row of Your turn: { label (English), tone: 'warning' | 'info' | 'primary' | 'error' }.
export function kindOf(item) {
  if (item.status === 'review') return { label: 'Report', tone: 'info' };
  if (isDueReminder(item)) return { label: 'Reminder', tone: 'primary' };
  if (item.status === 'failed') return { label: 'Error', tone: 'error' };
  const ask = storedAsk(item);
  if (ask) return { label: ask.plan ? 'Plan' : 'Question', tone: 'warning' };
  const found = pageAsk(item);
  return { label: found ? found.label : 'Question', tone: found && found.kind === 'error' ? 'error' : 'warning' };
}
// What a card of the phone says under the title: { text, translate } (a default text of the ask is translated by the page).
export function cardText(item) {
  const report = item.status === 'review' ? storedReport(item) : null;
  const ask = storedAsk(item);
  if (ask) return { text: ask.question, translate: false };
  if (report) return { text: report.conclusion, translate: false };
  if (item.status === 'review' && item.result) return { text: String(item.result), translate: false };
  if (item.status === 'failed') return { text: String(item.attention_reason || 'It stopped with an error.'), translate: !item.attention_reason };
  const found = pageAsk(item);
  return found ? { text: found.text, translate: isDefaultText(found.text) } : { text: '', translate: false };
}

// The state of a task in words, for the header of its page. `activity`: the status of its session (sessionOf) or null.
export function stateWord(row, { activity = null } = {}) {
  const item = row.lead;
  if (row.section === 'turn') return item.status === 'review' ? 'reported' : 'waits for you';
  if (row.section === 'progress') {
    if (item.status === 'todo') return 'not started';
    return activity === 'idle' ? 'idle' : 'working';
  }
  if (row.section === 'mine') return 'mine';
  if (row.section === 'scheduled') return 'scheduled';
  return 'done';
}

// The dim words of a row of In progress: [{ text, translate }] joined with " · " by the page.
export function progressWords(item, { unsent = false } = {}) {
  if (unsent) return [{ text: 'Not sent yet', translate: true }];
  if (item.status === 'todo') return [{ text: 'Not started', translate: true }];
  const title = String(item.title || '').trim();
  const note = String(item.notes || '').split('\n').map(line => line.trim()).find(line => line && line !== title) || '';
  return [String(item.custom_status || '').trim(), note].filter(Boolean).map(text => ({ text, translate: false }));
}

// The person in charge of a task: the assignee's name, else its session's name (`session`: what sessionOf found), else ''.
export function personName(item, assignees, session, sessionName = () => '') {
  const id = contextOf(item).assignee;
  const found = id ? (assignees || []).find(entry => entry.id === id) : null;
  if (found) return found.name;
  return session ? sessionName(session) : '';
}

// How long, as ['now'] | ['min', n] | ['hour', n] | ['day', n] ('' for no time): the page says it in its language.
export function waitedParts(iso, now = Date.now()) {
  const at = Date.parse(iso || '');
  if (!Number.isFinite(at)) return [''];
  const minutes = Math.floor(Math.max(0, now - at) / 60000);
  if (minutes < 1) return ['now'];
  if (minutes < 60) return ['min', minutes];
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? ['hour', hours] : ['day', Math.floor(hours / 24)];
}
export const WAITED_WORDS = { now: 'now', min: '{1} min', hour: '{1} h', day: '{1} d' };

// ---- The thread ----
const dataOf = event => {
  if (!event || !event.data) return {};
  if (typeof event.data === 'object') return event.data;
  try { return JSON.parse(event.data) || {}; } catch { return {}; }
};
const PERSON = new Set(['prompt', 'instruction', 'answer']);
const AGENT_TEXT = new Set(['question', 'permission', 'error']);

// The lines of a task, oldest first, from its events (the route gives them newest first). `item` is the task as the list has it: the ask or report that
// the block above already shows is left out, and its last reply follows when it is not older than the person's last line.
// Lines: { type: 'me', id, at, text, tag, via, sentBack } | { type: 'theirs', id, at, kind, text } | { type: 'turns', id, count, until, sentences }
// | { type: 'approval', id, at, decision, tool, command, reason } (the steward's decision on a permission request)
// | { type: 'latest', text } | { type: 'earlier' } (the route gave its most: there is more in Edit details).
// `asked`: the lines this page sent to the steward about the task that no event holds ([{ id, at, text, via }]); they take their place by time.
export function deskThread(item, events, asked = []) {
  // A stored question takes the place of one line of this page with its words that was sent at about its time (the clocks of two machines may differ).
  const held = (events || []).filter(event => dataOf(event).to === 'steward');
  const stored = line => {
    const at = held.findIndex(event => String(dataOf(event).text || '') === line.text && timeOf(event.at) >= timeOf(line.at) - ASKED_SKEW_MS);
    if (at < 0) return false;
    held.splice(at, 1);
    return true;
  };
  const own = (asked || []).filter(line => !stored(line)).map(line => ({ id: line.id, at: line.at, type: 'activity', data: { kind: 'instruction', text: line.text, via: line.via, to: 'steward' } }));
  const sorted = [...(events || []), ...own].filter(Boolean)
    .sort((a, b) => timeOf(a.at) - timeOf(b.at) || (Number(a.id) || 0) - (Number(b.id) || 0));
  const ask = item ? storedAsk(item) : null;
  const report = item ? storedReport(item) : null;
  const out = [];
  if ((events || []).length >= EVENT_LIMIT) out.push({ type: 'earlier' });
  let run = null;
  let mineAt = 0;
  let agentAt = 0; // when the agent last said or ended something
  const close = () => { run = null; };
  for (const event of sorted) {
    if (event.type !== 'activity') continue;
    const data = dataOf(event);
    const kind = data.kind;
    const text = String(data.text || '');
    const note = kind === 'note' && /^Rejected(?::|$)/.test(text);
    if (kind === 'approval' && data.by === 'steward') {
      close();
      out.push({ type: 'approval', id: event.id, at: event.at, decision: data.decision, tool: data.tool || '', command: data.command || '', reason: data.reason || '' });
    } else if (kind === 'note' && data.by === 'steward') {
      close();
      if (text) out.push({ type: 'steward', id: event.id, at: event.at, text });
    } else if (PERSON.has(kind) || note || data.to === 'steward') {
      close();
      if (!text) continue;
      const toSteward = data.to === 'steward';
      // A question to the steward says nothing to the session, so it does not push the session's latest reply out.
      if (!toSteward) mineAt = Math.max(mineAt, timeOf(event.at));
      out.push({ type: 'me', id: event.id, at: event.at, text, tag: data.tag || null, via: data.via || null, sentBack: Boolean(data.send_back) || note, ...(toSteward ? { toSteward: true } : {}) });
    } else if (kind === 'ask' || kind === 'report') {
      close();
      agentAt = Math.max(agentAt, timeOf(event.at));
      const stored = data[kind];
      const current = kind === 'ask' ? ask : report;
      if (current && stored && stored.id === current.id) continue; // the block shows it
      if (text) out.push({ type: 'theirs', id: event.id, at: event.at, kind, text });
    } else if (AGENT_TEXT.has(kind)) {
      close();
      agentAt = Math.max(agentAt, timeOf(event.at));
      if (text) out.push({ type: 'theirs', id: event.id, at: event.at, kind, text });
    } else if (kind === 'turn_end' || kind === 'resumed') {
      if (kind === 'turn_end') agentAt = Math.max(agentAt, timeOf(event.at));
      if (!run) { run = { type: 'turns', id: event.id, count: 0, until: event.at, sentences: [] }; out.push(run); }
      if (kind === 'turn_end') run.count += 1;
      run.until = event.at;
      const sentence = eventSentence(event);
      if (sentence) run.sentences.push({ key: sentence.key, text: sentence.text, at: event.at });
    }
  }
  const context = item ? contextOf(item) : {};
  const reply = String(context.last_reply || '').trim();
  if (reply && (agentAt || timeOf(item.updated_at)) >= mineAt) out.push({ type: 'latest', text: reply });
  return out;
}

// ---- The capture box ----
export const CAPTURE_MINE = 'mine';
export const CAPTURE_AUTO = 'auto'; // "Auto": the steward files it
export const CAPTURE_LIMIT = 300;
// The choices of "To": Auto first while the steward can be given something (`auto`), Mine, then every assignee.
export const captureTargets = (assignees, { auto = false } = {}) => [
  ...(auto ? [{ value: CAPTURE_AUTO, name: null }] : []), { value: CAPTURE_MINE, name: null }, ...(assignees || []).map(entry => ({ value: entry.id, name: entry.name })),
];
// The remembered choice while it is still there, else Auto where it is offered, else Mine.
export function pickedTarget(stored, assignees, { auto = false } = {}) {
  if (stored === CAPTURE_MINE || (assignees || []).some(entry => entry.id === stored)) return stored;
  return auto ? CAPTURE_AUTO : CAPTURE_MINE;
}

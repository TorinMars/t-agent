// The Updates view of T-Attention as pure decisions (test/attention-updates-page.test.js): the list of messages of agent sessions, its pages, the read
// marks, the unread count and what a failed read says ("The page" in docs/design/attention-updates.md). The requests are attention-feed.mjs's.

export const UPDATES_PAGE = 100;

export const emptyUpdates = () => ({ supported: null, status: 'idle', items: [], total: 0, unread: 0, offline: '' });

const listOf = answer => (answer && Array.isArray(answer.updates) ? answer.updates.filter(entry => entry && Number.isFinite(entry.id)) : null);
const count = value => (Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);

// The newest page, over what is already listed: the older pages the person loaded stay, the rows within the page are replaced by it.
export function takeNewest(state, answer) {
  const page = listOf(answer);
  if (!page) return state;
  const total = count(answer.total);
  const floor = page.length ? page[page.length - 1].id : Infinity;
  const older = page.length && page.length < total ? state.items.filter(entry => entry.id < floor) : [];
  return { ...state, supported: true, status: 'ready', offline: '', items: [...page, ...older].slice(0, Math.max(total, page.length)), total, unread: count(answer.unread) };
}
// An older page (`before=<the last id>`).
export function takeOlder(state, answer) {
  const page = listOf(answer);
  if (!page) return state;
  const known = new Set(state.items.map(entry => entry.id));
  const items = [...state.items, ...page.filter(entry => !known.has(entry.id))];
  // Nothing older came: there is no more, whatever the total said.
  return { ...state, items, total: items.length === state.items.length ? items.length : count(answer.total), unread: count(answer.unread) };
}
export const hasOlder = state => state.items.length > 0 && state.items.length < state.total;

// Read marks, drawn at once; `what` is a list of ids or 'all'.
export function markRead(state, what) {
  const ids = what === 'all' ? null : new Set(what);
  let marked = 0;
  const items = state.items.map(entry => {
    if (entry.read || (ids && !ids.has(entry.id))) return entry;
    marked += 1;
    return { ...entry, read: true };
  });
  return { ...state, items, unread: what === 'all' ? 0 : Math.max(0, state.unread - marked) };
}

// A server without the route answers 404 (or reads "updates" as a task id: 400, 405); one without T-Attention 501. No entry then.
const NO_ROUTE = new Set([400, 404, 405, 501]);
// A read that failed: `offline` is the server's sentence while the main engine cannot be reached.
export function takeFailure(state, error) {
  const status = error && error.status;
  if (NO_ROUTE.has(status)) return { ...emptyUpdates(), supported: false };
  const offline = error && error.data && error.data.error === 'ATTENTION_MAIN_OFFLINE' ? String(error.data.message || '') : '';
  // A network failure before any answer says nothing about the route.
  return { ...state, supported: state.supported || (status ? true : state.supported), status: 'error', offline };
}

// The time of a row: today "09:42", earlier "Dec 24, 21:05" (with the year when it is another one).
export function updateTime(value, now = new Date(), lang = 'en') {
  const at = new Date(value);
  if (!Number.isFinite(at.getTime())) return '';
  const locale = lang === 'zh' ? 'zh-CN' : 'en-US';
  const time = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
  const today = at.toDateString() === now.toDateString();
  const day = today ? {} : { month: 'short', day: 'numeric', ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) };
  return new Intl.DateTimeFormat(locale, { ...day, ...time }).format(at);
}

export const firstLine = text => String(text || '').split('\n').map(line => line.trim()).find(Boolean) || '';

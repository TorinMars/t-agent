// The pure helpers of the Mail page (Mail.jsx; "The inbox page" in docs/design/mail.md): the message id of a link, the search box words, the query of the
// list request, the time of a row, and the list edits. No React and no requests (test/h5-mail-model.test.js runs them in Node).

// What lib/mail-ids.js makes: <account>.<base64url folder>.<uidvalidity>.<uid>.
export const MAIL_ID = /^ma-[a-z0-9]{8}\.[A-Za-z0-9_-]+\.\d+\.\d+$/;
export const isMailId = value => typeof value === 'string' && MAIL_ID.test(value);

// ?mail=1 (the inbox) and ?mail=<message id> (that message): { id } or {}.
export const targetOf = value => (isMailId(value) ? { id: value } : {});

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const WORDS = ['from', 'to', 'subject', 'since', 'before'];

// The words of the search box: `from:bob subject:"May invoice" since:2026-11-01 is:unread` and free text. A word with a name the search does not know
// stays in the text, and so does a date that is not YYYY-MM-DD, so nothing typed is lost. -> { q, from?, to?, subject?, since?, before?, unread? }
export function parseSearch(input) {
  const out = {};
  const text = [];
  const pattern = /(\w+):(?:"([^"]*)"|(\S+))|"([^"]*)"|(\S+)/g;
  let found;
  const source = String(input == null ? '' : input);
  while ((found = pattern.exec(source))) {
    const name = found[1] ? found[1].toLowerCase() : '';
    const value = found[2] !== undefined ? found[2] : found[3];
    if (name === 'is' && String(value).toLowerCase() === 'unread') out.unread = true;
    else if (WORDS.includes(name) && value && ((name !== 'since' && name !== 'before') || DATE.test(value)) && out[name] === undefined) out[name] = value;
    else text.push(found[0].replace(/^"|"$/g, ''));
  }
  const q = text.join(' ').trim();
  return q ? { ...out, q } : out;
}

// The query string of GET /api/mail/messages for the page's filters: { account, folder, unread, search } and the cursor of "Load more".
export function listQuery({ account = '', folder = '', unread = false, search = '', cursor = '', limit = 30 } = {}) {
  const parsed = parseSearch(search);
  const params = new URLSearchParams();
  if (account) params.set('account', account);
  if (account && folder) params.set('folder', folder);
  if (unread || parsed.unread) params.set('unread', '1');
  for (const name of ['q', ...WORDS]) if (parsed[name]) params.set(name, parsed[name]);
  if (cursor) params.set('cursor', cursor);
  params.set('limit', String(limit));
  return params.toString();
}

// The time of a row: today the clock, this year the day and month, before that the date. `locale` undefined: the browser's.
export function timeLabel(iso, now = new Date(), locale = undefined) {
  const at = new Date(iso);
  if (!iso || Number.isNaN(at.getTime())) return '';
  if (at.toDateString() === now.toDateString()) return at.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  if (at.getFullYear() === now.getFullYear()) return at.toLocaleDateString(locale, { month: 'short', day: 'numeric' });
  return at.toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric' });
}
export const fullTime = (iso, locale = undefined) => {
  const at = new Date(iso);
  return iso && !Number.isNaN(at.getTime()) ? at.toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' }) : '';
};

export const senderOf = person => (person && (person.name || person.address)) || '';
export const personText = person => (person ? (person.name && person.name !== person.address ? `${person.name} <${person.address}>` : person.address) : '');

// The size of an attachment ("12 KB").
export function sizeText(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

// A page of messages joined to the ones before it, each id once (a message that arrived while the person read pushes the next page by one).
export function appendPage(current, page) {
  const seen = new Set(current.map(item => item.id));
  return [...current, ...page.filter(item => !seen.has(item.id))];
}
export const withoutMessage = (list, id) => list.filter(item => item.id !== id);
export const withUnread = (list, id, unread) => list.map(item => (item.id === id ? { ...item, unread } : item));

// The row to show after the open message left the list (archived): the one that took its place, else the one before it, else none.
export function neighbour(list, id) {
  const at = list.findIndex(item => item.id === id);
  if (at === -1) return null;
  const next = list[at + 1] || list[at - 1];
  return next ? next.id : null;
}

// The folders of one account to choose from: the inbox first, then the others by their kind, as the server sent them.
export const folderChoices = folders => (Array.isArray(folders) ? folders : []).map(folder => ({ path: folder.path, name: folder.name || folder.path, kind: folder.kind || 'folder' }));

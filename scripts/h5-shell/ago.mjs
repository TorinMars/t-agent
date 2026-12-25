// How long ago a time was, the short form the lists of the apps use ("Edited 4 min ago": Prototypes, Mind maps, Shared clipboard). No imports, so the
// mind map bundle takes it without the Prototypes model.

// A time as a word and a number, for the page to say in its language: ['now'] | ['min', n] | ['hour', n] | ['day', n] | ['date', 'Dec 10'].
export function agoParts(iso, now = Date.now()) {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return ['date', ''];
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 45) return ['now'];
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return ['min', Math.max(1, minutes)];
  const hours = Math.round(minutes / 60);
  if (hours < 24) return ['hour', hours];
  const days = Math.round(hours / 24);
  if (days < 7) return ['day', days];
  return ['date', new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })];
}

// The words for it. `translate` turns an English text into the page's language; `{1}` is filled in after it.
export function agoWords(iso, translate, now = Date.now()) {
  const [kind, value] = agoParts(iso, now);
  const fill = template => translate(template).replace('{1}', String(value));
  if (kind === 'now') return translate('just now');
  if (kind === 'min') return fill('{1} min ago');
  if (kind === 'hour') return fill('{1} h ago');
  if (kind === 'day') return fill(value === 1 ? '{1} day ago' : '{1} days ago');
  return value;
}

// ---- One way of writing a time (the lists of Settings → Account and security; "Lists of things" in docs/design/settings-rows.md) ----

// The page's language as a locale for the date words.
export const pageLocale = () => (typeof I18n !== 'undefined' && I18n.get() === 'zh' ? 'zh-CN' : 'en-US');

// A time of the server (ms or seconds since 1970, ISO text, or SQLite's "YYYY-MM-DD HH:MM:SS" in UTC) as ms, or NaN.
export function timeOf(value) {
  if (value === null || value === undefined || value === '') return NaN;
  if (typeof value === 'number') return value < 1e11 ? value * 1000 : value;
  const text = String(value).trim();
  if (/^\d+$/.test(text)) return timeOf(Number(text));
  const sqlite = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(text);
  return Date.parse(sqlite ? `${text.replace(' ', 'T')}Z` : text);
}

// "Dec 21", and "Dec 21, 2025" when it is not this year. '' without a time.
export function dayWords(at, { now = Date.now(), locale = pageLocale() } = {}) {
  if (!Number.isFinite(at)) return '';
  const date = new Date(at);
  const year = date.getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' };
  return date.toLocaleDateString(locale, { month: 'short', day: 'numeric', ...year });
}

// How long ago for the last week ("just now", "5 min ago", "3 h ago", "2 days ago"), then the day (dayWords).
export function sinceWords(at, translate, options = {}) {
  if (!Number.isFinite(at)) return '';
  const now = options.now ?? Date.now();
  const iso = new Date(at).toISOString();
  return agoParts(iso, now)[0] === 'date' ? dayWords(at, { ...options, now }) : agoWords(iso, translate, now);
}

// The exact time of an event: "10:38" today, "Dec 24, 23:58" before.
export function clockWords(at, { now = Date.now(), locale = pageLocale() } = {}) {
  if (!Number.isFinite(at)) return '';
  const date = new Date(at);
  const clock = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  if (date.toDateString() === new Date(now).toDateString()) return clock;
  return `${dayWords(at, { now, locale })}${locale.startsWith('zh') ? ' ' : ', '}${clock}`;
}

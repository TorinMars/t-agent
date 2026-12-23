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

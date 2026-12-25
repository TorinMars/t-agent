// What the rows of "Translation and voice input" say ("Settings rows" in docs/design/settings-rows.md). Pure functions (test/h5-translation-rows.test.js);
// `text` is English (with `args`, a `{1}` template for tfill) and translated by the page; a service's or a model's name stays as it is.

const state = (text, tone = 'default', args) => ({ text, tone, ...(args ? { args } : {}) });
// The feature comes from a linked service (`shared_from` of its config): nothing of this device's own is described.
const provided = shared => ({ state: shared.online === false ? state('Provided by {1} (offline)', 'warning', [shared.name]) : state('Provided by {1}', 'success', [shared.name]), desc: null });
const notSetUp = { state: state('Not set up'), desc: null };
const service = (name, hasKey) => (hasKey ? state(name, 'success') : state('No key', 'warning'));

// Translation, from what is stored: the chosen provider ('' for none), the providers of GET /api/translate/config and the "Review before sending"
// switch. Null before the answer is read.
export function translationRow(stored) {
  if (!stored) return { state: null, desc: null };
  if (stored.shared) return provided(stored.shared);
  const item = stored.provider ? stored.providers[stored.provider] : null;
  if (!item) return notSetUp;
  const hasKey = item.has_key !== undefined ? item.has_key === true : Boolean(item.hasApiKey);
  const model = item.model || '';
  return { state: service(item.label, hasKey), desc: model ? { text: stored.review ? '{1} · review before sending' : '{1} · sent at once', args: [model] } : null };
}

// Voice input, from what is stored: the engine's name ('' for none), whether its key is saved, and the region, language and model as far as they are set.
export function recognitionRow(stored) {
  if (!stored) return { state: null, desc: null };
  if (stored.shared) return provided(stored.shared);
  if (!stored.engine) return notSetUp;
  const parts = [stored.region, stored.language, stored.model].filter(Boolean);
  return { state: service(stored.engine, stored.hasKey), desc: parts.length ? { text: parts.join(' · ') } : null };
}

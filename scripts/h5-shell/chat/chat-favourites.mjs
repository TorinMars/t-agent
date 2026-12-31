// The three favourite "model + effort" combinations of the model menu ("Favourite combinations" in docs/design/claude-chat-page.md). Pure.
import { EFFORTS, effortsOf, modelFamily, modelMenu, modelName } from './chat-format.mjs';

// One shared page state key a slot (public/js/page-state.js MOVED), so two devices that change different slots both keep their change.
export const FAVOURITE_KEYS = ['h5-chat-combo-1', 'h5-chat-combo-2', 'h5-chat-combo-3'];
// The key of a slot, from 0 (a key builder test/local-storage-keys.test.js knows).
export const favouriteKey = slot => FAVOURITE_KEYS[slot];
// What a slot never set holds; none of it is written until the person saves. An emptied slot is stored as { model: '' }.
export const FAVOURITE_DEFAULTS = [{ model: 'fable', effort: 'max' }, { model: 'sonnet', effort: 'high' }, { model: '', effort: '' }];
const str = value => (typeof value === 'string' ? value : '');

// A stored text as { model, effort }, or null when there is none or it cannot be read.
export function parseFavourite(text) {
  let value = null;
  try { value = JSON.parse(text); } catch { return null; }
  if (!value || typeof value !== 'object' || typeof value.model !== 'string') return null;
  return { model: value.model, effort: value.model ? str(value.effort) : '' };
}
export const favouriteText = combo => JSON.stringify({ model: str(combo.model), effort: combo.model ? str(combo.effort) : '' });
export const favouritesOf = texts => FAVOURITE_DEFAULTS.map((fallback, i) => parseFavourite(texts[i]) || fallback);

// The entry of the session's model list a stored model means: by id, else (not for a provider's session) the first listed model of its family.
export function matchModel(info, id) {
  const models = (info && Array.isArray(info.models) ? info.models : []).filter(model => model && model.id);
  const exact = models.find(model => model.id === id);
  if (exact || !id || (info && info.backend)) return exact || null;
  const family = modelFamily(id);
  return [...modelMenu(info).main, ...models].find(model => model.id !== 'default' && modelFamily(model.id) === family) || null;
}
// The effort levels of one model of this session's list.
export const levelsOf = (info, entry) => effortsOf({ ...info, model: entry.id }).levels;
// The model's name without its version and without a remark in brackets: "Sonnet 5.6 (1M context)" -> "Sonnet".
export const plainName = name => str(name).replace(/\s*\(.*\)\s*$/, '').replace(/\s+v?\d+(?:\.\d+)*\b/gi, '').trim() || str(name);

// One slot as the menu draws it: null for an empty one, else { entry (null: not offered here), effort (what a tap sends, '' for none), name (short),
// full (with the version), level (the effort the words say), current (it is what the session runs on) }.
export function favouriteView(info, combo) {
  if (!combo.model) return null;
  const entry = matchModel(info, combo.model);
  const effort = entry && levelsOf(info, entry).includes(combo.effort) ? combo.effort : '';
  const family = modelFamily(combo.model);
  const full = entry ? modelName(entry) : `${family.slice(0, 1).toUpperCase()}${family.slice(1)}`;
  const current = entry ? modelMenu(info).current : null;
  return {
    entry, effort, full, name: plainName(full), level: entry ? effort : combo.effort,
    current: Boolean(current) && current.id === entry.id && (!effort || effort === info.effort),
  };
}

// A row of the edit dialog as it starts: the listed model the slot means, else the stored one, which is then kept as a choice of its own.
export function favouriteRow(info, combo) {
  const entry = matchModel(info, combo.model);
  return { model: entry ? entry.id : combo.model, effort: combo.effort };
}
// The levels a row offers: those of its model; every level for a stored model this session does not list.
export function rowLevels(info, model) {
  if (!model) return [];
  const entry = matchModel(info, model);
  return entry ? levelsOf(info, entry) : EFFORTS.map(([id]) => id);
}
// A row with another model chosen: the effort stays when that model has it.
export const withModel = (info, row, model) => ({ model, effort: rowLevels(info, model).includes(row.effort) ? row.effort : '' });
// The slots to write on Save: only the changed rows, as [{ slot, text }]. A slot left alone keeps what it holds.
export const favouriteChanges = (before, after) => after.flatMap((row, i) => (
  row.model === before[i].model && row.effort === before[i].effort ? [] : [{ slot: i, text: favouriteText(row) }]
));

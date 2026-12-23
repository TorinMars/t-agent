// The person's own words inside a translated sentence or label: no dictionary touches them (I18n.keep, public/js/i18n.js; "The person's own words" in
// docs/design/interface-language.md). Where a whole element is their words, give it translate="no" instead. Identity in English and without I18n.
export const keep = value => (typeof I18n !== 'undefined' && I18n.keep ? I18n.keep(value) : value);

// The one T-Attention item the server writes itself is the restart task (services/restart-reminder.js): its title and result are stored in English and
// shown in the person's language, the engine name after " \u00b7 " kept. Every other item's texts are the person's (or their agent's) words.
const serverWritten = item => Boolean(item && item.source === 'restart');
// For an element of its own (translate="no"): the server's sentence already translated, anything else as it is.
export const itemText = (item, text, t) => (text && serverWritten(item) ? t(String(text).replace(/ \u00b7 ([^\u00b7]+)$/, (all, name) => ` \u00b7 ${keep(name)}`)) : text);
// For a part of a sentence or an attribute: the same, the person's words marked.
export const itemWords = (item, text, t) => (serverWritten(item) ? itemText(item, text, t) : keep(text));

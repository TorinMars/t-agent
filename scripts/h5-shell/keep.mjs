// The person's own words inside a translated sentence or label: no dictionary touches them (I18n.keep, public/js/i18n.js; "The person's own words" in
// docs/design/interface-language.md). Where a whole element is their words, give it translate="no" instead. Identity in English and without I18n.
export const keep = value => (typeof I18n !== 'undefined' && I18n.keep ? I18n.keep(value) : value);

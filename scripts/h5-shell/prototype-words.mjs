// The small text helpers of the Prototypes page (Prototypes.jsx, PrototypeVersions.jsx, PrototypeCompare.jsx): a template with {1} {2} filled in after it is
// translated, a time as words, and a count of screens. The English words are the keys of the Chinese dictionary (public/js/i18n-zh-ui.js).
import { t } from './common.jsx';
import { agoParts } from './prototypes-model.mjs';

export const tf = (template, ...values) => t(template).replace(/\{(\d)\}/g, (all, number) => String(values[Number(number) - 1]));

export function agoText(iso) {
  const [kind, value] = agoParts(iso);
  if (kind === 'now') return t('just now');
  if (kind === 'min') return tf('{1} min ago', value);
  if (kind === 'hour') return tf('{1} h ago', value);
  if (kind === 'day') return tf(value === 1 ? '{1} day ago' : '{1} days ago', value);
  return value;
}
export const screensText = count => (count === 1 ? t('1 screen') : tf('{1} screens', count));

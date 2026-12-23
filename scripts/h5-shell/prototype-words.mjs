// The small text helpers of the Prototypes page (Prototypes.jsx, PrototypeVersions.jsx, PrototypeCompare.jsx): a template with {1} {2} filled in after it is
// translated, a time as words, and a count of screens. The English words are the keys of the Chinese dictionary (public/js/i18n-zh-ui.js).
import { t } from './common.jsx';
import { agoWords } from './ago.mjs';

export const tf = (template, ...values) => t(template).replace(/\{(\d)\}/g, (all, number) => String(values[Number(number) - 1]));

export const agoText = iso => agoWords(iso, t);
export const screensText = count => (count === 1 ? t('1 screen') : tf('{1} screens', count));

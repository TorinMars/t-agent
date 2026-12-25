// The stack of pages opened from Settings (an app's, T-Attention's, a plugin's, a notifier's, the rules page): the pure part of use-settings-pages.mjs, no React ("A page opened from
// Settings" in docs/design/page-navigation.md). A page that has a row of its own in the list is a peer of a group: it is always the whole stack. Any other page is pushed over what it
// was opened from. A page asked for with nothing under it (a link) stands over T-Attention's page when it is a notifier's or the rules page, else over "Apps and plugins".
import { BUILT_IN, RULES_PAGE_ID } from './plugin-catalog.mjs';

export const ATTENTION_PAGE_ID = 'feature:attention';

// Whether the page has a row of its own in the home's list (settings-home-model.mjs `homeSections`).
export const hasRow = (sections, id) => sections.some(section => section.rows.some(row => (row.type === 'app' || row.type === 'page') && row.page === id));

export const isNotifierPage = id => id === RULES_PAGE_ID || Boolean(BUILT_IN[id] && BUILT_IN[id].settings.some(part => part === 'notifier-config' || part === 'telegram'));

// The ids of the stack after `id` is opened over `ids`: a page with a row replaces everything, a page that is open already is returned to.
export function pushedIds(ids, id, row) {
  if (row) return [id];
  const at = ids.indexOf(id);
  return at >= 0 ? ids.slice(0, at + 1) : [...ids, id];
}

// The ids of the stack for a link to the page `id` (`ids`: what is open now).
export function linkedIds(ids, id, row) {
  if (row || !isNotifierPage(id)) return [id];
  return [ATTENTION_PAGE_ID, id];
}

// What changes from the entries `pages` ([{ id }]) to the ids `ids`: the common start stays as it is, the rest goes and what is new comes.
export function planStack(pages, ids) {
  let same = 0;
  while (same < pages.length && same < ids.length && pages[same].id === ids[same]) same += 1;
  return { kept: pages.slice(0, same), removed: pages.slice(same), added: ids.slice(same) };
}

// The settings cards that have edits which are not saved, and the one question that asks before they are lost ("Unsaved edits" in
// docs/design/page-files-and-settings.md). A card with `useUnsavedGuard(value, { title, group })` (Form.jsx) registers here while it is drawn; closing the Settings
// page and switching the tab ask first through `leaveSettings`, and the editor of the shared rules (SharedRules.jsx) asks the
// same question through `discardQuestion`. Pure functions, no React; the question itself is the one confirm dialog (`ui.confirm`, Confirm.jsx).
const cards = new Set();

// `card`: { title (English), group (a group id of settings-target.mjs), page (the id of the page opened from Settings that holds it, or null), unsaved(): boolean }.
export function registerCard(card) {
  cards.add(card);
  return () => { cards.delete(card); };
}

// The cards with unsaved edits: all of them, only those of one group, or only those of the pages `pages` (ids).
export const unsavedCards = (group = null, pages = null) => [...cards].filter(card => (!group || card.group === group) && (!pages || pages.includes(card.page)) && card.unsaved());

// The words of the question for the titles of the cards that have edits (English titles; `t` translates).
export function discardQuestion(titles, t = text => text) {
  const body = titles.length === 1 ? t(`${titles[0]} has edits that are not saved.`) : t(`${titles.length} settings cards have edits that are not saved.`);
  return { title: t('Discard changes?'), body: [body], confirmLabel: t('Discard'), cancelLabel: t('Keep editing'), destructive: true };
}

// `true` at once when nothing is edited (so closing stays synchronous), else a promise of the answer.
export function leaveSettings({ group = null, pages = null, t = text => text, confirm } = {}) {
  const open = unsavedCards(group, pages);
  if (!open.length) return true;
  return Promise.resolve(confirm(discardQuestion(open.map(card => card.title), t))).then(Boolean);
}

// The pure part of "On this page" (SettingsIndex.jsx; "The Settings home" in docs/design/apps-and-navigation.md): which headings of a group's page are
// listed and which entry is marked. No React, no DOM.

// `headings`: [{ id, text, visible }] in the order of the page. The entries are the visible ones that have an id and a text; fewer than `min`: none.
export function indexEntries(headings, min = 3) {
  const entries = headings.filter(item => item.visible && item.id && item.text).map(item => ({ id: item.id, text: item.text }));
  return entries.length >= min ? entries : [];
}

// The entry to mark: `tops`: [{ id, top }] in the order of the page, `top` the heading's distance under the top of the pane. It is the last one that
// reached the line at the top of the pane (the first one before any did); at the end of the scroll (`atEnd`) the last one, which may never reach it.
export function currentEntry(tops, { line = 0, atEnd = false } = {}) {
  if (!tops.length) return '';
  if (atEnd) return tops[tops.length - 1].id;
  let current = tops[0].id;
  for (const item of tops) if (item.top <= line) current = item.id;
  return current;
}

'use strict';
// The templates of the toolbar's native menus, as plain data with `action` names (toolbar-host.js turns them into menu items). Pure.

// The address field's right-click menu. `kind` is what the clipboard's text would do: 'url', 'search' or '' (nothing to paste).
function addressMenuItems({ canCopy, kind }) {
  return [
    { label: 'Cut', role: 'cut', enabled: canCopy },
    { label: 'Copy', role: 'copy', enabled: canCopy },
    { label: 'Paste', role: 'paste' },
    { label: kind === 'url' || !kind ? 'Paste and Go' : 'Paste and Search', action: 'pasteGo', enabled: Boolean(kind) },
    { type: 'separator' },
    { label: 'Select All', role: 'selectAll' },
  ];
}

// The entries of one direction of a tab's history, the nearest first: [{ index, label }]. The New Tab page is called so.
function historyMenuEntries(entries, activeIndex, direction, limit = 12) {
  const out = [];
  const step = direction === 'forward' ? 1 : -1;
  for (let at = activeIndex + step; at >= 0 && at < entries.length && out.length < limit; at += step) {
    const { url = '', title = '' } = entries[at];
    const label = url.startsWith('tagent-browser://newtab') ? 'New Tab' : (title || url);
    out.push({ index: at, label: label.length > 60 ? `${label.slice(0, 57)}...` : label });
  }
  return out;
}

// What a download of the menu is called: its name and its state.
function downloadLabel(entry, t = text => text) {
  const name = entry.filename.length > 50 ? `${entry.filename.slice(0, 47)}...` : entry.filename;
  if (entry.state === 'completed') return name;
  const state = { progressing: 'Downloading', paused: 'Paused', cancelled: 'Cancelled', interrupted: 'Interrupted' }[entry.state] || '';
  const percent = entry.state === 'progressing' && entry.totalBytes ? ` ${Math.round((entry.receivedBytes / entry.totalBytes) * 100)}%` : '';
  return `${name}  (${t(state)}${percent})`;
}

module.exports = { addressMenuItems, historyMenuEntries, downloadLabel };

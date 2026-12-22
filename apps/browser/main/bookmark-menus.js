'use strict';
// The native menus of the bookmarks bar ("Bookmarks bar" in docs/design/browser-app-data.md): a folder, the items that do not fit ("»") and the right
// click menu of an item or of the bar. The templates are pure (test/browser-app-context-menu.test.js).
const { shorten } = require('./popup-menu');
const { MENU_CHANNELS, COMMAND_CHANNEL, COMMANDS } = require('./ipc-surface');
const { internalPageUrl } = require('./tab-model');
const { BAR } = require('./bookmarks');

const MAX_DEPTH = 10;
const MAX_OPEN_ALL = 100;
const sep = () => ({ type: 'separator' });
const item = (action, label, extra = {}) => ({ action, label, ...extra });
const title = node => shorten(node.title || node.url || 'New folder');

// Every bookmark under a node of the store's tree, in order.
function bookmarksUnder(node) {
  return (node.children || []).flatMap(child => (child.kind === 'folder' ? bookmarksUnder(child) : [child]));
}

function findNode(nodes, id) {
  for (const node of nodes) {
    if (node.id === id) return node;
    const found = node.children && findNode(node.children, id);
    if (found) return found;
  }
  return null;
}

function nodeItem(node, depth) {
  if (node.kind !== 'folder') return item('open', title(node), { user: true, args: [node.url] });
  return { label: title(node), user: true, submenu: folderTemplate(node, depth + 1) };
}

// The menu of a folder: "Open All (N)", then its bookmarks and folders.
function folderTemplate(folder, depth = 0) {
  const inside = bookmarksUnder(folder).length;
  const children = depth < MAX_DEPTH ? folder.children || [] : [];
  return [
    item('openAll', 'Open All ({1})', { vars: [inside], enabled: inside > 0, args: [folder.id] }),
    sep(),
    ...(children.length ? children.map(child => nodeItem(child, depth)) : [{ label: '(empty)', enabled: false }]),
  ];
}

// The items of the bar that do not fit, as one menu.
function overflowTemplate(nodes) { return nodes.map(node => nodeItem(node, 0)); }

// The right click menu: `node` is the item under the pointer (null: the bar itself).
function itemTemplate(node) {
  const folder = node && node.kind === 'folder';
  const target = node && !folder;
  return [
    ...(target ? [item('openTab', 'Open in New Tab', { args: [node.url] }), item('openWindow', 'Open in New Window', { args: [node.url] })] : []),
    ...(folder ? [item('openAll', 'Open All ({1})', { vars: [bookmarksUnder(node).length], enabled: bookmarksUnder(node).length > 0, args: [node.id] })] : []),
    ...(node ? [sep(), item('edit', 'Edit\u2026', { args: [node.id] }), item('delete', 'Delete', { args: [node.id] }), sep()] : []),
    item('addPage', 'Add Page\u2026', { args: [folder ? node.id : node ? node.parentId : BAR] }),
    item('addFolder', 'Add Folder\u2026', { args: [folder ? node.id : node ? node.parentId : BAR] }),
    sep(),
    item('toggleBar', 'Show Bookmarks Bar', { checked: true }),
  ];
}

// The address of the bookmark manager that shows a folder, or opens its dialog for a record or a new one.
function managerUrl(query) {
  return `${internalPageUrl('bookmarks')}?${new URLSearchParams(query).toString()}`;
}

// createBookmarkMenus({ electron, browser, popup, store })
function createBookmarkMenus({ electron, browser, popup, store }) {
  const handle = (channel, run) => electron.ipcMain.handle(channel, (event, ...args) => {
    const shell = browser.shellOf(event);
    if (!shell) throw new Error('Not allowed');
    return run(shell, ...args);
  });
  const point = value => (value && Number.isInteger(value.x) && Number.isInteger(value.y) ? value : null);
  const node = id => (typeof id === 'string' ? findNode(store.tree(), id) : null);

  function run(shell, action, [value], event) {
    const activeId = shell.tabs.list().activeId;
    const openTab = (url, activate) => shell.tabs.create(url, { activate, internal: true });
    const manager = query => openTab(managerUrl(query), true);
    const actions = {
      // A click opens in the tab in front; with Cmd (or Ctrl) held, in a background tab.
      open: () => (event.metaKey || event.ctrlKey ? openTab(value, false) : shell.tabs.navigate(activeId, value)),
      openTab: () => openTab(value, false),
      openWindow: () => browser.openWindow({ startUrl: value }),
      openAll: () => { const folder = node(value); if (folder) for (const each of bookmarksUnder(folder).slice(0, MAX_OPEN_ALL)) openTab(each.url, false); },
      edit: () => { const found = store.get(value); if (found) manager({ folder: found.parentId, edit: value }); },
      delete: () => {
        const found = store.get(value);
        const ids = found ? store.remove(value) : [];
        if (ids.length && !shell.win.isDestroyed()) shell.win.webContents.send(COMMAND_CHANNEL, { name: COMMANDS.bookmarkDeleted, payload: { ids, title: found.title } });
      },
      addPage: () => {
        const tab = shell.tabs.list().tabs.find(each => each.id === activeId);
        manager({ folder: value, add: 'bookmark', ...(tab && /^https?:/i.test(tab.url) ? { url: tab.url, title: tab.title } : {}) });
      },
      addFolder: () => manager({ folder: value, add: 'folder' }),
      toggleBar: () => browser.toggleBookmarksBar(),
    };
    actions[action]();
  }
  const show = (shell, kind, template, at) => popup({ win: shell.win, kind, template, point: point(at), run: (action, args, event) => run(shell, action, args, event) });

  handle(MENU_CHANNELS.bookmarkFolder, (shell, id, at) => {
    const folder = node(id);
    if (!folder || folder.kind !== 'folder') return false;
    void show(shell, 'bookmarkFolder', folderTemplate(folder), at);
    return true;
  });
  handle(MENU_CHANNELS.bookmarkOverflow, (shell, ids, at) => {
    const nodes = (Array.isArray(ids) ? ids.slice(0, 500) : []).map(node).filter(Boolean);
    void show(shell, 'bookmarkOverflow', overflowTemplate(nodes), at);
    return nodes.length > 0;
  });
  handle(MENU_CHANNELS.bookmarkItem, (shell, id, at) => {
    void show(shell, 'bookmarkItem', itemTemplate(id == null ? null : node(id)), at);
    return true;
  });
}

module.exports = { folderTemplate, overflowTemplate, itemTemplate, bookmarksUnder, managerUrl, createBookmarkMenus };

'use strict';
// The native menus of the tab strip ("Menus" and "Pinned tabs" in docs/design/browser-app-shell.md): the right click menu of a tab, the list of every
// tab when the strip overflows, and the same tab actions for the menu bar (menu.js). The templates are pure (test/browser-app-context-menu.test.js).
// A tab an agent session holds offers only what does not act on its page.
const { shorten } = require('./popup-menu');
const { MENU_CHANNELS } = require('./ipc-surface');
const { isViewSourceUrl } = require('./tab-model');

const sep = () => ({ type: 'separator' });
const item = (action, label, extra = {}) => ({ action, label, ...extra });

// tabs: the window's list ({ id, pinned, muted, audible, ... }); ctx: { held, canReopen }.
function tabMenuTemplate(tabs, id, ctx = {}) {
  const at = tabs.findIndex(tab => tab.id === id);
  if (at < 0) return [];
  const tab = tabs[at];
  const own = ctx.held !== true;
  const others = tabs.filter(each => !each.pinned && each.id !== id).length;
  const right = tabs.slice(at + 1).filter(each => !each.pinned).length;
  return [
    item('newTabRight', 'New Tab to the Right'),
    sep(),
    item('reload', 'Reload', { enabled: own }),
    item('duplicate', 'Duplicate', { enabled: own }),
    item(tab.pinned ? 'unpin' : 'pin', tab.pinned ? 'Unpin' : 'Pin', { enabled: own }),
    item(tab.muted ? 'unmute' : 'mute', tab.muted ? 'Unmute Tab' : 'Mute Tab', { enabled: own }),
    item('toNewWindow', 'Move Tab to New Window', { enabled: own && tabs.length > 1 }),
    sep(),
    item('close', 'Close', { enabled: own }),
    item('closeOthers', 'Close Other Tabs', { enabled: own && others > 0 }),
    item('closeRight', 'Close Tabs to the Right', { enabled: own && right > 0 }),
    sep(),
    item('reopenClosed', 'Reopen Closed Tab', { enabled: ctx.canReopen === true }),
  ];
}

// Every tab of the window, to jump to one. `held(id)` marks the tabs an agent session has.
function tabListTemplate(tabs, activeId, held = () => false) {
  return tabs.map(tab => {
    const marks = [];
    if (tab.muted) marks.push('(muted)'); else if (tab.audible) marks.push('(playing sound)');
    if (held(tab.id)) marks.push('(agent session)');
    const title = shorten(tab.title || tab.url || 'New Tab');
    const base = { action: 'activate', args: [tab.id], checked: tab.id === activeId };
    // The title is the person's text; the marks are translated, so the label is a template.
    if (!marks.length) return { ...base, label: title, user: !(!tab.title && !tab.url) };
    return { ...base, label: `{1} ${marks.map((_mark, at) => `{${at + 2}}`).join(' ')}`, vars: [title, ...marks] };
  });
}

// The ids "Close Other Tabs" / "Close Tabs to the Right" close: never a pinned tab.
function closeOthersIds(tabs, id) { return tabs.filter(tab => !tab.pinned && tab.id !== id).map(tab => tab.id); }
function closeRightIds(tabs, id) {
  const at = tabs.findIndex(tab => tab.id === id);
  return at < 0 ? [] : tabs.slice(at + 1).filter(tab => !tab.pinned).map(tab => tab.id);
}

// The actions on a tab of `shell`, shared by the tab menu and the menu bar.
function createTabActions({ browser, holds }) {
  const held = (shell, id) => holds(id, shell.tabs.contentsFor(id));
  const tabOf = (shell, id) => shell.tabs.list().tabs.find(tab => tab.id === id) || null;

  function duplicate(shell, id) {
    const tab = tabOf(shell, id);
    if (!tab || held(shell, id)) return null;
    const history = shell.tabs.historyOf(id); // the same back and forward list; null gives the address only
    if (history) return shell.tabs.create(tab.url, { afterId: id, history, pinned: tab.pinned, internal: true });
    return shell.tabs.create(tab.url, { afterId: id, pinned: tab.pinned, viewSource: isViewSourceUrl(tab.url), internal: true });
  }
  const setPinned = (shell, id, value) => (held(shell, id) ? false : shell.tabs.setPinned(id, value));
  const setMuted = (shell, id, value) => (held(shell, id) ? false : shell.tabs.setMuted(id, value));
  const togglePinned = (shell, id) => { const tab = tabOf(shell, id); return tab ? setPinned(shell, id, !tab.pinned) : false; };
  const toggleMuted = (shell, id) => { const tab = tabOf(shell, id); return tab ? setMuted(shell, id, !tab.muted) : false; };

  function run(shell, id, action) {
    const { tabs } = shell.tabs.list();
    const actions = {
      newTabRight: () => shell.tabs.create('', { afterId: id }),
      reload: () => !held(shell, id) && shell.tabs.reload(id),
      duplicate: () => duplicate(shell, id),
      pin: () => setPinned(shell, id, true),
      unpin: () => setPinned(shell, id, false),
      mute: () => setMuted(shell, id, true),
      unmute: () => setMuted(shell, id, false),
      toNewWindow: () => !held(shell, id) && browser.detachTab(shell, id),
      close: () => !held(shell, id) && shell.tabs.close(id, { ask: true }),
      closeOthers: () => { if (!held(shell, id)) for (const other of closeOthersIds(tabs, id)) shell.tabs.close(other, { ask: true }); },
      closeRight: () => { if (!held(shell, id)) for (const other of closeRightIds(tabs, id)) shell.tabs.close(other, { ask: true }); },
      reopenClosed: () => browser.reopenClosed(),
    };
    return actions[action] ? actions[action]() : false;
  }

  return { held, run, duplicate, togglePinned, toggleMuted, setMuted };
}

// The menu bar's items on the tab in front (menu.js). They do nothing for a tab an agent session holds.
function tabMenuHandlers({ browser, actions, pages }) {
  const onFront = run => () => {
    const shell = browser.frontWindow();
    const id = shell ? shell.tabs.list().activeId : null;
    return id === null || !shell || actions.held(shell, id) ? undefined : run(shell, id);
  };
  return {
    duplicateTab: onFront((shell, id) => actions.duplicate(shell, id)),
    pinTab: onFront((shell, id) => actions.togglePinned(shell, id)),
    muteTab: onFront((shell, id) => actions.toggleMuted(shell, id)),
    savePage: onFront((shell, id) => pages.savePage(shell, id)),
    viewSource: onFront((shell, id) => pages.viewSource(shell, id)),
    reopenClosedEntry: back => browser.reopenClosed(back),
  };
}

// createTabMenus({ electron, browser, popup, holds }): answers MENU_CHANNELS of the tab strip and returns the actions for the menu bar.
function createTabMenus({ electron, browser, popup, holds }) {
  const actions = createTabActions({ browser, holds });
  const handle = (channel, run) => electron.ipcMain.handle(channel, (event, ...args) => {
    const shell = browser.shellOf(event);
    if (!shell) throw new Error('Not allowed');
    return run(shell, ...args);
  });
  handle(MENU_CHANNELS.setMuted, (shell, id, muted) => Number.isInteger(id) && shell.tabs.has(id) && actions.setMuted(shell, id, muted === true) !== false);
  handle(MENU_CHANNELS.tab, (shell, id) => {
    if (!Number.isInteger(id) || !shell.tabs.has(id)) return false;
    const template = tabMenuTemplate(shell.tabs.list().tabs, id, { held: actions.held(shell, id), canReopen: browser.closedList(1).length > 0 });
    void popup({ win: shell.win, kind: 'tab', template, run: action => actions.run(shell, id, action) });
    return true;
  });
  handle(MENU_CHANNELS.tabList, shell => {
    const { tabs, activeId } = shell.tabs.list();
    void popup({ win: shell.win, kind: 'tabList', template: tabListTemplate(tabs, activeId, id => actions.held(shell, id)), run: (_action, [id]) => shell.tabs.activate(id) });
    return true;
  });
  return actions;
}

module.exports = { tabMenuHandlers, tabMenuTemplate, tabListTemplate, closeOthersIds, closeRightIds, createTabActions, createTabMenus };

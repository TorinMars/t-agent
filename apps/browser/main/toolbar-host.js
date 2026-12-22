'use strict';
// The toolbar's requests (the search engine's suggestions, the native menus of the address field, of Back and Forward and of the download
// button) and the New Tab page's. data-host.js makes it with its stores. "The toolbar" in docs/design/browser-app-shell.md.
const path = require('node:path');
const { CHROME_CHANNELS, NEWTAB_CHANNELS, COMMAND_CHANNEL, COMMANDS } = require('./ipc-surface');
const { suggestions, ENDPOINTS, fetchEngineSuggestions } = require('./suggest');
const { ENGINES, searchTemplate, searchAddress } = require('./search-engines');
const { normalizeInput } = require('./tab-model');
const { addressMenuItems, historyMenuEntries, downloadLabel } = require('./toolbar-menus');
const { mostVisited } = require('./most-visited');
const { mayOpen } = require('./download-types');
const i18n = require('./i18n');

const SUGGEST_PARTITION = 'tagent-suggest'; // in memory, its own cookies: nothing of the profile goes with a suggestion request
const text = value => (typeof value === 'string' ? value.slice(0, 8192) : '');

// The address asked for suggestions. A test run never reaches the internet: it names a local stand-in, or gets none.
function suggestEndpoint({ engine, headless, env = process.env }) {
  if (headless) return ENDPOINTS[engine] ? env.TAGENT_BROWSER_SUGGEST_URL || '' : '';
  return ENDPOINTS[engine] || '';
}

function createToolbarHost({ electron, browser, settings, saveSettings, headless, bookmarks, history, control, internalPageOf, holds, openPage, downloadsSeen }) {
  const { ipcMain, Menu, clipboard, shell } = electron;

  // The engine's suggestions for typed text, as rows that search for the phrase.
  async function engineRows(value) {
    if (!settings.searchSuggestions) return [];
    const endpoint = suggestEndpoint({ engine: settings.search.engine, headless });
    if (!endpoint) return [];
    const quiet = electron.session.fromPartition(SUGGEST_PARTITION, { cache: false });
    const phrases = await fetchEngineSuggestions({ text: value, endpoint, fetch: (url, options) => quiet.fetch(url, options) });
    const template = searchTemplate(settings.search);
    return phrases.map(phrase => ({ kind: 'search', title: phrase, url: searchAddress(template, phrase) }));
  }
  const localRows = value => suggestions({ text: text(value).slice(0, 200), bookmarks, history });

  const fromUi = (channel, run) => ipcMain.handle(channel, (event, ...args) => {
    const each = browser.shellOf(event);
    if (!each) throw new Error('Not allowed');
    return run(each, ...args);
  });
  const popup = (each, items) => {
    const template = items.map(({ action, label, ...item }) => ({ ...item, ...(label ? { label: i18n.t(label) } : {}) }));
    Menu.buildFromTemplate(template).popup({ window: each.win });
  };

  fromUi(CHROME_CHANNELS.suggestEngine, (_each, value) => engineRows(text(value)));
  fromUi(CHROME_CHANNELS.addressMenu, (each, options) => {
    const clip = clipboard.readText().trim();
    const target = clip ? normalizeInput(clip) : null;
    const items = addressMenuItems({ canCopy: Boolean(options && options.canCopy), kind: target && target.kind !== 'blocked' ? target.kind : '' });
    for (const item of items) {
      if (item.action === 'pasteGo') {
        item.click = () => {
          each.tabs.navigate(each.tabs.list().activeId, clip);
          if (!each.win.webContents.isDestroyed()) each.win.webContents.send(COMMAND_CHANNEL, { name: COMMANDS.addressDone, payload: {} });
        };
      }
    }
    popup(each, items);
    return true;
  });
  fromUi(CHROME_CHANNELS.historyMenu, (each, id, direction) => {
    const contents = Number.isInteger(id) ? each.tabs.contentsFor(id) : null;
    if (!contents) return 0;
    const history_ = contents.navigationHistory;
    const entries = historyMenuEntries(history_.getAllEntries(), history_.getActiveIndex(), direction);
    if (entries.length) {
      popup(each, entries.map(entry => ({ label: entry.label, click: () => { if (!contents.isDestroyed()) history_.goToIndex(entry.index); } })));
    }
    return entries.length;
  });
  fromUi(CHROME_CHANNELS.downloadsState, () => control.status());
  fromUi(CHROME_CHANNELS.downloadsMenu, each => {
    const items = control.recent(5).map(entry => ({
      label: downloadLabel(entry, i18n.t),
      click: () => {
        if (entry.state !== 'completed') openPage('downloads');
        else if (entry.path && mayOpen(path.basename(entry.path))) control.open(entry.id);
        else control.showInFolder(entry.id);
      },
    }));
    items.push({ type: 'separator' }, { label: i18n.t('Show all downloads'), click: () => openPage('downloads') });
    Menu.buildFromTemplate(items).popup({ window: each.win });
    if (control.seen()) downloadsSeen();
    return true;
  });
  // The lock: the site settings page of another item of the app, when it is there.

  // The New Tab page: only the main frame of a tab that shows it, and never one an agent session has.
  const fromNewTab = (channel, run) => ipcMain.handle(channel, (event, ...args) => {
    if (internalPageOf(event) !== 'newtab' || holds(event.sender)) throw new Error('Not allowed');
    return run(event, ...args);
  });
  const newTabState = () => {
    const engine = ENGINES.find(item => item.id === settings.search.engine);
    return { tiles: mostVisited(history.topPages(), settings.newTab.hidden), engine: engine ? engine.name : '' };
  };
  fromNewTab(NEWTAB_CHANNELS.state, () => newTabState());
  fromNewTab(NEWTAB_CHANNELS.remove, (_event, host) => {
    const value = text(host).slice(0, 255);
    if (value) {
      settings.newTab = { hidden: [...settings.newTab.hidden.filter(item => item !== value), value].slice(-200) };
      try { saveSettings(settings); } catch { /* the tile stays gone for this run */ }
    }
    return newTabState();
  });
  fromNewTab(NEWTAB_CHANNELS.suggest, async (_event, value) => [...localRows(value), ...await engineRows(text(value))]);
  fromNewTab(NEWTAB_CHANNELS.go, (event, value) => {
    for (const each of browser.allShells()) {
      const tab = each.tabs.tabOf(event.sender);
      if (tab) return each.tabs.navigate(tab.id, text(value));
    }
    return null;
  });

  return { engineRows, newTabState };
}

module.exports = { createToolbarHost, suggestEndpoint, SUGGEST_PARTITION };

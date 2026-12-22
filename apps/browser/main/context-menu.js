'use strict';
// The right click menu of a web page ("Menus" in docs/design/browser-app-shell.md). pageMenuTemplate() is pure (test/browser-app-context-menu.test.js):
// it builds the groups that apply from the parameters of Electron's `context-menu` event. createPageMenu() does what the items say.
// An agent session's own right click through the bridge must not pop a menu on the person's screen: no menu while the session holds the tab.
const path = require('node:path');
const { shorten } = require('./popup-menu');
const { isAllowedUrl, isInternalPage, viewSourceUrl } = require('./tab-model');
const { ENGINES, CUSTOM, normalizeSearch, searchTemplate, searchAddress } = require('./search-engines');
const { safeName } = require('./downloads');

const SELECTION_SHOWN = 30;
const sep = () => ({ type: 'separator' });
const item = (action, label, extra = {}) => ({ action, label, ...extra });

// The extensions' own context menu items are not supported yet ("Not done" in browser-app-extensions.md): they would go here, before Inspect.
function extensionItems() { return []; }

// What the engine of a stored search choice is called in "Search {1} for ..."; null for a custom address.
function engineName(search) {
  const { engine } = normalizeSearch(search);
  return engine === CUSTOM ? null : ENGINES.find(each => each.id === engine).name;
}

// `params` of the event; ctx: { canGoBack, canGoForward, engine (name or null), platform, held }.
function pageMenuTemplate(params, ctx = {}) {
  if (ctx.held) return [];
  const flags = params.editFlags || {};
  const internal = isInternalPage(params.pageURL);
  const groups = [];
  const link = String(params.linkURL || '');
  const src = String(params.srcURL || '');
  const media = params.mediaType === 'video' || params.mediaType === 'audio' ? params.mediaType : null;
  const image = params.mediaType === 'image';
  const selection = String(params.selectionText || '').trim();
  const at = { x: params.x, y: params.y };

  if (!internal && link) {
    const open = isAllowedUrl(link);
    groups.push([
      ...(open ? [item('openLinkInTab', 'Open Link in New Tab', { args: [link] }), item('openLinkInWindow', 'Open Link in New Window', { args: [link] })] : []),
      item('copyText', 'Copy Link Address', { args: [link] }),
      ...(open ? [item('saveAs', 'Save Link As\u2026', { args: [link] })] : []),
    ]);
  }
  if (!internal && image && src) {
    groups.push([
      ...(isAllowedUrl(src) ? [item('openLinkInTab', 'Open Image in New Tab', { args: [src] })] : []),
      item('saveAs', 'Save Image As\u2026', { args: [src] }),
      item('copyImage', 'Copy Image', { args: [at.x, at.y] }),
      item('copyText', 'Copy Image Address', { args: [src] }),
    ]);
  }
  if (!internal && media && src) {
    const state = params.mediaFlags || {};
    const video = media === 'video';
    groups.push([
      ...(isAllowedUrl(src) ? [item('openLinkInTab', video ? 'Open Video in New Tab' : 'Open Audio in New Tab', { args: [src] })] : []),
      item('saveAs', video ? 'Save Video As\u2026' : 'Save Audio As\u2026', { args: [src] }),
      item('copyText', video ? 'Copy Video Address' : 'Copy Audio Address', { args: [src] }),
      ...(state.canLoop === false ? [] : [item('toggleMedia', 'Loop', { args: [src, 'loop'], checked: state.isLooped === true })]),
      ...(state.canToggleControls ? [item('toggleMedia', 'Show Controls', { args: [src, 'controls'], checked: state.isControlsVisible === true })] : []),
    ]);
  }

  const searchItems = () => {
    const words = shorten(selection, SELECTION_SHOWN);
    return [
      ctx.engine
        ? item('search', 'Search {1} for \u201c{2}\u201d', { vars: [ctx.engine, words], args: [selection] })
        : item('search', 'Search for \u201c{1}\u201d', { vars: [words], args: [selection] }),
      ...(ctx.platform === 'darwin' ? [item('lookUp', 'Look Up \u201c{1}\u201d', { vars: [words] })] : []),
    ];
  };
  if (!internal && selection && !params.isEditable) groups.push([item('copy', 'Copy'), ...searchItems()]);

  if (params.isEditable) {
    if (params.misspelledWord) {
      groups.push([
        ...(params.dictionarySuggestions || []).slice(0, 5).map(word => item('replaceWord', word, { user: true, args: [word] })),
        item('addWord', 'Add to Dictionary', { args: [params.misspelledWord] }),
      ]);
    }
    groups.push([
      item('undo', 'Undo', { enabled: flags.canUndo === true }),
      item('redo', 'Redo', { enabled: flags.canRedo === true }),
    ]);
    groups.push([
      item('cut', 'Cut', { enabled: flags.canCut === true }),
      item('copy', 'Copy', { enabled: flags.canCopy === true }),
      item('paste', 'Paste', { enabled: flags.canPaste === true }),
      item('pasteAndMatchStyle', 'Paste and Match Style', { enabled: flags.canPaste === true }),
      item('selectAll', 'Select All', { enabled: flags.canSelectAll !== false }),
    ]);
    if (!internal && selection) groups.push(searchItems());
  }

  const plain = !link && !image && !media && !selection && !params.isEditable;
  if (!internal && plain) {
    groups.push([
      item('back', 'Back', { enabled: ctx.canGoBack === true }),
      item('forward', 'Forward', { enabled: ctx.canGoForward === true }),
      item('reload', 'Reload'),
    ]);
    groups.push([
      item('savePage', 'Save Page As\u2026'),
      item('print', 'Print\u2026'),
      item('viewSource', 'View Page Source', { enabled: viewSourceUrl(params.pageURL) !== null && !/^view-source:/i.test(params.pageURL) }),
    ]);
  }

  const extensions = internal ? [] : extensionItems(params);
  if (extensions.length) groups.push(extensions);
  // The browser's own pages get the editing group of a field (and Inspect there: the menu bar opens the developer tools on them too).
  if (!internal || groups.length) groups.push([item('inspect', 'Inspect', { args: [at.x, at.y] })]);
  return groups.flatMap((group, index) => (index ? [sep(), ...group] : group));
}

// The default name of "Save ... As" from the address; the server's own name is used when the download starts and no dialog was answered.
function nameFromUrl(url) {
  try {
    const { protocol, pathname, hostname } = new URL(url);
    if (protocol === 'data:' || protocol === 'blob:') return 'download';
    return safeName(decodeURIComponent(pathname.split('/').filter(Boolean).pop() || hostname || 'download'));
  } catch { return 'download'; }
}

// createPageMenu({ electron, browser, popup, settings, holds, savePaths, downloadsFolder, headless })
//   holds(tabId, contents)  an agent session holds the tab (bridge-host.js)
//   savePaths               the file chosen in "Save As" for an address, read by downloads.js when the download starts
// Returns (tabId, contents, params), the listener of window.setPageMenu.
function createPageMenu({ electron, browser, popup, settings, holds, savePaths, downloadsFolder, headless }) {
  const { clipboard, dialog } = electron;

  const shellOfTab = id => browser.allShells().find(shell => shell.tabs.has(id)) || null;

  // The person picks a file; a test run has no dialog and takes the Downloads folder's name.
  async function chooseFile(win, name) {
    if (headless) return path.join(downloadsFolder(), name);
    const answer = await dialog.showSaveDialog(win, { defaultPath: path.join(downloadsFolder(), name) });
    return answer.canceled ? null : answer.filePath;
  }

  // Save Page As and View Page Source are also in the menu bar (tab-menus.js), which has checked the agent session already.
  async function savePage(shell, tabId) {
    const contents = shell.tabs.contentsFor(tabId);
    const tab = shell.tabs.list().tabs.find(each => each.id === tabId);
    if (!contents || !tab || !isAllowedUrl(tab.url) || tab.url === 'about:blank') return;
    const file = await chooseFile(shell.win, `${safeName(String(tab.title || 'page').replace(/[/\\:]/g, ' ')).slice(0, 100)}.html`);
    if (file && !contents.isDestroyed()) await contents.savePage(file, 'HTMLComplete');
  }
  function viewSource(shell, tabId) {
    const tab = shell.tabs.list().tabs.find(each => each.id === tabId);
    return tab ? shell.tabs.create(tab.url, { viewSource: true, afterId: tabId }) : null;
  }

  function run(tabId, contents, params, action, args) {
    const shell = shellOfTab(tabId);
    if (!shell || contents.isDestroyed() || holds(tabId, contents)) return;
    const actions = {
      openLinkInTab: url => { shell.tabs.create(url, { afterId: tabId, activate: false }); },
      openLinkInWindow: url => { browser.openWindow({ startUrl: url }); },
      copyText: text => { clipboard.writeText(text); },
      copyImage: (x, y) => { contents.copyImageAt(x, y); },
      saveAs: async url => {
        const file = await chooseFile(shell.win, nameFromUrl(url));
        if (!file || contents.isDestroyed()) return;
        savePaths.set(url, file);
        contents.downloadURL(url);
      },
      toggleMedia: (src, property) => {
        const frame = params.frame || contents.mainFrame;
        frame.executeJavaScript(`[...document.querySelectorAll('video,audio')].filter(m => m.currentSrc === ${JSON.stringify(src)}).forEach(m => { m.${property === 'loop' ? 'loop' : 'controls'} = !m.${property === 'loop' ? 'loop' : 'controls'}; })`, true).catch(() => {});
      },
      search: text => { shell.tabs.create(searchAddress(searchTemplate(settings.search), text), { afterId: tabId, activate: true }); },
      lookUp: () => { contents.showDefinitionForSelection(); },
      replaceWord: word => { contents.replaceMisspelling(word); },
      addWord: word => { contents.session.addWordToSpellCheckerDictionary(word); },
      undo: () => contents.undo(),
      redo: () => contents.redo(),
      cut: () => contents.cut(),
      copy: () => contents.copy(),
      paste: () => contents.paste(),
      pasteAndMatchStyle: () => contents.pasteAndMatchStyle(),
      selectAll: () => contents.selectAll(),
      back: () => shell.tabs.back(tabId),
      forward: () => shell.tabs.forward(tabId),
      reload: () => shell.tabs.reload(tabId),
      savePage: () => savePage(shell, tabId),
      print: () => contents.print(),
      viewSource: () => viewSource(shell, tabId),
      inspect: (x, y) => { contents.inspectElement(x, y); },
    };
    Promise.resolve(actions[action](...args)).catch(error => console.error('A page menu action failed:', error && error.message));
  }

  function pageMenu(tabId, contents, params) {
    const shell = shellOfTab(tabId);
    if (!shell || holds(tabId, contents)) return;
    const history = contents.navigationHistory;
    const template = pageMenuTemplate({ ...params, pageURL: params.pageURL || contents.getURL() }, {
      canGoBack: history.canGoBack(), canGoForward: history.canGoForward(), engine: engineName(settings.search), platform: process.platform,
    });
    void popup({ win: shell.win, kind: 'page', template, run: (action, args) => run(tabId, contents, params, action, args) });
  }
  return Object.assign(pageMenu, { savePage: (shell, id) => savePage(shell, id).catch(error => console.error('Saving the page failed:', error && error.message)), viewSource });
}

module.exports = { pageMenuTemplate, engineName, nameFromUrl, extensionItems, createPageMenu };

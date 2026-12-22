'use strict';
// The Electron side of the Language setting: every preload of the browser's own pages asks which language to draw before the page's scripts run,
// and on a change those pages are loaded again (from here: a page's own reload would count as a navigation, which the UI window refuses). The
// pairing window has no dictionary and stays as it is.
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const DIST = `${pathToFileURL(path.join(__dirname, '..', 'ui', 'dist')).href}/`;
const isOwnPage = url => url.startsWith('tagent-browser:') || url.startsWith(DIST);

function installLanguage({ electron, i18n }) {
  const { ipcMain, webContents } = electron;
  ipcMain.on('i18n:language', event => { event.returnValue = i18n.getLanguage(); });
  i18n.onLanguageChange(() => {
    for (const contents of webContents.getAllWebContents()) {
      if (!contents.isDestroyed() && isOwnPage(contents.getURL())) contents.reload();
    }
  });
}

module.exports = { installLanguage, isOwnPage };

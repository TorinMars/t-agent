'use strict';
// Links from other programs (item 1.6, "Opening links from other programs" in docs/design/browser-app.md). When this app is the default browser,
// macOS hands it a link three ways: `open-url` (the app is running), `second-instance` (a second launch, its argv goes to the first) and the
// command line of a cold start. All three end in one place: the link opens as a new tab in the window in front (a new window if there is none).
// No Electron import here (the app object is passed in), so test/browser-app-links.test.js runs it everywhere.
const { isAllowedUrl, ABOUT_BLANK } = require('./tab-model');

const MAX_LINK_LENGTH = 8192;

// The one rule for a link that comes from outside: an absolute http or https address, a sane length and no control characters. The rules
// of tabs stay in force on top of it (tab-model.js isAllowedUrl: file:, javascript:, data: and our own pages are refused), and about:blank
// is not a link another program may send. Returns the normalised address, or '' when the link is refused.
function validLink(value) {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  if (!text || text.length > MAX_LINK_LENGTH || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(text)) return '';
  if (text === ABOUT_BLANK || !/^https?:\/\//i.test(text) || !isAllowedUrl(text)) return '';
  try { return new URL(text).href; } catch { return ''; }
}

// The links in a command line (a cold start or a second launch): every argument that is a valid link, in order. Flags and paths are skipped.
function linksFromArgv(argv) {
  return (Array.isArray(argv) ? argv : []).map(validLink).filter(Boolean);
}

// The inbox of links. `app` is Electron's app (or a fake with on, requestSingleInstanceLock, exit).
//   const inbox = createLinkInbox({ app, argv: process.argv, takeLock: true });
//   if (!inbox.owner) -> another instance runs and has been told; this process exits at once (the caller returns).
//   inbox.attach(openLink): links that came before the app was ready are delivered now, later ones at once. `openLink(url)` opens one tab.
// open-url and second-instance are registered at once because macOS can send the first link before the app is ready.
function createLinkInbox({ app, argv = [], takeLock = true, onSecondInstance = null }) {
  const pending = [];
  let deliver = null;
  const receive = url => {
    const link = validLink(url);
    if (!link) return false;
    if (deliver) deliver(link); else pending.push(link);
    return true;
  };
  const owner = takeLock ? app.requestSingleInstanceLock() : true;
  if (!owner) {
    app.exit(0);
    return { owner: false, receive, attach() {}, pending: () => pending.slice() };
  }
  app.on('open-url', (event, url) => {
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    receive(url);
  });
  app.on('second-instance', (_event, secondArgv) => {
    if (onSecondInstance) onSecondInstance();
    for (const link of linksFromArgv(secondArgv)) receive(link);
  });
  for (const link of linksFromArgv(argv)) receive(link);
  return {
    owner: true,
    receive,
    attach(openLink) {
      deliver = openLink;
      while (pending.length) openLink(pending.shift());
    },
    pending: () => pending.slice(),
  };
}

// Opens a link in the window in front as a new, active tab, or in a new window when there is none. `browser` is the window manager of window.js.
function openLinkInFront(browser, url) {
  const shell = browser.frontWindow();
  if (!shell) { browser.openWindow({ startUrl: url }); return 'window'; }
  shell.tabs.create(url);
  if (shell.win && !shell.win.isDestroyed()) {
    if (shell.win.isMinimized()) shell.win.restore();
    shell.win.show();
    shell.win.focus();
  }
  return 'tab';
}

module.exports = { MAX_LINK_LENGTH, validLink, linksFromArgv, createLinkInbox, openLinkInFront };

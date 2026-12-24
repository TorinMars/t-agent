'use strict';
// The Electron side of what websites may do and what happens when a page fails (A's group): the permission handlers of the profile session and the
// questions they ask, screen sharing, links that open another application, the error and certificate pages, a crashed tab, HTTP sign-in, the
// question before unsaved changes are lost, and the site settings page's requests. The rules are in site-permissions.js and load-errors.js.
// Everything that grants something is asked through this app's own UI and is refused while an agent session holds the tab.
// "Websites" in docs/design/browser-app-sites.md.
const permissions = require('./site-permissions');
const errors = require('./load-errors');
const { SITE_CHANNELS } = require('./ipc-surface');
const { internalPageName, internalPageUrl } = require('./tab-model');

const EXTERNAL_PAUSE_MS = 1500; // a remembered "always open" runs at most this often per page

// createSiteHost({ electron, session, browser, userData, agent, text, headless, fs })
//   agent   { state(contents) -> { held, covered }, note(contents, sentence) }: what the gate knows about a tab (bridge-host.js)
//   text    (sentence) -> the sentence in the person's language (i18n.js)
function createSiteHost({ electron, session, browser, userData, agent, text = value => value, headless = false, fs = require('node:fs'), ask = null }) {
  const { app, dialog, shell, ipcMain, BrowserWindow, Menu, desktopCapturer, systemPreferences, WebContentsView, webContents } = electron;
  const store = permissions.createSiteStore({ fs, dir: userData });
  const exceptions = errors.createCertExceptions();
  const openers = new Map(); // popup contents -> the contents that opened it
  const once = new WeakMap(); // contents -> Set of "origin kind" allowed this time, until the page is left
  const questions = new WeakMap(); // contents -> the one question under way: { key, answer }
  const noted = new WeakMap(); // contents -> the sentences already noted for this page
  const signIns = new Map(); // "host realm" -> the sign-in under way
  let quitting = false;

  // ---- Who a page is --------------------------------------------------------------------------------------------------------------------
  const shellOfContents = contents => browser.allShells().find(each => each.tabs.ownsContents(contents)) || null;
  const tabOf = contents => { const each = shellOfContents(contents); const tab = each && each.tabs.tabOf(contents); return tab ? { shell: each, tab } : null; };
  const windowOf = contents => shellOfContents(contents)?.win || BrowserWindow.fromWebContents(contents) || browser.frontWindow()?.win || null;

  // A popup of a tab that a session holds is held too.
  function agentState(contents) {
    if (!contents) return { held: false, covered: false };
    const own = agent.state(contents);
    if (own.held) return own;
    const opener = openers.get(contents);
    return opener && !opener.isDestroyed() ? agentState(opener) : own;
  }
  // A check with no page behind it (a service worker): held when any held tab is on that site.
  const originHeld = origin => browser.allShells().some(each => each.tabs.list().tabs.some(tab => {
    const contents = each.tabs.contentsFor(tab.id);
    return permissions.originOf(tab.url) === origin && contents && agentState(contents).held;
  }));

  function note(contents, sentence) {
    const seen = noted.get(contents) || new Set();
    noted.set(contents, seen);
    if (seen.has(sentence)) return;
    seen.add(sentence);
    agent.note(contents, sentence);
  }
  const onceOf = contents => (origin, kind) => Boolean(contents && once.get(contents)?.has(`${origin} ${kind}`));

  // The request waits until its tab is the one shown: a question about a page in the background would not say which page it is about.
  const isShown = contents => { const found = tabOf(contents); return !found || found.shell.tabs.activeContents() === contents; };
  function whenShown(contents) {
    return new Promise(resolve => {
      const shown = () => isShown(contents);
      if (shown()) { resolve(true); return; }
      let timer = null;
      const finish = value => { clearInterval(timer); contents.removeListener('destroyed', gone); resolve(value); };
      const gone = () => finish(false);
      contents.once('destroyed', gone);
      timer = setInterval(() => { if (shown()) finish(true); }, 200);
      if (timer.unref) timer.unref();
    });
  }

  // One question per page: the same one again shares the answer, a different one is refused (never stacked).
  function oneQuestion(contents, key, run) {
    const open = questions.get(contents);
    if (open) return open.key === key ? open.answer : Promise.resolve(false);
    const answer = run().catch(() => false).finally(() => questions.delete(contents));
    questions.set(contents, { key, answer });
    return answer;
  }

  // ---- The question ----------------------------------------------------------------------------------------------------------------------
  function askPermission(contents, origin, topOrigin, kinds) {
    return oneQuestion(contents, `${origin} ${kinds.join()}`, async () => {
      // The clipboard belongs to what the person is looking at: a page behind is refused at once, as Chrome refuses an unfocused page.
      if (kinds.includes('clipboard-read') && !isShown(contents)) return false;
      if (!await whenShown(contents) || contents.isDestroyed() || agentState(contents).held) return false;
      const detail = topOrigin && topOrigin !== origin ? text(`This request comes from a frame inside ${topOrigin}.`) : '';
      const { response } = await dialog.showMessageBox(windowOf(contents), {
        type: 'question', message: text(permissions.questionText(origin, kinds)), detail,
        buttons: [text('Block'), text('Allow this time'), text('Always allow')], defaultId: 0, cancelId: 0, noLink: true,
      });
      if (contents.isDestroyed() || agentState(contents).held) return false;
      if (response === 0) { for (const kind of kinds) store.set(origin, kind, 'block'); return false; }
      if (response === 2) { for (const kind of kinds) store.set(origin, kind, 'allow'); return true; }
      const set = once.get(contents) || new Set();
      once.set(contents, set);
      for (const kind of kinds) set.add(`${origin} ${kind}`);
      return true;
    });
  }

  // macOS asks for its own consent for camera and microphone, after the person allowed the site.
  async function systemConsent(kinds) {
    if (headless || process.platform !== 'darwin' || !systemPreferences?.askForMediaAccess) return true;
    for (const kind of kinds) {
      if (kind !== 'camera' && kind !== 'microphone') continue;
      if (!await systemPreferences.askForMediaAccess(kind)) return false;
    }
    return true;
  }

  // ---- Links for another application ---------------------------------------------------------------------------------------------------
  const lastOpened = new WeakMap();
  // True when the link may be handed to the system.
  async function mayOpenExternal(contents, url) {
    if (!contents || contents.isDestroyed()) return false;
    const scheme = permissions.externalScheme(url);
    const origin = permissions.originOf(contents.getURL());
    const state = agentState(contents);
    const result = permissions.decide({ permission: 'openExternal', scheme, origin, topOrigin: origin, held: state.held, remembered: store.get });
    if (result.verdict === 'deny') { if (result.why === 'agent') note(contents, 'Refused: the page asked to open another application'); return false; }
    if (result.verdict === 'allow') {
      if (Date.now() - (lastOpened.get(contents) || 0) < EXTERNAL_PAUSE_MS) return false;
      lastOpened.set(contents, Date.now());
      return true;
    }
    return oneQuestion(contents, `${origin} ${result.kinds[0]}`, async () => {
      if (!await whenShown(contents) || contents.isDestroyed() || agentState(contents).held) return false;
      let name = '';
      try { name = app.getApplicationNameForProtocol(url); } catch { /* not known */ }
      const secure = permissions.isSecureOrigin(origin);
      const options = {
        type: 'question', message: text(name ? `${origin} wants to open ${name}` : `${origin} wants to open another application`),
        detail: text(`The link is a ${scheme}: address.`), buttons: [text('Cancel'), text('Open')], defaultId: 0, cancelId: 0, noLink: true,
      };
      if (secure) options.checkboxLabel = text('Always open links of this kind from this site');
      const { response, checkboxChecked } = await dialog.showMessageBox(windowOf(contents), options);
      if (response !== 1 || contents.isDestroyed() || agentState(contents).held) return false;
      if (secure && checkboxChecked) store.set(origin, result.kinds[0], 'allow');
      return true;
    });
  }
  function openExternal(contents, url) {
    return mayOpenExternal(contents, url).then(yes => { if (yes) shell.openExternal(url).catch(() => {}); });
  }

  // ---- Electron's handlers --------------------------------------------------------------------------------------------------------------
  function request(contents, permission, callback, details = {}) {
    let answered = false;
    const answer = value => { if (!answered) { answered = true; callback(value); } };
    (async () => {
      // Electron opens the application itself when this request is allowed (a link in a frame).
      if (permission === 'openExternal') return answer(await mayOpenExternal(contents, details.externalURL));
      const origin = permissions.originOf(details.requestingUrl) || permissions.originOf(details.securityOrigin);
      const topOrigin = contents ? permissions.originOf(contents.getURL()) || origin : origin;
      const state = agentState(contents);
      const result = permissions.decide({ permission, mediaTypes: details.mediaTypes, origin, topOrigin, held: state.held, covered: state.covered, remembered: store.get, once: onceOf(contents) });
      if (result.verdict === 'deny') {
        const wanted = permission === 'display-capture' ? 'share your screen' : permissions.SENTENCES[permissions.kindsOf(permission, details)[0]];
        if (result.why === 'agent' && contents && wanted) note(contents, `Refused: the page wanted to ${wanted}`);
        return answer(false);
      }
      const kinds = permissions.kindsOf(permission, details);
      if (result.verdict === 'ask') {
        if (!contents || !await askPermission(contents, origin, topOrigin, result.kinds)) return answer(false);
      }
      return answer(permissions.ALWAYS.has(permission) || await systemConsent(kinds));
    })().catch(() => answer(false));
  }

  function check(contents, permission, requestingOrigin, details = {}) {
    const origin = permissions.originOf(details.requestingUrl) || permissions.originOf(requestingOrigin);
    const topOrigin = permissions.originOf(details.embeddingOrigin) || (contents ? permissions.originOf(contents.getURL()) : null) || origin;
    const mediaTypes = details.mediaType === 'video' || details.mediaType === 'audio' ? [details.mediaType] : undefined;
    const state = contents ? agentState(contents) : { held: Boolean(origin) && !permissions.ALWAYS.has(permission) && originHeld(origin), covered: false };
    return permissions.decide({
      permission, mediaTypes, origin, topOrigin, held: state.held, covered: state.covered, remembered: store.get, once: onceOf(contents), anyOf: permission === 'media' && !mediaTypes,
    }).verdict === 'allow';
  }

  // ---- Screen sharing: always asked, never remembered --------------------------------------------------------------------------------
  function pickSource(contents, origin, sources) {
    return new Promise(resolve => {
      let chosen = null;
      const items = [{ label: text(`${origin} wants to share your screen`), enabled: false }, { type: 'separator' }];
      for (const source of sources.slice(0, 30)) items.push({ label: String(source.name).slice(0, 60), click: () => { chosen = source; } });
      items.push({ type: 'separator' }, { label: text('Cancel') });
      Menu.buildFromTemplate(items).popup({ window: windowOf(contents), callback: () => setImmediate(() => resolve(chosen)) });
    });
  }
  function displayMedia(req, callback) {
    let answered = false;
    const answer = streams => { if (!answered) { answered = true; try { callback(streams); } catch { /* the frame is gone */ } } };
    (async () => {
      const contents = req.frame ? webContents.fromFrame(req.frame) : null;
      const origin = permissions.originOf(req.securityOrigin);
      if (!contents || !origin || !permissions.isSecureOrigin(origin) || !req.videoRequested || agentState(contents).held) return answer(null);
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } });
      const source = await pickSource(contents, origin, sources);
      return answer(source && !agentState(contents).held ? { video: source } : null);
    })().catch(() => answer(null));
  }

  // ---- A load that failed and a certificate problem ------------------------------------------------------------------------------------
  function setSecurity(contents, insecure) {
    const found = tabOf(contents);
    if (found) found.shell.tabs.setCertificateError(found.tab.id, insecure);
  }

  function pageFor(url, failure, held) {
    let host = url;
    try { host = new URL(url).host; } catch { /* the address as it is */ }
    if (errors.isCertificateCode(failure.code)) {
      const problem = errors.classifyCertError(failure.code, failure.description);
      return {
        tone: 'warning', title: host, heading: text('Your connection is not private'),
        lines: [host, text(problem.reason), text('Someone on the network could see or change what you send to this site.')], code: problem.code,
        buttons: [{ id: 'back', label: text('Back to safety'), primary: true }],
        advanced: !held && failure.fingerprint ? { label: text('Advanced'), text: text('Go on only if you know why this certificate is wrong.'), link: { id: 'proceed', label: text(`Proceed to ${host} (unsafe)`) } } : null,
      };
    }
    const problem = errors.classifyLoadError(failure.code, failure.description);
    return { tone: 'error', title: host, heading: text(problem.title), lines: [host, text(problem.detail)], code: problem.code, buttons: [{ id: 'retry', label: text('Retry'), primary: true }] };
  }

  async function showErrorPage(contents, url, failure) {
    if (contents.isDestroyed() || contents.getURL() !== url) return;
    const picked = await contents.executeJavaScript(errors.pageScript(pageFor(url, failure, agentState(contents).held)));
    if (contents.isDestroyed()) return;
    if (picked === 'retry') contents.reload();
    else if (picked === 'back') { if (contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack(); else contents.loadURL('about:blank').catch(() => {}); }
    else if (picked === 'proceed' && !agentState(contents).held) { exceptions.add(url, failure.fingerprint); contents.reload(); }
  }

  function onCertificateError(event, contents, url, _error, certificate, callback, isMainFrame) {
    if (contents.session !== session) return;
    if (!agentState(contents).held && exceptions.has(url, certificate.fingerprint)) { event.preventDefault(); callback(true); return; }
    if (isMainFrame) contents.taCertificate = { url, fingerprint: certificate.fingerprint };
  }

  // ---- A crashed tab -------------------------------------------------------------------------------------------------------------------
  function crashed(contents) {
    const found = tabOf(contents);
    if (!found) return;
    const { shell: each, tab } = found;
    const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false } });
    view.setBackgroundColor('#121212');
    view.webContents.on('will-navigate', event => event.preventDefault());
    view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const remove = () => { const now = tabOf(contents); if (now) now.shell.tabs.setCover(now.tab.id, null); };
    const spec = {
      tone: 'error', title: text('The page stopped working'), heading: text('The page stopped working'),
      lines: [tab.title || tab.url, text('Its process ended unexpectedly.')], buttons: [{ id: 'reload', label: text('Reload'), primary: true }],
    };
    view.webContents.loadURL('about:blank').then(() => view.webContents.executeJavaScript(errors.pageScript(spec))).then(picked => {
      if (picked !== 'reload' || contents.isDestroyed()) return;
      remove();
      contents.reload();
    }).catch(() => {});
    contents.once('did-start-navigation', remove);
    each.tabs.setCover(tab.id, view);
  }

  // ---- HTTP sign-in (basic and proxy); nothing is stored -----------------------------------------------------------------------------
  function onLogin(event, contents, _details, authInfo, callback) {
    if (!contents || contents.session !== session) return;
    event.preventDefault();
    if (agentState(contents).held) { note(contents, 'Refused: the site asked for a sign-in'); callback(); return; }
    const key = `${authInfo.isProxy} ${authInfo.host}:${authInfo.port} ${authInfo.realm}`;
    let pending = signIns.get(key);
    if (!pending) {
      const askSignIn = ask || require('./signin-window').askSignIn;
      pending = whenShown(contents).then(shown => (shown && !contents.isDestroyed()
        ? askSignIn({ host: `${authInfo.host}:${authInfo.port}`, realm: authInfo.realm || '', proxy: Boolean(authInfo.isProxy) }, { parent: windowOf(contents), headless, text })
        : null)).catch(() => null).finally(() => signIns.delete(key));
      signIns.set(key, pending);
    }
    pending.then(answer => { if (answer && !agentState(contents).held) callback(answer.username, answer.password); else callback(); });
  }

  // ---- Unsaved changes -----------------------------------------------------------------------------------------------------------------
  // The person's own close of a tab or window (tabs.js marks it) is asked even while a session holds the tab; anything else stays then.
  function onWillPreventUnload(contents, event) {
    if (leaveAll) { event.preventDefault(); contents.emit('ta-leave-answered', true); return; }
    const person = contents.taPersonClose === true;
    contents.taPersonClose = false;
    let leave = false;
    if (person || !agentState(contents).held) {
      leave = dialog.showMessageBoxSync(windowOf(contents), {
        type: 'question', message: text('Leave site?'), detail: text('Changes you made may not be saved.'), buttons: [text('Stay'), text('Leave')], defaultId: 0, cancelId: 0, noLink: true,
      }) === 1;
    }
    if (leave) event.preventDefault();
    contents.emit('ta-leave-answered', leave);
  }

  // Before the app restarts for an update: one question for every page with unsaved changes, asked while nothing has been torn down yet.
  // Resolves false when the person stays; after "Leave" the pages go without another question.
  let leaveAll = false;
  async function confirmQuit() {
    const candidates = browser.allShells().flatMap(each => each.tabs.unloadCandidates());
    const unsaved = (await Promise.all(candidates.map(({ contents }) => hasUnloadHandler(contents)))).some(Boolean);
    if (unsaved) {
      const leave = dialog.showMessageBoxSync(browser.frontWindow()?.win || null, {
        type: 'question', message: text('Leave site?'), detail: text('Changes you made may not be saved.'), buttons: [text('Stay'), text('Leave')], defaultId: 0, cancelId: 0, noLink: true,
      }) === 1;
      if (!leave) return false;
    }
    leaveAll = true;
    return true;
  }

  // Whether the page asked to be told before it goes (its main frame has a beforeunload listener).
  async function hasUnloadHandler(contents) {
    const bug = contents.debugger;
    let attached = false;
    try {
      if (!bug.isAttached()) { bug.attach('1.3'); attached = true; }
      const probe = bug.sendCommand('Runtime.evaluate', { expression: '!!(window.onbeforeunload || (getEventListeners(window).beforeunload || []).length)', includeCommandLineAPI: true, returnByValue: true });
      const answer = await Promise.race([probe, new Promise(resolve => setTimeout(() => resolve(null), 500))]);
      return Boolean(answer && answer.result && answer.result.value);
    } catch { return false; } finally {
      if (attached) { try { bug.detach(); } catch { /* gone */ } }
    }
  }

  // Closes one page that has something to lose; true when it went, false when the person stayed.
  function closeAsking(contents) {
    return new Promise(resolve => {
      if (contents.isDestroyed()) { resolve(true); return; }
      const finish = value => { contents.removeListener('destroyed', gone); contents.removeListener('ta-leave-answered', answered); resolve(value); };
      const gone = () => finish(true);
      const answered = leave => { if (!leave) finish(false); };
      contents.once('destroyed', gone);
      contents.on('ta-leave-answered', answered);
      contents.taPersonClose = true;
      contents.close({ waitForBeforeUnload: true });
    });
  }

  // A window that is closed asks for each of its tabs that has unsaved changes; one "Stay" keeps the window.
  function onWindowClose(win, event) {
    if (quitting) return;
    const each = browser.allShells().find(item => item.win === win);
    if (!each || each.closeApproved) return;
    const candidates = each.tabs.unloadCandidates();
    if (!candidates.length) return;
    event.preventDefault();
    if (each.closing) return;
    each.closing = true;
    (async () => {
      const gone = [];
      for (const { id, contents } of candidates) {
        if (contents.isDestroyed() || !await hasUnloadHandler(contents)) continue;
        each.tabs.activate(id);
        if (!await closeAsking(contents)) { for (const done of gone) each.tabs.close(done); return; }
        gone.push(id);
      }
      each.closeApproved = true;
      if (!win.isDestroyed()) win.close();
    })().catch(() => { each.closeApproved = true; if (!win.isDestroyed()) win.close(); }).finally(() => { each.closing = false; });
  }

  // ---- Wiring ------------------------------------------------------------------------------------------------------------------------
  function watch(contents) {
    if (contents.session !== session) return;
    contents.on('did-create-window', popup => openers.set(popup.webContents, contents));
    contents.on('destroyed', () => openers.delete(contents));
    contents.on('did-start-navigation', (details, _url, isInPlace, isMainFrame) => {
      const main = details && typeof details.isMainFrame === 'boolean' ? details.isMainFrame : isMainFrame;
      const same = details && typeof details.isSameDocument === 'boolean' ? details.isSameDocument : isInPlace;
      if (main && !same) { contents.taErrorPage = false; contents.taCertificate = null; }
    });
    contents.on('did-navigate', (_event, url) => { once.delete(contents); noted.delete(contents); setSecurity(contents, exceptions.hasHost(url)); });
    contents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
      if (!isMainFrame || code === errors.ABORTED || !permissions.originOf(url)) return;
      const certificate = contents.taCertificate;
      const failure = { code, description, fingerprint: certificate && errors.hostKey(certificate.url) === errors.hostKey(url) ? certificate.fingerprint : null };
      contents.taErrorPage = true; // the title of this document is not the page's: history keeps what it has
      once.delete(contents);
      setSecurity(contents, errors.isCertificateCode(code));
      contents.once('did-finish-load', () => { showErrorPage(contents, url, failure).catch(() => {}); });
    });
    contents.on('render-process-gone', (_event, details) => { if (details.reason !== 'clean-exit') crashed(contents); });
    contents.on('will-prevent-unload', event => onWillPreventUnload(contents, event));
    // A link for another application: tabs.js refuses the navigation, this asks about handing it to the system.
    // (will-frame-navigate and not will-navigate: the tab's own guard refuses there first, and the later events then do not fire.)
    contents.on('will-frame-navigate', event => {
      if (!event.isMainFrame || !permissions.externalScheme(event.url)) return;
      event.preventDefault();
      openExternal(contents, event.url);
    });
    contents.on('will-redirect', (event, url) => {
      if (!permissions.externalScheme(url)) return;
      event.preventDefault();
      openExternal(contents, url);
    });
    contents.on('ta-refused-open', url => { if (permissions.externalScheme(url)) openExternal(contents, url); });
  }

  app.on('web-contents-created', (_event, contents) => watch(contents));
  app.on('certificate-error', onCertificateError);
  app.on('login', onLogin);
  app.on('before-quit', () => { quitting = true; });
  app.on('browser-window-created', (_event, win) => win.on('close', event => onWindowClose(win, event)));
  if (session.setDisplayMediaRequestHandler) session.setDisplayMediaRequestHandler(displayMedia, { useSystemPicker: !headless });

  // ---- The site settings page --------------------------------------------------------------------------------------------------------
  function openSettings(origin = null) {
    const front = browser.frontWindow();
    if (!front) return false;
    let each = front;
    const url = internalPageUrl('site-settings') + (permissions.originOf(origin) ? `?origin=${encodeURIComponent(permissions.originOf(origin))}` : '');
    const { tabs } = each.tabs.list();
    const same = tabs.find(tab => internalPageName(tab.url) === 'site-settings');
    if (same) { each.tabs.navigate(same.id, url); return each.tabs.activate(same.id); }
    return Boolean(each.tabs.create(url));
  }
  // The site of the tab in front (the menu item and the address bar's lock pass nothing else).
  function currentOrigin(each) {
    const { tabs, activeId } = each.tabs.list();
    return permissions.originOf(tabs.find(tab => tab.id === activeId)?.url);
  }

  function registerIpc() {
    const fromPage = event => {
      const frame = event.senderFrame;
      return Boolean(frame) && frame === event.sender.mainFrame && event.sender.session === session && internalPageName(frame.url) === 'site-settings';
    };
    const handle = (channel, run) => ipcMain.handle(channel, (event, ...args) => { if (!fromPage(event)) throw new Error('Not allowed'); return run(...args); });
    const listed = () => ({ kinds: permissions.KINDS, sites: store.list() });
    handle(SITE_CHANNELS.list, listed);
    // A change is a choice of the person: refused from a tab an agent session holds.
    const change = (channel, run) => ipcMain.handle(channel, (event, ...args) => {
      if (!fromPage(event) || agentState(event.sender).held) throw new Error('Not allowed');
      run(...args);
      return listed();
    });
    change(SITE_CHANNELS.set, (origin, kind, value) => { store.set(String(origin), String(kind), String(value)); forgetOnce(String(origin)); });
    change(SITE_CHANNELS.remove, origin => { store.remove(String(origin)); forgetOnce(String(origin)); });
    change(SITE_CHANNELS.reset, () => { store.reset(); forgetOnce(); });
    ipcMain.handle(SITE_CHANNELS.open, event => {
      const each = browser.shellOf(event);
      if (!each) throw new Error('Not allowed');
      return openSettings(currentOrigin(each));
    });
  }
  // A choice changed in the settings also ends what was allowed "this time".
  function forgetOnce(origin = null) {
    for (const contents of webContents.getAllWebContents()) {
      const set = once.get(contents);
      if (!set) continue;
      for (const item of [...set]) if (!origin || item.startsWith(`${origin} `)) set.delete(item);
    }
  }

  return {
    store, request, check, registerIpc, openSettings,
    confirmQuit,
    menuHandlers: { siteSettings: () => { const front = browser.frontWindow(); if (front) openSettings(currentOrigin(front)); } },
    openExternal, exceptions,
  };
}

module.exports = { createSiteHost };

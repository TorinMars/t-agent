// Whether the running T-Agent.app is not the one installed on this Mac, so it has to be reopened ("Running app" in docs/design/mac-app.md). Pure
// rules, no DOM and no network (test/mac-app-reopen.test.js); the page side is mac-app-watch.mjs, the Settings card is MacApp.jsx. The app says in its
// user agent which build it runs: `T-AgentApp/<app_version>` and, since builds that carry it, `T-AgentBuild/<TAgentSourceHash>`. GET
// /api/system/app-info describes the installed bundle (`version`, `hash`).

// The key under which the build the person chose "Later" for is kept (public/js/local-keys.js).
export const LATER_KEY = 'h5-mac-app-reopen-later';
// The notice's key (one notice at a time).
export const NOTICE_KEY = 'mac-app-reopen';

export const REOPEN_TITLE = 'The T-Agent app was updated';
export const REOPEN_TEXT = 'Reopen it to use the new version. Until then the microphone may not work in it.';
export const QUIT_TEXT = 'Quit it (⌘Q) and open it again.';
export const NO_SOUND_REOPEN = 'No sound from the microphone. The T-Agent app was updated while it was open: reopen it.';

// -1, 0 or 1 for dotted version numbers; null when either is not one.
export function compareVersions(a, b) {
  const parse = value => (/^\d+(\.\d+)*$/.test(String(value || '')) ? String(value).split('.').map(Number) : null);
  const left = parse(a);
  const right = parse(b);
  if (!left || !right) return null;
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (left[i] || 0) - (right[i] || 0);
    if (diff) return diff > 0 ? 1 : -1;
  }
  return 0;
}

// { version, hash } of the app the page runs in, or null in a browser. `hash` is null in an app built before it told one.
export function runningApp(userAgent) {
  const text = String(userAgent || '');
  const version = /(?:^|\s)T-AgentApp\/(\S+)/.exec(text);
  if (!version) return null;
  const hash = /(?:^|\s)T-AgentBuild\/([0-9a-f]{8,128})(?=\s|$)/.exec(text);
  return { version: version[1], hash: hash ? hash[1] : null };
}

// Whether the page comes from this Mac's own server. The app shows this Mac's server on a loopback address (app.json `url`); the linked engine it
// opens while that server is down is never on loopback ("Another engine while this one is down"), and its app-info describes another Mac's app.
// A server that listens on one LAN address only is therefore not recognised: nothing is said there.
export const isOwnServer = hostname => /^(localhost|127(\.\d{1,3}){3}|\[?::1\]?)$/i.test(String(hostname || ''));

// The canReopen test: only an app that registers the `tagentReopen` handler can do it itself.
export function reopenHandler(win) {
  try {
    const handler = win && win.webkit && win.webkit.messageHandlers && win.webkit.messageHandlers.tagentReopen;
    return handler && typeof handler.postMessage === 'function' ? handler : null;
  } catch { return null; }
}

// Whether the installed build differs from the running one: { needed, build } (`build` names the installed build, for "Later"). The hashes are
// compared when both are known, else the versions. Not needed in a browser, on another server, with no app installed, or when nothing comparable is
// known (a self-built app without a version says "dev").
export function reopenState({ userAgent, hostname, info }) {
  const no = { needed: false, build: null };
  const running = runningApp(userAgent);
  const app = info && info.app;
  if (!running || !isOwnServer(hostname) || !app || !app.installed) return no;
  if (running.hash && typeof app.hash === 'string' && app.hash) return running.hash === app.hash ? no : { needed: true, build: app.hash };
  const order = compareVersions(app.version, running.version);
  return order === null || order === 0 ? no : { needed: true, build: String(app.version) };
}

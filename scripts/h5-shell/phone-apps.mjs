// The phone apps (the Android and iPhone apps) on the page ("Phone apps" in "Main engine" of docs/design/settings-sync.md, "The Apps group" in
// docs/design/linked-device-settings.md). Pure functions, no React and no requests:
//   - whether the page runs inside one of the apps (the Android app's `tagentApp` web message listener on the window, the iPhone app's WebKit script
//     message handler of the same name);
//   - the page's one mirror of the server's rule: `apps_main` of GET /api/main-engine (services/main-engine.js `appsMain`) is the main engine the apps
//     belong to when it is another one, null when this engine serves them (it is the main one, none is marked, the sync is off, or the server is
//     older and has no rule);
//   - the words of the note in Settings › Apps and of the screen that blocks an app signed in to another engine.
// `t` is not used here: the callers translate.

// The Android app's handler (the web message listener WebView puts on the window, apps/android), or null in a browser and in the iPhone app.
export function androidAppHandler(win = globalThis) {
  try {
    const handler = win && Object.prototype.hasOwnProperty.call(win, 'tagentApp') ? win.tagentApp : null;
    return handler && handler !== win && typeof handler.postMessage === 'function' ? handler : null;
  } catch { return null; }
}

// The iPhone app's handler (WebKit's script message handler), or null in a browser and in the Android app.
export function iphoneAppHandler(win = globalThis) {
  try {
    const handler = win && win.webkit && win.webkit.messageHandlers && win.webkit.messageHandlers.tagentApp;
    return handler && typeof handler.postMessage === 'function' ? handler : null;
  } catch { return null; }
}

// The handler of the app the page runs in, or null in a browser.
export const phoneAppHandler = (win = globalThis) => androidAppHandler(win) || iphoneAppHandler(win);

const INSTANCE_ID = /^[A-Za-z0-9-]{1,64}$/;
// A web address of the main engine the page may link to: http(s), a host, nothing else.
const safeUrl = value => (typeof value === 'string' && value.length <= 300 && /^https?:\/\/[^/?#@\s\\]+$/.test(value) ? value : null);

// `apps_main` of the server's answer, cleaned: { instance_id, name, url } or null.
export function cleanAppsMain(value) {
  if (!value || typeof value !== 'object' || typeof value.instance_id !== 'string' || !INSTANCE_ID.test(value.instance_id)) return null;
  const name = typeof value.name === 'string' && value.name.trim() ? [...value.name.trim()].slice(0, 80).join('') : value.instance_id;
  return { instance_id: value.instance_id, name, url: safeUrl(value.url) };
}

// The main engine the phone apps belong to when it is not this one, from the page's view (main-engine.mjs normalizeView), or null.
export const phoneAppsMain = view => (view && view.apps_main ? view.apps_main : null);

// What Settings › Apps shows of the phone apps (iPhone app, Android app, the skip rules and the VPN): 'parts' (this engine serves the apps and the tab
// is this device's), 'main' (another engine is the main one: the note naming it), 'self-main' (a linked device's tab, and this device is the main one:
// the apps are set up in this device's tab) or 'own-page' (a linked device's tab while no main is marked: on that device's own page).
export function phoneAppsShown({ view, remote }) {
  if (phoneAppsMain(view)) return 'main';
  if (!remote) return 'parts';
  return view && view.main && view.main.self ? 'self-main' : 'own-page';
}

// ---- Words ----
export const appsNote = name => `The phone apps work only with ${name}, the main engine. Set them up in Settings there.`;
export const selfMainNote = name => `The phone apps work only with ${name}, the main engine. Set them up in the tab of ${name}.`;
export const OPEN_MAIN = name => `Open ${name} in the browser`;
export const GATE_TITLE = 'Sign in to the main engine';
export const gateText = name => `The T-Agent app works only with ${name}, the main engine. This engine can no longer be used in the app.`;
export const gateSteps = name => `To keep using the app, make a pairing code in Settings › Apps on ${name}. Then open App settings here, choose Account and security › Connect to another T-Agent and scan the code. Account and security also has Sign out of this app.`;
export const GATE_SETTINGS = 'App settings';

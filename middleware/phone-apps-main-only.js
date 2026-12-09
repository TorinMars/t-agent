'use strict';
// The phone apps (the Android and iPhone apps) are paired with and served by the main engine only ("Phone apps" in "Main engine" of
// docs/design/settings-sync.md). The rule itself is `appsMain()` of services/main-engine.js; this module holds its answer and the gate of the app's
// own routes:
//   - `appsMain()`: null when this engine serves the apps (it is the main one, no main is marked, or the sync is off), else the main engine
//     { instance_id, name, url }. Without the service (it failed) the old behaviour: null, nothing is refused.
//   - `refusal(main)`: the body of the 409 APP_MAIN_ENGINE_ONLY that every refusal sends, with the main engine's name in the message.
//   - `createPhoneAppsMainOnly()`: mounted in server.js on the routes only the apps call (the Android app's notification poll, its update check and
//     file, the VPN profile and apps, the skip rules). A request of an app (user agent `T-AgentAndroid/` or `T-AgentiOS/`) with a login is refused
//     409 while another engine is the main one; the page and a Clash app (the VPN profile's token, no app user agent) pass, and so does a request
//     without a login (the route answers it as before: the login gate's 404).
const APP_AGENT = /\bT-Agent(?:Android|iOS)\//;

const isPhoneApp = req => APP_AGENT.test(String((req && req.get && req.get('user-agent')) || ''));

function appsMain(mainEngine = () => require('../services/main-engine').getMainEngine()) {
  try {
    const main = mainEngine().appsMain();
    return main && typeof main.instance_id === 'string' ? main : null;
  } catch { return null; }
}

const refusal = main => ({
  error: 'APP_MAIN_ENGINE_ONLY',
  message: `The T-Agent app works only with ${main.name}, the main engine.`,
  main: { instance_id: main.instance_id, name: main.name, url: main.url || null },
});

function createPhoneAppsMainOnly({
  mainEngine = () => require('../services/main-engine').getMainEngine(),
  authenticated = req => require('../services/client-auth').getClientAuth().authenticated(req.session),
} = {}) {
  return function phoneAppsMainOnly(req, res, next) {
    if (!isPhoneApp(req)) return next();
    let signedIn = false;
    try { signedIn = Boolean(authenticated(req)); } catch { signedIn = false; }
    if (!signedIn) return next();
    const main = appsMain(mainEngine);
    if (!main) return next();
    return res.status(409).set('Cache-Control', 'no-store').json(refusal(main));
  };
}

module.exports = { createPhoneAppsMainOnly, appsMain, refusal, isPhoneApp, APP_AGENT };

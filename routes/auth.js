const express = require('express');
const path = require('path');
const QRCode = require('qrcode');
const db = require('../db');
const { ensureSingleUser } = require('../services/single-user');
const { effectiveWorkDir, saveWorkDir } = require('../services/work-dir');
const requireAuth = require('../middleware/auth');
const { getClientAuth, safeReturnTo, isSecureClientCookie, isLocalInitialization, SESSION_TTL } = require('../services/client-auth');
const { clientCookieSameSite } = require('../lib/client-embedding');
const config = require('../config');
const webauthn = require('../lib/webauthn');

// `clientAuth` and `handover` are passed by test/sign-in-handover-e2e.test.js (two engines in one process); the server uses the defaults.
// `accessLog`: the access log (services/access-log.js) that records logins and binds the new session to its device; none in a test that has none.
// `passkeys`: the stored passkeys (services/passkeys.js); `engineName`: the name a new passkey shows in the password manager.
function createAuthRouter({
  clientAuth = getClientAuth, handover = () => require('../services/sign-in-handover').getSignInHandover(), accessLog = () => require('../services/access-log').getAccessLog(),
  passkeys = () => require('../services/passkeys').getPasskeys(), engineName = () => require('../services/engine-name').engineNameState(db).name,
  appPairing = () => require('../services/app-pairing').getAppPairing(),
  // The main engine the phone apps belong to when it is another one, else null (middleware/phone-apps-main-only.js).
  phoneAppsMain = () => require('../middleware/phone-apps-main-only').appsMain(),
} = {}) {
  const router = express.Router();
  router.use(require('../middleware/client-origin'));

  // The access log never stands in the way of a login: a failure there is only logged.
  function record(action) {
    try { const log = accessLog(); if (log) action(log); } catch (error) { console.warn(`Access log: ${error.message}`); }
  }
  function recordFailure(req, error) {
    if (error && (error.message === 'AUTH_CODE_INVALID' || error.message === 'PASSKEY_INVALID' || error.status === 429)) record(log => log.loginFailed(req, { limited: error.status === 429 }));
  }

  function saveLogin(req, res, auth, callback, detail = '') {
    req.session.regenerate(error => {
      if (error) return callback(error);
      req.session.clientAuth = auth;
      record(log => log.loginOk(req, req.session, { detail }));
      req.session.user = ensureSingleUser();
      req.session.cookie.maxAge = SESSION_TTL;
      req.session.cookie.secure = isSecureClientCookie(req);
      req.session.cookie.sameSite = clientCookieSameSite(req, require('../config').clientFrameOrigins);
      req.session.save(saveError => callback(saveError));
    });
  }

  function errorResponse(res, error) {
    if (error.status === 429) res.set('Retry-After', '900');
    res.status(error.status || 500).json({ error: error.status ? error.message : 'AUTH_OPERATION_FAILED', ...(error.status && error.reason ? { reason: error.reason } : {}) });
  }

  // `passkeys` (a call before the login, so a count only, never ids): how many passkeys this address has and whether it can use them at all, so the
  // login page can offer "Sign in with a passkey". Nothing in local access mode, which has no login.
  function passkeyStatus(req) {
    try {
      if (clientAuth().accessMode() !== 'remote') return { count: 0, usable: false };
      const context = webauthn.originContext(req);
      return { count: context.usable ? passkeys().count(context.rpId) : 0, usable: context.usable };
    } catch (error) { console.warn(`Passkeys: ${error.message}`); return { count: 0, usable: false }; }
  }
  router.get('/status', (req, res) => res.json({ ...clientAuth().status(req.session), mode: clientAuth().accessMode(), passkeys: passkeyStatus(req) }));

  // Access mode: local = local access only, no verification; remote = authenticator + external access allowed.
  // · First time (not chosen): choosing local must come from this machine; choosing remote only starts the binding flow and takes effect once binding succeeds.
  // · Already chosen: must be logged in. remote→local takes effect immediately and disconnects other devices; local→remote needs an authenticator bound first (if already bound, verify one code).
  router.post('/mode', (req, res) => {
    const auth = clientAuth();
    const mode = req.body && req.body.mode;
    const current = auth.accessMode();
    const fail = (status, code, extra = {}) => res.status(status).json({ error: code, ...extra });
    if (!['local', 'remote'].includes(mode)) return fail(400, 'INVALID_ACCESS_MODE');
    if (current === 'unset') {
      if (mode === 'remote') return res.json({ mode: 'unset', redirect: `${req.baseUrl}/setup` });
      if (!isLocalInitialization(req)) return fail(403, 'LOCAL_ACCESS_REQUIRED');
      auth.setAccessMode('local');
      req.session.localTrusted = true;
      return req.session.save(error => (error ? errorResponse(res, error) : res.json({ mode: 'local', redirect: '/' })));
    }
    if (!auth.authenticated(req.session)) return fail(401, 'AUTH_REQUIRED');
    if (mode === current) return res.json({ mode, redirect: '/' });
    if (mode === 'local') {
      auth.setAccessMode('local');
      if (req.app.locals.disconnectAllClientSessions) req.app.locals.disconnectAllClientSessions();
      const local = isLocalInitialization(req);
      if (local) req.session.localTrusted = true;
      return req.session.save(error => (error ? errorResponse(res, error) : res.json({ mode: 'local', redirect: local ? '/' : null, locked_out: !local })));
    }
    // local → remote
    if (!auth.status(req.session).bound) return fail(409, 'AUTHENTICATOR_BINDING_REQUIRED', { redirect: `${config.loginPath}/setup?return_to=/` });
    try {
      const grant = auth.authenticate(req.body.code, req.ip);
      auth.setAccessMode('remote');
      saveLogin(req, res, grant, error => (error ? errorResponse(res, error) : res.json({ mode: 'remote', redirect: '/' })), 'Switched to authenticator access');
    } catch (error) { recordFailure(req, error); errorResponse(res, error); }
  });
  for (const route of ['/', '/login', '/setup']) {
    router.get(route, (req, res) => {
      res.set('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
      res.set('Referrer-Policy', 'no-referrer');
      res.sendFile(path.join(__dirname, '..', 'public', 'login.html'));
    });
  }

  router.post('/setup/start', async (req, res) => {
    try {
      const setup = clientAuth().beginSetup(req.session, req.ip);
      const qr = await QRCode.toDataURL(setup.uri, { width: 256, margin: 2, errorCorrectionLevel: 'M' });
      req.session.save(error => {
        if (error) return errorResponse(res, error);
        res.json({ ...setup, qr });
      });
    } catch (error) { errorResponse(res, error); }
  });

  router.post('/setup/confirm', (req, res) => {
    try {
      const { auth, recoveryCodes } = clientAuth().confirmSetup(req.session, req.body.code, req.ip);
      if (req.app.locals.disconnectAllClientSessions) req.app.locals.disconnectAllClientSessions();
      saveLogin(req, res, auth, error => {
        if (error) return errorResponse(res, error);
        res.json({ success: true, recovery_codes: recoveryCodes, redirect: safeReturnTo(req.body.return_to) });
      }, 'Authenticator bound');
    } catch (error) { recordFailure(req, error); errorResponse(res, error); }
  });

  router.post('/login', (req, res) => {
    try {
      const auth = clientAuth().authenticate(req.body.code, req.ip);
      saveLogin(req, res, auth, error => {
        if (error) return errorResponse(res, error);
        res.json({ success: true, redirect: auth.recovery ? `${req.baseUrl}/setup?return_to=${encodeURIComponent(safeReturnTo(req.body.return_to))}` : safeReturnTo(req.body.return_to) });
      }, auth.recovery ? 'With a recovery code' : '');
    } catch (error) { recordFailure(req, error); errorResponse(res, error); }
  });

  // POST <login path>/handover { token, nonce, return_to }: a login handed over by a linked engine (services/sign-in-handover.js; "One login for linked
  // engines" in docs/design/failover-and-one-login.md). The login page posts it from the URL fragment it was opened with; the same origin rule as the
  // login (client-origin above). The token is checked and used once there; this sets the same session cookie as a code login.
  router.post('/handover', (req, res) => {
    const body = req.body || {};
    let accepted;
    try { accepted = handover().redeem({ token: body.token, nonce: body.nonce, ip: req.ip }); }
    catch (error) { return errorResponse(res, error); }
    let grant;
    try { grant = clientAuth().handoverGrant(accepted.from.instance_id); } catch (error) { return errorResponse(res, error); }
    saveLogin(req, res, grant, error => {
      if (error) return errorResponse(res, error);
      res.json({ success: true, from: accepted.from.name, redirect: safeReturnTo(body.return_to) });
    }, 'Handed over by a linked device');
  });

  // ---- The iPhone and Android apps ("Pairing" in docs/design/ios-app.md and docs/design/android-app.md) ----
  // GET <login path>/app-pair: the page the app opens with #code=<code>; public/js/app-pair.js posts the code below and goes to the page.
  router.get('/app-pair', (req, res) => {
    res.set('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    res.set('Referrer-Policy', 'no-referrer');
    res.sendFile(path.join(__dirname, '..', 'public', 'app-pair.html'));
  });
  // POST <login path>/app-pair { code }: a one-time code made by a logged-in page (POST /api/system/app-pairing). The same session cookie as a code
  // login. The login must be possible first (authenticator mode), so a refused grant does not use up the code. Only the main engine (or any engine
  // while none is marked) signs an app in: 409 APP_MAIN_ENGINE_ONLY { message, main } otherwise, before the code is looked at ("Phone apps" in
  // "Main engine" of docs/design/settings-sync.md).
  router.post('/app-pair', (req, res) => {
    let main = null;
    try { main = phoneAppsMain(); } catch { main = null; }
    if (main) return res.status(409).json(require('../middleware/phone-apps-main-only').refusal(main));
    let grant;
    try { grant = clientAuth().appPairGrant(); } catch (error) { return errorResponse(res, error); }
    try { appPairing().redeem((req.body || {}).code); } catch (error) {
      record(log => log.loginFailed(req, { limited: false }));
      return errorResponse(res, error);
    }
    saveLogin(req, res, grant, error => {
      if (error) return errorResponse(res, error);
      res.json({ success: true, redirect: '/' });
    }, /T-AgentAndroid\//.test(String(req.get('user-agent') || '')) ? 'Signed in by the Android app with a pairing code' : 'Signed in by the iPhone app with a pairing code');
  });

  // ---- Passkeys ("Passkey login" in docs/design/passkey-login.md) ----
  // Beside the authenticator code, never instead of it: authenticator mode only (409 PASSKEY_NO_LOGIN in local access mode, which has no login).
  // Before the login: the two login calls. After it: list, add, rename and remove. Errors never name a credential or a challenge.
  function passkeyMode(req, res, next) {
    if (clientAuth().accessMode() !== 'remote') return res.status(409).json({ error: 'PASSKEY_NO_LOGIN' });
    next();
  }
  function loggedIn(req, res, next) {
    if (!clientAuth().authenticated(req.session)) return res.status(401).json({ error: 'AUTH_REQUIRED' });
    next();
  }
  const saveThen = (req, res, body) => req.session.save(error => (error ? errorResponse(res, error) : res.json(body)));
  function listBody(req) {
    const context = webauthn.originContext(req);
    return { passkeys: passkeys().list(), usable: context.usable, ...(context.usable ? { rp_id: context.rpId } : { reason: context.reason }) };
  }

  router.post('/passkey/login/options', passkeyMode, (req, res) => {
    try {
      const options = passkeys().loginOptions(req.session, webauthn.originContext(req));
      // A session made only to hold the challenge lives as long as the challenge (a login makes a new one with the full lifetime).
      if (!clientAuth().authenticated(req.session) && req.session.cookie) req.session.cookie.maxAge = require('../services/passkeys').CHALLENGE_TTL;
      saveThen(req, res, options);
    } catch (error) { errorResponse(res, error); }
  });
  router.post('/passkey/login/verify', passkeyMode, (req, res) => {
    const body = req.body || {};
    const context = webauthn.originContext(req);
    let outcome;
    try { outcome = clientAuth().authenticatePasskey(() => passkeys().verifyLogin(req.session, context, body.credential), req.ip); }
    catch (error) { recordFailure(req, error); return errorResponse(res, error); }
    saveLogin(req, res, outcome.grant, error => {
      if (error) return errorResponse(res, error);
      res.json({ success: true, redirect: safeReturnTo(body.return_to) });
    }, 'With a passkey');
  });

  router.get('/passkeys', passkeyMode, loggedIn, (req, res) => {
    try { res.json(listBody(req)); } catch (error) { errorResponse(res, error); }
  });
  router.post('/passkeys/register/options', passkeyMode, loggedIn, (req, res) => {
    try {
      let name = 'T-Agent';
      try { name = engineName() || name; } catch { /* the default name */ }
      saveThen(req, res, passkeys().registrationOptions(req.session, webauthn.originContext(req), { userName: name, displayName: `T-Agent (${name})` }));
    } catch (error) { errorResponse(res, error); }
  });
  router.post('/passkeys/register/verify', passkeyMode, loggedIn, (req, res) => {
    const body = req.body || {};
    let passkey;
    try { passkey = passkeys().register(req.session, webauthn.originContext(req), body.credential, { name: body.name, userAgent: req.get('user-agent') }); }
    catch (error) { req.session.save(() => errorResponse(res, error)); return; }
    saveThen(req, res, { passkey });
  });
  router.patch('/passkeys/:id', passkeyMode, loggedIn, (req, res) => {
    try { passkeys().rename(req.params.id, (req.body || {}).name); res.json(listBody(req)); } catch (error) { errorResponse(res, error); }
  });
  router.delete('/passkeys/:id', passkeyMode, loggedIn, (req, res) => {
    try { passkeys().remove(req.params.id); res.json(listBody(req)); } catch (error) { errorResponse(res, error); }
  });

  // PUT /auth/settings — update the working path
  router.put('/settings', requireAuth, (req, res) => {
    let finalWorkDir;
    try { finalWorkDir = saveWorkDir(db, req.session.user.login, (req.body || {}).work_dir); }
    catch (error) { return res.status(error.status || 400).json(error.body || { error: 'INVALID_WORK_DIRECTORY' }); }
    req.session.user.work_dir = finalWorkDir;
    res.json({ success: true, work_dir: finalWorkDir });
  });

  // POST /auth/logout
  router.post('/logout', (req, res) => {
    const sid = req.sessionID;
    req.session.destroy(error => {
      if (error) return errorResponse(res, error);
      if (req.app.locals.disconnectClientSession) req.app.locals.disconnectClientSession(sid);
      res.clearCookie(require('../config').clientSessionCookieName, { path: '/' });
      res.json({ success: true });
    });
  });

  // GET /auth/me
  router.get('/me', requireAuth, (req, res) => {
    res.json({
      ...req.session.user,
      effective_work_dir: effectiveWorkDir(req.session.user.work_dir),
      authenticator_bound: clientAuth().status(req.session).bound,
      access_mode: clientAuth().accessMode(),
      listen_host: config.host,
    });
  });

  return router;
}

const router = createAuthRouter();
router.createAuthRouter = createAuthRouter;
module.exports = router;

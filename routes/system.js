const express = require('express');
const requireAuth = require('../middleware/auth');
const updates = require('../services/update-manager');
const engineName = require('../services/engine-name');

// Loaded on first use, like the update manager's own state, so that loading this router opens no database.
const db = () => require('../db');

const instanceId = () => {
  const row = db().prepare("SELECT value FROM engine_identity WHERE key = 'instance_id'").get();
  return row ? row.value : null;
};

const router = express.Router();
router.use(requireAuth);

function isAdmin(req) {
  // The Client is a single-user application, so the local user can always run updates.
  return Boolean(req.session.user);
}

// `engine_name` is this machine's name, so the page needs no second call to show it. `instance_id` is this machine's own identity (engine_identity), the
// first part of the keys of its tasks in the shared task order (services/task-order.js).
router.get('/version', (req, res) => {
  let manifest;
  try { manifest = updates.readLocalManifest(); }
  catch { return res.status(500).json({ error: 'INVALID_LOCAL_VERSION' }); }
  // `restart_report`: what the last restart of this process interrupted and did about it ("Telling the person" in docs/design/terminals.md); left out when nothing was.
  let restartReport = null;
  try { restartReport = require('./terminal').restartReportView(); } catch { /* the terminals are not loaded */ }
  res.json({ ...manifest, boot_id: updates.bootId, is_update_admin: isAdmin(req), engine_name: engineName.engineNameState(db()).name, instance_id: instanceId(), restart: updates.restartSupport(), ...(restartReport ? { restart_report: restartReport } : {}) });
});

// The name of this Engine (services/engine-name.js), which every machine connected to it shows. Behind the session and same-origin gates of /api.
router.get('/engine-name', (req, res) => {
  res.json(engineName.engineNameState(db()));
});

router.put('/engine-name', (req, res) => {
  if (!isAdmin(req)) return res.status(403).json({ error: 'ENGINE_ADMIN_REQUIRED' });
  let name;
  try { name = engineName.nameFromBody(req.body); }
  catch (error) { return res.status(400).json({ error: error.message }); }
  res.json(engineName.setEngineName(db(), name));
});

// `updated_notice`: this person has a notice about an update of this service to see ("Notice after an update" in
// docs/design/update-check-and-versions.md): the page's updater reads it here, so the first screen needs no request of its own for it.
const updatedNotice = () => require('../services/updated-notice').getUpdatedNotice();
const noticeDue = req => { try { return updatedNotice().shouldShow(req.session.user.login); } catch { return false; } };
// `version_skew`: a linked engine (or this one) runs an older version that lacks something the engines share, as `<identity>@<version>,...`, or null
// ("When engines run different versions" in docs/design/update-check-and-versions.md). From the cache only: the page's banner reads the details.
const versionSkew = () => require('../services/version-skew').getVersionSkew();
const skewDue = () => { try { return versionSkew().flag(); } catch { return null; } };
// "Restart all" (services/restart-all.js): the request this engine keeps, and what the page's notice and Update dialog draw of the other engines.
const restartAll = () => require('../services/restart-all').getRestartAll();
const restartAllDue = () => { try { return restartAll().summary(); } catch { return null; } };
router.get('/update-status', (req, res) => {
  res.json({ ...updates.publicState(), is_update_admin: isAdmin(req), restart: updates.restartSupport(), updated_notice: noticeDue(req), version_skew: skewDue(), restart_all: restartAllDue() });
});
// What the versions after the running one bring, up to `version`, for the "is ready" notice and the Update dialog (services/update-notes.js).
router.get('/update-notes', async (req, res) => {
  const version = String(req.query.version || '');
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) return res.status(400).json({ error: 'VALIDATION_FAILED' });
  try { res.json(await updates.releaseNotes(version)); }
  catch (error) { console.error('[update-notes]', error.message); res.status(500).json({ error: 'UPDATE_NOTES_FAILED' }); }
});
const restartAllAnswer = async (req, res, run) => {
  if (!isAdmin(req)) return res.status(403).json({ error: 'UPDATE_ADMIN_REQUIRED' });
  try {
    await run();
    res.json({ ...(await restartAll().view()), is_update_admin: isAdmin(req) });
  } catch (error) {
    if (!error.statusCode) console.error('[restart-all]', error.message);
    res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'RESTART_ALL_FAILED' });
  }
};
const engineIds = value => (Array.isArray(value) ? value.filter(id => Number.isInteger(id)).slice(0, 100) : []);
router.get('/restart-all', (req, res) => restartAllAnswer(req, res, () => {}));
router.post('/restart-all', (req, res) => {
  if (!req.body || req.body.confirm !== true) return res.status(400).json({ error: 'UPDATE_CONFIRMATION_REQUIRED' });
  return restartAllAnswer(req, res, () => restartAll().request({ mode: req.body.mode, add: engineIds(req.body.add), skip: engineIds(req.body.skip) }));
});
router.delete('/restart-all', (req, res) => restartAllAnswer(req, res, () => restartAll().cancel()));
router.post('/restart-all/anyway', (req, res) => {
  if (!req.body || req.body.confirm !== true) return res.status(400).json({ error: 'UPDATE_CONFIRMATION_REQUIRED' });
  return restartAllAnswer(req, res, () => restartAll().anyway());
});
router.get('/version-skew', async (req, res) => {
  try { res.json(await versionSkew().view()); }
  catch (error) { console.error('[version-skew]', error.message); res.status(500).json({ error: 'VERSION_SKEW_FAILED' }); }
});
router.use('/updated-notice', require('./updated-notice').createUpdatedNoticeRouter({ service: updatedNotice }));

// Where this engine gets its updates (routes/update-source.js).
router.use(require('./update-source').createUpdateSourceSettingsRouter());

router.post('/check-update', async (req, res) => {
  try { res.json({ ...(await updates.check({ force: true })), is_update_admin: isAdmin(req) }); }
  catch (error) { res.status(502).json({ error: error.message || 'UPDATE_CHECK_FAILED', status: updates.publicState() }); }
});

// "Update all" (the Update dialog): check, then update under this machine's idle rule (nothing updates by itself: only a person's request starts the wait).
router.post('/update-when-idle', async (req, res) => {
  if (!isAdmin(req)) return res.status(403).json({ error: 'UPDATE_ADMIN_REQUIRED' });
  if (!req.body || req.body.confirm !== true) return res.status(400).json({ error: 'UPDATE_CONFIRMATION_REQUIRED' });
  try { res.json({ ...(await updates.updateWhenIdle()), is_update_admin: isAdmin(req) }); }
  catch (error) { res.status(error.statusCode || 409).json({ error: error.message, ...(error.reason ? { reason: error.reason } : {}) }); }
});

router.post('/update-notified', (req, res) => {
  res.json(updates.markNotified(req.body && req.body.version));
});

router.post('/apply-update', async (req, res) => {
  if (!isAdmin(req)) return res.status(403).json({ error: 'UPDATE_ADMIN_REQUIRED' });
  if (!req.body || req.body.confirm !== true) return res.status(400).json({ error: 'UPDATE_CONFIRMATION_REQUIRED' });
  if (updates.restartPending()) return res.status(409).json({ error: 'RESTART_PENDING' });
  updates.apply({ force: req.body.force === true }).catch(error => console.error('[apply-update]', error.message));
  res.status(202).json({ accepted: true, status: updates.publicState() });
});

// Restart this service (lib/server-restart.js): 202 { accepted, boot_id } with the current boot_id, then exit 75 for the process manager.
// Every terminal ends; the page reloads once a different boot_id answers. Browser-only: there is no /v1 twin.
router.post('/restart', (req, res) => {
  if (!isAdmin(req)) return res.status(403).json({ error: 'UPDATE_ADMIN_REQUIRED' });
  if (!req.body || req.body.confirm !== true) return res.status(400).json({ error: 'CONFIRMATION_REQUIRED' });
  try { res.status(202).json(updates.requestRestart()); }
  catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ error: error.message });
    console.error('[restart]', error.message);
    res.status(500).json({ error: 'RESTART_FAILED' });
  }
});

// For the "Mac app" card of Settings: this server's web addresses (the ones app.json lists, services/app-info.js) and the T-Agent
// app installed on this Mac. Read only. `app` is null when this server does not run on macOS. `server` names the version and the
// folder the build command runs in, `autobuild` the state of the automatic rebuild after an update and `input_autobuild`
// that of the input method.
// The version compared with the app's is the one this process runs (app.json), else the one on disk.
let macApp = null;
const runningVersion = () => {
  const info = require('../services/app-info').sharedPublisher()?.current();
  if (info && info.version) return info.version;
  try { return updates.readLocalManifest().app_version || null; } catch { return null; }
};
// The addresses the page counts as its own engines' (services/own-addresses.js; "Links to this T-Agent's own pages open in place" in docs/design/open-links.md).
// Behind the login (router.use above); of the linked engines only those the person linked.
router.get('/own-addresses', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(require('../services/own-addresses').ownAddresses({ ownerId: req.session.user.login }));
});

router.get('/app-info', async (req, res) => {
  const appInfo = require('../services/app-info');
  const rebuild = require('../services/mac-app-autobuild').sharedAutobuild();
  const inputRebuild = require('../services/mac-input-autobuild').sharedInputAutobuild();
  if (!macApp) {
    macApp = appInfo.createMacAppProbe({
      serverVersion: runningVersion,
      sourceHash: () => (rebuild ? rebuild.currentHash() : null),
      refreshKey: () => { const state = rebuild && rebuild.state(); return state ? `${state.state}:${state.at}` : null; },
    });
  }
  const publisher = appInfo.sharedPublisher();
  const info = publisher ? publisher.refresh() : null;
  let app = null;
  try { app = await macApp.probe(); } catch { app = null; }
  res.set('Cache-Control', 'no-store');
  res.json({
    addresses: info && Array.isArray(info.addresses) ? info.addresses : [],
    app,
    server: { version: runningVersion(), install_dir: info ? info.install_dir : require('../lib/data-home').INSTALL_DIR },
    // The automatic rebuild of the installed app after an update (services/mac-app-autobuild.js); null off macOS or before the server listens.
    autobuild: app && rebuild ? rebuild.state() : null,
    // The same for the installed input method (services/mac-input-autobuild.js), looked at again so that a restart no longer needed goes.
    input_autobuild: app && inputRebuild ? await inputRebuild.refresh().catch(() => inputRebuild.state()) : null,
  });
});

// For the "iPhone app" and "Android app" parts of Settings › Apps (IphoneApp.jsx, AndroidApp.jsx; "Pairing" in docs/design/ios-app.md): a new one-time pairing code as a
// `t-agent://pair?d=…` link and its QR code (SVG). The code names this engine, the addresses a phone can use (the one the page is open on first,
// then app.json's local network and remote ones, never loopback) and the sign-in page under the login path; an app knows this one engine only.
// Only with a login to sign in to (authenticator mode): 409 APP_PAIR_NOT_AVAILABLE otherwise, 409 APP_PAIR_NO_ADDRESS when no address is left, and
// only on the main engine (or with none marked): 409 APP_MAIN_ENGINE_ONLY { message, main } otherwise ("Phone apps" in "Main engine" of
// docs/design/settings-sync.md). `origin` is the page's own address (the same-origin check of /api has compared it with this request already).
router.post('/app-pairing', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const { getClientAuth } = require('../services/client-auth');
    const auth = getClientAuth();
    if (auth.accessMode() !== 'remote' || !auth.status(req.session).bound) return res.status(409).json({ error: 'APP_PAIR_NOT_AVAILABLE' });
    const phoneApps = require('../middleware/phone-apps-main-only');
    const main = phoneApps.appsMain();
    if (main) return res.status(409).json(phoneApps.refusal(main));
    const pairing = require('../services/app-pairing');
    const publisher = require('../services/app-info').sharedPublisher();
    const info = publisher ? publisher.refresh() : null;
    const urls = pairing.pairUrls({ origin: req.get('origin') || `${req.protocol}://${req.get('host')}`, addresses: info ? info.addresses : [] });
    if (!urls.length) return res.status(409).json({ error: 'APP_PAIR_NO_ADDRESS' });
    const { code, expires_at: expiresAt } = pairing.getAppPairing().issue();
    const link = pairing.pairLink({
      name: engineName.engineNameState(db()).name, id: instanceId(), urls, pairPath: `${require('../config').loginPath}/app-pair`, code, expiresAt,
    });
    const qr = await require('qrcode').toString(link, { type: 'svg', errorCorrectionLevel: 'M', margin: 2 });
    res.json({ link, qr_svg: qr, expires_at: expiresAt, urls });
  } catch (error) {
    console.warn(`App pairing: ${error.message}`);
    res.status(500).json({ error: 'APP_PAIR_FAILED' });
  }
});

// For the "Android app" part of Settings › Apps (AndroidApp.jsx; "Getting the app" in docs/design/android-app.md) and the app's own update
// check: the app this engine offers (services/android-apk.js: its own build, or the one of its version fetched from the GitHub Release), and the
// file itself. Both behind the login like every /api route; asking may start the fetch.
router.get('/android-app', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(require('../services/android-apk').sharedAndroidApk().info());
});
router.get('/android-app/apk', (req, res) => {
  const app = require('../services/android-apk').sharedAndroidApk().current();
  if (!app) return res.status(404).json({ error: 'ANDROID_APP_NOT_BUILT' });
  res.set('Cache-Control', 'no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Content-Type', 'application/vnd.android.package-archive');
  res.set('Content-Disposition', `attachment; filename="t-agent-${app.version}.apk"`);
  res.sendFile(app.file, { headers: { 'Content-Type': 'application/vnd.android.package-archive' } }, error => {
    if (error && !res.headersSent) res.status(404).json({ error: 'ANDROID_APP_NOT_BUILT' });
  });
});

// Tests replace the lookup of the installed app (services/app-info.js createMacAppProbe).
router.setMacAppProbe = probe => { macApp = probe; };

module.exports = router;

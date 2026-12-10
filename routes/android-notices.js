// The live connection of the Android app (apps/android), mounted at /api/android-notices behind the normal page login (the app's cookie) and the
// same-origin rule of the other /api routes. See "Notifications" in docs/design/android-app.md.
//
//  - GET /api/android-notices?after=<seq>&wait=<s>   a long poll. Answers at once with the notices after `after` (oldest first); with none it waits up to
//    `wait` seconds (0 to 600, a larger number is cut to 600; default 0) for the next one, then answers { notices: [], seq }. `after` ahead of the latest seq (the server restarted)
//    answers { reset: true, seq }; without `after` (a first poll) { notices: [], seq }, so the app joins at the present. A closed request frees its waiter.
//    A request from the app (user agent T-AgentAndroid/<version>, device name in X-T-Agent-Device) also notes that an app is connected.
//    `events=1` (an app that reads events, "Events" in docs/design/android-app.md): the answer has `events` too ({ notices, events, seq }), and an event
//    wakes the poll (about 2 s after the first event of a burst). Without it the answer is exactly the one above, and an event never wakes the poll.
//    A poll of an app older than this engine also asks services/android-apk.js for the newer app (`appPolled`): it starts the engine's fetch of its own
//    version, or makes the event `app-update` once for an app the engine already has.
//    `vpn=1` (an app whose VPN is on, "Lifecycle" in docs/design/vpn-engine-core.md): the poll counts that phone's VPN as on (services/vpn-core.js runs the
//    twin core while it is), at its start and at its end, and the answer has `vpn: { testing, tested_ago_s }`: whether the engine tests the nodes and
//    how long ago it last did, so the phone knows its choices are current without being woken for it.
//    Every answer has `lang` ("en" or "zh") when the person chose the page's language (`ta-lang` of the shared page state): the app's native screens follow
//    it ("The Android app" in docs/design/interface-language.md). Left out while the person never chose; an older app ignores it.
//  - GET /api/android-notices/devices   { devices: [{ name, app_version, connected, last_seen }] } for the notifier card of the page.
const express = require('express');
const { defaultNotices, appFromHeaders, WAIT_MAX_SECONDS } = require('../services/android-notices');

const WHOLE = /^\d{1,15}$/;

function createAndroidNoticesRouter(options = {}) {
  const queue = () => options.notices || defaultNotices();
  // The app's version as it polls; never fails the poll.
  const appPolled = version => {
    try {
      (options.appPolled || (value => require('../services/android-apk').sharedAndroidApk().appPolled(value)))(version);
    } catch (error) {
      console.warn(`Android notices: ${error && error.message}`);
    }
  };
  // The twin core is told about a phone whose VPN is on; never fails the poll.
  const vpnCore = () => (options.vpnCore || require('../services/vpn-core').sharedVpnCore());
  const phoneVpn = () => {
    try { vpnCore().phoneVpn(); } catch (error) { console.warn(`Android notices: ${error && error.message}`); }
  };
  // The person's language of the page (services/page-state.js, key `ta-lang`): 'en', 'zh' or null; never fails the poll.
  const pageLanguage = options.pageLanguage || (owner => {
    const keys = require('../services/page-state').getPageState().read(owner).keys || {};
    return keys['ta-lang'];
  });
  const languageOf = owner => {
    try {
      const value = pageLanguage(owner);
      return value === 'en' || value === 'zh' ? { lang: value } : {};
    } catch {
      return {};
    }
  };
  const router = express.Router();
  router.use(options.clientOrigin || require('../middleware/client-origin'), options.requireAuth || require('../middleware/auth'));
  const ownerOf = req => (req.session && req.session.user && req.session.user.login) || '';

  router.get('/devices', (req, res) => {
    res.json({ devices: queue().devices(ownerOf(req)) });
  });

  router.get('/', async (req, res) => {
    const { after, wait, events, vpn } = req.query;
    if (after !== undefined && !(typeof after === 'string' && WHOLE.test(after))) return res.status(400).json({ error: 'INVALID_AFTER' });
    if (wait !== undefined && !(typeof wait === 'string' && WHOLE.test(wait))) return res.status(400).json({ error: 'INVALID_WAIT' });
    if (events !== undefined && events !== '0' && events !== '1') return res.status(400).json({ error: 'INVALID_EVENTS' });
    if (vpn !== undefined && vpn !== '0' && vpn !== '1') return res.status(400).json({ error: 'INVALID_VPN' });
    const vpnOn = vpn === '1' && events === '1';
    const seconds = Math.min(wait === undefined ? 0 : Number(wait), WAIT_MAX_SECONDS);
    const owner = ownerOf(req);
    const notices = queue();
    const app = appFromHeaders(req.get('user-agent'), req.get('x-t-agent-device'));
    const end = notices.begin(owner, app);
    if (app) appPolled(app.version);
    if (vpnOn) phoneVpn();
    const handle = notices.wait(owner, after === undefined ? undefined : Number(after), seconds * 1000, { events: events === '1' });
    let closed = false;
    // The request ended before an answer (the app went away, or its network dropped): the waiter is freed and the poll counts as ended.
    res.on('close', () => { if (!res.writableFinished) { closed = true; handle.cancel(); } });
    try {
      const answer = await handle.promise;
      if (closed || answer === null) return undefined;
      res.set('Cache-Control', 'no-store');
      const lang = languageOf(owner);
      if (vpnOn) {
        phoneVpn();
        try { return res.json({ ...answer, vpn: vpnCore().pollInfo(), ...lang }); } catch { return res.json({ ...answer, ...lang }); }
      }
      return res.json({ ...answer, ...lang });
    } finally {
      end();
    }
  });
  return router;
}

module.exports = { createAndroidNoticesRouter };

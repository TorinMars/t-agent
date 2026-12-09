// The live connection of the Android app (apps/android), mounted at /api/android-notices behind the normal page login (the app's cookie) and the
// same-origin rule of the other /api routes. See "Notifications" in docs/design/android-app.md.
//
//  - GET /api/android-notices?after=<seq>&wait=<s>   a long poll. Answers at once with the notices after `after` (oldest first); with none it waits up to
//    `wait` seconds (0 to 600, a larger number is cut to 600; default 0) for the next one, then answers { notices: [], seq }. `after` ahead of the latest seq (the server restarted)
//    answers { reset: true, seq }; without `after` (a first poll) { notices: [], seq }, so the app joins at the present. A closed request frees its waiter.
//    A request from the app (user agent T-AgentAndroid/<version>, device name in X-T-Agent-Device) also notes that an app is connected.
//  - GET /api/android-notices/devices   { devices: [{ name, app_version, connected, last_seen }] } for the notifier card of the page.
const express = require('express');
const { defaultNotices, appFromHeaders, WAIT_MAX_SECONDS } = require('../services/android-notices');

const WHOLE = /^\d{1,15}$/;

function createAndroidNoticesRouter(options = {}) {
  const queue = () => options.notices || defaultNotices();
  const router = express.Router();
  router.use(options.clientOrigin || require('../middleware/client-origin'), options.requireAuth || require('../middleware/auth'));
  const ownerOf = req => (req.session && req.session.user && req.session.user.login) || '';

  router.get('/devices', (req, res) => {
    res.json({ devices: queue().devices(ownerOf(req)) });
  });

  router.get('/', async (req, res) => {
    const { after, wait } = req.query;
    if (after !== undefined && !(typeof after === 'string' && WHOLE.test(after))) return res.status(400).json({ error: 'INVALID_AFTER' });
    if (wait !== undefined && !(typeof wait === 'string' && WHOLE.test(wait))) return res.status(400).json({ error: 'INVALID_WAIT' });
    const seconds = Math.min(wait === undefined ? 0 : Number(wait), WAIT_MAX_SECONDS);
    const owner = ownerOf(req);
    const notices = queue();
    const end = notices.begin(owner, appFromHeaders(req.get('user-agent'), req.get('x-t-agent-device')));
    const handle = notices.wait(owner, after === undefined ? undefined : Number(after), seconds * 1000);
    let closed = false;
    // The request ended before an answer (the app went away, or its network dropped): the waiter is freed and the poll counts as ended.
    res.on('close', () => { if (!res.writableFinished) { closed = true; handle.cancel(); } });
    try {
      const answer = await handle.promise;
      if (closed || answer === null) return undefined;
      res.set('Cache-Control', 'no-store');
      return res.json(answer);
    } finally {
      end();
    }
  });
  return router;
}

module.exports = { createAndroidNoticesRouter };

const { ensureSingleUser } = require('../services/single-user');
const { getClientAuth } = require('../services/client-auth');
const config = require('../config');
const { INTERNAL } = require('../lib/internal-request');

module.exports = function requireAuth(req, res, next) {
  if (!req.session) return res.status(500).json({ error: 'SESSION_UNAVAILABLE' });
  // A page route run in this process for an agent session (lib/internal-request.js): the person's user, no login.
  if (req[INTERNAL]) { req.session.user = ensureSingleUser(); return next(); }
  const auth = getClientAuth();
  const ready = auth.ready(req.session);
  if (ready.setupRequired) return res.status(403).json({ error: 'AUTHENTICATOR_BINDING_REQUIRED', redirect: `${config.loginPath}/setup` });
  if (ready.loginRequired) return res.status(401).json({ error: 'AUTH_REQUIRED', redirect: config.loginPath });
  req.session.user = ensureSingleUser();
  next();
};

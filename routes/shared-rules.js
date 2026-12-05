// Shared rules (services/shared-rules.js), for the browser's settings: the normal login and same-origin writes, like every setting. Mounted in server.js
// at /api/shared-rules. See "Shared rules" in docs/design/shared-rules.md.
//   GET /                              -> { configured, content, content_revision, size, max_bytes, path, claude_md_path, import_line, import_line_present, last }
//   PUT / { content, base_revision }   -> the same answer, after the text is stored, written here and handed to the settings sync (group shared-rules)
// Errors: 400 SHARED_RULES_INVALID { field, reason? }, 413 SHARED_RULES_TOO_LARGE { max_bytes }, 409 SHARED_RULES_CHANGED { current: { content,
// content_revision } } when the text changed since the editor read it. A core setting: once a main engine is marked, both routes are answered by it
// (lib/main-settings-routes.js).
const express = require('express');
const { SharedRulesError, MAX_BYTES } = require('../services/shared-rules');

const defaultService = () => require('../services/shared-rules').getSharedRules();
// The text is at most 256 KiB; as a JSON string it can take a few times that (escaped characters).
const BODY_LIMIT = '2mb';

function sendError(res, error) {
  if (error instanceof SharedRulesError) return res.status(error.statusCode).json({ error: error.code, ...error.extra });
  if (error && error.type === 'entity.too.large') return res.status(413).json({ error: 'SHARED_RULES_TOO_LARGE', max_bytes: MAX_BYTES });
  console.error('[shared-rules]', error && error.message);
  return res.status(500).json({ error: 'SHARED_RULES_FAILED' });
}
const handle = handler => async (req, res) => {
  try { res.json(await handler(req)); } catch (error) { sendError(res, error); }
};

function createSharedRulesRouter({ getService = defaultService, requireAuth = require('../middleware/auth'), clientOrigin = require('../middleware/client-origin') } = {}) {
  const router = express.Router();
  router.use(clientOrigin, requireAuth, express.json({ limit: BODY_LIMIT }));
  router.get('/', handle(() => getService().view()));
  router.put('/', handle(req => getService().save(req.body)));
  router.use((error, req, res, next) => (res.headersSent ? next(error) : sendError(res, error)));
  return router;
}

module.exports = { createSharedRulesRouter, BODY_LIMIT };

const express = require('express');
const clientOrigin = require('../middleware/client-origin');
const { createTranslator, TranslatorError, cleanContext, needsProvider, translationTimeoutMs, needsChineseProvider, toChineseTimeoutMs, TIMEOUT_MS } = require('../services/translator');
const { translateLines } = require('../services/translate-lines');
const { getLinkedCapabilities, LinkedServiceError, TIMEOUT_MARGIN_MS, TRANSLATION_MAX_BYTES } = require('../services/linked-capabilities');

// The one error mapping of these calls, also used where a linked service calls them (routes/linked-services.js).
function translateErrors(error, req, res, next) {
  if (res.headersSent) return next(error);
  if (error instanceof TranslatorError) return res.status(error.statusCode).json({ error: error.message });
  if (error instanceof LinkedServiceError) return res.status(error.statusCode).json(error.body);
  if (error.type === 'entity.too.large') return res.status(413).json({ error: 'The content is too large' });
  return res.status(500).json({ error: 'The translation service is temporarily unavailable' });
}

const OLDER_LINES = 'The linked computer translates a block at a time';

function createTranslateRouter(options = {}) {
  const service = options.service || createTranslator({ db: require('../db'), sessionSecret: require('../config').sessionSecret });
  // A test that hands in its own service runs without links unless it hands in `linked` too.
  const linked = options.linked || (options.service ? null : getLinkedCapabilities());
  const router = express.Router();
  // 1 MB: room for the longest text the translator accepts (MAX_INPUT_CHARS of Chinese, JSON-escaped).
  router.use(clientOrigin, options.requireAuth || require('../middleware/auth'), express.json({ limit: '1mb' }));
  const owner = req => req.session.user.login;
  router.get('/config', (req, res) => {
    const config = service.getConfig(owner(req));
    if (!linked) return res.json(config);
    res.json({ ...config, shared_from: service.isConfigured(owner(req)) ? null : linked.sharedFrom('translate') });
  });
  router.put('/config', (req, res) => res.json(service.saveConfig(owner(req), req.body)));
  router.delete('/config', (req, res) => res.json(service.clearConfig(owner(req))));
  router.post('/', async (req, res, next) => {
    try {
      const text = req.body && req.body.text;
      // The session context (the task title and the recent terminal text) is reference for the model; the service checks and caps it. An older linked engine ignores it.
      const context = cleanContext(req.body && req.body.context) || undefined; // capped here too, so a linked service gets no more than the limits
      const local = () => service.translate(owner(req), text, context);
      if (!linked) return res.json(await local());
      res.json(await linked.run('translate', {
        // Text that costs no provider call is answered here as it always was, even when the linked service is away.
        configured: () => service.isConfigured(owner(req)) || !needsProvider(text),
        local, route: '/translate', body: { text, context },
        timeoutMs: translationTimeoutMs(text) + TIMEOUT_MARGIN_MS, maxBytes: TRANSLATION_MAX_BYTES,
      }));
    } catch (error) { next(error); }
  });
  // The text of the terminal's copy bar into Chinese: { text } -> { text, translated }. A linked service answers it too; an older one has no such route and the caller sees its error.
  router.post('/zh', async (req, res, next) => {
    try {
      const text = req.body && req.body.text;
      const local = () => service.translateToChinese(owner(req), text);
      if (!linked) return res.json(await local());
      res.json(await linked.run('translate', {
        configured: () => service.isConfigured(owner(req)) || !needsChineseProvider(text),
        local, route: '/translate/zh', body: { text },
        timeoutMs: toChineseTimeoutMs(text) + TIMEOUT_MARGIN_MS, maxBytes: TRANSLATION_MAX_BYTES,
      }));
    } catch (error) { next(error); }
  });
  // One piece of a Claude reply into Chinese, sentence by sentence: { text } -> { blocks, translated } (services/translate-lines.js). A linked
  // service of an earlier version has no such route: each block is then asked of its /translate/zh and stands as one line.
  router.post('/zh-lines', async (req, res, next) => {
    try {
      const text = req.body && req.body.text;
      const local = () => service.translateLines(owner(req), text);
      if (!linked) return res.json(await local());
      const configured = () => service.isConfigured(owner(req)) || !needsChineseProvider(text);
      try {
        return res.json(await linked.run('translate', {
          configured, local, route: '/translate/zh-lines', body: { text },
          timeoutMs: 3 * toChineseTimeoutMs(text) + TIMEOUT_MARGIN_MS, maxBytes: TRANSLATION_MAX_BYTES, older: OLDER_LINES,
        }));
      } catch (error) {
        if (error.message !== OLDER_LINES) throw error;
      }
      const block = async part => (await linked.run('translate', {
        configured, local: () => service.translateToChinese(owner(req), part), route: '/translate/zh', body: { text: part },
        timeoutMs: toChineseTimeoutMs(part) + TIMEOUT_MARGIN_MS, maxBytes: TRANSLATION_MAX_BYTES,
      })).text;
      res.json(await translateLines(text.trim(), { chat: null, block }));
    } catch (error) { next(error); }
  });
  // One English word for the tap-to-translate option of the chat: { word, context } -> { word, base, phonetic, pos, meaning }.
  router.post('/word', async (req, res, next) => {
    try {
      const local = () => service.translateWord(owner(req), req.body);
      if (!linked) return res.json(await local());
      const { word, context } = req.body || {};
      res.json(await linked.run('translate', {
        configured: () => service.isConfigured(owner(req)),
        local, route: '/translate/word', body: { word, context }, timeoutMs: TIMEOUT_MS + TIMEOUT_MARGIN_MS,
      }));
    } catch (error) { next(error); }
  });
  router.use(translateErrors);
  return router;
}
module.exports = { createTranslateRouter, translateErrors };

// The cloud voice reading a text aloud, for T-Attention's answers ("Reading for T-Attention" in docs/design/learn-english-voice.md;
// services/learn-speech.js read), behind the page login.
//   GET  /api/speech/voice/status -> { ready, reason: null | 'no_key' | 'offline' | 'home_older', has_key, provider: 'tencent' | 'bailian' | null,
//                                      providers: { tencent: { ready, reason, has_key, languages }, bailian: { ..., workspace } },
//                                      languages: { 'zh-CN': { voices: [{ id, name, gender }], default }, 'en-US': ... } }  (never a key)
//   POST /api/speech/voice/read { text, lang: 'zh-CN' | 'en-US', provider?: 'tencent' | 'bailian', voice?, speed?: 'normal' | 'slow' }
//        -> audio/wav, Cache-Control no-store, X-Voice-Provider (who read), X-Voice-Fallback ('key' | 'not-enabled' | 'quota' | 'arrears')
//        (`?as=json`: { type, audio, provider, fallback } for an engine going through this one). POST: the text does not belong in a URL or a log.
// Errors are { error, message } (both the English sentence): 400, 402, 409, 413, 422, 429, 502, 503, 504.
// As Learn's voice: with a main engine marked and this engine not the main one, the main engine answers; on a company computer, its home.
const express = require('express');

const OFFLINE = 'The cloud voice is on a normal computer, which cannot be reached right now';
const HOME_OLDER = 'The normal computer that keeps your learning data needs an update first';
const UNAVAILABLE = 'The cloud voice is not available right now';
// A long text is minutes of speech: more than the usual limit of an answer over a link.
const HOME_TIMEOUT_MS = 90_000;
const HOME_MAX_BYTES = 24 * 1024 * 1024;

const refusal = (message, statusCode) => Object.assign(new Error(message), { statusCode });

// `speech`, `sync`, `main`: functions giving the service, or null (a test that hands in none runs without them).
function createSpeechVoiceRouter({
  speech = () => require('../services/learn-speech').getLearnSpeech(),
  sync = () => require('../services/learn-sync').getLearnSync(),
  main = () => require('../services/learn-main').getLearnMain(),
  requireAuth = require('../middleware/auth'), clientOrigin = require('../middleware/client-origin'),
} = {}) {
  const router = express.Router();
  router.use(clientOrigin, requireAuth, express.json({ limit: '16kb' }));
  const owner = req => req.session.user.login;
  const speaker = () => {
    const service = speech && speech();
    if (!service) throw refusal(UNAVAILABLE, 503);
    return service;
  };
  const throughMain = async () => {
    const service = main && main();
    return service && (await service.ready()) && service.through() ? service : null;
  };
  const companySync = () => {
    const service = sync && sync();
    return service && service.cacheOnly() ? service : null;
  };
  const fail = (res, error) => {
    const status = error && Number.isInteger(error.statusCode) && error.statusCode >= 400 && error.statusCode <= 599 ? error.statusCode : 500;
    const message = status === 500 ? UNAVAILABLE : error.message;
    // The name only, never the message: it could hold a piece of the text.
    if (status === 500) console.warn(`[speech-voice] ${(error && error.name) || 'error'}`);
    res.status(status).set('Cache-Control', 'no-store').json({ error: message, message });
  };
  const away = reason => require('../services/learn-speech').unknownStatus(reason);

  // One request to the main engine, its refusals thrown: { error } is the body of this route there, anything else of a 404 is an engine without it.
  async function askMain(service, method, path, body) {
    let answer;
    try { answer = await service.forward({ method, path, body }); } catch (error) {
      throw error.code === 'LEARN_HOME_OFFLINE' ? refusal(OFFLINE, 503) : error;
    }
    if (answer.status === 200 && answer.body) return answer.body;
    if (answer.status === 404) throw refusal(HOME_OLDER, 409);
    throw refusal((answer.body && typeof answer.body.error === 'string' && answer.body.error) || UNAVAILABLE, answer.status >= 400 ? answer.status : 502);
  }
  async function askCompanyHome(service, route, options = {}) {
    try { return await service.askHome(route, { offline: OFFLINE, missingIs404: true, ...options }); } catch (error) {
      if (error.statusCode === 404) throw refusal(HOME_OLDER, 409);
      throw error;
    }
  }

  router.get('/status', async (req, res) => {
    try {
      res.set('Cache-Control', 'no-store');
      const through = await throughMain();
      const company = through ? null : companySync();
      if (!through && !company) return res.json(speaker().voiceStatus(owner(req)));
      try {
        return res.json(through ? await askMain(through, 'GET', '/speech/voice/status') : await askCompanyHome(company, 'voice-status'));
      } catch (error) {
        if (error.message === OFFLINE) return res.json(away('offline'));
        if (error.message === HOME_OLDER) return res.json(away('home_older'));
        throw error;
      }
    } catch (error) { fail(res, error); }
  });

  router.post('/read', async (req, res) => {
    try {
      const { checkReading, isWav } = require('../services/learn-speech');
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const asked = { text: body.text, lang: body.lang, provider: body.provider, voice: body.voice, speed: body.speed };
      let audio;
      let provider;
      let fallback;
      const through = await throughMain();
      const company = through ? null : companySync();
      if (through || company) {
        const request = checkReading(asked);
        const answer = through
          ? await askMain(through, 'POST', '/speech/voice/read?as=json', request)
          : await askCompanyHome(company, 'voice-read', { method: 'POST', body: request, timeout: HOME_TIMEOUT_MS, maxBytes: HOME_MAX_BYTES });
        audio = answer && typeof answer.audio === 'string' ? Buffer.from(answer.audio, 'base64') : null;
        if (!isWav(audio)) throw refusal(UNAVAILABLE, 502);
        ({ provider, fallback } = answer);
      } else {
        ({ audio, provider, fallback } = await speaker().read(owner(req), asked));
      }
      res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      // Only the known words go into a header (they may come from another engine).
      if (provider === 'tencent' || provider === 'bailian') res.set('X-Voice-Provider', provider);
      if (['key', 'not-enabled', 'quota', 'arrears'].includes(fallback)) res.set('X-Voice-Fallback', fallback);
      if (req.query.as === 'json') return res.json({ type: 'audio/wav', audio: audio.toString('base64'), provider, fallback });
      return res.status(200).type('audio/wav').send(audio);
    } catch (error) { fail(res, error); }
  });

  // A body that cannot be read: said without it (the parser's own message may quote the text).
  router.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const tooLarge = error && error.type === 'entity.too.large';
    return fail(res, refusal(tooLarge ? 'The content is too large' : 'Nothing to read', tooLarge ? 413 : 400));
  });
  return router;
}

module.exports = { createSpeechVoiceRouter };

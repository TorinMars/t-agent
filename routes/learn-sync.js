// The English learning sync between linked services (services/learn-sync.js; "Sync across linked devices" in docs/design/learn-english.md).
//   GET  /v1/learn-sync                                     -> { instance_id, public_key, company, max_seq, have }
//   POST /v1/learn-sync/pull { instance_id, public_key, after, limit, cards_only } -> { instance_id, sealed }
//   PUT  /v1/learn-sync { instance_id, public_key, sealed }  -> { applied, have }
//   GET  /v1/learn-sync/summary, PUT /v1/learn-sync/settings, POST /v1/learn-sync/starter, POST /v1/learn-sync/new-words { count }: what a company
//   computer asks its home (the summary, the settings, the starter list and today's new words live on the normal machines); the same answers as /api/learn.
//   GET  /v1/learn-sync/mistakes?limit=&before=, GET /v1/learn-sync/reports, GET /v1/learn-sync/report?uid=, POST /v1/learn-sync/analyze { lang }:
//   the wrong answers and the mistake reports of the home for a company computer's page (an analysis runs on the home).
//   GET  /v1/learn-sync/level, POST /v1/learn-sync/level-check: the estimated level and the picking of the home for a company computer's page (an
//   estimate runs on the home; the same answers as GET /api/learn/level and POST /api/learn/level/check).
//   GET  /v1/learn-sync/ask?kind=&norm=, POST /v1/learn-sync/ask { kind, norm, question, mode, state }: the questions about a card for a company
//   computer's page (the card named by kind and normalized text; the model is asked on the home, and the answer comes as one JSON { messages }).
//   POST /v1/learn-sync/writing-check { text, lang }, POST /v1/learn-sync/writing-check/find { texts }, GET /v1/learn-sync/sentence-ask?about=&uid=&sentence=,
//   POST /v1/learn-sync/sentence-ask: English learning mode for a company computer's page (the same bodies and answers as /api/learn, one JSON).
//   GET  /v1/learn-sync/stats: the numbers of the Progress view of the home for a company computer's page (the same answer as GET /api/learn/stats).
//   GET  /v1/learn-sync/speech-status, GET /v1/learn-sync/bailian-speech?text=&voice=&region=&speed=, POST /v1/learn-sync/bailian-key { api_key,
//   workspace }, POST /v1/learn-sync/bailian-key-remove: the Bailian voice for a company computer's page (made with the home's key and kept in its
//   cache; the key is saved on the home and never answered): { bailian }, and { type: 'audio/wav', audio } with the WAV as base64 (the links carry
//   JSON only).
//   GET  /v1/learn-sync/listen-words?days=&max=, POST /v1/learn-sync/listen-make { days, max, speed, fresh }, GET /v1/learn-sync/listen-sets,
//   GET /v1/learn-sync/listen-set?id=, GET /v1/learn-sync/listen-cues?set=&track=&speed=, GET /v1/learn-sync/listen-audio?set=&track=&speed=&part=:
//   Listen for a company computer's page (made on the home; the audio as { type, etag, size, part, parts, audio } with base64 parts of 3 MB).
//   GET  /v1/learn-sync/chats, GET /v1/learn-sync/chat?uid=, POST /v1/learn-sync/chat-send { chat, question, topic }, POST /v1/learn-sync/chat-update
//   { uid, title?, journal? }, POST /v1/learn-sync/chat-delete { uid }: the English chats for a company computer's page (kept and answered on the home;
//   the same answers as /api/learn/chats, the send as one JSON { chat, messages }).
//   GET  /v1/learn-sync/coach?before=&limit=, POST /v1/learn-sync/coach-send { text }, coach-practice { ...result }, coach-run / coach-cancel
//   { id, message_uid }, coach-undo { token }, coach-plan-start { message_uid, proposal_id }, coach-notes, coach-note-update { uid, text?, until? },
//   coach-note-delete { uid }, coach-summary-reset: the English coach for a company computer's page (kept and answered on the home; the answers
//   of /api/learn/coach, a send and a practice result as one JSON { message, messages, tools, usage }).
// GET /v1/learn-sync/voice-status, POST /v1/learn-sync/voice-read: the general reading entry of a company computer's page (routes/speech-voice.js).
// Only a token issued for a live service link gets in (403 LINKED_ONLY for any other Engine token), like /v1/settings-sync. Rows only ever travel
// inside the sealed envelopes. 404 with the sync turned off; 409 LEARN_COMPANY_COMPUTER on a company computer, which takes part only through its home.
const express = require('express');

const CODE = /^[A-Z0-9_]{1,64}$/;
function send(res, error, next) {
  const status = error && error.statusCode;
  // A refusal of the learning service (a check of the settings, an unknown starter list) keeps its English message, as /api/learn answers it.
  if (error instanceof require('../services/learn').LearnError && Number.isInteger(status)) return res.status(status).json({ error: error.message, ...(typeof error.code === 'string' && CODE.test(error.code) ? { code: error.code } : {}) });
  if (Number.isInteger(status) && status >= 400 && status < 500) return res.status(status).json({ error: CODE.test(error.message || '') ? error.message : 'INVALID_LEARN_SYNC' });
  return next(error);
}

function createEngineLearnSyncRouter(options = {}) {
  const {
    service = () => require('../services/learn-sync').getLearnSync(),
    serviceLinks = () => require('../services/service-links').getServiceLinks(),
    requireEngineAuth = require('../middleware/engine-auth'),
    enabled = () => require('../services/learn-sync').syncEnabled(),
  } = options;
  const router = express.Router();
  router.use((req, res, next) => (enabled() ? next() : res.status(404).json({ error: 'NOT_FOUND' })));
  router.use(requireEngineAuth(), (req, res, next) => {
    const link = serviceLinks().linkForToken(req.engineAuth.tokenId);
    if (!link || link.revoked) return res.status(403).json({ error: 'LINKED_ONLY' });
    req.serviceLink = link;
    next();
  });
  const handle = run => async (req, res, next) => {
    try { res.set('Cache-Control', 'no-store').json(await run(req)); } catch (error) { send(res, error, next); }
  };
  router.get('/', handle(req => service().engineDescribe(req.serviceLink)));
  router.post('/pull', handle(req => service().enginePull(req.serviceLink, req.body)));
  router.put('/', handle(req => service().enginePush(req.serviceLink, req.body)));
  router.get('/summary', handle(req => service().engineHome(req.serviceLink, 'summary')));
  router.put('/settings', handle(req => service().engineHome(req.serviceLink, 'settings', req.body)));
  router.post('/starter', handle(req => service().engineHome(req.serviceLink, 'starter', req.body)));
  router.post('/new-words', handle(req => service().engineHome(req.serviceLink, 'new-words', req.body)));
  router.get('/mistakes', handle(req => service().engineHome(req.serviceLink, 'mistakes', { limit: req.query.limit, before: req.query.before })));
  router.get('/reports', handle(req => service().engineHome(req.serviceLink, 'reports')));
  router.get('/report', handle(req => service().engineHome(req.serviceLink, 'report', { uid: req.query.uid })));
  router.post('/analyze', handle(req => service().engineHome(req.serviceLink, 'analyze', req.body)));
  router.get('/level', handle(req => service().engineHome(req.serviceLink, 'level')));
  router.post('/level-check', handle(req => service().engineHome(req.serviceLink, 'level-check')));
  router.post('/reading-help', handle(req => service().engineHome(req.serviceLink, 'reading-help', req.body)));
  router.get('/ask', handle(req => service().engineHome(req.serviceLink, 'ask-history', { kind: req.query.kind, norm: req.query.norm })));
  router.post('/ask', handle(req => service().engineHome(req.serviceLink, 'ask', req.body)));
  // English learning mode: the check of a sentence and the questions about a sentence.
  router.post('/writing-check', handle(req => service().engineHome(req.serviceLink, 'writing-check', req.body)));
  router.post('/writing-check/find', handle(req => service().engineHome(req.serviceLink, 'writing-find', req.body)));
  router.get('/sentence-ask', handle(req => service().engineHome(req.serviceLink, 'sentence-history', { about: req.query.about, uid: req.query.uid, sentence: req.query.sentence })));
  router.post('/sentence-ask', handle(req => service().engineHome(req.serviceLink, 'sentence-ask', req.body)));
  router.get('/stats', handle(req => service().engineHome(req.serviceLink, 'stats')));
  // The Bailian voice of Learn (services/learn-speech.js): { bailian }, the audio, and its key saved or removed. (The /speech route of the removed
  // DeepSeek voice is gone: a company computer of v2.169.0 is told its home has no such voice.)
  router.get('/speech-status', handle(req => service().engineHome(req.serviceLink, 'speech-status')));
  router.get('/bailian-speech', handle(req => service().engineHome(req.serviceLink, 'bailian-speech', {
    text: req.query.text, engine: 'bailian', voice: req.query.voice, region: req.query.region, speed: req.query.speed,
  })));
  // The general reading entry (routes/speech-voice.js) of a company computer's page: the status, and { text, lang, voice?, speed? } -> { type, audio }.
  router.get('/voice-status', handle(req => service().engineHome(req.serviceLink, 'voice-status')));
  router.post('/voice-read', handle(req => service().engineHome(req.serviceLink, 'voice-read', req.body)));
  router.post('/bailian-key', handle(req => service().engineHome(req.serviceLink, 'bailian-key', req.body)));
  router.post('/bailian-key-remove', handle(req => service().engineHome(req.serviceLink, 'bailian-key-remove', req.body)));
  // Listen (services/learn-listen.js; "Listen" in docs/design/learn-english-listen.md).
  router.get('/listen-words', handle(req => service().engineHome(req.serviceLink, 'listen-words', { days: req.query.days, max: req.query.max })));
  router.post('/listen-make', handle(req => service().engineHome(req.serviceLink, 'listen-make', req.body)));
  router.get('/listen-sets', handle(req => service().engineHome(req.serviceLink, 'listen-sets')));
  router.get('/listen-set', handle(req => service().engineHome(req.serviceLink, 'listen-set', { id: req.query.id })));
  router.get('/listen-cues', handle(req => service().engineHome(req.serviceLink, 'listen-cues', { set: req.query.set, track: req.query.track, speed: req.query.speed })));
  router.get('/listen-audio', handle(req => service().engineHome(req.serviceLink, 'listen-audio', {
    set: req.query.set, track: req.query.track, speed: req.query.speed, part: req.query.part,
  })));
  router.get('/chats', handle(req => service().engineHome(req.serviceLink, 'chats')));
  router.get('/chat', handle(req => service().engineHome(req.serviceLink, 'chat', { uid: req.query.uid })));
  router.post('/chat-send', handle(req => service().engineHome(req.serviceLink, 'chat-send', req.body)));
  router.post('/chat-update', handle(req => service().engineHome(req.serviceLink, 'chat-update', req.body)));
  router.post('/chat-delete', handle(req => service().engineHome(req.serviceLink, 'chat-delete', req.body)));
  // The English coach (docs/design/learn-english-coach.md): GET /coach?before=&limit= and POST /coach-<action> with the page's body.
  router.get('/coach', handle(req => service().engineHome(req.serviceLink, 'coach', { before: req.query.before, limit: req.query.limit, claude: req.query.claude })));
  for (const action of ['send', 'practice', 'run', 'cancel', 'undo', 'plan-start', 'notes', 'note-update', 'note-delete', 'summary-reset', 'series', 'series-save', 'series-end']) {
    router.post(`/coach-${action}`, handle(req => service().engineHome(req.serviceLink, `coach-${action}`, req.body)));
  }
  return router;
}

module.exports = { createEngineLearnSyncRouter };

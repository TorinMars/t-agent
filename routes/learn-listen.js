const express = require('express');

// Listen ("Listen" in docs/design/learn-english-listen.md; services/learn-listen.js), mounted by routes/learn.js at /api/learn/listen behind the
// page login:
//   GET  /words?days=3|7|14|due&max=1..30        -> { words: [{ id, word, zh, wrong }], days, ready: { voice, model } }
//   POST /make { days, max, speed, fresh }       -> { set, reused }
//   GET  /sets                                   -> { sets: [{ id, created_at, days, word_count, titles }] }
//   GET  /sets/:id                               -> { set }
//   GET  /cues?set=&track=&speed=                -> { duration, cues: [{ i, start, end }] }
//   GET  /audio?set=&track=&speed=               -> audio/wav, with Range requests (206 / 416)
// On a company computer every one is answered by its home (/v1/learn-sync/listen-*); the audio comes over in parts and is kept in this machine's cache.
const LISTEN_OFFLINE = 'Listening is made on a normal computer, which cannot be reached right now';
const HOME_OLDER = 'The normal computer that keeps your learning data needs an update first';

// `listen()`: the service on this machine (throws 503 when there is none); `company()`: the company computer's audio (services/learn-listen.js
// createCompanyListen); `cacheOnly()`, `learnSync()`, `owner(req)`, `fail(res, error)`: from routes/learn.js.
function createListenRouter({ listen, company, cacheOnly, learnSync, owner, fail }) {
  const router = express.Router();
  const pick = (source, keys) => {
    const out = {};
    for (const key of keys) if (source && typeof source[key] === 'string') out[key] = source[key];
    return out;
  };
  const query = (req, keys) => new URLSearchParams(pick(req.query, keys));
  // A home without Listen answers 404 NOT_FOUND; a 404 with a message of the service is its own (a set or track not found).
  const home = async (route, options = {}) => {
    try { return await learnSync().askHome(route, { offline: LISTEN_OFFLINE, ...options }); } catch (error) {
      if (error.statusCode === 404 && !/not found/i.test(error.message)) throw Object.assign(new Error(HOME_OLDER), { statusCode: 409, code: 'LISTEN_HOME_OLDER' });
      throw error;
    }
  };
  const handle = run => async (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(await run(req)); } catch (error) { fail(res, error); }
  };
  const body = req => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {});

  router.get('/words', handle(async req => {
    if (!cacheOnly()) return listen().words(owner(req), req.query);
    const { checkRange } = require('../services/learn-listen');
    const range = checkRange(req.query);
    try { return await learnSync().askHome(`listen-words?${query(req, ['days', 'max'])}`, { offline: LISTEN_OFFLINE }); } catch (error) {
      // Away, or a home without Listen: no words and nothing ready, said as such.
      if (error.statusCode === 503) return { words: [], days: range.days, ready: { voice: false, model: false }, offline: true };
      if (error.statusCode === 404) return { words: [], days: range.days, ready: { voice: false, model: false }, home_older: true };
      throw error;
    }
  }));
  router.post('/make', handle(req => {
    const given = body(req);
    const sent = { days: given.days, max: given.max, speed: given.speed, fresh: given.fresh === true };
    if (cacheOnly()) return home('listen-make', { method: 'POST', body: sent, timeout: 200_000 });
    return listen().make(owner(req), sent);
  }));
  router.get('/sets', handle(req => (cacheOnly() ? home('listen-sets') : listen().sets(owner(req)))));
  router.get('/sets/:id', handle(req => (cacheOnly()
    ? home(`listen-set?${new URLSearchParams({ id: req.params.id })}`)
    : listen().set(owner(req), req.params.id))));
  router.get('/cues', handle(req => (cacheOnly()
    ? home(`listen-cues?${query(req, ['set', 'track', 'speed'])}`, { timeout: 240_000 })
    : listen().cues(owner(req), pick(req.query, ['set', 'track', 'speed'])))));

  // A piece of a track as base64 JSON (`{ type, etag, size, part, parts, audio }`): what a linked engine's page asks of the main engine, which has the audio
  // (the links carry JSON; services/learn-listen.js createCompanyListen puts the pieces together there).
  router.get('/audio-part', handle(req => listen().audioPart(owner(req), pick(req.query, ['set', 'track', 'speed', 'part']))));
  router.get('/audio', async (req, res) => {
    let made;
    try {
      const asked = pick(req.query, ['set', 'track', 'speed']);
      made = cacheOnly() ? await companyTrack(req, asked) : await listen().track(owner(req), asked);
    } catch (error) { fail(res, error); return; }
    sendAudio(req, res, made.wav, made.etag);
  });
  async function companyTrack(req, asked) {
    try { return await company().track(owner(req), asked); } catch (error) {
      if (error.statusCode === 404 && !/not found/i.test(error.message)) throw Object.assign(new Error(HOME_OLDER), { statusCode: 409, code: 'LISTEN_HOME_OLDER' });
      throw error;
    }
  }
  return router;
}

// The WAV with byte ranges, so a phone can seek in it (Safari asks for ranges and needs 206): one range is answered with 206 and Content-Range, an
// unsatisfiable one with 416, none (or several, or an If-Range that does not match) with the whole file.
function sendAudio(req, res, wav, etag) {
  const { parseRange } = require('../services/learn-listen-audio');
  const tag = `"${etag}"`;
  res.set({
    'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=3600', ETag: tag, 'X-Content-Type-Options': 'nosniff',
  });
  const ifRange = req.get('If-Range');
  const range = ifRange && ifRange !== tag ? null : parseRange(req.get('Range'), wav.length);
  if (range === 'unsatisfiable') {
    res.status(416).set('Content-Range', `bytes */${wav.length}`).end();
    return;
  }
  if (!range) {
    res.status(200).set('Content-Length', String(wav.length)).end(req.method === 'HEAD' ? undefined : wav);
    return;
  }
  const part = wav.subarray(range.start, range.end + 1);
  res.status(206).set({ 'Content-Range': `bytes ${range.start}-${range.end}/${wav.length}`, 'Content-Length': String(part.length) })
    .end(req.method === 'HEAD' ? undefined : part);
}

module.exports = { createListenRouter, sendAudio, LISTEN_OFFLINE, HOME_OLDER };

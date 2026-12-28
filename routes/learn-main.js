'use strict';
// The page's `/api/learn` on an engine that is not the main engine ("Learning data on the main engine" in docs/design/learn-english.md; services/learn-main.js).
// With a main engine marked this engine keeps no learning data: every request of the page except the shared switch is sent to the main engine, which runs
// it through the same router, and its answer (status and body) is the page's answer. Three kinds of request need a little more:
//   - what the main engine streams (a question about a card, the English chat, the coach) is asked in one piece (`one_piece=1`) and answered as plain JSON;
//   - audio travels as base64 inside JSON (`as=json` for the voice, `/listen/audio-part` for a listening track) and is sent here as audio again;
//   - the summary and the status say where the data is (`device.main`: the name, whether it can be reached, how many answers wait for it).
// While the main engine cannot be reached a request is 503 `LEARN_HOME_OFFLINE` with the sentence of the page, except the summary (a 200 whose
// `device.main.online` is false, so the page shows the one banner and nothing else) and the status of the voice.
const OFFLINE_CODE = 'LEARN_HOME_OFFLINE';
const MAIN_OLDER = 'The main engine needs an update first';

// The streamed routes of the page: the main engine answers them in one piece when asked for it.
const ONE_PIECE = [
  ['POST', /^\/cards\/\d+\/ask(?:\?.*)?$/], ['POST', /^\/chats\/send(?:\?.*)?$/], ['POST', /^\/coach\/send(?:\?.*)?$/], ['POST', /^\/coach\/practice-result(?:\?.*)?$/],
  ['POST', /^\/sentence-ask(?:\?.*)?$/],
];
const addQuery = (path, query) => `${path}${path.includes('?') ? '&' : '?'}${query}`;

// `main`: the service of services/learn-main.js, or a function that gives it (null: none, the request goes on to the routes below).
function createThroughHandler({ main: given, fail, listenCache = null }) {
  const through = async (req, res, next) => {
    try {
      const main = typeof given === 'function' ? given() : given;
      if (!main || !(await main.ready()) || !main.through()) return next();
      if (req.path === '/enabled') return next(); // the shared switch is a core setting of every engine
      const where = main.info();
      const deviceOf = () => ({
        company_computer: false, mode: 'through', cache_only: false, home_name: null, home_online: null, waiting: 0, offline_copy_at: null,
        main: { name: where.name, instance_id: where.instance_id, online: main.info().online, waiting: main.waiting() },
      });
      if (req.method === 'GET' && req.path === '/status') return res.json(deviceOf());
      let path = req.url;
      if (ONE_PIECE.some(([method, pattern]) => method === req.method && pattern.test(path))) path = addQuery(path, 'one_piece=1');
      const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : req.body;

      // The voice: the main engine reads, the audio comes as base64.
      if (req.method === 'GET' && req.path === '/speech') {
        const answer = await main.forward({ method: 'GET', path: addQuery(path, 'as=json') });
        if (answer.status !== 200 || !answer.body || typeof answer.body.audio !== 'string') return send(res, answer);
        const audio = Buffer.from(answer.body.audio, 'base64');
        return res.status(200).set({ 'Content-Type': 'audio/wav', 'Cache-Control': 'private, max-age=604800', 'X-Content-Type-Options': 'nosniff' }).send(audio);
      }
      // A listening track: brought over in parts and kept in this engine's audio cache (derived audio, not learning data).
      if (req.method === 'GET' && req.path === '/listen/audio') return await listenAudio(req, res, main);
      if (req.method === 'GET' && req.path === '/speech/status') {
        try { return send(res, await main.forward({ method: 'GET', path })); } catch (error) {
          if (error.code !== OFFLINE_CODE) throw error;
          const { BAILIAN_VOICES, BAILIAN_REGIONS } = require('../services/learn-speech');
          return res.json({ bailian: { ready: false, reason: 'offline', has_key: false, workspace: '', voices: [...BAILIAN_VOICES], regions: Object.keys(BAILIAN_REGIONS) } });
        }
      }
      if (req.method === 'GET' && req.path === '/summary') {
        let answer;
        try { answer = await main.forward({ method: 'GET', path }); } catch (error) {
          if (error.code !== OFFLINE_CODE) throw error;
          return res.json({ main_offline: true, due: 0, device: deviceOf() });
        }
        if (answer.status === 200 && answer.body && typeof answer.body === 'object') return res.json({ ...answer.body, device: deviceOf() });
        return send(res, answer);
      }
      const answer = await main.forward({ method: req.method, path, body });
      // A main engine of an earlier version does not allow the route.
      if (req.path === '/reading-help' && answer.status === 404) return res.status(409).json({ error: MAIN_OLDER });
      if (/^\/(?:writing-check|sentence-ask)(?:\/|$)/.test(req.path) && answer.status === 404 && !(answer.body && answer.body.error === 'Check not found')) {
        return res.status(409).json({ error: MAIN_OLDER });
      }
      return send(res, answer);
    } catch (error) { fail(res, error); }
  };

  async function listenAudio(req, res, mainService) {
    const { createCompanyListen, getListenCache } = require('../services/learn-listen');
    const { LISTEN_OFFLINE, sendAudio } = require('./learn-listen');
    const settings = await settingsOf(mainService);
    const company = createCompanyListen({
      askHome: async (route, options = {}) => {
        const answer = await mainService.forward({ method: 'GET', path: route.replace(/^listen-audio\?/, '/listen/audio-part?') });
        if (answer.status !== 200) throw Object.assign(new Error((answer.body && answer.body.error) || LISTEN_OFFLINE), { statusCode: answer.status });
        return answer.body;
      },
      cache: listenCache || getListenCache(), settings: () => settings, offline: LISTEN_OFFLINE,
    });
    const pick = {};
    for (const key of ['set', 'track', 'speed']) if (typeof req.query[key] === 'string') pick[key] = req.query[key];
    const made = await company.track('me', pick);
    return sendAudio(req, res, made.wav, made.etag);
  }
  async function settingsOf(mainService) {
    try { const answer = await mainService.forward({ method: 'GET', path: '/settings' }); return answer.status === 200 && answer.body ? answer.body : {}; } catch { return {}; }
  }
  // A refusal or an answer of the main engine, as it is. The body of a 204 or an answer without JSON is empty.
  function send(res, answer) {
    if (answer.body === null || answer.body === undefined) return res.status(answer.status).end();
    return res.status(answer.status).json(answer.body);
  }
  return through;
}

module.exports = { createThroughHandler, OFFLINE_CODE, ONE_PIECE };

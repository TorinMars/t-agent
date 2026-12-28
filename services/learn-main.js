// The English learning data on the main engine ("Learning data on the main engine" in docs/design/learn-english.md).
//
// Once one engine is marked as the main engine (services/personal-home.js, "The home of personal data" in docs/design/settings-sync.md) the person's
// learning data lives only there. This module is what every other engine's page goes through:
//   - `through()`: this engine keeps no learning data and the page's requests of `/api/learn` go to the main engine (`forward`), which runs them through
//     its own routers (`allowsHomeRequest` says which, `timeoutMs` how long), so one set of rules answers whoever asks;
//   - the answers and the new cards the person makes while the main engine cannot be reached wait in the helper's outbox (`outbox('learn')`), in order,
//     and are sent when it is back; the page says how many wait (`waiting`);
//   - `offlineText()`: the sentence of the page while the main engine is away.
// The rest (the rounds that hand over what an engine still holds from before, the old main's data after a change) is in services/learn-sync.js.
const FEATURE = 'learn';
const CAPABILITY = 'learn:sync';
const CODE = /^[A-Z0-9_]{1,64}$/;

// What the main engine runs for another engine's page: the page's own routes of `/learn`, none of the sync routes and not the shared switch (it is a
// core setting, "English learning switch" in docs/design/learn-english-page.md).
const ROUTES = /^\/learn\/(?:summary|stats|queue|new-words|cards|meaning|reading-help|writing-check|sentence-ask|starter|mistakes|reports|settings|level|chats|speech|listen|coach)(?:\/[A-Za-z0-9_.:%-]+)*(?:\?[^#]*)?$/;
function allowsHomeRequest(method, path) {
  if (typeof method !== 'string' || typeof path !== 'string' || path.length > 4096 || path.includes('..')) return false;
  if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return false;
  return ROUTES.test(path);
}

// How long one request may run, on the page's engine and (the same number) on the main engine: asking a model takes minutes.
const SLOW = /^\/learn\/(?:chats\/send|coach\/(?:send|practice-result)|cards\/\d+\/ask|reports|reading-help|writing-check|sentence-ask|level\/check|listen\/(?:make|cues)|speech|listen\/audio-part)(?:[?/]|$)/;
const timeoutMs = (method, path) => (SLOW.test(path) ? 240_000 : 60_000);

// The writes that wait in the outbox while the main engine is away: an answer and a new card (the page does not read their answer).
const QUEUED = [/^\/cards\/\d+\/answer(?:\?.*)?$/, /^\/cards(?:\?.*)?$/];
const queueable = (method, path) => method === 'POST' && QUEUED.some(pattern => pattern.test(path));

function createLearnMain({ sync, home, now = Date.now, log = console, flushWaitMs = 3000 }) {
  const syncNow = () => (typeof sync === 'function' ? sync() : sync);
  const through = () => Boolean(syncNow()) && syncNow().mode() === 'through';
  const active = () => Boolean(syncNow()) && syncNow().mode() !== 'none';
  const box = () => home.outbox(FEATURE, { accept: result => (result.status >= 200 && result.status < 300 ? 'done' : acceptCode(result)) });
  function acceptCode(result) {
    const status = result.status;
    // The main engine could not take it now (busy, restarting, rate limit): try again; a refusal for good (a card that is gone, a bad answer) is dropped.
    if (status === 408 || status === 425 || status === 429 || status >= 500) return 'retry';
    return 'drop';
  }

  // The main engine as the page shows it: { name, instance_id, online, reason }. `online` is true when a request can be sent now.
  function info() {
    const where = home.home({ needs: [CAPABILITY] });
    return { name: where.name || null, instance_id: where.instance_id || null, online: where.mode === 'self' || (where.mode === 'other' && where.reason === null), reason: where.reason || null };
  }
  const offlineText = name => `${name || 'The main engine'}, the main engine, is offline. Learning opens again when it is back.`;
  const offline = (name, cause) => {
    if (cause && cause.message && CODE.test(cause.message)) log.warn(`[learn-main] the main engine could not be reached (${cause.message})`);
    return Object.assign(new Error(offlineText(name)), { statusCode: 503, code: 'LEARN_HOME_OFFLINE' });
  };
  const waiting = () => { try { return box().size(); } catch { return 0; } };

  // Reads the main engine's /v1/info when it is online (so an older engine without the feature is told from a newer one): after it `mode()` is final.
  async function ready() {
    try { await home.reach({ needs: [CAPABILITY] }); } catch { /* the mode says what is known */ }
    return active();
  }

  // One request to the main engine: { status, body }. A refusal of the main engine keeps its status and body. 503 LEARN_HOME_OFFLINE when it cannot be
  // reached, except for a write of `queueable`: that waits in the outbox, in order, and the answer is 202 { queued: true }.
  async function forward({ method, path, body }) {
    const where = info();
    const outbox = box();
    const full = `/learn${path}`;
    const wait = queueable(method, path);
    if (outbox.size() > 0) {
      // Earlier writes go first (the order is the order the person gave them).
      let timer;
      await Promise.race([outbox.flush().catch(() => {}), new Promise(resolve => { timer = setTimeout(resolve, flushWaitMs); if (timer.unref) timer.unref(); })]);
      clearTimeout(timer);
      if (outbox.size() > 0) {
        if (wait) return enqueue(outbox, method, path, body);
        throw offline(where.name);
      }
    }
    try {
      return await home.call(FEATURE, { method, path: full, body }, { timeoutMs: timeoutMs(method, full) + 10_000 });
    } catch (error) {
      if (wait) return enqueue(outbox, method, path, body);
      throw offline(where.name, error);
    }
  }
  function enqueue(outbox, method, path, body) {
    // An answer says when it was given: it is a card's review time on the main engine.
    const stored = /\/answer(?:\?.*)?$/.test(path) && body && typeof body === 'object' && !Array.isArray(body) ? { ...body, at: now() } : body;
    outbox.add({ method, path: `/learn${path}`, body: stored });
    return { status: 202, body: /\/answer(?:\?.*)?$/.test(path) ? { queued: true } : { card: null, created: false, queued: true } };
  }

  // What the page shows about where the learning data is: the main engine, whether it can be reached and how many answers wait for it.
  function status() {
    const where = info();
    return { name: where.name, instance_id: where.instance_id, online: where.online, waiting: waiting() };
  }

  return { through, active, ready, forward, info, status, waiting, offlineText, outbox: box, allowsHomeRequest, timeoutMs };
}

let singleton = null;
function getLearnMain() {
  if (singleton) return singleton;
  singleton = createLearnMain({
    sync: () => { const learnSync = require('./learn-sync'); return learnSync.syncEnabled() ? learnSync.getLearnSync() : null; },
    home: require('./personal-home').getPersonalHome(),
  });
  return singleton;
}

module.exports = { createLearnMain, getLearnMain, allowsHomeRequest, timeoutMs, queueable, FEATURE, CAPABILITY };

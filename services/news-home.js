'use strict';
// Where the news lives ("Where the feeds live" in docs/design/news.md): on the main engine, like Mail (services/mail-home.js), over services/personal-home.js
// (feature `news`, capability `news:home`). The backend has the methods of services/news.js and decides per call where they run:
//   - `main`: this engine is the main one (it answers the other engines' requests; `allowsHomeRequest` lists what it accepts);
//   - `through`: another engine is: nothing is kept or fetched here, every call goes to it (a main that is away is 503 NEWS_MAIN_OFFLINE);
//   - `none`: no main engine is marked (or it is older, without `news:home`, or the sync is off): this engine keeps its own feeds.
// Nothing is copied between engines and nothing is handed over: feeds kept while there was no main engine stay where they are.
const { NewsError } = require('./news');

const FEATURE = 'news';
const CAPABILITY = 'news:home';
const FEED = 'nf-[a-f0-9]{8}';
const HOME_ROUTES = [
  ['GET', /^\/news\/feeds$/], ['POST', /^\/news\/feeds$/],
  ['PATCH', new RegExp(`^/news/feeds/${FEED}$`)], ['DELETE', new RegExp(`^/news/feeds/${FEED}$`)], ['POST', new RegExp(`^/news/feeds/${FEED}/restore$`)],
  ['POST', /^\/news\/articles\/list$/], ['GET', /^\/news\/articles\/\d{1,15}$/], ['POST', /^\/news\/articles\/\d{1,15}\/mark$/],
  ['POST', /^\/news\/articles\/mark-(?:all|many)$/], ['POST', /^\/news\/refresh$/],
];
function allowsHomeRequest(method, path) {
  return typeof path === 'string' && HOME_ROUTES.some(([verb, pattern]) => verb === method && pattern.test(path));
}
// A refresh and a new feed wait for the network.
const timeoutMs = (method, path) => (path === '/news/refresh' || (method === 'POST' && path === '/news/feeds') ? 55 * 1000 : null);
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function createNewsBackend({ service, home = null, enabled = () => true } = {}) {
  if (!service) throw new Error('createNewsBackend needs the news service');
  const where = () => (enabled() && home ? home.home({ needs: [CAPABILITY] }) : { mode: 'none' });
  function mode() {
    const at = where();
    if (at.mode === 'self') return 'main';
    if (at.mode === 'other') return at.reason === 'UNSUPPORTED' ? 'none' : 'through';
    return 'none';
  }
  async function through() {
    if (enabled() && home) { try { await home.reach({ needs: [CAPABILITY] }); } catch { /* mode() says what is known */ } }
    return mode() === 'through';
  }
  async function viaMain(method, path, body) {
    const at = where();
    const name = at.name ? `The main engine ${at.name}` : 'The main engine';
    const update = () => new NewsError(503, 'NEWS_MAIN_OFFLINE', `${name} needs an update before news can be read there`);
    let answer;
    try {
      if (at.reason) throw Object.assign(new Error(at.reason), { statusCode: 503 });
      answer = await home.call(FEATURE, { method, path, body });
    } catch (error) {
      if (error && error.statusCode === 501) throw update();
      throw new NewsError(503, 'NEWS_MAIN_OFFLINE', `${name} is not reachable, and the news feeds live there`);
    }
    if (answer.status >= 200 && answer.status < 300) return answer.body;
    const { error: code, message } = isObject(answer.body) ? answer.body : {};
    if (code === 'PERSONAL_HOME_NOT_ALLOWED') throw update();
    throw new NewsError(answer.status, typeof code === 'string' ? code : 'NEWS_SERVER_ERROR', typeof message === 'string' ? message : 'The news request failed');
  }
  return {
    mode,
    async feeds() { return (await through()) ? viaMain('GET', '/news/feeds') : service.feeds(); },
    async addFeed(body) { return (await through()) ? viaMain('POST', '/news/feeds', body) : service.addFeed(body); },
    async updateFeed(id, body) { return (await through()) ? viaMain('PATCH', `/news/feeds/${encodeURIComponent(id)}`, body) : service.updateFeed(id, body); },
    async removeFeed(id) { if (await through()) await viaMain('DELETE', `/news/feeds/${encodeURIComponent(id)}`); else service.removeFeed(id); },
    async restoreFeed(id) { return (await through()) ? viaMain('POST', `/news/feeds/${encodeURIComponent(id)}/restore`, {}) : service.restoreFeed(id); },
    async list(input) { return (await through()) ? viaMain('POST', '/news/articles/list', input) : service.list(input); },
    async article(id) { return (await through()) ? viaMain('GET', `/news/articles/${encodeURIComponent(id)}`) : service.article(id); },
    async mark(id, read) { return (await through()) ? viaMain('POST', `/news/articles/${encodeURIComponent(id)}/mark`, { read }) : service.mark(id, read); },
    async markAll(input) { return (await through()) ? viaMain('POST', '/news/articles/mark-all', input) : service.markAll(input); },
    async markMany(ids, read) { return (await through()) ? viaMain('POST', '/news/articles/mark-many', { ids, read }) : service.markMany(ids, read); },
    async refresh(input) { return (await through()) ? viaMain('POST', '/news/refresh', input) : service.refresh(input); },
  };
}

let shared = null;
function getNewsBackend() {
  if (shared) return shared;
  const settingsSync = require('./settings-sync');
  shared = createNewsBackend({ service: require('./news').getNewsService(), home: require('./personal-home').getPersonalHome(), enabled: () => settingsSync.syncEnabled() });
  return shared;
}

module.exports = { createNewsBackend, getNewsBackend, allowsHomeRequest, timeoutMs, FEATURE, CAPABILITY };

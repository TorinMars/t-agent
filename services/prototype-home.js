// Where prototypes live ("Where prototypes live" in docs/design/prototypes.md): the person's prototypes are kept on the main engine, like the mind maps
// ("Mind maps on the main engine" in docs/design/mind-maps.md), and every other engine reads and writes them through it (services/personal-home.js, feature
// `prototypes`). The backend here has the methods of the service (services/prototype.js) and decides per call where they run:
//   - `main`: this engine is the main one: its folder is the one copy, and it also answers the other engines' requests (the router of routes/prototype.js is
//     mounted in the second copy of the page's routers, `allowsHomeRequest` below lists what it accepts);
//   - `through`: another engine is the main one: no prototype is kept here and every call goes to it ({ status, body } of its router is the answer; a main that
//     is away is 503 PROTOTYPE_MAIN_OFFLINE). Files left here from before (no main was marked) are handed over to the main engine, then moved to trash/;
//   - `none`: no main engine is marked (or the main is an older engine without `prototypes:home`, or the sync is off): this engine keeps its own prototypes
//     and shows only those. This is the one difference from the mind maps, which keep a copy on every engine in that case; the page says so
//     ("Kept on this engine only" in the list) and the prototypes move to the main engine when one is marked.
const { PrototypeError } = require('./prototype');

const FEATURE = 'prototypes';
const CAPABILITY = 'prototypes:home';
const MIGRATE_GAP_MS = 60 * 1000;
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const ID = 'pr-[a-z0-9]{10}';
const HOME_ROUTES = [
  ['GET', new RegExp('^/prototypes$')], ['POST', new RegExp('^/prototypes$')], ['POST', new RegExp('^/prototypes/import$')],
  ['GET', new RegExp(`^/prototypes/${ID}$`)], ['PUT', new RegExp(`^/prototypes/${ID}$`)], ['PATCH', new RegExp(`^/prototypes/${ID}$`)], ['DELETE', new RegExp(`^/prototypes/${ID}$`)],
  ['GET', new RegExp(`^/prototypes/${ID}/head$`)], ['GET', new RegExp(`^/prototypes/${ID}/versions$`)], ['GET', new RegExp(`^/prototypes/${ID}/versions/[1-9]\\d{0,8}$`)], ['POST', new RegExp(`^/prototypes/${ID}/versions/[1-9]\\d{0,8}/restore$`)],
  ['POST', new RegExp(`^/prototypes/${ID}/comments$`)], ['PATCH', new RegExp(`^/prototypes/${ID}/comments/c[1-9]\\d{0,5}$`)],
  ['POST', new RegExp(`^/prototypes/${ID}/comments/c[1-9]\\d{0,5}/replies$`)],
];
// The requests of the page's routes that the main engine runs for another engine (services/personal-home.js feature `prototypes`): nothing else.
function allowsHomeRequest(method, path) {
  return typeof path === 'string' && HOME_ROUTES.some(([verb, pattern]) => verb === method && pattern.test(path));
}

function createPrototypeBackend({ service, home = null, enabled = () => true, log = message => console.warn(message), now = Date.now } = {}) {
  if (!service) throw new Error('createPrototypeBackend needs the prototype service');
  const where = () => (enabled() && home ? home.home({ needs: [CAPABILITY] }) : { mode: 'none' });

  // 'main' | 'through' | 'none'
  function mode() {
    const at = where();
    if (at.mode === 'self') return 'main';
    if (at.mode === 'other') return at.reason === 'UNSUPPORTED' ? 'none' : 'through';
    return 'none';
  }
  // Reads the main engine's /v1/info first when it is online (the helper keeps it a minute), so an older main without the feature is told from a newer one.
  async function ready() {
    if (!enabled() || !home) return;
    try { await home.reach({ needs: [CAPABILITY] }); } catch { /* mode() says what is known */ }
  }

  function describe() {
    const at = where();
    const current = mode();
    return {
      mode: current, // main: here; through: on the main engine; none: kept on this engine only
      main: at.mode === 'none' ? null : { instance_id: at.instance_id || null, name: at.name || null, self: at.mode === 'self', online: at.mode === 'self' || !at.reason },
      local: current === 'none',
    };
  }

  // The request to the main engine. A 2xx answer is returned; anything else is thrown the way the router answers it.
  async function viaMain(method, path, body) {
    const at = where();
    let answer;
    try {
      if (at.reason) throw Object.assign(new Error(`PROTOTYPE_MAIN_${at.reason}`), { statusCode: 503 });
      answer = await home.call(FEATURE, { method, path, body });
    } catch (error) {
      const name = at.name ? `The main engine ${at.name}` : 'The main engine';
      if (error && error.statusCode === 501) throw new PrototypeError(503, 'PROTOTYPE_MAIN_OFFLINE', `${name} needs an update before prototypes can be read there`);
      throw new PrototypeError(503, 'PROTOTYPE_MAIN_OFFLINE', `${name} is not reachable, and the prototypes live there`);
    }
    if (answer.status >= 200 && answer.status < 300) return answer.body;
    const { error: code, message, ...extra } = isObject(answer.body) ? answer.body : {};
    throw new PrototypeError(answer.status, typeof code === 'string' ? code : 'PROTOTYPE_STORAGE_FAILED', typeof message === 'string' ? message : 'The prototype storage failed', extra);
  }

  // ---- The hand-over of files left on an engine that is not the main one ----
  let migrating = null;
  let migratedAt = 0;
  async function migrate({ force = false } = {}) {
    if (mode() !== 'through') return;
    if (migrating) return migrating;
    if (!force && now() - migratedAt < MIGRATE_GAP_MS) return;
    migratedAt = now();
    migrating = (async () => {
      let ids = [];
      try { ids = await service.ids(); } catch { return; }
      for (const id of ids) {
        try {
          const record = await service.exportRecord(id);
          let confirmed = false;
          try {
            await viaMain('POST', '/prototypes/import', { meta: record.meta, content: record.content });
            confirmed = true;
          } catch (error) {
            // The main has it already: this copy is a leftover once the main's version equals or passes it.
            if (error.code === 'PROTOTYPE_EXISTS' && Number(error.extra && error.extra.current_version) >= record.meta.version) confirmed = true;
            else log(`[prototypes] ${id} was not handed over to the main engine (${error.code || error.name})`);
          }
          if (confirmed) await service.release(id);
        } catch (error) { log(`[prototypes] ${id} was not handed over to the main engine (${error.code || error.name})`); }
      }
    })().finally(() => { migrating = null; });
    return migrating;
  }
  const background = () => { migrate().catch(() => {}); };

  // The calls. `ctx`: { author: 'person' | 'agent', by } of the caller (a forwarded request carries it in the body as `_actor`; the main engine's router trusts it).
  const withActor = (body, ctx) => ({ ...(isObject(body) ? body : {}), _actor: { author: ctx.author, by: ctx.by || null } });
  const through = async () => { await ready(); return mode() === 'through'; };
  const e = encodeURIComponent;

  return {
    mode, describe, migrate, allowsHomeRequest,
    async list() {
      if (await through()) { background(); return { prototypes: (await viaMain('GET', '/prototypes')).prototypes, where: describe() }; }
      return { prototypes: await service.list(), where: describe() };
    },
    async get(id) { return (await through()) ? viaMain('GET', `/prototypes/${e(id)}`) : service.get(id); },
    async head(id) { return (await through()) ? viaMain('GET', `/prototypes/${e(id)}/head`) : service.head(id); },
    async create(body, ctx) {
      const input = isObject(body) ? body : {};
      return (await through()) ? viaMain('POST', '/prototypes', withActor(input, ctx)) : service.create(input);
    },
    async push(id, body, ctx) { return (await through()) ? viaMain('PUT', `/prototypes/${e(id)}`, withActor(body, ctx)) : service.push(id, body, { by: ctx.by }); },
    async update(id, body) { return (await through()) ? viaMain('PATCH', `/prototypes/${e(id)}`, body) : service.update(id, body); },
    async remove(id) {
      if (await through()) { await viaMain('DELETE', `/prototypes/${e(id)}`); return; }
      await service.remove(id);
    },
    async versions(id) { return (await through()) ? viaMain('GET', `/prototypes/${e(id)}/versions`) : { versions: await service.versions(id) }; },
    async getVersion(id, n) { return (await through()) ? viaMain('GET', `/prototypes/${e(id)}/versions/${e(n)}`) : service.getVersion(id, n); },
    async restore(id, n, body, ctx) {
      return (await through()) ? viaMain('POST', `/prototypes/${e(id)}/versions/${e(n)}/restore`, withActor(body, ctx)) : service.restore(id, n, body, { by: ctx.by });
    },
    async addComment(id, body, ctx) { return (await through()) ? viaMain('POST', `/prototypes/${e(id)}/comments`, withActor(body, ctx)) : service.addComment(id, body, { author: ctx.author }); },
    async addReply(id, commentId, body, ctx) {
      return (await through()) ? viaMain('POST', `/prototypes/${e(id)}/comments/${e(commentId)}/replies`, withActor(body, ctx)) : service.addReply(id, commentId, body, { author: ctx.author });
    },
    async setStatus(id, commentId, body, ctx) {
      return (await through()) ? viaMain('PATCH', `/prototypes/${e(id)}/comments/${e(commentId)}`, withActor(body, ctx)) : service.setStatus(id, commentId, body, { author: ctx.author });
    },
    // Another engine hands a prototype over (the main engine's router only).
    async importRecord(input) { return service.importRecord(input); },
  };
}

let shared = null;
function getPrototypeBackend() {
  if (shared) return shared;
  const settingsSync = require('./settings-sync');
  shared = createPrototypeBackend({
    service: require('./prototype').getPrototypeService(),
    home: require('./personal-home').getPersonalHome(),
    enabled: () => settingsSync.syncEnabled(),
  });
  return shared;
}

module.exports = { createPrototypeBackend, getPrototypeBackend, allowsHomeRequest, FEATURE, CAPABILITY };

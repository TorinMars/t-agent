// The page routes that read and write the core settings, the ones that live on the main engine once one is marked ("Main engine" in
// docs/design/settings-sync.md). One table, used in three places:
//   - the refusal (middleware/main-engine-only.js): a write to a listed route on an engine that is not the main one is refused, 409 MAIN_ENGINE_ONLY;
//   - the forwarding (routes/main-settings.js): `/api/main-settings/<path>` and the Engine route `POST /v1/main-settings` run only the listed requests;
//   - the page: the reads (GET) are listed so that it can show the main engine's values.
//
// `path` is the page's own path without its leading `/api`, anchored and case-sensitive (the refusal also matches it case-insensitively and with a
// trailing slash, like Express routing does, so a different spelling is no way round it). `group` is the settings sync group the write changes (core
// groups of services/settings-sync.js). `fields`: the body fields passed on to the main engine (a route that also holds settings of the device
// itself passes on only the shared ones); `when(body)`: whether a write to this route is a write of the core group at all (a PUT to the desktop
// window's settings that does not name `language` is the device's own).
const PLUGIN_NAME = '(?!telegram/)[a-z0-9][a-z0-9-]{0,40}'; // Telegram's settings stay on each device (settings sync scope `telegram`)

const hasField = name => body => Boolean(body) && typeof body === 'object' && !Array.isArray(body) && Object.hasOwn(body, name);

const TABLE = Object.freeze([
  // translate: providers, API keys, models (services/translator.js)
  { method: 'GET', path: /^\/translate\/config$/, group: 'translate' },
  { method: 'PUT', path: /^\/translate\/config$/, group: 'translate' },
  { method: 'DELETE', path: /^\/translate\/config$/, group: 'translate' },
  // voice: the Alibaba key, region, model, hot words (services/speech.js)
  { method: 'GET', path: /^\/speech\/config$/, group: 'voice' },
  { method: 'PUT', path: /^\/speech\/config$/, group: 'voice' },
  { method: 'DELETE', path: /^\/speech\/config$/, group: 'voice' },
  // oss: both storage services (OSS and COS, each with bucket, keys, prefix) and which one uploads (services/oss-images.js), and the tcli switch (services/oss-agent-settings.js)
  { method: 'GET', path: /^\/oss\/config$/, group: 'oss' },
  { method: 'PUT', path: /^\/oss\/config$/, group: 'oss' },
  { method: 'DELETE', path: /^\/oss\/config$/, group: 'oss', query: ['provider'] }, // ?provider=oss|cos removes one service only
  { method: 'PUT', path: /^\/oss\/upload-provider$/, group: 'oss' }, // which of the two services uploads (OSS or COS)
  { method: 'GET', path: /^\/oss\/upload-backup$/, group: 'oss' },
  { method: 'PUT', path: /^\/oss\/upload-backup$/, group: 'oss' },
  { method: 'GET', path: /^\/oss\/agent-access$/, group: 'oss-agent-access' },
  { method: 'PUT', path: /^\/oss\/agent-access$/, group: 'oss-agent-access' },
  // agent-config: the Claude defaults. The read answers the main engine's whole page of it; only `defaults` is the shared part (the overrides, the
  // push results and the servers are relative to the main engine's own machine list). The per-server overrides and the push stay on each engine.
  { method: 'GET', path: /^\/agent-config$/, group: 'agent-config' },
  { method: 'PUT', path: /^\/agent-config\/defaults$/, group: 'agent-config' },
  // attention-summary
  { method: 'GET', path: /^\/attention\/settings\/summary$/, group: 'attention-summary' },
  { method: 'PUT', path: /^\/attention\/settings\/summary$/, group: 'attention-summary' },
  // notify-rules: statuses, modes of every notifier, call delay, quiet hours, rate limits, public address. The read answers the main engine's whole
  // notifier page (its Telegram sender and its recent notices too); only `rules` is the shared part.
  { method: 'GET', path: /^\/attention-notify\/config$/, group: 'notify-rules' },
  { method: 'PUT', path: /^\/attention-notify\/config$/, group: 'notify-rules' },
  // notifier-plugins: the manifest settings of every notifier plugin except Telegram
  { method: 'GET', path: new RegExp(`^/attention/plugins/${PLUGIN_NAME}/config$`), group: 'notifier-plugins' },
  { method: 'PUT', path: new RegExp(`^/attention/plugins/${PLUGIN_NAME}/config$`), group: 'notifier-plugins' },
  // widget-language: the `language` of the desktop window's settings; the switch and the preferences of the window are the device's own. The read
  // answers the main engine's window card; only `language` is the shared part.
  { method: 'GET', path: /^\/attention\/widget\/settings$/, group: 'widget-language' },
  { method: 'PUT', path: /^\/attention\/widget\/settings$/, group: 'widget-language', fields: ['language'], when: hasField('language') },
  // access-alerts: the "Alert me about new devices" switch
  { method: 'GET', path: /^\/access\/settings$/, group: 'access-alerts' },
  { method: 'PUT', path: /^\/access\/settings$/, group: 'access-alerts' },
  // claude-backends (DeepSeek) and agent-backends (GLM): keys, regions and models
  { method: 'GET', path: /^\/claude-backends\/settings$/, group: 'claude-backends' },
  { method: 'PUT', path: /^\/claude-backends\/settings$/, group: 'claude-backends' },
  { method: 'GET', path: /^\/agent-backends\/settings$/, group: 'agent-backends' },
  { method: 'PUT', path: /^\/agent-backends\/settings$/, group: 'agent-backends' },
  // learn-voice: the Bailian key and workspace of the Learn voice (the status never holds the key)
  { method: 'GET', path: /^\/learn\/speech\/status$/, group: 'learn-voice' },
  { method: 'PUT', path: /^\/learn\/speech\/bailian-key$/, group: 'learn-voice' },
  { method: 'DELETE', path: /^\/learn\/speech\/bailian-key$/, group: 'learn-voice' },
  // agent-skills-wanted: which of T-Agent's own skills every engine installs (services/agent-skills-wanted.js); each engine applies it to itself
  { method: 'GET', path: /^\/agent-skills\/wanted$/, group: 'agent-skills-wanted' },
  { method: 'PUT', path: /^\/agent-skills\/wanted$/, group: 'agent-skills-wanted' },
  // shared-rules: the Claude rules every engine writes to its shared rules file (services/shared-rules.js)
  { method: 'GET', path: /^\/shared-rules$/, group: 'shared-rules' },
  { method: 'PUT', path: /^\/shared-rules$/, group: 'shared-rules' },
  // learn-enabled: the "English learning" switch (services/learn-enabled.js)
  { method: 'GET', path: /^\/learn\/enabled$/, group: 'learn-enabled' },
  { method: 'PUT', path: /^\/learn\/enabled$/, group: 'learn-enabled' },
  // plugins-installed: the plugins of the market every engine installs (services/plugins-everywhere.js); `seed` adds only the names the list lacks
  { method: 'GET', path: /^\/plugin-market\/installed$/, group: 'plugins-installed' },
  { method: 'PUT', path: /^\/plugin-market\/installed$/, group: 'plugins-installed' },
  { method: 'POST', path: /^\/plugin-market\/installed\/seed$/, group: 'plugins-installed' },
  // apps-enabled: which apps are on (services/apps-enabled.js). Only a write that names `on` is a write of the core group: pinning is the shared page state's.
  { method: 'GET', path: /^\/apps$/, group: 'apps-enabled' },
  { method: 'PUT', path: /^\/apps\/[a-z][a-z0-9-]{0,39}$/, group: 'apps-enabled', fields: ['on'], when: hasField('on') },
]);

const isPlainPath = path => typeof path === 'string' && /^\/[\x21-\x7e]*$/.test(path);

// The entry of a request as the page wrote it (exact), or null. `path` has no query string.
function find(method, path) {
  if (typeof method !== 'string' || !isPlainPath(path)) return null;
  return TABLE.find(entry => entry.method === method && entry.path.test(path)) || null;
}

// The entry a request would reach however Express reads its path (case-insensitive, a trailing slash allowed), or null: what the refusal asks.
function findLoose(method, path) {
  if (typeof method !== 'string' || typeof path !== 'string') return null;
  const normal = path.replace(/\/+$/, '').toLowerCase();
  const verb = method.toUpperCase() === 'HEAD' ? 'GET' : method.toUpperCase();
  return TABLE.find(entry => entry.method === verb && entry.path.test(normal)) || null;
}

// Whether a request is a write of a core group: a listed route, not a read, and (for a shared route of the device's own) naming the shared field.
function isCoreWrite(method, path, body) {
  const entry = findLoose(method, path);
  if (!entry || entry.method === 'GET') return null;
  if (typeof entry.when === 'function' && !entry.when(body)) return null;
  return entry;
}

// The body passed on: only the fields the entry names (all of a plain object when it names none).
function bodyFor(entry, body) {
  if (!entry) return undefined;
  if (!entry.fields) return body === undefined ? undefined : body;
  const given = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  return Object.fromEntries(entry.fields.filter(key => Object.hasOwn(given, key)).map(key => [key, given[key]]));
}

// The query string passed on (`?name=value&...`, or ''): only the names the entry lists, each with one short plain value. `query`: Express's req.query,
// a URLSearchParams, or a string such as '?provider=cos'. Anything else of the query is dropped, as a body field the entry does not name is.
const QUERY_VALUE = /^[A-Za-z0-9_.-]{1,64}$/;
function queryFor(entry, query) {
  if (!entry || !Array.isArray(entry.query) || !query) return '';
  const given = typeof query === 'string' ? new URLSearchParams(query.replace(/^\?/, '')) : query instanceof URLSearchParams ? query : null;
  const read = name => (given ? given.get(name) : Object.hasOwn(query, name) ? query[name] : null);
  const kept = new URLSearchParams();
  for (const name of entry.query) {
    const value = read(name);
    if (typeof value === 'string' && QUERY_VALUE.test(value)) kept.set(name, value);
  }
  const text = kept.toString();
  return text ? `?${text}` : '';
}

module.exports = { TABLE, find, findLoose, isCoreWrite, bodyFor, queryFor };

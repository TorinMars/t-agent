// What the Settings home, All apps and the search bar read to know the plugins (their names and whether each is installed): the same four routes as the page
// "Apps and plugins" (PluginMarketGroup.jsx), without the engines' states. A route that fails or is missing counts as not read.
import { BASE } from './attention-feed.mjs';
import { normalizePlugins } from './plugins-model.mjs';
import { normalizeMarket } from './market-model.mjs';
import { catalogEntries } from './plugin-catalog.mjs';

// `api(method, url)`: the page's request function. Returns catalogEntries(...).
export async function readPluginEntries(api, { t } = {}) {
  const read = url => api('GET', url).then(value => value, () => null);
  const [local, list, overview, market] = await Promise.all([read('/api/plugin-market/status'), read('/api/plugin-market/installed'), read(`${BASE}/plugins`), read(`${BASE}/market`)]);
  return catalogEntries({ local, list, overview: overview && normalizePlugins(overview), market: market && normalizeMarket(market), t });
}

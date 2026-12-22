'use strict';
// The tiles of the New Tab page: the sites visited most, one tile per host, without the ones the person removed. Pure.
// "New Tab page" in docs/design/browser-app-data.md.
const LIMIT = 8;

const hostOfAddress = value => {
  try { const url = new URL(value); return url.protocol === 'http:' || url.protocol === 'https:' ? url : null; } catch { return null; }
};

// rows: [{ url, title, visits }] -> [{ host, url, title }]. The count of a site is the sum of its pages; its address and title are those of its
// front page when that was visited, else the site's origin and name.
function mostVisited(rows, hidden = [], limit = LIMIT) {
  const gone = new Set(hidden);
  const sites = new Map();
  for (const row of rows || []) {
    const url = hostOfAddress(row.url);
    if (!url) continue;
    const host = url.host.replace(/^www\./, '');
    if (gone.has(host)) continue;
    const site = sites.get(host) || { host, url: `${url.origin}/`, title: host, visits: 0, front: false, best: 0 };
    site.visits += row.visits;
    const front = url.pathname === '/' && !url.search;
    if (front && !site.front) { site.front = true; site.url = `${url.origin}/`; site.title = row.title || host; }
    else if (!site.front && row.visits > site.best) { site.best = row.visits; site.url = `${url.origin}/`; }
    sites.set(host, site);
  }
  return [...sites.values()].sort((a, b) => b.visits - a.visits || a.host.localeCompare(b.host)).slice(0, limit).map(({ host, url, title }) => ({ host, url, title }));
}

module.exports = { LIMIT, mostVisited };

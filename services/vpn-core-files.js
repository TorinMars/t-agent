// The files the twin core downloaded that the phone mirrors ("Files" in docs/design/vpn-engine-core.md): the http proxy providers and rule providers of
// the profile and the geo databases, as they are in the twin's folder. mihomo writes a provider's file only after it parsed it
// (component/resource/fetcher.go), so a file that exists is one the engine could load; a provider without a file is not offered (the phone keeps
// downloading it itself). Names are paths relative to the twin's folder, never outside it.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// The geo databases mihomo reads from its folder (constant/path.go, v1.19.34).
const GEO_FILES = Object.freeze(['Country.mmdb', 'geoip.metadb', 'geoip.db', 'GeoIP.dat', 'GeoSite.dat', 'ASN.mmdb']);
const MAX_FILES = 200;
const NAME = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+){0,3}$/;

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const md5 = value => crypto.createHash('md5').update(value).digest('hex');
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');

// Where mihomo keeps an http provider's file: its `path` (relative to the folder, and inside it), else `proxies/<md5 of url>` or `rules/<md5 of url>`
// (constant/path.go GetPathByHash). Null for a path outside the folder or a name the phone would not accept.
function providerFile(kind, provider) {
  if (!isObject(provider) || provider.type !== 'http' || typeof provider.url !== 'string' || !provider.url) return null;
  let rel;
  if (typeof provider.path === 'string' && provider.path.trim()) {
    if (path.isAbsolute(provider.path)) return null;
    rel = path.posix.normalize(provider.path.trim().replace(/\\/g, '/')).replace(/^\.\//, '');
  } else {
    rel = `${kind === 'proxy' ? 'proxies' : 'rules'}/${md5(provider.url)}`;
  }
  if (rel.startsWith('..') || !NAME.test(rel)) return null;
  return rel;
}

// The candidates of a parsed profile: [{ name, kind, key, source? }] (kind proxy-provider, rule-provider or geo; key: the provider's name or the geo
// file; source: the SHA-256 of a provider's url, so the phone uses the file only for the same provider of its own profile, without the url itself).
function candidates(doc) {
  const out = [];
  const seen = new Set();
  const add = entry => { if (entry.name && !seen.has(entry.name) && out.length < MAX_FILES) { seen.add(entry.name); out.push(entry); } };
  for (const [kind, field] of [['proxy', 'proxy-providers'], ['rule', 'rule-providers']]) {
    const providers = isObject(doc && doc[field]) ? doc[field] : {};
    for (const [key, provider] of Object.entries(providers)) add({ name: providerFile(kind, provider), kind: `${kind}-provider`, key, source: provider && typeof provider.url === 'string' ? sha256(provider.url) : undefined });
  }
  for (const file of GEO_FILES) add({ name: file, kind: 'geo', key: file });
  return out;
}

// The files that exist: [{ name, kind, key, sha256, size, source? }]. `cache` (a Map) keeps the hash of a file while its size and time stay.
function listFiles({ home, doc, cache = new Map() }) {
  const files = [];
  for (const entry of candidates(doc)) {
    const full = path.join(home, entry.name);
    let stat;
    try { stat = fs.statSync(full); } catch { continue; }
    if (!stat.isFile() || stat.size === 0) continue;
    const stamp = `${stat.size}:${stat.mtimeMs}`;
    let known = cache.get(full);
    if (!known || known.stamp !== stamp) {
      try { known = { stamp, sha256: crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex') }; } catch { continue; }
      cache.set(full, known);
    }
    files.push({ name: entry.name, kind: entry.kind, key: entry.key, sha256: known.sha256, size: stat.size, ...(entry.source ? { source: entry.source } : {}) });
  }
  return files;
}

// The file of a name from the list (the route serves only these); null otherwise.
function fileOf({ home, files, name }) {
  const entry = files.find(file => file.name === name);
  return entry ? { ...entry, path: path.join(home, entry.name) } : null;
}

module.exports = { listFiles, candidates, providerFile, fileOf, GEO_FILES };

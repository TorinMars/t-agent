// The site of an address ("Sites" in docs/design/browser-permissions.md). Stub of the base branch: the sites package replaces the naive
// rule below by the public suffix list. A site is the scheme plus the registrable domain, for example 'https://acme.example'.
export function siteOf(url) {
  let u;
  try { u = new URL(String(url)); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const labels = u.hostname.split('.');
  return { key: u.protocol + '//' + labels.slice(-2).join('.'), label: labels.slice(-2).join('.') };
}
// True when the address belongs to one of the sites (an array of site keys).
export function inSites(url, sites) {
  const s = siteOf(url);
  return Boolean(s) && Array.isArray(sites) && sites.includes(s.key);
}

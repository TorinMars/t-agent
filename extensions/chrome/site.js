// The site of an address ("Sites" in docs/design/browser-permissions.md).
// A site is the scheme plus the registrable domain by the Public Suffix List, for example 'https://acme.example'. The port is not
// part of the key of a domain name; it is part of the key of an IP address and of a single-label host such as localhost.
import { PSL } from './psl-data.js';

// The rules, parsed once on first use: plain rules, wildcard rules ('*.x') and exception rules ('!x') in one Set.
let rules = null;
function ruleSet() {
  if (!rules) rules = new Set(PSL.split(' '));
  return rules;
}

// The number of labels of the public suffix of a host given as labels: the longest matching rule wins, an exception rule
// ('!x') beats every other rule and takes its leftmost label off, and no matching rule means the rule '*' (one label).
function suffixLength(labels) {
  const set = ruleSet();
  let best = 1;
  for (let i = 0; i < labels.length; i++) {
    const rest = labels.slice(i).join('.');
    if (set.has('!' + rest)) return labels.length - i - 1;
    if (labels.length - i > best && (set.has(rest) || (i + 1 < labels.length && set.has('*.' + labels.slice(i + 1).join('.'))))) best = labels.length - i;
  }
  return best;
}

// -> { key, label, host, scheme }, or null when the address is not http(s) or has no host.
export function siteOf(url) {
  let u;
  try { u = new URL(String(url)); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const scheme = u.protocol.slice(0, -1);
  const host = u.hostname.toLowerCase().replace(/\.+$/, '');
  if (!host) return null;
  const withPort = u.port ? host + ':' + u.port : host;
  const labels = host.split('.');
  // An IPv6 address (in brackets), an IPv4 address and a single-label host: the port counts.
  if (host.startsWith('[') || labels.length === 1 || /^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    return { key: scheme + '://' + withPort, label: withPort, host, scheme };
  }
  const suffix = suffixLength(labels);
  // A host that is itself a public suffix is its own site; otherwise the suffix plus one label.
  const domain = labels.length <= suffix ? host : labels.slice(labels.length - suffix - 1).join('.');
  return { key: scheme + '://' + domain, label: scheme === 'http' ? 'http://' + domain : domain, host, scheme };
}

// True when the address belongs to one of the sites (an array of site keys).
export function inSites(url, sites) {
  const s = siteOf(url);
  return Boolean(s) && Array.isArray(sites) && sites.includes(s.key);
}

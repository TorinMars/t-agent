'use strict';
// The person's own routing rules ("Own rules" in docs/design/android-vpn.md): pure checks, the merge of two devices' lists and the putting of the rules into a
// profile text. A rule is { id, type: 'host' | 'suffix' | 'ip', value, target: 'DIRECT' | 'REJECT' | <group name>, at, by }. Nothing here reads or writes state.
const net = require('node:net');
const YAML = require('yaml');

const LIMITS = Object.freeze({ max: 200, maxSynced: 400, goneMax: 500, goneMaxAgeMs: 90 * 24 * 3600_000, groupChars: 100 });
const TYPES = Object.freeze(['host', 'suffix', 'ip']);
const ID = /^[a-z0-9]{6,24}$/;
const LABEL = /^[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?$/;
const BUILT_IN = Object.freeze(['DIRECT', 'REJECT']);

// Endings under which anybody can have a name, so a rule for the whole of one would cover strangers. Two groups: public suffixes, and domains that rent out
// sub-domains. The phone has a copy (core/OwnRules.kt); test/vpn-rules.test.js checks that both agree. It is a short list of the common ones, not the whole
// Public Suffix List.
const SHARED_SUFFIXES = Object.freeze([
  'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn', 'ac.cn', 'com.hk', 'org.hk', 'net.hk', 'com.tw', 'org.tw', 'co.jp', 'ne.jp', 'or.jp', 'ac.jp', 'co.kr', 'or.kr',
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'com.au', 'net.au', 'org.au', 'co.nz', 'com.sg', 'com.my', 'co.in', 'net.in', 'org.in', 'com.br', 'com.mx', 'com.tr', 'co.id', 'co.th', 'in.th', 'com.vn', 'co.za', 'com.ar',
  'aliyuncs.com', 'alicdn.com', 'amazonaws.com', 'cloudfront.net', 'github.io', 'githubusercontent.com', 'gitlab.io', 'pages.dev', 'workers.dev', 'vercel.app', 'netlify.app', 'herokuapp.com', 'appspot.com', 'web.app', 'firebaseapp.com', 'azurewebsites.net', 'azureedge.net', 'blob.core.windows.net', 'akamaized.net', 'akamai.net', 'akamaiedge.net', 'edgekey.net', 'edgesuite.net', 'fastly.net', 'cloudflare.net', 'myqcloud.com', 'qcloudcdn.com', 'volces.com', 'ksyuncs.com', 'bcebos.com', 'myhuaweicloud.com', 'elasticbeanstalk.com', 'duckdns.org',
]);
const SHARED = new Set(SHARED_SUFFIXES);

// A host name in the form the rules take (lower case, no trailing dot), or null. Only ASCII: an internationalised name is its punycode form, which is what
// the connection log records.
function cleanHost(value) {
  if (typeof value !== 'string') return null;
  const host = value.trim().toLowerCase().replace(/\.$/, '');
  if (!host || host.length > 253 || net.isIP(host) || !host.split('.').every(label => LABEL.test(label))) return null;
  return /^[0-9.]+$/.test(host) ? null : host;
}

// Whether a suffix would cover only one owner's names: two labels at least, and neither a shared ending nor the whole of a public one.
const suffixAllowed = host => host.includes('.') && !SHARED.has(host);

// The whole domain of a host: its last two labels, or one more when the last two (or three) are shared; null when there is none narrower than a shared ending.
function suffixOf(host) {
  const clean = cleanHost(host);
  if (!clean) return null;
  const labels = clean.split('.');
  for (let size = 2; size <= labels.length; size += 1) {
    const candidate = labels.slice(-size).join('.');
    if (!SHARED.has(candidate)) return candidate;
  }
  return null;
}

function cleanIp(value) {
  if (typeof value !== 'string') return null;
  const ip = value.trim().toLowerCase();
  return net.isIP(ip) && !ip.includes('%') ? ip : null;
}

// A group name that can stand in a rule line: no comma (the separator), no line break or control character, not blank.
const groupNameOk = value => typeof value === 'string' && value.trim() === value && value.length > 0 && [...value].length <= LIMITS.groupChars && !/[,\u0000-\u001f\u007f\u0085\u2028\u2029]/.test(value);

function cleanValue(type, value) {
  if (type === 'ip') return cleanIp(value);
  if (type === 'host') return cleanHost(value);
  if (type !== 'suffix') return null;
  const host = cleanHost(value);
  return host && suffixAllowed(host) ? host : null;
}

// One stored or synced rule, cleaned; null when it is not one.
function cleanRule(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !ID.test(raw.id) || !TYPES.includes(raw.type) || !groupNameOk(raw.target)) return null;
  if (!Number.isSafeInteger(raw.at) || raw.at < 0) return null;
  const value = cleanValue(raw.type, raw.value);
  if (!value) return null;
  return { id: raw.id, type: raw.type, value, target: raw.target, at: raw.at, by: typeof raw.by === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(raw.by) ? raw.by : '' };
}

const newer = (a, b) => !b || a.at > b.at || (a.at === b.at && String(a.by) > String(b.by));

// { rules, gone } of a value, or null when a list is damaged.
function cleanRules(rawList, rawGone, { limit = LIMITS.maxSynced } = {}) {
  if (rawList !== undefined && !Array.isArray(rawList)) return null;
  if (rawGone !== undefined && (!rawGone || typeof rawGone !== 'object' || Array.isArray(rawGone))) return null;
  if ((rawList || []).length > limit) return null;
  const seen = new Map();
  for (const raw of rawList || []) {
    const rule = cleanRule(raw);
    if (!rule) return null;
    if (newer(rule, seen.get(rule.id))) seen.set(rule.id, rule);
  }
  const gone = {};
  for (const [id, mark] of Object.entries(rawGone || {})) {
    if (!ID.test(id) || !mark || !Number.isSafeInteger(mark.at) || mark.at < 0) return null;
    gone[id] = { at: mark.at, by: typeof mark.by === 'string' ? mark.by.slice(0, 64) : '' };
  }
  return { rules: [...seen.values()].sort((a, b) => (a.id < b.id ? -1 : 1)), gone };
}

// Per id: the later edit wins, a rule only one side has is kept, a tombstone wins over an edit that is not later than it. Old tombstones are dropped.
function mergeRules(a, b, { now = Date.now() } = {}) {
  const entries = new Map();
  for (const rule of [...a.rules, ...b.rules]) if (newer(rule, entries.get(rule.id))) entries.set(rule.id, rule);
  const gone = {};
  for (const source of [a.gone, b.gone]) for (const [id, mark] of Object.entries(source)) if (newer(mark, gone[id])) gone[id] = mark;
  for (const id of Object.keys(gone)) {
    const rule = entries.get(id);
    if (rule && rule.at > gone[id].at) delete gone[id];
    else if (rule) entries.delete(id);
  }
  const kept = Object.entries(gone).filter(([, mark]) => mark.at >= now - LIMITS.goneMaxAgeMs).sort((x, y) => y[1].at - x[1].at).slice(0, LIMITS.goneMax);
  return { rules: [...entries.values()].sort((x, y) => (x.id < y.id ? -1 : 1)), gone: Object.fromEntries(kept.sort((x, y) => (x[0] < y[0] ? -1 : 1))) };
}

// The rules as they apply: one per (type, value), the newest edit of it, in the order of the profile's lines: addresses and hosts before whole domains, a longer
// domain before a shorter one, so the more exact rule wins.
function effective(rules) {
  const byMatch = new Map();
  for (const rule of rules) {
    const key = `${rule.type}\u0000${rule.value}`;
    if (newer(rule, byMatch.get(key))) byMatch.set(key, rule);
  }
  const rank = rule => (rule.type === 'suffix' ? 1 : 0);
  return [...byMatch.values()].sort((a, b) => rank(a) - rank(b) || b.value.split('.').length - a.value.split('.').length || (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
}

function lineOf(rule) {
  if (rule.type === 'host') return `DOMAIN,${rule.value},${rule.target}`;
  if (rule.type === 'suffix') return `DOMAIN-SUFFIX,${rule.value},${rule.target}`;
  return net.isIP(rule.value) === 6 ? `IP-CIDR6,${rule.value}/128,${rule.target},no-resolve` : `IP-CIDR,${rule.value}/32,${rule.target},no-resolve`;
}

// A profile as data, parsed as services/vpn.js inspects it (merge keys on, aliases bounded).
const parseProfile = text => YAML.parse(text, { maxAliasCount: 100, merge: true });

// The names of the groups of a parsed profile that a rule can name.
function groupNames(doc) {
  const groups = doc && Array.isArray(doc['proxy-groups']) ? doc['proxy-groups'] : [];
  return groups.map(group => group && group.name).filter(groupNameOk);
}

const applies = (rule, groups) => BUILT_IN.includes(rule.target) || groups.includes(rule.target);

// The profile with the own rules before all of its rules. A rule whose group the profile does not have is left out. With nothing to add, or a text that cannot be
// read, the text is returned as it is: own rules never make a profile invalid. The answer is { text, groups, applied: Set of rule ids }.
function applyRules(text, rules) {
  const unchanged = groups => ({ text, groups, applied: new Set() });
  let document;
  let doc;
  try {
    doc = parseProfile(text);
    document = YAML.parseDocument(text, { merge: true });
    if (document.errors && document.errors.length) return unchanged([]);
  } catch { return unchanged([]); }
  const groups = groupNames(doc);
  const usable = effective(rules).filter(rule => applies(rule, groups));
  if (!usable.length || !doc || typeof doc !== 'object') return unchanged(groups);
  try {
    const own = usable.map(lineOf);
    if (Array.isArray(doc.rules)) {
      const seq = document.get('rules', true);
      if (!seq || !Array.isArray(seq.items)) return unchanged(groups);
      seq.items.unshift(...own.map(line => YAML.createNode(line)));
      if (seq.flow) seq.flow = false;
    } else {
      document.set('rules', YAML.createNode(own));
    }
    return { text: document.toString({ lineWidth: 0 }), groups, applied: new Set(usable.map(rule => rule.id)) };
  } catch { return unchanged(groups); }
}

// ---- Reading the effective rules (tcli vpn rules): names, types and values only, never a server, a port, a key or an address of a provider. ----
// The parts of one rule line, or null. A logical rule (AND, OR, NOT, SUB-RULE) holds commas inside parentheses, so the line is cut outside them.
function parseRuleLine(line) {
  if (typeof line !== 'string') return null;
  const parts = [];
  let depth = 0;
  let current = '';
  for (const char of line) {
    if (char === '(') depth += 1;
    else if (char === ')') depth -= 1;
    if (char === ',' && depth === 0) { parts.push(current.trim()); current = ''; } else current += char;
  }
  parts.push(current.trim());
  const type = parts[0].toUpperCase();
  if (type === 'MATCH') return parts[1] ? { type, value: '', target: parts[1], noResolve: false } : null;
  if (parts.length < 3) return null;
  return { type, value: parts[1], target: parts[2], noResolve: parts.slice(3).includes('no-resolve') };
}

// Every host and address a node is at, so that a rule naming one does not show it.
function serversOf(doc) {
  const out = new Set();
  for (const proxy of Array.isArray(doc && doc.proxies) ? doc.proxies : []) if (proxy && typeof proxy.server === 'string') out.add(proxy.server.toLowerCase());
  return out;
}
const namesAServer = (value, servers) => {
  const text = String(value).toLowerCase();
  const bare = text.replace(/\/(32|128)$/, '');
  if (servers.has(bare)) return true;
  return [...servers].some(server => text.includes(server));
};

// The whole rule set of a profile with the own rules in it: [{ index (from 1), type, value, target, source: 'own' | 'subscription', noResolve }].
function ruleRows(text, ownRules) {
  const effectiveText = applyRules(text, ownRules);
  let doc;
  try { doc = parseProfile(effectiveText.text); } catch { return { rows: [], groups: [], skipped: [] }; }
  const lines = Array.isArray(doc && doc.rules) ? doc.rules : [];
  const own = effective(ownRules).filter(rule => effectiveText.applied.has(rule.id)).length;
  const servers = serversOf(doc);
  const rows = [];
  lines.forEach((line, at) => {
    const rule = parseRuleLine(line);
    if (!rule) return;
    rows.push({ index: at + 1, ...rule, source: at < own ? 'own' : 'subscription', hidden: namesAServer(rule.value, servers) });
  });
  const groups = (Array.isArray(doc && doc['proxy-groups']) ? doc['proxy-groups'] : []).filter(group => group && typeof group.name === 'string').map(group => ({
    name: group.name,
    type: typeof group.type === 'string' ? group.type : '',
    members: (Array.isArray(group.proxies) ? group.proxies : []).filter(member => typeof member === 'string'),
    providers: (Array.isArray(group.use) ? group.use : []).filter(member => typeof member === 'string'),
  }));
  return { rows, groups, skipped: effective(ownRules).filter(rule => !effectiveText.applied.has(rule.id)) };
}

// Whether an address is inside a CIDR.
function inCidr(ip, cidr) {
  const [base, bits] = String(cidr).split('/');
  const family = net.isIP(base);
  if (!family || net.isIP(ip) !== family) return false;
  const list = new net.BlockList();
  try { list.addSubnet(base, Number(bits), family === 6 ? 'ipv6' : 'ipv4'); } catch { return false; }
  return list.check(ip, family === 6 ? 'ipv6' : 'ipv4');
}

// Which rule a host (or an address) would hit first, as far as it can be told without the phone: true / false / null (needs DNS, a geo database, a rule set,
// the app, ...).
function decides(rule, host) {
  const ip = net.isIP(host) ? host : null;
  const value = rule.value.toLowerCase();
  switch (rule.type) {
    case 'MATCH': return true;
    case 'DOMAIN': return !ip && host === value;
    case 'DOMAIN-SUFFIX': return !ip && (host === value || host.endsWith(`.${value}`));
    case 'DOMAIN-KEYWORD': return !ip && host.includes(value);
    case 'DOMAIN-WILDCARD': return ip ? false : new RegExp(`^${value.split('*').map(part => part.split('?').map(item => item.replace(/[.+^${}()|[\]\\]/g, '\\$&')).join('.')).join('.*')}$`).test(host);
    case 'IP-CIDR': case 'IP-CIDR6': if (ip) return inCidr(ip, value); return rule.noResolve ? false : null;
    default: return null;
  }
}

// The first rule a host hits for sure, and the rules before it that cannot be decided here.
function matchHost(rows, host) {
  const target = cleanIp(host) || cleanHost(host);
  if (!target) return null;
  const unknown = [];
  for (const row of rows) {
    const hit = decides(row, target);
    if (hit === true) return { host: target, rule: row, unknown };
    if (hit === null) unknown.push(row);
  }
  return { host: target, rule: null, unknown };
}

// The key under which the connection log names a rule ("DomainSuffix(google.com)") and a rule line ("DOMAIN-SUFFIX,google.com") meet.
const ruleKey = (type, value) => `${String(type).toLowerCase().replace(/-/g, '').replace(/^ipcidr6$/, 'ipcidr')}\u0000${String(value || '').toLowerCase()}`;
function ruleKeyOfLog(text) {
  const match = /^([A-Za-z0-9]+)(?:\((.*)\))?$/.exec(String(text || ''));
  return match ? ruleKey(match[1], match[2] || '') : null;
}

module.exports = { parseRuleLine, ruleRows, decides, matchHost, ruleKey, ruleKeyOfLog, parseProfile, LIMITS, TYPES, BUILT_IN, SHARED_SUFFIXES, cleanHost, cleanIp, cleanValue, suffixOf, suffixAllowed, groupNameOk, cleanRule, cleanRules, mergeRules, effective, lineOf, groupNames, applies, applyRules };

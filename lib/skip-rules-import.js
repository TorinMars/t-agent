'use strict';
// What the import, the convert route, the daily refresh and scripts/skip-rules-convert.js share: the text of a file or an answer becomes rules of our format
// ("Rule files" in docs/design/android-skip-ads.md). Our own format is checked as it is; the LiTiaotiao format (lib/skip-rules-litiaotiao.js) is converted first,
// then the result is checked like any file, so both end in the same rules.
const rules = require('./skip-rules');
const litiaotiao = require('./skip-rules-litiaotiao');

const fail = (code, field = null) => ({ ok: false, errors: [{ index: null, field, code }] });

// The name of a set made from a file name or an address: its last part without the extension.
function nameFrom(source) {
  const text = String(source || '').split(/[?#]/)[0];
  const last = text.split(/[\\/]/).filter(Boolean).pop() || '';
  const name = last.replace(/\.json$/i, '').trim().slice(0, rules.LIMITS.nameChars);
  return name || 'Imported rules';
}

// Parses the text of a file: { ok: true, value } or the errors of validateRuleText (the size, not JSON, a web page).
function parseText(text) {
  if (typeof text !== 'string') return fail('NOT_JSON');
  if (Buffer.byteLength(text, 'utf8') > rules.LIMITS.fileBytes) return fail('TOO_LARGE');
  try { return { ok: true, value: JSON.parse(text) }; } catch { return fail(rules.looksLikeHtml(text) ? 'IS_HTML_PAGE' : 'NOT_JSON'); }
}

// A file in either format -> { ok: true, name, rules, source_format: 'tagent' | 'litiaotiao', summary (null for our own format) } or { ok: false, errors }.
function importRuleText(text, { fallbackName = 'Imported rules' } = {}) {
  const parsed = parseText(text);
  if (!parsed.ok) return parsed;
  if (litiaotiao.detect(parsed.value)) {
    const converted = litiaotiao.convert(parsed.value);
    const checked = rules.validateRuleObject({ format: rules.FORMAT, version: rules.VERSION, name: fallbackName, rules: converted.rules });
    if (!checked.ok) return checked;
    return { ok: true, name: checked.name, rules: checked.rules, source_format: 'litiaotiao', summary: converted.summary };
  }
  const checked = rules.validateRuleObject(parsed.value);
  if (!checked.ok) return checked;
  const named = parsed.value && typeof parsed.value.name === 'string' && parsed.value.name.trim();
  return { ok: true, name: named ? checked.name : fallbackName, rules: checked.rules, source_format: 'tagent', summary: null };
}

// The converter alone: a LiTiaotiao file -> { ok: true, file (our v1 JSON), summary }, or the errors; NOT_LITIAOTIAO for anything else. Nothing is stored.
function convertRuleText(text, { fallbackName = 'Imported rules' } = {}) {
  const parsed = parseText(text);
  if (!parsed.ok) return parsed;
  if (!litiaotiao.detect(parsed.value)) return fail('NOT_LITIAOTIAO');
  const converted = litiaotiao.convert(parsed.value);
  const file = { format: rules.FORMAT, version: rules.VERSION, name: fallbackName, rules: converted.rules };
  const checked = rules.validateRuleObject(file);
  if (!checked.ok) return checked;
  return { ok: true, file: { ...file, rules: checked.rules }, summary: converted.summary };
}

// A summary that came from a page ("Import these rules" after a conversion) reduced to the fields it may have: numbers and short codes, nothing else.
function cleanSummary(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.format !== 'litiaotiao') return null;
  const count = input => (Number.isInteger(input) && input >= 0 && input <= 1e6 ? input : 0);
  const word = input => (typeof input === 'string' ? input.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 40) : '');
  const flags = {};
  if (value.ignored_flags && typeof value.ignored_flags === 'object') {
    for (const [name, amount] of Object.entries(value.ignored_flags).slice(0, 20)) flags[word(name)] = count(amount);
  }
  const hashOf = input => (typeof input === 'number' && Number.isInteger(input) ? input : word(input));
  return {
    format: 'litiaotiao',
    apps: count(value.apps), rules_converted: count(value.rules_converted), skipped_total: count(value.skipped_total), repaired: count(value.repaired),
    ignored_rule_keys: count(value.ignored_rule_keys), ignored_flags: flags,
    rules_skipped: (Array.isArray(value.rules_skipped) ? value.rules_skipped : []).slice(0, litiaotiao.SKIPPED_LISTED)
      .map(item => ({ app_hash: hashOf(item && item.app_hash), index: count(item && item.index), reason: word(item && item.reason) })),
    apps_skipped: (Array.isArray(value.apps_skipped) ? value.apps_skipped : []).slice(0, litiaotiao.SKIPPED_LISTED)
      .map(item => ({ app_hash: hashOf(item && item.app_hash), reason: word(item && item.reason) })),
  };
}

module.exports = { importRuleText, convertRuleText, cleanSummary, nameFrom, parseText };

'use strict';
// The rule file format of "Skipping splash ads and pop-ups" ("Rule files" in docs/design/android-skip-ads.md): our own JSON, checked here on the engine (import)
// and again by apps/android/.../core/SkipRules.kt on the phone. The two sides check the same fixtures (test-support/skip-rules/), so they cannot drift.
//
//   { "format": "t-agent-skip-rules", "version": 1, "name": "My rules", "rules": [
//     { "id": "r1", "kind": "splash", "app": "com.example.app" | "*", "app_hash": -1835777899, "activity": "class-name prefix",
//       "text": ["Skip"], "text_regex": "...", "desc": ["Skip"], "view_id": ["splash_skip"], "window_s": 8, "max_taps": 1, "max_area": 0.08, "enabled": true },
//     { "id": "r2", "kind": "popup", "app": "com.example.app", "when": [{ "text": "Update" }, { "view_id": "ad_logo" }],
//       "click": { "text": "Later" } | { "view_id": "close" } | "back", "times": 1, "tap": "click" | "gesture" } ] }
//
// Not GKD's selector language or subscriptions: nothing here parses or copies them. The LiTiaotiao importer (lib/skip-rules-litiaotiao.js) converts that
// format into this one before it is checked here.

const FORMAT = 't-agent-skip-rules';
const VERSION = 1;
const LIMITS = Object.freeze({
  fileBytes: 1024 * 1024,
  rules: 2000,
  nameChars: 80,
  idChars: 64,
  appChars: 200,
  activityChars: 200,
  listItems: 20,
  textChars: 32, // one splash text or description; also the longest node text a splash rule looks at
  popupTextChars: 64, // one text of a pop-up trigger or click
  viewIdChars: 100,
  regexChars: 200,
  windowS: [1, 30],
  maxTaps: [1, 3],
  times: [1, 10],
  triggers: 10,
  defaultWindowS: 8,
  defaultMaxTaps: 1,
  defaultTimes: 1,
  maxErrors: 20,
});

const ID = /^[A-Za-z0-9_.-]{1,64}$/;
const PACKAGE = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/;
const ACTIVITY = /^[A-Za-z0-9_.$]+$/;
const INT32 = [-2147483648, 2147483647];

// Java's String.hashCode() of a text (what the phone computes for a package name): 31-based over the UTF-16 units, as a signed 32-bit integer.
function javaHash(text) {
  let hash = 0;
  for (let index = 0; index < text.length; index += 1) hash = (Math.imul(hash, 31) + text.charCodeAt(index)) | 0;
  return hash;
}

// The one normalisation of the splash rules and of the rule files ("What counts as a skip button"): full-width forms to plain ones (NFKC), lower case, a
// countdown ("3s", "5 sec", "5\u79d2", and the "\u540e" after it) removed, then only letters kept (digits, spaces, punctuation, "|" and "/" go).
// "\u8df3\u8fc7 3", "3s \u8df3\u8fc7", "Skip (5)" and "5 \u79d2\u540e\u8df3\u8fc7" all become the bare word. Written with \u escapes: the source has no CJK.
function normalizeText(text) {
  let value = String(text).normalize('NFKC').toLowerCase();
  value = value.replace(/\d+[ \t\r\n]*(?:\u79d2|seconds?|secs?|s)(?![a-z])[ \t\r\n]*\u540e?/g, '');
  return value.replace(/[^\p{L}]/gu, '');
}

// The built-in words, normalised: "\u8df3\u8fc7", "\u8df3\u8fc7\u5e7f\u544a", "\u5173\u95ed\u5e7f\u544a", "skip", "skip ad", "skip ads".
const BUILTIN_WORDS = Object.freeze(['\u8df3\u8fc7', '\u8df3\u8fc7\u5e7f\u544a', '\u5173\u95ed\u5e7f\u544a', 'skip', 'skipad', 'skipads']);

// The part of regular expression syntax both sides understand (JavaScript here, java.util.regex on the phone): groups are plain or `(?:`, no look-around,
// named groups, inline flags, back-references or \p classes, no nested or `&&` character classes. Case is ignored; the text is searched, not matched whole.
function regexProblem(source) {
  let inClass = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (char === '\\') {
      const next = source[index + 1];
      if (next === undefined || /[1-9kpPcC]/.test(next)) return 'unsupported';
      index += 1;
    } else if (inClass) {
      if (char === '[' || (char === '&' && source[index + 1] === '&')) return 'unsupported';
      if (char === ']') inClass = false;
    } else if (char === '[') {
      inClass = true;
    } else if (char === '(' && source[index + 1] === '?' && source[index + 2] !== ':') {
      return 'unsupported';
    }
  }
  if (inClass) return 'unterminated';
  try { new RegExp(source, 'i'); } catch { return 'compile'; }
  return null;
}

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const absent = value => value === undefined || value === null;

// A pop-up trigger or click target: { text } and/or { view_id } (either one matches). Returns the cleaned object or null (the problem is reported).
function checkTarget(value, field, fail) {
  if (!isObject(value)) { fail(field, 'INVALID_TYPE'); return null; }
  const target = {};
  if (!absent(value.text)) {
    if (typeof value.text !== 'string') { fail(field, 'INVALID_TYPE'); return null; }
    const trimmed = value.text.trim();
    if (!trimmed) { fail(field, 'INVALID_VALUE'); return null; }
    if (trimmed.length > LIMITS.popupTextChars) { fail(field, 'TOO_LONG'); return null; }
    target.text = trimmed;
  }
  if (!absent(value.view_id)) {
    if (typeof value.view_id !== 'string') { fail(field, 'INVALID_TYPE'); return null; }
    const trimmed = value.view_id.trim();
    if (!trimmed) { fail(field, 'INVALID_VALUE'); return null; }
    if (trimmed.length > LIMITS.viewIdChars) { fail(field, 'TOO_LONG'); return null; }
    target.view_id = trimmed;
  }
  if (!('text' in target) && !('view_id' in target)) { fail(field, 'INVALID_VALUE'); return null; }
  return target;
}

// Checks one rule; pushes { index, field, code } for every problem and returns the cleaned rule (or null when it has problems).
function checkRule(raw, index, ids, errors) {
  const before = errors.length;
  const fail = (field, code) => { errors.push({ index, field, code }); };
  if (!isObject(raw)) { fail(null, 'NOT_OBJECT'); return null; }
  const rule = {};

  const text = (field, value, { required, pattern, max }) => {
    if (absent(value)) { if (required) fail(field, 'MISSING'); return null; }
    if (typeof value !== 'string') { fail(field, 'INVALID_TYPE'); return null; }
    if (value.length > max) { fail(field, 'TOO_LONG'); return null; }
    if (!value || !pattern.test(value)) { fail(field, 'INVALID_VALUE'); return null; }
    return value;
  };
  rule.id = text('id', raw.id, { required: true, pattern: ID, max: LIMITS.idChars });
  if (rule.id !== null) {
    if (ids.has(rule.id)) fail('id', 'DUPLICATE_ID');
    ids.add(rule.id);
  }
  let kind = 'splash';
  if (!absent(raw.kind)) {
    if (typeof raw.kind !== 'string') fail('kind', 'INVALID_TYPE');
    else if (raw.kind !== 'splash' && raw.kind !== 'popup') fail('kind', 'INVALID_VALUE');
    else kind = raw.kind;
  }
  rule.kind = kind;

  // The app: its package name ("*" is every app, for a splash rule only) or the hash of it (Java's String.hashCode, for rules that name no package).
  if (!absent(raw.app) && !absent(raw.app_hash)) {
    fail('app_hash', 'CONFLICT');
  } else if (!absent(raw.app_hash)) {
    if (typeof raw.app_hash !== 'number' || !Number.isFinite(raw.app_hash)) fail('app_hash', 'INVALID_TYPE');
    else if (!Number.isInteger(raw.app_hash) || raw.app_hash < INT32[0] || raw.app_hash > INT32[1]) fail('app_hash', 'OUT_OF_RANGE');
    else rule.app_hash = raw.app_hash;
  } else if (raw.app === '*') {
    if (kind === 'popup') fail('app', 'INVALID_VALUE');
    else rule.app = '*';
  } else {
    rule.app = text('app', raw.app, { required: true, pattern: PACKAGE, max: LIMITS.appChars });
  }
  const activity = text('activity', raw.activity, { required: false, pattern: ACTIVITY, max: LIMITS.activityChars });
  if (activity !== null) rule.activity = activity;

  const number = (field, value, { integer, min, max, fallback }) => {
    if (absent(value)) return fallback;
    if (typeof value !== 'number' || !Number.isFinite(value)) { fail(field, 'INVALID_TYPE'); return fallback; }
    if ((integer && !Number.isInteger(value)) || value < min || value > max) { fail(field, 'OUT_OF_RANGE'); return fallback; }
    return value;
  };

  if (kind === 'popup') {
    // when: every trigger must be on screen; click: what to tap, or "back"; times: how often it may fire per screen; tap: how.
    if (absent(raw.when)) fail('when', 'MISSING');
    else if (!Array.isArray(raw.when)) fail('when', 'INVALID_TYPE');
    else if (!raw.when.length) fail('when', 'INVALID_VALUE');
    else if (raw.when.length > LIMITS.triggers) fail('when', 'TOO_MANY');
    else {
      const triggers = [];
      for (const item of raw.when) {
        const target = checkTarget(item, 'when', fail);
        if (!target) break;
        triggers.push(target);
      }
      if (triggers.length === raw.when.length) rule.when = triggers;
    }
    if (absent(raw.click)) fail('click', 'MISSING');
    else if (raw.click === 'back') rule.click = 'back';
    else if (typeof raw.click === 'string') fail('click', 'INVALID_VALUE');
    else { const target = checkTarget(raw.click, 'click', fail); if (target) rule.click = target; }
    rule.times = number('times', raw.times, { integer: true, min: LIMITS.times[0], max: LIMITS.times[1], fallback: LIMITS.defaultTimes });
    if (absent(raw.tap)) rule.tap = 'click';
    else if (typeof raw.tap !== 'string') fail('tap', 'INVALID_TYPE');
    else if (raw.tap !== 'click' && raw.tap !== 'gesture') fail('tap', 'INVALID_VALUE');
    else rule.tap = raw.tap;
  } else {
    const list = (field, value, { max, words }) => {
      if (absent(value)) return null;
      if (!Array.isArray(value)) { fail(field, 'INVALID_TYPE'); return null; }
      if (!value.length) { fail(field, 'INVALID_VALUE'); return null; }
      if (value.length > LIMITS.listItems) { fail(field, 'TOO_MANY'); return null; }
      const items = [];
      let good = true;
      for (const item of value) {
        if (typeof item !== 'string') { fail(field, 'INVALID_TYPE'); good = false; break; }
        const trimmed = item.trim();
        if (!trimmed) { fail(field, 'INVALID_VALUE'); good = false; break; }
        if (trimmed.length > max) { fail(field, 'TOO_LONG'); good = false; break; }
        if (words && !normalizeText(trimmed)) { fail(field, 'EMPTY_TEXT'); good = false; break; }
        items.push(trimmed);
      }
      return good ? items : null;
    };
    const texts = list('text', raw.text, { max: LIMITS.textChars, words: true });
    const descs = list('desc', raw.desc, { max: LIMITS.textChars, words: true });
    const viewIds = list('view_id', raw.view_id, { max: LIMITS.viewIdChars, words: false });
    if (texts) rule.text = texts;
    if (descs) rule.desc = descs;
    if (viewIds) rule.view_id = viewIds;
    if (!absent(raw.text_regex)) {
      if (typeof raw.text_regex !== 'string') fail('text_regex', 'INVALID_TYPE');
      else if (raw.text_regex.length > LIMITS.regexChars) fail('text_regex', 'TOO_LONG');
      else if (!raw.text_regex || regexProblem(raw.text_regex)) fail('text_regex', 'BAD_REGEX');
      else rule.text_regex = raw.text_regex;
    }
    if (absent(raw.text) && absent(raw.text_regex) && absent(raw.desc) && absent(raw.view_id)) fail(null, 'NO_MATCHER');
    rule.window_s = number('window_s', raw.window_s, { integer: true, min: LIMITS.windowS[0], max: LIMITS.windowS[1], fallback: LIMITS.defaultWindowS });
    rule.max_taps = number('max_taps', raw.max_taps, { integer: true, min: LIMITS.maxTaps[0], max: LIMITS.maxTaps[1], fallback: LIMITS.defaultMaxTaps });
  }

  if (!absent(raw.max_area)) {
    if (typeof raw.max_area !== 'number' || !Number.isFinite(raw.max_area)) fail('max_area', 'INVALID_TYPE');
    else if (!(raw.max_area > 0 && raw.max_area <= 1)) fail('max_area', 'OUT_OF_RANGE');
    else rule.max_area = raw.max_area; // only stricter than the kind's own limit has an effect (1/12 for a splash rule, 1/3 for a pop-up)
  }
  if (absent(raw.enabled)) rule.enabled = true;
  else if (typeof raw.enabled !== 'boolean') fail('enabled', 'INVALID_TYPE');
  else rule.enabled = raw.enabled;

  return errors.length === before ? rule : null;
}

// Checks a parsed file: { ok: true, name, rules } or { ok: false, errors: [{ index, field, code }] } (index null for a problem of the file itself).
function validateRuleObject(value) {
  const fileError = code => ({ ok: false, errors: [{ index: null, field: null, code }] });
  if (!isObject(value)) return fileError('NOT_OBJECT');
  if (value.format !== FORMAT) return fileError('BAD_FORMAT');
  if (value.version !== VERSION) return fileError('BAD_VERSION');
  if (!Array.isArray(value.rules)) return fileError('RULES_MISSING');
  if (value.rules.length > LIMITS.rules) return fileError('TOO_MANY_RULES');
  let name = 'Imported rules';
  if (!absent(value.name)) {
    if (typeof value.name !== 'string' || !value.name.trim()) return { ok: false, errors: [{ index: null, field: 'name', code: 'INVALID_TYPE' }] };
    if (value.name.trim().length > LIMITS.nameChars) return { ok: false, errors: [{ index: null, field: 'name', code: 'TOO_LONG' }] };
    name = value.name.trim();
  }
  const errors = [];
  const rules = [];
  const ids = new Set();
  value.rules.forEach((raw, index) => {
    const rule = checkRule(raw, index, ids, errors);
    if (rule) rules.push(rule);
  });
  if (errors.length) return { ok: false, errors: errors.slice(0, LIMITS.maxErrors) };
  return { ok: true, name, rules };
}

// Checks the text of a file (the size, then JSON, then the rules).
function validateRuleText(text) {
  if (typeof text !== 'string') return { ok: false, errors: [{ index: null, field: null, code: 'NOT_JSON' }] };
  if (Buffer.byteLength(text, 'utf8') > LIMITS.fileBytes) return { ok: false, errors: [{ index: null, field: null, code: 'TOO_LARGE' }] };
  let value;
  try { value = JSON.parse(text); } catch { return { ok: false, errors: [{ index: null, field: null, code: looksLikeHtml(text) ? 'IS_HTML_PAGE' : 'NOT_JSON' }] }; }
  return validateRuleObject(value);
}

// An answer that is a web page (a github.io address instead of the raw file): the start of an HTML document.
const looksLikeHtml = text => /^\s*(?:<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>])/i.test(String(text).slice(0, 512));

// The English text of an error for the person (the page shows it with the rule's number).
const ERROR_TEXT = Object.freeze({
  TOO_LARGE: 'The rule file is larger than 1 MB',
  NOT_JSON: 'The rule file is not valid JSON',
  IS_HTML_PAGE: 'This address is a web page, not a rule file. Use the raw JSON address',
  NOT_OBJECT: 'Not a JSON object',
  BAD_FORMAT: 'The format must be "t-agent-skip-rules"',
  BAD_VERSION: 'The version must be 1',
  RULES_MISSING: 'The file needs a "rules" list',
  TOO_MANY_RULES: 'A file has at most 2000 rules',
  MISSING: 'This field is required',
  INVALID_TYPE: 'This field has the wrong type',
  INVALID_VALUE: 'This value is not allowed',
  OUT_OF_RANGE: 'This value is out of range',
  TOO_LONG: 'This text is too long',
  TOO_MANY: 'There are too many items',
  BAD_REGEX: 'This regular expression is not valid',
  EMPTY_TEXT: 'This text has no letters left once digits and punctuation are removed',
  NO_MATCHER: 'The rule needs at least one of text, text_regex, desc or view_id',
  DUPLICATE_ID: 'This id is used by another rule of the file',
  CONFLICT: 'Use either app or app_hash, not both',
  NOT_LITIAOTIAO: 'This is not a LiTiaotiao rule file',
});
const errorMessage = error => {
  const base = ERROR_TEXT[error.code] || 'The rule is not valid';
  if (error.index === null || error.index === undefined) return error.field ? `${base} (${error.field})` : base;
  return `Rule ${error.index + 1}${error.field ? `, ${error.field}` : ''}: ${base}`;
};

module.exports = {
  FORMAT, VERSION, LIMITS, BUILTIN_WORDS, ERROR_TEXT, javaHash, normalizeText, regexProblem, looksLikeHtml, validateRuleObject, validateRuleText, errorMessage,
};

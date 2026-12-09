'use strict';
// Imports the custom rule format of the LiTiaotiao app and converts it into our own rule format (lib/skip-rules.js) at import time ("LiTiaotiao rules" in
// docs/design/android-skip-ads.md). Only the conversion code is here: no rule data of any project is part of this repository, the person imports a file
// or an address themselves.
//
// The source: a JSON array of one-key objects. The key is the Java `String.hashCode()` of an app's package name (a decimal string, maybe negative; the
// package names are not in the file), the value is a STRING holding JSON again: { "popup_rules": [ { "id", "action", "times"? } ], "click_way_popup"?: 1, ... }.
//  - `id` is what must be on screen: a text, or a view id name without the package part; `&` joins triggers that must ALL be present.
//  - `action` is what to tap (a text or a view id name), or GLOBAL_ACTION_BACK for the Back key. `times` is how often it may fire.
//  - `click_way_popup: 1` means: tap with a gesture at the node's place instead of the accessibility click.
// A value that looks like a view id (`^[A-Za-z_][A-Za-z0-9_]*$`) becomes { view_id, text } with the same word, so it matches a view id (the node's id ends with
// `:id/<name>`) or a text that contains the word; anything else becomes { text } (a case-insensitive part of a node's text or description).
// What is not converted is counted in the summary and never silently lost: broken apps, skipped rules (with the app hash, the number and the reason),
// repaired inner strings (a trailing comma before `]` or `}`), and the flags of the source that mean nothing here.
const { LIMITS } = require('./skip-rules');

const KEY = /^-?\d{1,10}$/;
const ID_LIKE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const INT32 = [-2147483648, 2147483647];
const SKIPPED_LISTED = 50; // the summary lists at most this many skipped rules; `skipped_total` has the count

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

// Whether a parsed JSON value is a LiTiaotiao file: a non-empty array whose items are objects with one integer key and a string value.
function detect(value) {
  if (!Array.isArray(value) || !value.length) return false;
  return value.every(item => {
    if (!isObject(item)) return false;
    const keys = Object.keys(item);
    return keys.length === 1 && KEY.test(keys[0]) && typeof item[keys[0]] === 'string';
  });
}

// JSON.parse with one repair: commas before a closing `]` or `}` (outside strings) are dropped. Returns { value, repaired } or null.
function parseInner(text) {
  try { return { value: JSON.parse(text), repaired: false }; } catch { /* try the repair */ }
  let out = '';
  let inString = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      out += char;
      if (char === '\\') { out += text[index + 1] || ''; index += 1; } else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
      out += char;
    } else if (char === ',') {
      let next = index + 1;
      while (next < text.length && /\s/.test(text[next])) next += 1;
      if (text[next] !== ']' && text[next] !== '}') out += char;
    } else {
      out += char;
    }
  }
  try { return { value: JSON.parse(out), repaired: true }; } catch { return null; }
}

// One value of the source (a trigger or an action) as our target: { view_id, text } for a word that looks like a view id, else { text }.
function targetOf(value) {
  return ID_LIKE.test(value) ? { view_id: value, text: value } : { text: value };
}

// Converts the parsed array. Returns { rules, summary } (the rules are in our format, not yet checked by validateRuleObject).
function convert(items) {
  const summary = {
    format: 'litiaotiao', apps: 0, rules_converted: 0, rules_skipped: [], skipped_total: 0, apps_skipped: [], repaired: 0, ignored_flags: {}, ignored_rule_keys: 0,
  };
  const rules = [];
  const skip = (hash, index, reason) => {
    summary.skipped_total += 1;
    if (summary.rules_skipped.length < SKIPPED_LISTED) summary.rules_skipped.push({ app_hash: hash, index, reason });
  };
  const flag = name => { summary.ignored_flags[name] = (summary.ignored_flags[name] || 0) + 1; };
  const seen = new Set();
  const numbers = new Map(); // rules made per hash, so two entries of one hash keep distinct ids
  for (const item of items) {
    const key = Object.keys(item)[0];
    const hash = Number(key);
    if (!Number.isInteger(hash) || hash < INT32[0] || hash > INT32[1]) { summary.apps_skipped.push({ app_hash: key, reason: 'BAD_HASH' }); continue; }
    const parsed = parseInner(item[key]);
    if (!parsed || !isObject(parsed.value)) { summary.apps_skipped.push({ app_hash: hash, reason: 'BROKEN_VALUE' }); continue; }
    if (parsed.repaired) summary.repaired += 1;
    const inner = parsed.value;
    for (const name of Object.keys(inner)) if (name !== 'popup_rules' && name !== 'click_way_popup') flag(name);
    const tap = inner.click_way_popup === 1 ? 'gesture' : 'click';
    const list = Array.isArray(inner.popup_rules) ? inner.popup_rules : [];
    if (!seen.has(hash)) { seen.add(hash); summary.apps += 1; }
    list.forEach((entry, index) => {
      if (!isObject(entry) || typeof entry.id !== 'string' || typeof entry.action !== 'string') return skip(hash, index, 'BAD_RULE');
      for (const name of Object.keys(entry)) if (name !== 'id' && name !== 'action' && name !== 'times') summary.ignored_rule_keys += 1;
      const triggers = entry.id.split('&').map(part => part.trim()).filter(Boolean);
      if (!triggers.length) return skip(hash, index, 'EMPTY_TRIGGER');
      if (triggers.length > LIMITS.triggers) return skip(hash, index, 'TOO_MANY_TRIGGERS');
      const action = entry.action.trim();
      if (!action) return skip(hash, index, 'EMPTY_ACTION');
      if ([...triggers, action].some(word => word.length > LIMITS.popupTextChars)) return skip(hash, index, 'TEXT_TOO_LONG');
      let times = LIMITS.defaultTimes;
      if (Number.isInteger(entry.times) && entry.times >= LIMITS.times[0]) times = Math.min(entry.times, LIMITS.times[1]);
      rules.push({
        id: `${hash}-${numbers.set(hash, (numbers.get(hash) || 0) + 1).get(hash)}`, kind: 'popup', app_hash: hash, when: triggers.map(targetOf),
        click: action === 'GLOBAL_ACTION_BACK' ? 'back' : targetOf(action), times, tap, enabled: true,
      });
      summary.rules_converted += 1;
    });
  }
  return { rules, summary };
}

module.exports = { detect, convert, parseInner, targetOf, SKIPPED_LISTED };

// T-Attention notifiers: tells the user on another channel (Telegram first) when an attention item enters a status that needs them, unless
// the item's session is open on a screen (onScreen: the foreground presence of its T-Agent terminal, routes/terminal.js). A message waits `messageDelayMinutes` (a call `callDelayMinutes`) and is sent only if the item is
// still in that status and the session was not on a screen meanwhile.
// It subscribes in-process to the onChange bus of services/attention.js and loads notifier plugins from plugins/notifiers/<name>/
// (manifest.json + index.js with { name, label, configFields, notify(), test() }).
// Rules and plugin settings are per user, encrypted in system_state (no schema change):
//   attention-notify:<owner>          the rules (statuses, modes, quiet hours, message and call delays, rate limits, public page address, agent messages)
//   attention-notify:<plugin>:<owner> the plugin's own settings (for Telegram: the session string and api_hash; never sent to the browser)
//   attention-plugin:<plugin>:<owner> the manifest settings: { enabled, values } (the "config" schema of manifest.json; secrets never sent back)
// A notifier error never reaches the attention API: the bus handler returns at once and every delivery is caught and logged.
// Direct messages (sendDirect, `tcli notify` through routes/tcli-notify.js): a free-form message of an agent session, sent through every notifier
// whose plugin exports `direct: true`, with the switch, readiness, quiet hours, a 60 s dedupe and the hourly message limit, but none of the item rules.
// Every one is kept in the updates (services/attention-updates.js). One of level `update` interrupts nothing under the rule `updates: quiet`.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const { encryptToken, decryptToken } = require('../lib/token-crypto');
const syncStore = require('./settings-sync-store');
const { createAttentionUpdates } = require('./attention-updates');
const { askOf, cleanAsk } = require('../lib/attention-ask.mjs');

const STATUSES = ['todo', 'working', 'waiting_user', 'review', 'done', 'failed', 'cancelled'];
const MODES = ['message', 'call', 'off'];
const DEFAULT_STATUSES = ['waiting_user', 'failed', 'review'];
const DEDUPE_MS = 10 * 60 * 1000; // the same item + status is not sent again within 10 minutes
const HOUR_MS = 60 * 60 * 1000;
const DEFAULT_RATE = { message: 20, call: 6 }; // per notifier per hour
const DEFAULT_MESSAGE_DELAY = 3; // minutes a message waits (0 = at once)
const MESSAGE_DELAY_MAX = 120;
const CALL_DELAY_MAX = 1440;
const RECENT_MAX = 50;
const UPDATE_RULES = ['quiet', 'bubble'];
const LEVELS = ['update', 'urgent'];
// Direct messages: the same notifier + title + text is not sent again within a minute; the limits of what an agent may send.
const DIRECT_DEDUPE_MS = 60 * 1000;
const DIRECT_LIMITS = { text: 3000, title: 200, from: 200, link: 1000 };
const SECRET_KEY = /session|hash|token|secret|password|key/i;
const PLUGINS_DIR = path.join(__dirname, '..', 'plugins', 'notifiers');

class NotifyError extends Error {
  constructor(message, statusCode = 400) { super(message); this.name = 'NotifyError'; this.statusCode = statusCode; }
}

const defaultRules = () => ({
  statuses: [...DEFAULT_STATUSES],
  modes: {}, // { <notifier>: { <status>: 'message' | 'call' | 'off' } }; a missing entry is 'message'
  // A message is sent only if the item is still in that status after this many minutes and its session was not on a screen meanwhile (0 = at once).
  // It applies to every status, "Needs you" (waiting_user) too: one rule, and 0 brings back messages at once.
  messageDelayMinutes: DEFAULT_MESSAGE_DELAY,
  callDelayMinutes: 0, // a call is made only if the item is still in that status after this many minutes (0 = at once)
  quietHours: { enabled: false, start: '22:00', end: '08:00', timeZone: '' },
  rateLimit: { ...DEFAULT_RATE },
  publicUrl: '', // the page address used to make links absolute in messages
  agentMessages: true, // agent sessions may send direct messages (tcli notify)
  updates: 'quiet', // a direct message that is not urgent: 'quiet' (kept in the updates) or 'bubble' (shown as before)
});

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
function intIn(value, min, max, fallback, message) {
  if (value === undefined || value === null || value === '') return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) throw new NotifyError(message);
  return number;
}
function validTimeZone(value) {
  if (!value) return '';
  try { new Intl.DateTimeFormat('en-US', { timeZone: value }); return value; } catch { throw new NotifyError('Unknown time zone'); }
}
function publicUrl(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw Error();
    return url.href.replace(/\/+$/, '');
  } catch { throw new NotifyError('The page address must be an http(s) URL without credentials, query or fragment'); }
}

// Validates a rules body against the current rules; fields left out keep their saved value. modesOf(name): the modes that notifier allows
// (manifest `modes`, see checkManifest; default all of MODES).
function normalizeRules(body, current, notifierNames, modesOf = () => MODES) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new NotifyError('Invalid notification rules');
  const next = { ...current, quietHours: { ...current.quietHours }, rateLimit: { ...current.rateLimit }, modes: { ...current.modes } };
  if (body.statuses !== undefined) {
    if (!Array.isArray(body.statuses) || body.statuses.some(status => !STATUSES.includes(status))) throw new NotifyError('Unknown status');
    next.statuses = STATUSES.filter(status => body.statuses.includes(status));
  }
  if (body.modes !== undefined) {
    if (!body.modes || typeof body.modes !== 'object') throw new NotifyError('Invalid modes');
    for (const [name, perStatus] of Object.entries(body.modes)) {
      if (!notifierNames.includes(name)) throw new NotifyError('Unknown notifier');
      if (!perStatus || typeof perStatus !== 'object') throw new NotifyError('Invalid modes');
      const clean = {};
      for (const [status, mode] of Object.entries(perStatus)) {
        if (!STATUSES.includes(status)) throw new NotifyError('Unknown status');
        if (!MODES.includes(mode)) throw new NotifyError('Unknown mode');
        if (!modesOf(name).includes(mode)) throw new NotifyError(mode === 'call' ? `${name} cannot make calls` : `${name} cannot send messages`);
        clean[status] = mode;
      }
      next.modes[name] = clean;
    }
  }
  next.messageDelayMinutes = intIn(body.messageDelayMinutes, 0, MESSAGE_DELAY_MAX, current.messageDelayMinutes, `The delay before a message must be a whole number of minutes from 0 to ${MESSAGE_DELAY_MAX}`);
  next.callDelayMinutes = intIn(body.callDelayMinutes, 0, CALL_DELAY_MAX, current.callDelayMinutes, `The delay before a call must be a whole number of minutes from 0 to ${CALL_DELAY_MAX}`);
  if (body.quietHours !== undefined) {
    const quiet = body.quietHours || {};
    const start = quiet.start === undefined ? current.quietHours.start : String(quiet.start);
    const end = quiet.end === undefined ? current.quietHours.end : String(quiet.end);
    if (!HHMM.test(start) || !HHMM.test(end)) throw new NotifyError('Quiet hours must be times like 22:00');
    next.quietHours = { enabled: Boolean(quiet.enabled), start, end, timeZone: quiet.timeZone === undefined ? current.quietHours.timeZone : validTimeZone(String(quiet.timeZone || '')) };
  }
  if (body.rateLimit !== undefined) {
    const rate = body.rateLimit || {};
    next.rateLimit = { message: intIn(rate.message, 1, 200, current.rateLimit.message, 'The message limit must be a whole number from 1 to 200'), call: intIn(rate.call, 0, 60, current.rateLimit.call, 'The call limit must be a whole number from 0 to 60') };
  }
  if (body.publicUrl !== undefined) next.publicUrl = publicUrl(body.publicUrl);
  if (body.agentMessages !== undefined) {
    if (typeof body.agentMessages !== 'boolean') throw new NotifyError('The agent messages switch must be on or off');
    next.agentMessages = body.agentMessages;
  }
  if (body.updates !== undefined) {
    if (!UPDATE_RULES.includes(body.updates)) throw new NotifyError('The updates rule must be quiet or bubble');
    next.updates = body.updates;
  }
  return next;
}

// Minutes since midnight in the given time zone (the server's own when empty).
function minutesOfDay(date, timeZone) {
  if (!timeZone) return date.getHours() * 60 + date.getMinutes();
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date);
  const get = type => Number(parts.find(part => part.type === type).value);
  return get('hour') * 60 + get('minute');
}
function inQuietHours(quiet, date) {
  if (!quiet || !quiet.enabled) return false;
  const toMinutes = text => Number(text.slice(0, 2)) * 60 + Number(text.slice(3));
  const start = toMinutes(quiet.start);
  const end = toMinutes(quiet.end);
  if (start === end) return false;
  const now = minutesOfDay(date, quiet.timeZone);
  return start < end ? now >= start && now < end : now >= start || now < end; // a range over midnight, e.g. 22:00-08:00
}

// The page link of a message ("Open in T-Agent"): the public address with a trailing '/', or '' without one. The task's own link (link_url, an
// http(s) address or a page path) is not this link: the notifiers show it on its own line and put a page path under this one.
function absoluteLink(item, base) {
  return base ? `${base}/` : '';
}

// ---- Direct messages (tcli notify) ----
// What an agent may send, cleaned: `text` (required, at most 3000 characters; newlines kept, a run of empty lines folded to one, other control and
// direction characters removed), `title` and `from` on one line, `link` only http(s) without credentials. Refusals are NotifyError with a `code`.
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
const directError = (code, message, statusCode = 400) => Object.assign(new NotifyError(message, statusCode), { code });
const cleanLine = value => String(value).replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
const cleanText = value => String(value).replace(/\r\n?/g, '\n').replace(/\t/g, ' ').replace(CONTROL, '')
  .split('\n').map(line => line.trimEnd()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
const cutLine = (value, max) => (value.length > max ? value.slice(0, max).replace(/[\ud800-\udbff]$/, '') : value);
function directLink(value) {
  if (typeof value !== 'string' || value.trim().length > DIRECT_LIMITS.link) return '';
  try {
    const url = new URL(value.trim());
    return /^https?:$/.test(url.protocol) && !url.username && !url.password && url.href.length <= DIRECT_LIMITS.link ? url.href : '';
  } catch { return ''; }
}
function normalizeDirect(input = {}) {
  if (typeof input.text !== 'string' || !cleanText(input.text)) throw directError('TEXT_REQUIRED', 'The message text is required');
  const text = cleanText(input.text);
  if (text.length > DIRECT_LIMITS.text) throw directError('TEXT_TOO_LONG', `The message text is longer than ${DIRECT_LIMITS.text} characters`);
  if (input.title !== undefined && input.title !== null && typeof input.title !== 'string') throw directError('INVALID_TITLE', 'The title must be text');
  const title = input.title ? cleanLine(input.title) : '';
  if (title.length > DIRECT_LIMITS.title) throw directError('TITLE_TOO_LONG', `The title is longer than ${DIRECT_LIMITS.title} characters`);
  const from = typeof input.from === 'string' ? cutLine(cleanLine(input.from), DIRECT_LIMITS.from) : '';
  let link = '';
  if (input.link !== undefined && input.link !== null && input.link !== '') {
    link = directLink(input.link);
    if (!link) throw directError('INVALID_LINK', `The link must be an http(s) address of at most ${DIRECT_LIMITS.link} characters, without a user name or password`);
  }
  return { title, text, from, link };
}
// `via`: the notifiers to use. Missing, 'all' or a list that holds 'all': every one (null); else a Set of names (a list, or names joined by commas).
function selectVia(via) {
  if (via === undefined || via === null || via === 'all') return null;
  const names = typeof via === 'string' ? via.split(',').map(name => name.trim()).filter(Boolean) : via;
  if (!Array.isArray(names) || !names.length || names.length > 20 || names.some(name => typeof name !== 'string' || !/^[a-z0-9][a-z0-9-]{0,40}$/.test(name))) {
    throw directError('INVALID_VIA', 'via must be all or a list of notifier names such as telegram,email');
  }
  return names.includes('all') ? null : new Set(names);
}

// ---- Manifest-driven plugin settings (manifest "config", "test", "customUi") ----
// A notifier's manifest may describe its simple settings; the server validates them, stores them per user (encrypted, with the enable switch) and
// the page draws a form from the schema. See "Plugin settings from the manifest" in docs/design/attention-cli-and-listener.md and plugins/README.md.
const CONFIG_TYPES = ['string', 'secret', 'number', 'boolean', 'select'];
const CONFIG_KEY = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const CONFIG_MAX_FIELDS = 30;
const STRING_MAX = 2000;
const SECRET_MAX = 4096;

// Checks manifest.config and returns a clean copy; throws an Error with the reason (the plugin is then skipped at load).
function validateConfigSchema(config) {
  if (config === undefined || config === null) return [];
  if (!Array.isArray(config)) throw new Error('config must be a list');
  if (config.length > CONFIG_MAX_FIELDS) throw new Error(`config has more than ${CONFIG_MAX_FIELDS} fields`);
  const seen = new Set();
  const optionalText = (field, name, max) => {
    if (field[name] === undefined) return undefined;
    if (typeof field[name] !== 'string' || field[name].length > max) throw new Error(`config field ${field.key}: ${name} must be text of at most ${max} characters`);
    return field[name];
  };
  const fields = config.map((field, index) => {
    if (!field || typeof field !== 'object' || Array.isArray(field)) throw new Error(`config field ${index + 1} is not an object`);
    if (typeof field.key !== 'string' || !CONFIG_KEY.test(field.key)) throw new Error(`config field ${index + 1}: key must be letters, digits or _ and start with a letter`);
    if (seen.has(field.key)) throw new Error(`config field ${field.key} is listed twice`);
    seen.add(field.key);
    if (typeof field.label !== 'string' || !field.label.trim() || field.label.length > 120) throw new Error(`config field ${field.key}: label is missing`);
    if (!CONFIG_TYPES.includes(field.type)) throw new Error(`config field ${field.key}: type must be one of ${CONFIG_TYPES.join(', ')}`);
    const clean = { key: field.key, label: field.label.trim(), type: field.type, required: field.required === true };
    if (field.required !== undefined && typeof field.required !== 'boolean') throw new Error(`config field ${field.key}: required must be true or false`);
    for (const name of ['help', 'placeholder']) { const value = optionalText(field, name, 300); if (value !== undefined) clean[name] = value; }
    if (field.type === 'select') {
      if (!Array.isArray(field.options) || !field.options.length || field.options.length > 50) throw new Error(`config field ${field.key}: options must be a list of 1 to 50 choices`);
      clean.options = field.options.map(option => {
        const value = typeof option === 'string' ? option : option && option.value;
        const label = typeof option === 'string' ? option : option && option.label;
        if (typeof value !== 'string' || !value || value.length > 100 || typeof label !== 'string' || !label || label.length > 120) throw new Error(`config field ${field.key}: every option needs a value and a label`);
        // An option's own help, shown under the select while that option is chosen (for example the setup steps of one provider).
        if (option && typeof option === 'object' && option.help !== undefined) {
          if (typeof option.help !== 'string' || option.help.length > 300) throw new Error(`config field ${field.key}: an option's help must be text of at most 300 characters`);
          return { value, label, help: option.help };
        }
        return { value, label };
      });
      if (new Set(clean.options.map(option => option.value)).size !== clean.options.length) throw new Error(`config field ${field.key}: an option value is listed twice`);
    } else if (field.options !== undefined) throw new Error(`config field ${field.key}: only a select has options`);
    if (field.type === 'number') {
      for (const name of ['min', 'max']) {
        if (field[name] === undefined) continue;
        if (typeof field[name] !== 'number' || !Number.isFinite(field[name])) throw new Error(`config field ${field.key}: ${name} must be a number`);
        clean[name] = field[name];
      }
      if (clean.min !== undefined && clean.max !== undefined && clean.min > clean.max) throw new Error(`config field ${field.key}: min is above max`);
      if (field.integer !== undefined && typeof field.integer !== 'boolean') throw new Error(`config field ${field.key}: integer must be true or false`);
      if (field.integer) clean.integer = true;
    } else if (field.min !== undefined || field.max !== undefined || field.integer !== undefined) throw new Error(`config field ${field.key}: only a number has min, max or integer`);
    if (field.default !== undefined) {
      if (field.type === 'secret') throw new Error(`config field ${field.key}: a secret cannot have a default`);
      try { clean.default = checkValue(clean, field.default); } catch (error) { throw new Error(`config field ${field.key}: the default is not valid (${error.message})`); }
      if (clean.default === undefined) delete clean.default;
    }
    if (field.showWhen !== undefined) clean.showWhen = field.showWhen;
    return clean;
  });
  // showWhen { key, values }: the field is shown (and a required one required) only while the select `key` has one of `values`.
  for (const field of fields) {
    if (field.showWhen === undefined) continue;
    const when = field.showWhen;
    const select = when && typeof when === 'object' && !Array.isArray(when) ? fields.find(other => other.key === when.key && other !== field) : null;
    if (!select || select.type !== 'select') throw new Error(`config field ${field.key}: showWhen.key must name a select field`);
    if (!Array.isArray(when.values) || !when.values.length || when.values.some(value => !select.options.some(option => option.value === value))) throw new Error(`config field ${field.key}: showWhen.values must be options of ${select.key}`);
    field.showWhen = { key: select.key, values: [...new Set(when.values)] };
  }
  return fields;
}

// The field is shown for these values (the values in effect, defaults filled in): no showWhen, or its select has one of the listed values.
const fieldShown = (field, values = {}) => !field.showWhen || field.showWhen.values.includes(values[field.showWhen.key]);

// One value against its field: the clean value, or undefined for "no value" (an empty string or null). Throws NotifyError with a message for the page.
function checkValue(field, value) {
  if (value === undefined || value === null || value === '') return undefined;
  const label = field.label;
  switch (field.type) {
    case 'string': {
      if (typeof value !== 'string') throw new NotifyError(`${label} must be text`);
      const text = value.trim();
      if (text.length > STRING_MAX) throw new NotifyError(`${label} is too long`);
      return text || undefined;
    }
    case 'secret':
      if (typeof value !== 'string') throw new NotifyError(`${label} must be text`);
      if (value.length > SECRET_MAX) throw new NotifyError(`${label} is too long`);
      return value;
    case 'number': {
      const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
      const range = field.min !== undefined && field.max !== undefined ? ` from ${field.min} to ${field.max}` : field.min !== undefined ? ` of at least ${field.min}` : field.max !== undefined ? ` of at most ${field.max}` : '';
      const bad = !Number.isFinite(number) || (field.integer && !Number.isInteger(number)) || (field.min !== undefined && number < field.min) || (field.max !== undefined && number > field.max);
      if (bad) throw new NotifyError(`${label} must be a ${field.integer ? 'whole number' : 'number'}${range}`);
      return number;
    }
    case 'boolean':
      if (typeof value !== 'boolean') throw new NotifyError(`${label} must be on or off`);
      return value;
    case 'select':
      if (typeof value !== 'string' || !field.options.some(option => option.value === value)) throw new NotifyError(`${label}: choose one of the listed values`);
      return value;
    default: throw new NotifyError('Unknown setting type');
  }
}

// The values a save leaves: fields left out keep their value; an empty secret (or { set: true }, as the page got it) keeps the saved one, and
// null clears it; an empty other field goes back to its default. Unknown keys and a missing required value are refused.
function normalizeConfigValues(schema, body, current = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new NotifyError('Invalid settings');
  const byKey = new Map(schema.map(field => [field.key, field]));
  for (const key of Object.keys(body)) if (!byKey.has(key)) throw new NotifyError(`Unknown setting: ${String(key).slice(0, 40)}`);
  const next = {};
  for (const field of schema) {
    const has = Object.prototype.hasOwnProperty.call(body, field.key);
    const raw = body[field.key];
    let value;
    if (!has) value = current[field.key];
    else if (field.type === 'secret' && (raw === '' || raw === undefined || (raw && typeof raw === 'object' && raw.set === true))) value = current[field.key];
    else value = checkValue(field, raw);
    if (value !== undefined) next[field.key] = value;
  }
  const shown = effectiveValues(schema, next);
  for (const field of schema) {
    if (field.required && next[field.key] === undefined && field.default === undefined && fieldShown(field, shown)) throw new NotifyError(`${field.label} is required`);
  }
  return next;
}

// What a plugin gets: the stored value, else the default.
function effectiveValues(schema, stored = {}) {
  const out = {};
  for (const field of schema) {
    if (stored[field.key] !== undefined) out[field.key] = stored[field.key];
    else if (field.default !== undefined) out[field.key] = field.default;
  }
  return out;
}
// What the browser gets: secrets only as { set } (never the value), the rest with defaults filled in.
function publicValues(schema, stored = {}) {
  const out = effectiveValues(schema, stored);
  for (const field of schema) if (field.type === 'secret') out[field.key] = { set: typeof stored[field.key] === 'string' && stored[field.key] !== '' };
  return out;
}
// Every required field has a value (a plugin without the status hook is "configured" by this).
const requiredSet = (schema, stored = {}) => schema.every(field => !field.required || stored[field.key] !== undefined || field.default !== undefined);
// Removes stored secrets from a text that goes to the browser (a test or error message).
function scrubSecrets(text, secrets) {
  let out = String(text);
  for (const secret of secrets) if (typeof secret === 'string' && secret.length >= 4) out = out.split(secret).join('[hidden]');
  return out;
}

// Reads every plugins/notifiers/<name>/ that has a manifest of kind 'notifier' and an index.js with the interface.
// Returns { loaded: [{ plugin, manifest, folder, origin, dev }], skipped: [{ name, version, description, error, origin, dev }] }; a broken plugin
// is skipped and logged, and kept in `skipped` so the plugin overview (GET /api/attention/plugins) can show why it is not running.
// extra: user plugin folders [{ folder, origin, dev }] (lib/plugin-store.js userFolders), read after the built-in ones; one whose name is
// a built-in (or an earlier) notifier is skipped, so a user plugin never shadows a built-in.
function scanNotifiers(dir = PLUGINS_DIR, log = defaultLog, extra = []) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { entries = []; }
  const folders = entries.filter(entry => entry.isDirectory()).sort((a, b) => a.name.localeCompare(b.name)).map(entry => ({ folder: path.join(dir, entry.name), origin: 'builtin', dev: false }));
  return scanNotifierFolders([...folders, ...(Array.isArray(extra) ? extra : [])], log, builtInNamesOf(dir));
}

function builtInNamesOf(dir) {
  const names = new Set();
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return names; }
  for (const entry of entries) if (entry.isDirectory()) names.add(entry.name);
  return names;
}

function scanNotifierFolders(folders, log = defaultLog, reserved = new Set()) {
  const loaded = [];
  const skipped = [];
  const taken = new Set();
  for (const { folder, origin = 'builtin', dev = false } of folders) {
    const label = path.basename(folder);
    let manifest = null;
    try {
      manifest = JSON.parse(fs.readFileSync(path.join(folder, 'manifest.json'), 'utf8'));
      if (!manifest || manifest.kind !== 'notifier') continue;
      if (origin !== 'builtin' && (reserved.has(manifest.name) || reserved.has(label))) throw new Error('its name is a built-in plugin');
      if (taken.has(manifest.name)) throw new Error('another notifier has the same name');
      const checked = checkManifest(manifest);
      const plugin = require(path.join(folder, 'index.js'));
      if (!plugin || plugin.name !== manifest.name || typeof plugin.notify !== 'function' || typeof plugin.test !== 'function') throw new Error('it does not have the notifier interface');
      taken.add(manifest.name);
      loaded.push({ plugin, manifest: checked, folder, origin, dev });
    } catch (error) {
      log('warn', `notifier plugin ${label} skipped: ${error.message}`);
      const field = (key, max) => (manifest && typeof manifest[key] === 'string' ? manifest[key].slice(0, max) : null);
      skipped.push({ name: field('name', 64) || label, version: field('version', 40), description: field('description', 500), error: String(error.message || 'error').slice(0, 300), origin, dev });
    }
  }
  return { loaded, skipped };
}

// Drops every cached module of one plugin folder (and nothing else), so the next require reads the files again.
function dropRequireCache(folder) {
  const roots = new Set([path.resolve(folder)]);
  try { roots.add(fs.realpathSync(folder)); } catch { /* the folder is gone */ }
  let dropped = 0;
  for (const key of Object.keys(require.cache)) {
    for (const root of roots) {
      if (key === root || key.startsWith(root + path.sep)) { delete require.cache[key]; dropped += 1; break; }
    }
  }
  return dropped;
}

// The settings part of a notifier manifest: `config` validated (an invalid schema skips the plugin), `test` (default true: every notifier has
// test()), `customUi` (the name of a section the page draws itself, above the generic form) and `modes` (what the rules may choose for it:
// a list of MODES; 'off' is always allowed; default all, so email can say ["message", "off"]).
function checkManifest(manifest) {
  let config;
  try { config = validateConfigSchema(manifest.config); } catch (error) { throw new Error(`invalid config in manifest.json: ${error.message}`); }
  if (manifest.test !== undefined && typeof manifest.test !== 'boolean') throw new Error('invalid manifest.json: test must be true or false');
  if (manifest.customUi !== undefined && manifest.customUi !== null && (typeof manifest.customUi !== 'string' || !/^[a-z][a-z0-9-]{0,40}$/.test(manifest.customUi))) throw new Error('invalid manifest.json: customUi must be a short name');
  let modes = [...MODES];
  if (manifest.modes !== undefined && manifest.modes !== null) {
    if (!Array.isArray(manifest.modes) || !manifest.modes.length || manifest.modes.some(mode => !MODES.includes(mode)) || new Set(manifest.modes).size !== manifest.modes.length) throw new Error(`invalid manifest.json: modes must be a list of ${MODES.join(', ')}`);
    modes = MODES.filter(mode => mode === 'off' || manifest.modes.includes(mode));
  }
  return { ...manifest, config, test: manifest.test !== false, customUi: manifest.customUi || null, modes };
}

function loadNotifiers(dir = PLUGINS_DIR, log = defaultLog) {
  return scanNotifiers(dir, log).loaded.map(entry => entry.plugin);
}

function defaultLog(level, message) {
  (level === 'error' || level === 'warn' ? console.warn : console.log)(`[attention-notify] ${message}`);
}

// options: db, sessionSecret, onChange (the bus of services/attention.js; optional), getItem(id) (the current item, so a delayed call carries what
// arrived after its status change, such as context.summary; optional), getOwner (the user for background events),
// notifiers (plugins; default: loaded from plugins/notifiers), skipped (with injected notifiers: broken ones for the overview),
// log(level, message), now(), timers { setTimeout, clearTimeout }, isForeground(taskId, terminalId, since?) (true while a page of this engine shows
// that T-Agent terminal in the foreground, or with `since` (ms) did at some moment since then: routes/terminal.js isTerminalForeground; default:
// never), isLocalTerminal(taskId, terminalId) (the terminal is one of this server: routes/terminal.js; default: unknown),
// host (this machine's name: a string, or a function read at every check; default os.hostname() at every check),
// updates (services/attention-updates.js, where direct messages are kept; default: a list in `db`), sessionOf(item) -> { open, live } for the ask
// of an item (default: it can be opened when the item names a T-Agent terminal).
function createAttentionNotify(options) {
  const { db, sessionSecret } = options;
  const log = options.log || defaultLog;
  const now = options.now || (() => Date.now());
  const timers = options.timers || { setTimeout: (fn, ms) => { const handle = setTimeout(fn, ms); if (handle.unref) handle.unref(); return handle; }, clearTimeout };
  const getOwner = options.getOwner || (() => require('./single-user').ensureSingleUser(db).login);
  const isForeground = typeof options.isForeground === 'function' ? options.isForeground : () => false;
  const isLocalTerminal = typeof options.isLocalTerminal === 'function' ? options.isLocalTerminal : () => false;
  // Read at every check: os.hostname() of a Mac follows the network (DHCP or reverse DNS names it after an IP address), so a name taken once at
  // the start soon differs from the one the listener writes.
  const hostNow = typeof options.host === 'function' ? options.host : options.host === undefined ? () => require('os').hostname() : () => options.host;
  // One Telegram sender for linked devices (services/attention-relay.js): { handles(name), target(name), send(peer, payload), sendTest(peer, input),
  // view(name), useThisDevice() }. Without it every notifier sends here, as before. Set after creation with setRelay() (server.js).
  let relay = options.relay || null;
  const updates = options.updates || createAttentionUpdates({ db, now });
  const RELAY_RETRY_MS = 30 * 1000; // a relay that failed is tried once more after this long, never again
  // The session of an item is open on a screen (now, or with `since` at some moment since then). Then nothing is sent: its context names a T-Agent
  // terminal (context.tagent, written by the Claude listener or tied by a terminal token) and that terminal is in the foreground. A terminal of THIS server counts whatever context.host says (the host name changes with the network; terminal ids are UUIDs, so
  //   another machine's never matches); only for a terminal this server does not know is the host compared, with the name read now.
  function onScreen(item, since) {
    const context = item && item.context;
    if (!context || typeof context !== 'object') return false;
    const tagent = context.tagent;
    if (tagent && tagent.task_id && tagent.terminal_id) {
      const taskId = String(tagent.task_id);
      const terminalId = String(tagent.terminal_id);
      let local = false;
      try { local = isLocalTerminal(taskId, terminalId) === true; } catch { local = false; }
      let host = '';
      try { host = local ? '' : String(hostNow() || ''); } catch { host = ''; }
      const elsewhere = !local && context.host && host && context.host !== host; // a session of another machine
      if (!elsewhere) {
        try { if (isForeground(taskId, terminalId, since) === true) return true; } catch { /* counts as background */ }
      }
    }
    return false;
  }
  // What an item asks of the person (lib/attention-ask.mjs), from what this engine knows about its session.
  function askFor(item) {
    try {
      let context = item && item.context;
      if (typeof context === 'string') context = JSON.parse(context);
      const session = context && context.tagent ? (options.sessionOf ? options.sessionOf({ ...item, context }) : { open: true, live: false }) : undefined;
      return askOf(item, { session });
    } catch { return null; }
  }
  // The item as it goes to a linked engine: the ask is made here, where the session is known.
  const cardOf = item => {
    const ask = askFor(item);
    return { ...require('./attention-relay').relayItem(item), ...(ask ? { ask } : {}) };
  };
  // notifiers (injected plugins) skip the folder scan; then `skipped` may list broken ones for the overview. extraFolders() gives the user
  // plugin folders (lib/plugin-store.js), read again on every reload().
  const extraFolders = typeof options.extraFolders === 'function' ? options.extraFolders : () => [];
  const scan = () => scanNotifiers(options.pluginsDir, log, extraFolders());
  let scanned = options.notifiers ? null : scan();
  // Kept as the same objects across reloads (the array is exported as `notifiers`).
  const notifiers = options.notifiers ? [...options.notifiers] : scanned.loaded.map(entry => entry.plugin);
  const manifests = new Map();
  const origins = new Map(); // name -> { origin, dev, folder }
  const byName = new Map();
  let skipped = [];
  function index() {
    manifests.clear(); origins.clear(); byName.clear();
    if (scanned) {
      for (const entry of scanned.loaded) { manifests.set(entry.plugin.name, entry.manifest); origins.set(entry.plugin.name, { origin: entry.origin, dev: entry.dev, folder: entry.folder }); }
    } else {
      for (const plugin of notifiers) { manifests.set(plugin.name, checkManifest((options.manifests && options.manifests[plugin.name]) || {})); origins.set(plugin.name, { origin: 'builtin', dev: false, folder: null }); }
    }
    for (const plugin of notifiers) byName.set(plugin.name, plugin);
    skipped = scanned ? scanned.skipped : (options.skipped || []);
  }
  index();
  const schemaOf = name => (manifests.get(name) || {}).config || [];

  // Reads the plugin folders again (after an install, update, remove or a change in a linked folder). changed: folders whose files changed;
  // only their modules leave the require cache, and their old plugin objects (and those of plugins that are gone) get close().
  function reload({ changed = [] } = {}) {
    if (!scanned) return { loaded: notifiers.map(plugin => plugin.name) };
    const changedRoots = new Set();
    for (const folder of changed) {
      changedRoots.add(path.resolve(folder));
      try { changedRoots.add(fs.realpathSync(folder)); } catch { /* removed */ }
    }
    const inside = folder => [...changedRoots].some(root => folder === root || folder.startsWith(root + path.sep));
    const previous = scanned.loaded;
    for (const folder of changed) dropRequireCache(folder);
    for (const entry of previous) {
      const real = (() => { try { return fs.realpathSync(entry.folder); } catch { return path.resolve(entry.folder); } })();
      if (inside(path.resolve(entry.folder)) || inside(real)) dropRequireCache(entry.folder);
    }
    scanned = scan();
    const next = new Set(scanned.loaded.map(entry => entry.plugin));
    for (const entry of previous) {
      if (next.has(entry.plugin) || typeof entry.plugin.close !== 'function') continue;
      try { entry.plugin.close(); } catch { /* closing is best effort */ }
    }
    notifiers.length = 0;
    notifiers.push(...scanned.loaded.map(entry => entry.plugin));
    index();
    log('info', `notifiers reloaded: ${notifiers.map(plugin => plugin.name).join(', ') || 'none'}`);
    return { loaded: notifiers.map(plugin => plugin.name) };
  }

  // Encrypted per-user values in system_state.
  const readState = key => {
    const row = db.prepare('SELECT value FROM system_state WHERE key = ?').get(key);
    if (!row) return null;
    try { return JSON.parse(decryptToken(row.value, sessionSecret)); } catch { return null; }
  };
  const writeState = (key, value) => db.prepare(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(key, encryptToken(JSON.stringify(value), sessionSecret));
  const deleteState = key => db.prepare('DELETE FROM system_state WHERE key = ?').run(key);
  const rulesKey = owner => `attention-notify:${owner}`;
  const pluginKey = (name, owner) => `attention-notify:${name}:${owner}`;
  const settingsKey = (name, owner) => `attention-plugin:${name}:${owner}`;

  function getRules(owner) {
    const base = defaultRules();
    const stored = readState(rulesKey(owner));
    if (!stored) return base;
    // Rules saved by an older version (or synced from an older linked device) lack newer fields: those get their default, and a value out of range does too.
    const minutes = (value, max, fallback) => (Number.isInteger(value) && value >= 0 && value <= max ? value : fallback);
    return {
      ...base, ...stored, quietHours: { ...base.quietHours, ...stored.quietHours }, rateLimit: { ...base.rateLimit, ...stored.rateLimit }, modes: { ...stored.modes },
      messageDelayMinutes: minutes(stored.messageDelayMinutes, MESSAGE_DELAY_MAX, base.messageDelayMinutes),
      callDelayMinutes: minutes(stored.callDelayMinutes, CALL_DELAY_MAX, base.callDelayMinutes),
      agentMessages: typeof stored.agentMessages === 'boolean' ? stored.agentMessages : base.agentMessages,
      updates: UPDATE_RULES.includes(stored.updates) ? stored.updates : base.updates,
    };
  }
  function saveRules(owner, body) {
    const next = normalizeRules(body, getRules(owner), [...byName.keys()], modesOf);
    writeState(rulesKey(owner), next);
    syncStore.settingChanged(SYNC_RULES);
    return next;
  }
  // A mode the notifier does not allow (saved before, or synced from an older device) counts as a message, or off without messages.
  const modesOf = name => (manifests.get(name) || {}).modes || MODES;
  const modeOf = (rules, name, status) => {
    const mode = (rules.modes[name] && rules.modes[name][status]) || 'message';
    const allowed = modesOf(name);
    return allowed.includes(mode) ? mode : allowed.includes('message') ? 'message' : 'off';
  };

  // The manifest settings of one plugin for one user: { enabled, values } in attention-plugin:<name>:<owner> (encrypted as a whole, so the
  // secrets too). The first read moves the values of schema keys the plugin kept in its own store (attention-notify:<name>:<owner>, for
  // Telegram the ring time `callSeconds`) into it, so existing settings keep working without being entered again.
  function readSettings(name, owner) {
    const stored = readState(settingsKey(name, owner));
    if (stored && typeof stored === 'object') return { enabled: stored.enabled !== false, values: stored.values && typeof stored.values === 'object' ? stored.values : {} };
    const schema = schemaOf(name);
    const own = readState(pluginKey(name, owner));
    const values = {};
    if (own && schema.length) {
      for (const field of schema) {
        if (own[field.key] === undefined) continue;
        try { const value = checkValue(field, own[field.key]); if (value !== undefined) values[field.key] = value; } catch { /* a value the schema refuses is dropped */ }
      }
    }
    const moved = own && schema.some(field => own[field.key] !== undefined);
    if (moved) {
      const rest = { ...own };
      for (const field of schema) delete rest[field.key];
      writeState(settingsKey(name, owner), { enabled: true, values });
      writeState(pluginKey(name, owner), rest);
      log('info', `${name}: moved ${Object.keys(values).length} setting(s) of ${owner} to the manifest settings`);
    }
    return { enabled: true, values };
  }
  const writeSettings = (name, owner, settings) => {
    writeState(settingsKey(name, owner), { enabled: settings.enabled !== false, values: settings.values || {} });
    if (name !== UNSYNCED_PLUGIN) syncStore.settingChanged(SYNC_PLUGINS);
  };
  const isEnabled = (name, owner) => readSettings(name, owner).enabled;

  // The store a plugin gets for its own settings. A read gives its own values plus the manifest settings (with defaults); a write of a
  // schema key goes to the manifest settings (only when it differs from what the plugin read), the rest to its own store; clear() forgets
  // only its own store (the manifest settings and the switch stay).
  const store = name => ({
    read: owner => ({ ...(readState(pluginKey(name, owner)) || {}), ...effectiveValues(schemaOf(name), readSettings(name, owner).values) }),
    write: (owner, value) => {
      const schema = schemaOf(name);
      const rest = { ...(value || {}) };
      if (schema.length) {
        const settings = readSettings(name, owner);
        const shown = effectiveValues(schema, settings.values);
        const values = { ...settings.values };
        let changed = false;
        for (const field of schema) {
          if (!Object.prototype.hasOwnProperty.call(rest, field.key)) continue;
          const next = rest[field.key];
          delete rest[field.key];
          if (next === shown[field.key]) continue;
          if (next === undefined || next === null || next === '') delete values[field.key]; else values[field.key] = next;
          changed = true;
        }
        if (changed) writeSettings(name, owner, { ...settings, values });
      }
      writeState(pluginKey(name, owner), rest);
    },
    clear: owner => deleteState(pluginKey(name, owner)),
  });
  // Every stored secret of a plugin (manifest secrets and own values named like a secret), to keep them out of what the browser gets.
  function secretsOf(name, owner) {
    const own = readState(pluginKey(name, owner)) || {};
    const { values } = readSettings(name, owner);
    return [
      ...schemaOf(name).filter(field => field.type === 'secret').map(field => values[field.key]),
      ...Object.entries(own).filter(([key, value]) => SECRET_KEY.test(key) && typeof value === 'string').map(([, value]) => value),
    ].filter(value => typeof value === 'string' && value);
  }

  // State in memory: the last sends (dedupe), the send times per notifier and kind (rate limit), the delayed sends and a short log for Settings.
  // A restart drops the delayed sends (they are timers): an item that entered its status less than the delay before the restart is not sent.
  const sentAt = new Map(); // `${notifier}:${itemId}:${status}` -> time
  const windows = new Map(); // `${notifier}:${kind}` -> [times]
  const pending = new Map(); // itemId -> Map(key -> { handle, status, base })
  const recent = [];
  // `via`: the linked device a delivery was relayed to; `origin`: the linked device a relayed delivery came from (names only).
  function remember(entry) {
    const stored = { at: new Date(now()).toISOString(), ...entry };
    recent.unshift(stored);
    recent.length = Math.min(recent.length, RECENT_MAX);
    const where = `${entry.via ? ` via ${entry.via}` : ''}${entry.origin ? ` from ${entry.origin}` : ''}`;
    const bad = ['error', 'relay_failed', 'relay_offline'].includes(entry.outcome);
    const what = entry.kind === 'direct' ? 'direct message' : `item ${entry.item_id} ${entry.status} ${entry.mode}`;
    log(bad ? 'warn' : 'info', `${entry.notifier} ${what}: ${entry.outcome}${where}${entry.detail ? ` (${entry.detail})` : ''}`);
    return stored;
  }
  function allow(name, kind, rules) {
    const key = `${name}:${kind}`;
    const list = (windows.get(key) || []).filter(at => now() - at < HOUR_MS);
    windows.set(key, list);
    if (list.length >= rules.rateLimit[kind]) return false;
    list.push(now());
    return true;
  }
  // Delayed work of an item, under `key`: a message or a call that waits (`base` set: its drop is logged as 'cancelled'), or the one retry of a
  // relay. It is dropped when the item changes status, is deleted or is edited by the user (cancel); a later one under the same key replaces it.
  function later(item, key, ms, run, base = null) {
    let map = pending.get(item.id);
    if (!map) pending.set(item.id, map = new Map());
    if (map.has(key)) timers.clearTimeout(map.get(key).handle);
    const entry = { status: item.status, base };
    entry.handle = timers.setTimeout(() => {
      if (map.get(key) !== entry) return undefined;
      map.delete(key);
      if (!map.size && pending.get(item.id) === map) pending.delete(item.id);
      return run();
    }, ms);
    map.set(key, entry);
  }
  function cancel(itemId, why = '') {
    const map = pending.get(itemId);
    if (!map) return;
    pending.delete(itemId);
    for (const entry of map.values()) {
      timers.clearTimeout(entry.handle);
      if (entry.base && why) remember({ ...entry.base, outcome: 'cancelled', detail: why });
    }
  }

  const safeError = error => String((error && (error.errorMessage || error.message)) || error || 'error').slice(0, 300);

  // A delivery of a notifier another linked device sends for this one (services/attention-relay.js): this device has made every decision (status,
  // foreground, dedupe, quiet hours, a delayed call's wait); the sender applies its rate limits and sends. One retry after 30 s when it fails,
  // kept with the delayed calls of the item, so a status change or an edit drops it. Nothing is ever sent from here instead.
  async function relayOut({ plugin, owner, rules, item, previous, mode, reason, target, attempt }) {
    const base = { notifier: plugin.name, item_id: item.id, status: item.status, mode, via: target.name };
    const payload = { notifier: plugin.name, mode, reason, item: cardOf(item), link: absoluteLink(item, rules.publicUrl) };
    try {
      const answer = await relay.send(target.peer, payload);
      if (answer.outcome === 'error') return remember({ ...base, outcome: 'relay_failed', detail: answer.detail || 'the sender could not send' });
      // The sender keeps it until its phone connects.
      if (answer.outcome === 'held') return remember({ ...base, outcome: 'held', ...(answer.detail ? { detail: answer.detail } : {}) });
      return remember({ ...base, outcome: 'relayed', detail: answer.outcome });
    } catch (failure) {
      const offline = Boolean(failure && failure.offline);
      const code = failure && failure.code ? failure.code : 'RELAY_FAILED';
      // A sender that refuses the mode `call` (a version that does not know it for this notifier): the same as a call that is not possible, so it is
      // sent as a message there. Not tried again for a message that is refused too.
      if (mode === 'call' && !offline && failure && failure.statusCode === 400 && code === 'INVALID_MODE') {
        remember({ ...base, outcome: 'call_failed', detail: 'The sender device needs a T-Agent update' });
        return relayOut({ plugin, owner, rules, item, previous, mode: 'message', reason, target, attempt });
      }
      const retry = attempt === 0;
      const entry = remember({ ...base, outcome: offline ? 'relay_offline' : 'relay_failed', detail: `${code}${retry ? '; one retry in 30 s' : ''}` });
      if (retry) {
        later(item, `relay:${plugin.name}:${item.id}:${item.status}:${mode}`, RELAY_RETRY_MS, () => {
          if (byName.get(plugin.name) !== plugin || !isEnabled(plugin.name, owner)) return undefined;
          let current = item;
          try { current = (typeof options.getItem === 'function' && options.getItem(item.id)) || item; } catch { current = item; }
          if (current.status !== item.status) return undefined;
          if (onScreen(current)) return remember({ ...base, outcome: 'foreground', detail: 'the session is open on screen' });
          return deliver({ plugin, owner, rules: getRules(owner), item: current, previous, mode, reason, attempt: 1 }).catch(error => log('warn', `delivery failed: ${safeError(error)}`));
        });
      }
      return entry;
    }
  }

  // The desktop window bubble is shown by every linked engine (services/attention-relay.js everywhere()): this one queues its own notice as always and
  // then hands the same notice to the others. Only a delivery decided here is handed on, never a received one.
  const broadcasts = name => Boolean(relay && typeof relay.broadcasts === 'function' && relay.broadcasts(name));
  async function linkedWindows(name) {
    try { return await relay.everywhere(name); } catch (error) { log('warn', `${name}: the linked devices are not known: ${safeError(error)}`); return []; }
  }
  const alsoOn = (entry, names) => {
    if (!names.length) return;
    entry.also_on = names;
    log('info', `${entry.notifier}: also shown on ${names.join(', ')}`);
  };
  async function deliverEverywhere(input) {
    const { plugin, owner, rules, item, reason } = input;
    const targets = await linkedWindows(plugin.name);
    const here = safeReady(plugin.name);
    if (!targets.length || (!here && !targets.some(target => target.ready))) return deliverHere(input);
    const send = () => {
      const card = cardOf(item);
      if (typeof item.result === 'string' && item.result) card.result = item.result.slice(0, 500);
      return relay.broadcast(targets, { notifier: plugin.name, mode: 'message', reason, item: card, link: absoluteLink(item, rules.publicUrl) });
    };
    if (here) {
      const entry = await deliverHere(input);
      if (entry.outcome !== 'rate_limited') alsoOn(entry, await send());
      return entry;
    }
    const base = { notifier: plugin.name, item_id: item.id, status: item.status, mode: 'message' };
    if (!allow(plugin.name, 'message', rules)) return remember({ ...base, outcome: 'rate_limited' });
    const names = await send();
    return remember(names.length ? { ...base, outcome: 'relayed', detail: 'sent', via: names.join(', ') } : { ...base, outcome: 'skipped', detail: 'not set up' });
  }
  const deliver = input => (!input.origin && broadcasts(input.plugin.name) ? deliverEverywhere(input) : deliverHere(input));

  // One delivery through one notifier. A failed or refused call falls back to a message. A notifier another linked device sends for this one is
  // relayed there (relayOut). `origin` (a delivery relayed TO this device: { instance_id, name }) and `link` come from services/attention-relay.js.
  async function deliverHere({ plugin, owner, rules, item, previous, mode, reason, origin = null, link: givenLink, attempt = 0 }) {
    if (!origin && relay && relay.handles(plugin.name)) {
      let target = null;
      try { target = await relay.target(plugin.name, { holders: true }); } catch (error) { log('warn', `${plugin.name}: the sender is not known: ${safeError(error)}`); }
      if (target) return relayOut({ plugin, owner, rules, item, previous, mode, reason, target, attempt });
    }
    const base = { notifier: plugin.name, item_id: item.id, status: item.status, mode, ...(origin ? { origin: origin.name } : {}) };
    const config = store(plugin.name).read(owner);
    if (typeof plugin.ready === 'function' && !plugin.ready(config) && !safeHolds(plugin.name)) return remember({ ...base, outcome: 'skipped', detail: 'not set up' });
    const link = origin ? (givenLink || '') : absoluteLink(item, rules.publicUrl);
    const pluginLog = (level, message) => log(level, `${plugin.name}: ${message}`);
    const values = effectiveValues(schemaOf(plugin.name), readSettings(plugin.name, owner).values);
    // `key` (broadcast notifiers only): the item's key in this device's window, null when it has none.
    const from = origin ? { origin: { name: origin.name, ...(origin.key !== undefined ? { key: origin.key } : {}) } } : {};
    const send = async (kind, why, extra = {}) => plugin.notify({ item, previous, reason: why, mode: kind, config, values, log: pluginLog, link, owner, ask: origin ? cleanAsk(item.ask) : askFor(item), ...from, ...extra });
    const message = async (why, extra) => {
      if (!allow(plugin.name, 'message', rules)) return remember({ ...base, mode: 'message', outcome: 'rate_limited' });
      const result = await send('message', why, extra);
      // Of what a plugin says, only `held` is taken for an item: it was kept, not sent.
      if (result && result.outcome === 'held') return remember({ ...base, mode: 'message', outcome: 'held', ...(result.detail ? { detail: String(result.detail).slice(0, 200) } : {}) });
      return remember({ ...base, mode: 'message', outcome: why === 'call_failed' ? 'fallback_sent' : 'sent' });
    };
    try {
      if (mode === 'message') return await message(reason);
      if (!allow(plugin.name, 'call', rules)) {
        remember({ ...base, outcome: 'rate_limited' });
        return await message('call_failed', { error: 'call limit reached' });
      }
      let result;
      try { result = await send('call', reason); } catch (error) { result = { fallback: 'message', error: safeError(error) }; }
      if (result && result.fallback === 'message') {
        remember({ ...base, outcome: 'call_failed', detail: result.error });
        return await message('call_failed', { error: result.error });
      }
      return remember({ ...base, outcome: (result && result.outcome) || 'called' });
    } catch (error) {
      return remember({ ...base, outcome: 'error', detail: safeError(error) });
    }
  }

  // A message or call that waits `minutes` after the status change (messageDelayMinutes, callDelayMinutes). When the time comes it is sent only if
  // the plugin is still loaded and switched on, the rules still send this mode for this status, the item still exists in the same status (it was
  // not handled: a status change, a delete or an edit by the user drop it at once, see handle), it is not quiet hours, nothing was sent for the
  // same item and status in the last 10 minutes, and its session was not on a screen at any moment of the wait (onScreen with `since`). Dedupe
  // and the hourly limits count only what is actually sent: the time is noted for dedupe when it goes out, and deliver() counts the limit.
  function sendLater({ plugin, owner, item, previous, mode, minutes, base, key }) {
    const since = now();
    const dropped = detail => remember({ ...base, outcome: 'cancelled', detail });
    later(item, key, minutes * 60 * 1000, () => {
      if (byName.get(plugin.name) !== plugin) return undefined; // removed or replaced (reloaded) while it waited
      if (!isEnabled(plugin.name, owner)) return dropped('the plugin was turned off');
      const latest = getRules(owner);
      if (!latest.statuses.includes(item.status) || modeOf(latest, plugin.name, item.status) !== mode) return dropped('the rules changed');
      let current = item;
      if (typeof options.getItem === 'function') {
        try { current = options.getItem(item.id); } catch { current = item; }
        if (!current) return dropped('the item is gone');
      }
      if (current.status !== item.status) return dropped('the status changed');
      if (inQuietHours(latest.quietHours, new Date(now()))) return remember({ ...base, outcome: 'quiet_hours' });
      if (sentAt.has(key) && now() - sentAt.get(key) < DEDUPE_MS) return remember({ ...base, outcome: 'duplicate' });
      if (onScreen(current, since)) return remember({ ...base, outcome: 'foreground', detail: 'the session was open on screen during the wait' });
      sentAt.set(key, now());
      return deliver({ plugin, owner, rules: latest, item: current, previous, mode, reason: 'still' }).catch(error => log('warn', `delivery failed: ${safeError(error)}`));
    }, base);
    remember({ ...base, outcome: mode === 'call' ? 'call_scheduled' : 'message_scheduled', detail: `${minutes} min` });
  }

  // Decides what to send for one change. Returns the promises of the deliveries started at once (tests wait for them).
  function handle(change) {
    const tasks = [];
    if (!change || !change.item) return tasks;
    const { kind, item, previous, event } = change;
    const statusChanged = !previous || previous.status !== item.status;
    // The item was handled or moved on: what waits for it is dropped (also when the user edits it in the page).
    if (kind === 'deleted') cancel(item.id, 'the item was deleted');
    else if (statusChanged) cancel(item.id, 'the status changed');
    else if (event && event.actor === 'user') cancel(item.id, 'you changed the item');
    if (kind !== 'deleted' && change.scheduled_due === true) return remindScheduled(item, previous);
    if (kind === 'deleted' || !statusChanged) return tasks;
    // The task of the steward's own session tells the person nothing (docs/design/attention-steward.md).
    if (item.context && item.context.steward === true) return tasks;
    const owner = getOwner();
    const rules = getRules(owner);
    if (!rules.statuses.includes(item.status)) return tasks;
    // A sub-task that finished (review) sends nothing: the main task reports when the whole work is done (the user's rule, 2026-11-25). A sub-task that
    // needs the person (waiting_user) or failed still does.
    if (item.status === 'review' && item.parent_id !== null && item.parent_id !== undefined) return tasks;
    const quiet = inQuietHours(rules.quietHours, new Date(now()));
    const foreground = onScreen(item);
    for (const plugin of notifiers) {
      const mode = modeOf(rules, plugin.name, item.status);
      if (mode === 'off') continue;
      if (!isEnabled(plugin.name, owner)) continue; // a plugin switched off gets nothing
      // Nor does one that is not set up here and that no linked device sends for: before, each status change left "Message planned" and later
      // "Skipped: not set up" for it in the recent list (every new notifier, email for one, until the person sets it up). A notifier a linked
      // sender may send (relay.handles) still goes on: deliver() finds the sender when the time comes.
      if (!reachable(plugin.name)) continue;
      const base = { notifier: plugin.name, item_id: item.id, status: item.status, mode };
      const key = `${plugin.name}:${item.id}:${item.status}`;
      if (sentAt.has(key) && now() - sentAt.get(key) < DEDUPE_MS) { remember({ ...base, outcome: 'duplicate' }); continue; }
      if (foreground) { remember({ ...base, outcome: 'foreground', detail: 'the session is open on screen' }); continue; } // not marked as sent
      if (quiet) { remember({ ...base, outcome: 'quiet_hours' }); continue; }
      const minutes = mode === 'call' ? rules.callDelayMinutes : rules.messageDelayMinutes;
      if (minutes > 0) { sendLater({ plugin, owner, item, previous, mode, minutes, base, key }); continue; }
      sentAt.set(key, now());
      tasks.push(deliver({ plugin, owner, rules, item, previous, mode, reason: 'status' }));
    }
    return tasks;
  }

  // A scheduled reminder came due ("Firing" in docs/design/attention-schedules.md: a change with scheduled_due: true, published once per firing after
  // the firing was stored). The channels are those of Needs you: the rules for waiting_user (on or off, the mode of each notifier, quiet hours). It is
  // sent at once (the person chose the time, so no message delay) and whatever is on screen (a reminder is not about a session's output). Once per
  // firing: the key names the firing's time, so the same firing published again is a duplicate.
  function remindScheduled(item, previous) {
    const tasks = [];
    const owner = getOwner();
    const rules = getRules(owner);
    if (!rules.statuses.includes('waiting_user')) return tasks;
    const quiet = inQuietHours(rules.quietHours, new Date(now()));
    for (const plugin of notifiers) {
      const mode = modeOf(rules, plugin.name, 'waiting_user');
      if (mode === 'off' || !isEnabled(plugin.name, owner)) continue;
      if (!reachable(plugin.name)) continue;
      const base = { notifier: plugin.name, item_id: item.id, status: item.status, mode, detail: 'scheduled' };
      const key = `${plugin.name}:${item.id}:scheduled:${item.last_fired_at || ''}`;
      if (sentAt.has(key)) { remember({ ...base, outcome: 'duplicate' }); continue; }
      if (quiet) { remember({ ...base, outcome: 'quiet_hours' }); continue; }
      sentAt.set(key, now());
      tasks.push(deliver({ plugin, owner, rules, item, previous, mode, reason: 'status' }));
    }
    return tasks;
  }

  // The bus callback: never throws and never waits, so the attention API is not slowed down or broken by a notifier.
  const listener = change => {
    try { for (const task of handle(change)) task.catch(error => log('warn', `delivery failed: ${safeError(error)}`)); }
    catch (error) { log('warn', `change not handled: ${safeError(error)}`); }
  };
  const unsubscribe = typeof options.onChange === 'function' ? options.onChange(listener) : null;

  // The notifier part of the plugin overview (GET /api/attention/plugins): every notifier with its manifest data, whether it loaded,
  // whether it is set up and a short summary from the optional plugin hook status(config, owner) (its `configured` and `summary`
  // fields; null when the plugin has no hook or does not give them), and the mode per notified status. Never a secret: a summary that
  // contains a stored secret (a setting named like session, hash, token, secret, password or key) is dropped.
  function overview(owner) {
    const rules = getRules(owner);
    const loaded = notifiers.map(plugin => {
      const manifest = manifests.get(plugin.name) || {};
      const pick = (key, max) => (typeof manifest[key] === 'string' ? manifest[key] : typeof plugin[key] === 'string' ? plugin[key] : null)?.slice(0, max) ?? null;
      let configured = null;
      let summary = null;
      let error = null;
      if (typeof plugin.status === 'function') {
        try {
          const config = store(plugin.name).read(owner);
          const state = plugin.status(config, owner) || {};
          if (typeof state.configured === 'boolean') configured = state.configured;
          if (typeof state.summary === 'string' && state.summary.trim()) {
            summary = state.summary.trim().slice(0, 300);
            const secrets = secretsOf(plugin.name, owner).filter(value => value.length >= 8);
            if (secrets.some(value => summary.includes(value))) summary = null;
          }
        } catch (failure) { error = `status failed: ${safeError(failure)}`; }
      }
      const schema = schemaOf(plugin.name);
      const settings = readSettings(plugin.name, owner);
      if (configured === null && schema.some(field => field.required)) configured = requiredSet(schema, settings.values);
      // Another linked device sends for this one: set up as far as this device is concerned.
      const sender = relay && relay.handles(plugin.name) ? relayView(plugin.name) : null;
      if (sender && sender.sender && !sender.sender.self) { configured = true; summary = `Sent through ${String(sender.sender.name).slice(0, 80)}`; }
      const statuses = {};
      for (const status of rules.statuses) statuses[status] = modeOf(rules, plugin.name, status);
      const where = origins.get(plugin.name) || { origin: 'builtin', dev: false };
      return {
        name: plugin.name, version: pick('version', 40), description: pick('description', 500), loaded: true, error, enabled: settings.enabled, configured, summary, statuses,
        settings: schema.length > 0, test: manifest.test !== false, customUi: manifest.customUi || null, origin: where.origin, dev: Boolean(where.dev),
      };
    });
    const broken = skipped.filter(entry => !byName.has(entry.name)).map(entry => ({ ...entry, loaded: false, enabled: null, configured: null, summary: null, statuses: {}, settings: false, test: false, customUi: null, origin: entry.origin || 'builtin', dev: Boolean(entry.dev) }));
    return [...loaded, ...broken];
  }

  // Forgets every stored setting of one plugin for every user (its own store and the manifest settings, also its modes in the rules).
  function purgePlugin(name) {
    if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9-]{0,40}$/.test(name)) throw new NotifyError('Unknown notifier', 404);
    const removed = db.prepare("DELETE FROM system_state WHERE key LIKE ? OR key LIKE ?").run(`attention-notify:${name}:%`, `attention-plugin:${name}:%`).changes;
    for (const row of db.prepare("SELECT key FROM system_state WHERE key LIKE 'attention-notify:%'").all()) {
      const owner = row.key.slice('attention-notify:'.length);
      if (owner.includes(':')) continue;
      const rules = readState(row.key);
      if (rules && rules.modes && rules.modes[name]) { delete rules.modes[name]; writeState(row.key, rules); }
    }
    syncStore.settingChanged(SYNC_RULES);
    syncStore.settingChanged(SYNC_PLUGINS);
    return removed;
  }

  // ---- Manifest settings API (GET/PUT /api/attention/plugins/:name/config, POST /api/attention/plugins/:name/test) ----
  const pluginNamed = name => {
    const plugin = typeof name === 'string' ? byName.get(name) : null;
    if (!plugin) throw new NotifyError('Unknown notifier', 404);
    return plugin;
  };
  // { name, enabled, values, schema, test, customUi }; a secret is { set: true | false }, never its value.
  function getPluginConfig(name, owner) {
    const plugin = pluginNamed(name);
    const manifest = manifests.get(plugin.name) || {};
    const schema = schemaOf(plugin.name);
    const settings = readSettings(plugin.name, owner);
    return { name: plugin.name, enabled: settings.enabled, values: publicValues(schema, settings.values), schema, test: manifest.test !== false, customUi: manifest.customUi || null };
  }
  // body { enabled?, values? }: fields left out keep their value (see normalizeConfigValues).
  function savePluginConfig(name, owner, body) {
    const plugin = pluginNamed(name);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new NotifyError('Invalid settings');
    for (const key of Object.keys(body)) if (!['enabled', 'values'].includes(key)) throw new NotifyError(`Unknown field: ${String(key).slice(0, 40)}`);
    if (body.enabled !== undefined && typeof body.enabled !== 'boolean') throw new NotifyError('enabled must be true or false');
    const settings = readSettings(plugin.name, owner);
    const values = body.values === undefined ? settings.values : normalizeConfigValues(schemaOf(plugin.name), body.values, settings.values);
    writeSettings(plugin.name, owner, { enabled: body.enabled === undefined ? settings.enabled : body.enabled, values });
    return getPluginConfig(plugin.name, owner);
  }
  // Why a plugin that is not ready cannot send: its optional whyNotReady(config) hook (the widget: not macOS, the window off ...), else the general line.
  function notReadyMessage(plugin, config) {
    let why = '';
    try { why = typeof plugin.whyNotReady === 'function' ? String(plugin.whyNotReady(config) || '').trim().slice(0, 300) : ''; } catch { why = ''; }
    return why || 'The plugin is not set up yet';
  }
  // Runs the plugin's test(config, { kind: 'message', link, values, owner, log }) and answers { ok, message }. A failure is an answer too
  // (ok: false); the message never holds a stored secret.
  async function testPlugin(name, owner) {
    const plugin = pluginNamed(name);
    const manifest = manifests.get(plugin.name) || {};
    if (manifest.test === false) throw new NotifyError('This plugin has no test', 400);
    const settings = readSettings(plugin.name, owner);
    if (!settings.enabled) return { ok: false, message: 'The plugin is turned off' };
    const relayed = await testThroughSender(plugin.name, 'message');
    if (relayed) return { ok: relayed.ok, message: relayed.message };
    const config = store(plugin.name).read(owner);
    const secrets = secretsOf(plugin.name, owner);
    const clean = text => scrubSecrets(String(text).slice(0, 300), secrets);
    if (typeof plugin.ready === 'function' && !plugin.ready(config)) return { ok: false, message: notReadyMessage(plugin, config) };
    const base = getRules(owner).publicUrl;
    const values = effectiveValues(schemaOf(plugin.name), settings.values);
    try {
      const result = await plugin.test(config, { kind: 'message', link: base ? `${base}/` : '', values, owner, log: (level, message) => log(level, `${plugin.name}: ${message}`) });
      const ok = !(result && result.ok === false);
      const message = result && typeof result.message === 'string' && result.message.trim() ? clean(result.message.trim()) : (ok ? 'Test sent' : 'Test failed');
      log(ok ? 'info' : 'warn', `${plugin.name}: test ${ok ? 'sent' : 'failed'}`);
      return { ok, message };
    } catch (error) {
      const message = clean(safeError(error));
      log('warn', `${plugin.name}: test failed: ${message}`);
      return { ok: false, message };
    }
  }

  // ---- One Telegram sender for linked devices (services/attention-relay.js) ----
  // Telegram (or another relayed notifier) is set up and switched on here, so this device can send.
  const safeReady = name => { try { return localReady(name); } catch { return false; } };
  // A notifier that cannot send now but keeps its messages (the Android app with a known phone that is not connected): switched on and saying so.
  const safeHolds = name => {
    try {
      const plugin = byName.get(name);
      return Boolean(plugin && typeof plugin.holds === 'function' && isEnabled(plugin.name, getOwner()) && plugin.holds(store(plugin.name).read(getOwner())) === true);
    } catch { return false; }
  };
  const localSeen = name => { try { const plugin = byName.get(name); return plugin && typeof plugin.lastSeen === 'function' ? Number(plugin.lastSeen()) || 0 : 0; } catch { return 0; } };
  // A notifier that can send now, here or through a linked device (relay.canReach: Telegram's sender is looked up when the time comes, so it always counts;
  // the Android app counts when this engine or a linked one has an app connected, as far as it is known). Not this: nothing is recorded for it at all.
  const reachable = name => safeReady(name) || safeHolds(name) || Boolean(relay && (relay.handles(name) || broadcasts(name)) && (typeof relay.canReach !== 'function' || relay.canReach(name)));
  function localReady(name) {
    const plugin = byName.get(name);
    if (!plugin) return false;
    const owner = getOwner();
    if (!isEnabled(plugin.name, owner)) return false;
    if (typeof plugin.ready === 'function') return plugin.ready(store(plugin.name).read(owner)) === true;
    return requiredSet(schemaOf(plugin.name), readSettings(plugin.name, owner).values);
  }
  // The sender side of a relayed delivery: the item, mode and reason as the origin decided them. The sender's own rate limits apply, and the
  // dedupe key holds the origin's instance id (two devices may have items with the same id). Quiet hours and the foreground rule were the origin's.
  async function acceptRelay({ notifier, mode, reason, item, link, origin }) {
    const plugin = byName.get(notifier);
    if (!plugin) throw new NotifyError('Unknown notifier', 404);
    const owner = getOwner();
    const base = { notifier: plugin.name, item_id: item.id, status: item.status, mode, origin: origin.name };
    if (!isEnabled(plugin.name, owner)) { remember({ ...base, outcome: 'skipped', detail: 'turned off' }); return { outcome: 'skipped', detail: 'turned off' }; }
    const key = `${plugin.name}:${origin.instance_id}:${item.id}:${item.status}`;
    if (sentAt.has(key) && now() - sentAt.get(key) < DEDUPE_MS) { remember({ ...base, outcome: 'duplicate' }); return { outcome: 'duplicate' }; }
    sentAt.set(key, now());
    const entry = await deliver({ plugin, owner, rules: getRules(owner), item, previous: null, mode, reason, origin, link });
    return { outcome: entry.outcome, ...(entry.detail ? { detail: String(entry.detail).slice(0, 200) } : {}) };
  }
  // The Settings test of a linked device, sent here: the sample card with "From <device>". Answers { ok, outcome?, message }, never a secret.
  async function relayTest({ notifier, kind, origin }) {
    const plugin = byName.get(notifier);
    if (!plugin) throw new NotifyError('Unknown notifier', 404);
    const owner = getOwner();
    if (!isEnabled(plugin.name, owner)) return { ok: false, message: 'The plugin is turned off' };
    const config = store(plugin.name).read(owner);
    if (typeof plugin.ready === 'function' && !plugin.ready(config)) return { ok: false, message: 'The plugin is not set up yet' };
    const secrets = secretsOf(plugin.name, owner);
    const base = getRules(owner).publicUrl;
    try {
      const result = await plugin.test(config, { kind, link: base ? `${base}/` : '', values: effectiveValues(schemaOf(plugin.name), readSettings(plugin.name, owner).values), owner, origin: { name: origin.name }, log: (level, message) => log(level, `${plugin.name}: ${message}`) });
      const ok = !(result && result.ok === false);
      log(ok ? 'info' : 'warn', `${plugin.name}: test from ${origin.name} ${ok ? 'sent' : 'failed'}`);
      return { ok, ...(result && typeof result.outcome === 'string' ? { outcome: result.outcome.slice(0, 40) } : {}), message: result && typeof result.message === 'string' ? scrubSecrets(result.message.slice(0, 300), secrets) : (ok ? 'Test sent' : 'Test failed') };
    } catch (error) {
      const message = scrubSecrets(safeError(error), secrets);
      log('warn', `${plugin.name}: test from ${origin.name} failed: ${message}`);
      return { ok: false, message };
    }
  }
  // A test on a device that is not the sender goes through the sender. null: this device sends (or nobody does), so the test runs here.
  async function testThroughSender(name, kind) {
    if (!relay || !relay.handles(name)) return null;
    let target = null;
    try { target = await relay.target(name); } catch { target = null; }
    if (!target) return null;
    try {
      const answer = await relay.sendTest(target.peer, { notifier: name, kind });
      return { ok: answer.ok, outcome: answer.outcome, message: answer.message || (answer.ok ? 'Test sent' : 'Test failed'), via: target.name };
    } catch (failure) {
      const message = failure && failure.offline ? 'The sender device is offline; try again when it is online' : failure && failure.code === 'NOT_SENDER' ? 'The sender device has changed; try again' : 'The sender device could not send the test';
      log('warn', `${name}: test through ${target.name} failed: ${failure && failure.code ? failure.code : 'RELAY_FAILED'}`);
      return { ok: false, message, via: target.name };
    }
  }
  const relayView = name => { if (!relay) return null; try { return relay.view(name); } catch { return null; } };

  // ---- Direct messages (tcli notify, routes/tcli-notify.js) ----
  // A free-form message of an agent session through every selected notifier whose plugin exports `direct: true`. Per notifier: switched off or not
  // set up is `skipped`, quiet hours `quiet_hours`, the same title + text within 60 s `duplicate`, over the hourly message limit `rate_limited`
  // (the same allow() as item messages, so both count against one limit); else it is sent here, or relayed to the linked Telegram sender (that
  // device applies its own limit; quiet hours and dedupe were decided here). Logged in the recent list with item_id null and kind 'direct'.
  // A relay that fails is not tried again: the command that asked reports the result at once.
  const directSent = new Map(); // `${notifier}:${sha256 of title + text}` -> time
  const directKey = (name, message) => `${name}:${crypto.createHash('sha256').update(`${message.title}\n${message.text}`).digest('hex')}`;
  const directPlugins = () => notifiers.filter(plugin => plugin.direct === true);
  const directBase = (plugin, extra = {}) => ({ notifier: plugin.name, item_id: null, kind: 'direct', mode: 'message', ...extra });
  // Where one notifier would send now: switched on, the linked sender (Telegram on a device that is not the sender), and whether it can send.
  async function directRoute(plugin, owner) {
    const enabled = isEnabled(plugin.name, owner);
    let target = null;
    if (enabled && relay && relay.handles(plugin.name)) {
      try { target = await relay.target(plugin.name, { holders: true }); } catch (error) { log('warn', `${plugin.name}: the sender is not known: ${safeError(error)}`); }
    }
    let ready = Boolean(target && !target.holds);
    if (enabled && !target) {
      try {
        ready = typeof plugin.ready === 'function' ? plugin.ready(store(plugin.name).read(owner)) === true : requiredSet(schemaOf(plugin.name), readSettings(plugin.name, owner).values);
      } catch { ready = false; }
    }
    // Not ready, but the message would be kept (here, or by the linked device that was chosen).
    const holds = Boolean(target && target.holds) || (enabled && !target && !ready && safeHolds(plugin.name));
    // The desktop window: this device's own, and those of the linked devices.
    const here = ready;
    const others = enabled && broadcasts(plugin.name) ? await linkedWindows(plugin.name) : [];
    return { plugin, enabled, target, here, others, holds, ready: here || others.some(other => other.ready) };
  }
  // Sends on this device (also for a direct message relayed here: `origin`). The plugin gets { reason: 'direct', mode: 'message', item: null, message }.
  // `message.keep` (only when true, `tcli notify --keep`): the message stays until it is closed; a plugin it means nothing to ignores it.
  const wireMessage = message => ({
    title: message.title, text: message.text, from: message.from, ...(message.keep === true ? { keep: true } : {}),
    ...(message.level ? { level: message.level } : {}), ...(message.quiet === true ? { quiet: true } : {}),
  });
  // A quiet delivery interrupts nothing, so it does not count against the hourly message limit.
  const counted = (name, rules, message) => message.quiet === true || allow(name, 'message', rules);
  async function directLocal({ plugin, owner, rules, message, origin = null }) {
    const base = directBase(plugin, origin ? { origin: origin.name } : {});
    const config = store(plugin.name).read(owner);
    if (typeof plugin.ready === 'function' && !plugin.ready(config) && !safeHolds(plugin.name)) return remember({ ...base, outcome: 'skipped', detail: 'not set up' });
    if (!counted(plugin.name, rules, message)) return remember({ ...base, outcome: 'rate_limited' });
    try {
      const result = await plugin.notify({
        reason: 'direct', mode: 'message', item: null, message: wireMessage(message), link: message.link || '',
        config, values: effectiveValues(schemaOf(plugin.name), readSettings(plugin.name, owner).values), log: (level, text) => log(level, `${plugin.name}: ${text}`),
        origin: origin ? { name: origin.name } : null, owner,
      });
      // What the plugin says happened (the Android app: skipped, the app is older); one that says nothing has sent it.
      const outcome = result && typeof result.outcome === 'string' && result.outcome ? result.outcome.slice(0, 40) : 'sent';
      const detail = result && typeof result.detail === 'string' ? scrubSecrets(result.detail.slice(0, 300), secretsOf(plugin.name, owner)) : '';
      return remember({ ...base, outcome, ...(detail ? { detail } : {}) });
    } catch (error) {
      return remember({ ...base, outcome: 'error', detail: scrubSecrets(safeError(error), secretsOf(plugin.name, owner)) });
    }
  }
  async function directRelay({ plugin, message, target }) {
    const base = directBase(plugin, { via: target.name });
    const payload = { notifier: plugin.name, mode: 'message', reason: 'direct', message: wireMessage(message), link: message.link || '' };
    try {
      const answer = await relay.send(target.peer, payload);
      if (answer.outcome === 'error') return remember({ ...base, outcome: 'relay_failed', detail: answer.detail || 'the sender could not send' });
      if (answer.outcome === 'held') return remember({ ...base, outcome: 'held', ...(answer.detail ? { detail: answer.detail } : {}) });
      // The Android app's engine says why it showed nothing (the app is older): the reason is kept, not only "skipped".
      if (plugin.name === 'android' && answer.outcome === 'skipped' && answer.detail) return remember({ ...base, outcome: 'skipped', detail: answer.detail });
      return remember({ ...base, outcome: 'relayed', detail: answer.outcome });
    } catch (failure) {
      const offline = Boolean(failure && failure.offline);
      const code = failure && failure.code ? failure.code : 'RELAY_FAILED';
      // A sender of a version before direct messages refuses the reason.
      const older = !offline && failure && failure.statusCode === 400 && code === 'INVALID_REASON';
      return remember({ ...base, outcome: offline ? 'relay_offline' : 'relay_failed', detail: older ? 'The sender device needs a T-Agent update' : code });
    }
  }
  async function directEverywhere({ route, owner, rules, message }) {
    const { plugin, here, others } = route;
    const send = () => relay.broadcast(others, { notifier: plugin.name, mode: 'message', reason: 'direct', message: wireMessage(message), link: message.link || '' });
    if (here) {
      const entry = await directLocal({ plugin, owner, rules, message });
      if (entry.outcome !== 'rate_limited') alsoOn(entry, await send());
      return entry;
    }
    const base = directBase(plugin);
    if (!counted(plugin.name, rules, message)) return remember({ ...base, outcome: 'rate_limited' });
    const names = await send();
    return remember(names.length ? { ...base, outcome: 'relayed', detail: 'sent', via: names.join(', ') } : { ...base, outcome: 'skipped', detail: 'not set up' });
  }
  async function directOne({ route, owner, rules, message: given, quiet, hush, named }) {
    const { plugin } = route;
    const base = directBase(plugin);
    if (!route.enabled) return remember({ ...base, outcome: 'skipped', detail: 'turned off' });
    if (!route.ready && !route.holds) return remember({ ...base, outcome: 'skipped', detail: 'not set up' });
    if (quiet) return remember({ ...base, outcome: 'quiet_hours' });
    // A quiet update: a notifier that can take it without interrupting (the window, the app) gets it quiet and without `keep`; another one gets
    // nothing, unless the command named it.
    let message = given;
    if (hush && plugin.quiet === true) { const { keep: _keep, ...rest } = given; message = { ...rest, quiet: true }; }
    else if (hush && !named) return remember({ ...base, outcome: 'skipped', detail: 'quiet update' });
    const key = directKey(plugin.name, message);
    if (directSent.has(key) && now() - directSent.get(key) < DIRECT_DEDUPE_MS) return remember({ ...base, outcome: 'duplicate' });
    directSent.set(key, now()); // before the send, so the same message sent twice at once goes out once
    let entry;
    if (route.target) entry = await directRelay({ plugin, message, target: route.target });
    else entry = route.others.length ? await directEverywhere({ route, owner, rules, message }) : await directLocal({ plugin, owner, rules, message });
    const delivered = ['sent', 'held'].includes(entry.outcome) || (entry.outcome === 'relayed' && ['sent', 'held'].includes(entry.detail)) || Boolean(entry.also_on);
    if (!delivered) directSent.delete(key); // what was not sent may be sent again at once
    return entry;
  }
  const directAnswer = entry => ({ notifier: entry.notifier, outcome: entry.outcome, ...(entry.detail ? { detail: String(entry.detail).slice(0, 300) } : {}), ...(entry.via ? { via: entry.via } : {}), ...(entry.also_on ? { also_on: entry.also_on } : {}) });
  // Keeps a direct message in the updates; its result line, or null when it could not be kept.
  async function keepUpdate(message, sender) {
    try {
      const { outcome } = await updates.add({ title: message.title, text: message.text, link: message.link, level: message.level, sender: { ...sender, name: message.from } });
      return { notifier: 'updates', outcome };
    } catch (error) {
      log('warn', `the update was not kept: ${safeError(error)}`);
      return null;
    }
  }
  // { owner, title, text, from, link, via, keep, level, sender } -> { level, quiet, results: [{ notifier, outcome, detail?, via?, also_on? }] }, the
  // first result being { notifier: 'updates', outcome: 'kept' | 'duplicate' | 'error' }. `level`: 'update' (default) or 'urgent'. `sender`:
  // { instance_id, engine_name, task_id, terminal_id }, engine-neutral. Throws NotifyError with `code`: 400 for bad input, 403
  // NOTIFY_AGENT_ACCESS_OFF when the rules switch agent messages off, 409 NOTIFY_NOT_CONFIGURED when it could not be kept and nothing can send.
  async function sendDirect({ owner = getOwner(), title, text, from, link, via, keep, level = 'update', sender = {} } = {}) {
    if (!LEVELS.includes(level)) throw directError('VALIDATION_FAILED', 'The level must be update or urgent');
    const message = { ...normalizeDirect({ title, text, from, link }), level, ...(keep === true ? { keep: true } : {}) };
    const chosen = selectVia(via);
    const rules = getRules(owner);
    if (rules.agentMessages === false) throw directError('NOTIFY_AGENT_ACCESS_OFF', 'Agent messages are turned off in Settings → T-Attention → Rules for all notifiers', 403);
    const hush = level === 'update' && rules.updates !== 'bubble';
    const stored = await keepUpdate(message, sender);
    const routes = await Promise.all(directPlugins().filter(plugin => !chosen || chosen.has(plugin.name)).map(plugin => directRoute(plugin, owner)));
    if (!stored && !routes.some(route => route.ready || route.holds)) throw directError('NOTIFY_NOT_CONFIGURED', 'No notifier can send messages. Set up Telegram or email in Settings → T-Attention', 409);
    for (const [key, at] of directSent) if (now() - at >= DIRECT_DEDUPE_MS) directSent.delete(key);
    const quiet = inQuietHours(rules.quietHours, new Date(now()));
    const entries = await Promise.all(routes.map(route => directOne({ route, owner, rules, message, quiet, hush, named: Boolean(chosen) })));
    return { level, quiet: hush, results: [stored || { notifier: 'updates', outcome: 'error', detail: 'the update could not be kept' }, ...entries.map(directAnswer)] };
  }
  // The sender side of a relayed direct message (services/attention-relay.js): its own switch, readiness and rate limit; no quiet hours or dedupe.
  async function acceptRelayDirect({ notifier, message, link, origin }) {
    const plugin = byName.get(notifier);
    if (!plugin || plugin.direct !== true) throw new NotifyError('Unknown notifier', 404);
    const owner = getOwner();
    if (!isEnabled(plugin.name, owner)) { remember({ ...directBase(plugin, { origin: origin.name }), outcome: 'skipped', detail: 'turned off' }); return { outcome: 'skipped', detail: 'turned off' }; }
    const entry = await directLocal({ plugin, owner, rules: getRules(owner), message: { ...message, link: link || '' }, origin });
    return { outcome: entry.outcome, ...(entry.detail ? { detail: String(entry.detail).slice(0, 200) } : {}) };
  }
  // GET /api/tcli/notify/status: the switch, quiet hours now, and each notifier that can send direct messages.
  async function directStatus(owner = getOwner()) {
    const rules = getRules(owner);
    const routes = await Promise.all(directPlugins().map(plugin => directRoute(plugin, owner)));
    const quiet = rules.quietHours;
    return {
      agentMessages: rules.agentMessages !== false,
      updates: rules.updates === 'bubble' ? 'bubble' : 'quiet',
      quietHours: { enabled: Boolean(quiet.enabled), start: quiet.start, end: quiet.end, timeZone: quiet.timeZone || '', active: inQuietHours(quiet, new Date(now())) },
      notifiers: routes.map(route => ({ name: route.plugin.name, label: route.plugin.label || route.plugin.name, enabled: route.enabled, ready: route.ready, ...(route.holds && !route.ready ? { holds: true } : {}), ...(route.target ? { via: route.target.name } : !route.here && route.ready ? { via: route.others.filter(other => other.ready).map(other => other.name).join(', ') } : {}) })),
    };
  }

  // Browser API (session only, same origin): /api/attention-notify/...
  function createRouter(routerOptions = {}) {
    const router = express.Router();
    router.use(routerOptions.clientOrigin || require('../middleware/client-origin'), routerOptions.requireAuth || require('../middleware/auth'), express.json({ limit: '16kb' }));
    const owner = req => req.session.user.login;
    const view = who => ({
      rules: getRules(who),
      statuses: STATUSES,
      modes: MODES,
      subscribed: Boolean(unsubscribe),
      notifiers: notifiers.map(plugin => ({
        name: plugin.name, label: plugin.label || plugin.name, configFields: plugin.configFields || [], modes: modesOf(plugin.name),
        status: typeof plugin.status === 'function' ? plugin.status(store(plugin.name).read(who), who) : {},
      })),
      recent: recent.slice(0, 20),
      // The single Telegram sender of the linked devices (null without services/attention-relay.js).
      relay: relayView('telegram'),
    });
    router.get('/config', (req, res) => res.json(view(owner(req))));
    router.put('/config', (req, res) => { saveRules(owner(req), req.body); res.json(view(owner(req))); });
    // The sender switch and a test through the sender (services/attention-relay.js). Before the plugin routes: `relay` is no plugin name.
    const needRelay = () => { if (!relay) throw new NotifyError('Linked devices are not available', 404); return relay; };
    router.get('/relay', (req, res, next) => { try { needRelay(); res.json(relayView('telegram')); } catch (error) { next(error); } });
    router.put('/relay/sender', async (req, res, next) => {
      try {
        if (!req.body || req.body.use !== 'self') throw new NotifyError('Invalid request');
        const result = await needRelay().useThisDevice();
        res.json({ ...result, relay: relayView('telegram') });
      } catch (error) { next(error); }
    });
    router.post('/relay/test', async (req, res, next) => {
      try {
        needRelay();
        const kind = req.body && req.body.kind === 'call' ? 'call' : 'message';
        const result = await testThroughSender('telegram', kind);
        if (!result) throw new NotifyError('This device sends Telegram notifications itself', 409);
        if (!result.ok) throw new NotifyError(result.message, 502);
        res.json({ ok: true, outcome: result.outcome, via: result.via });
      } catch (error) { next(error); }
    });
    // A plugin may add its own endpoints (for Telegram: the login steps) under /api/attention-notify/<name>/. The sub-router of a plugin is
    // made on its first request and looked up by name on every request, so a reloaded or removed plugin is served by its current object.
    const subs = new WeakMap();
    const subFor = plugin => {
      if (subs.has(plugin)) return subs.get(plugin);
      const sub = express.Router();
      if (typeof plugin.routes === 'function') plugin.routes(sub, { store: store(plugin.name), owner, NotifyError, log: (level, message) => log(level, `${plugin.name}: ${message}`) });
      sub.post('/test', async (req, res, next) => {
        try {
          const kind = req.body && req.body.kind === 'call' ? 'call' : 'message';
          // Not the sender: the test goes through the device that sends (this one may be logged in, but must not use Telegram).
          const relayed = await testThroughSender(plugin.name, kind);
          if (relayed) {
            if (!relayed.ok) throw new NotifyError(relayed.message, 502);
            return res.json({ ok: true, outcome: relayed.outcome, via: relayed.via });
          }
          const base = getRules(owner(req)).publicUrl;
          res.json(await plugin.test(store(plugin.name).read(owner(req)), { kind, link: base ? `${base}/` : '', owner: owner(req) }));
        } catch (error) { next(error); }
      });
      subs.set(plugin, sub);
      return sub;
    };
    router.use('/:plugin', (req, res, next) => {
      const plugin = byName.get(req.params.plugin);
      return plugin ? subFor(plugin)(req, res, next) : next();
    });
    router.use((error, req, res, next) => {
      if (res.headersSent) return next(error);
      if (error instanceof NotifyError || (error && error.name === 'NotifyError')) return res.status(error.statusCode || 400).json({ error: error.message });
      log('warn', `request failed: ${safeError(error)}`);
      return res.status(500).json({ error: 'Notifications are temporarily unavailable' });
    });
    return router;
  }

  return {
    handle, listener, createRouter, getRules, saveRules, notifiers, overview, defaultOwner: () => getOwner(),
    getPluginConfig, savePluginConfig, testPlugin, isEnabled, reload, purgePlugin, localReady, localHolds: safeHolds, localSeen, acceptRelay, relayTest, sendDirect, acceptRelayDirect, directStatus,
    setRelay(value) { relay = value || null; },
    has: name => byName.has(name),
    rules: owner => getRules(owner),
    recent: () => recent.slice(),
    pendingCount: () => [...pending.values()].reduce((sum, map) => sum + map.size, 0),
    stop() {
      if (unsubscribe) unsubscribe();
      for (const id of [...pending.keys()]) cancel(id);
      for (const plugin of notifiers) if (typeof plugin.close === 'function') { try { plugin.close(); } catch { /* closing is best effort */ } }
    },
  };
}

// The wire-up for server.js: subscribes to services/attention.js when it exists (a no-op subscription otherwise) and returns the service with its router.
function start(options) {
  let onChange = options.onChange;
  if (onChange === undefined) {
    try {
      const attention = require('./attention');
      onChange = typeof attention.onChange === 'function' ? attention.onChange.bind(attention) : null;
      if (options.getItem === undefined && typeof attention.defaultService === 'function') {
        const service = attention.defaultService();
        options = { ...options, getItem: id => service.get(id) };
      }
    } catch (error) {
      if (error.code !== 'MODULE_NOT_FOUND' || !/Cannot find module '\.\/attention'/.test(String(error.message))) throw error;
      onChange = null;
    }
  }
  return createAttentionNotify({ ...options, onChange });
}

// ---- Settings sync across linked devices (services/settings-sync.js) ----
// Two groups: the rules (attention-notify:<owner>, as stored), and the manifest settings with the switch of every notifier plugin except Telegram
// ({ <plugin>: { enabled, values } } from attention-plugin:<plugin>:<owner>, secrets included; the sync sends them encrypted). A plugin's own store
// (attention-notify:<plugin>:<owner>) holds its runtime state and is never synced, and Telegram keeps all of its settings per device.
const SYNC_RULES = 'notify-rules';
const SYNC_PLUGINS = 'notifier-plugins';
const UNSYNCED_PLUGIN = 'telegram';
const PLUGIN_NAME = /^[a-z0-9][a-z0-9-]{0,40}$/;
const exportRulesForSync = ({ db, sessionSecret }, owner) => syncStore.readState(db, `attention-notify:${owner}`, sessionSecret);
const importRulesFromSync = ({ db, sessionSecret }, owner, value) => syncStore.writeState(db, `attention-notify:${owner}`, syncStore.objectOrNull(value), sessionSecret);
// The plugins whose manifest settings are stored for this owner, Telegram left out.
function storedPluginNames(db, owner) {
  const suffix = `:${owner}`;
  return db.prepare("SELECT key FROM system_state WHERE key LIKE 'attention-plugin:%'").all().map(row => row.key)
    .filter(key => key.endsWith(suffix)).map(key => key.slice('attention-plugin:'.length, key.length - suffix.length))
    .filter(name => PLUGIN_NAME.test(name) && name !== UNSYNCED_PLUGIN).sort();
}
function exportPluginsForSync({ db, sessionSecret }, owner) {
  const plugins = {};
  for (const name of storedPluginNames(db, owner)) {
    const stored = syncStore.readState(db, `attention-plugin:${name}:${owner}`, sessionSecret);
    if (syncStore.isPlainObject(stored)) plugins[name] = { enabled: stored.enabled !== false, values: syncStore.isPlainObject(stored.values) ? stored.values : {} };
  }
  return Object.keys(plugins).length ? plugins : null;
}
function importPluginsFromSync({ db, sessionSecret }, owner, value) {
  const given = syncStore.objectOrNull(value) || {};
  const invalid = () => Object.assign(new Error('INVALID_SYNC_VALUE'), { statusCode: 400 });
  for (const [name, settings] of Object.entries(given)) {
    if (!PLUGIN_NAME.test(name) || !syncStore.isPlainObject(settings) || typeof settings.enabled !== 'boolean' || !syncStore.isPlainObject(settings.values)) throw invalid();
  }
  db.transaction(() => {
    for (const name of storedPluginNames(db, owner)) if (!Object.hasOwn(given, name)) syncStore.writeState(db, `attention-plugin:${name}:${owner}`, null);
    for (const [name, settings] of Object.entries(given)) {
      if (name === UNSYNCED_PLUGIN) continue;
      syncStore.writeState(db, `attention-plugin:${name}:${owner}`, { enabled: settings.enabled, values: settings.values }, sessionSecret);
    }
  })();
}

module.exports = {
  SYNC_RULES, SYNC_PLUGINS, exportRulesForSync, importRulesFromSync, exportPluginsForSync, importPluginsFromSync,
  start, createAttentionNotify, loadNotifiers, scanNotifiers, scanNotifierFolders, dropRequireCache, normalizeRules,
  validateConfigSchema, normalizeConfigValues, fieldShown, effectiveValues, publicValues, scrubSecrets, checkManifest, CONFIG_TYPES, inQuietHours, absoluteLink, defaultRules, NotifyError, STATUSES, MODES, DEDUPE_MS,
  normalizeDirect, DIRECT_LIMITS, DIRECT_DEDUPE_MS,
};

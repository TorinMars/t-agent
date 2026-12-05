// The passkeys of Settings → Account and security (Passkeys.jsx; "The page" in docs/design/passkey-login.md): the requests to the server, in one place,
// and the words of a row. No React. `request(method, url, body)` is common.jsx `api` (passed in, so the unit test needs no fetch); `credentials` is
// `navigator.credentials`; `t` translates.
import { creationOptions, creationResult } from './passkey-codec.mjs';

// The passkey routes are part of the login router (routes/auth.js), mounted at /auth like GET /auth/me.
export const PASSKEYS = '/auth/passkeys';
const one = id => `${PASSKEYS}/${encodeURIComponent(id)}`;

// GET -> { passkeys: [{ id, name, rp_id, created_at, last_used_at, backed_up }], usable, rp_id | reason }; PATCH and DELETE answer the same list.
// 409 PASSKEY_NO_LOGIN in local or unset access mode (no login: the card is not drawn).
export const listPasskeys = request => request('GET', PASSKEYS);
export const renamePasskey = (request, id, name) => request('PATCH', one(id), { name });
export const removePasskey = (request, id) => request('DELETE', one(id));

// Add a passkey: options from the server, the browser's sheet, then the server checks the answer and keeps it. Resolves to { passkey }; rejects with
// the browser's error (NotAllowedError when the person closed the sheet) or the server's.
export async function addPasskey(request, credentials, name) {
  const options = await request('POST', `${PASSKEYS}/register/options`, {});
  const credential = await credentials.create({ publicKey: creationOptions(options) });
  if (!credential) { const error = new Error('NotAllowedError'); error.name = 'NotAllowedError'; throw error; }
  const body = { credential: creationResult(credential) };
  if (name) body.name = name;
  return request('POST', `${PASSKEYS}/register/verify`, body);
}

// A time of the server (ms or seconds since 1970, ISO text, or SQLite's "YYYY-MM-DD HH:MM:SS" in UTC) as ms, or NaN.
export function timeOf(value) {
  if (value === null || value === undefined || value === '') return NaN;
  if (typeof value === 'number') return value < 1e11 ? value * 1000 : value;
  const text = String(value).trim();
  if (/^\d+$/.test(text)) return timeOf(Number(text));
  const sqlite = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(text);
  return Date.parse(sqlite ? `${text.replace(' ', 'T')}Z` : text);
}

const pad = n => String(n).padStart(2, '0');
const monthDay = at => { const d = new Date(at); return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const DAY = 86400000;

// "Used just now", "Used 5 min ago", "Used 3 h ago", "Used 2 days ago" within a week, "Used on 11-02" after that; "Never used".
export function usedText(at, { now = Date.now(), t = text => text } = {}) {
  const time = timeOf(at);
  if (!Number.isFinite(time)) return t('Never used');
  const minutes = Math.max(0, Math.round((now - time) / 60000));
  if (minutes < 1) return t('Used just now');
  if (minutes < 60) return t(`Used ${minutes} min ago`);
  if (minutes < 1440) return t(`Used ${Math.round(minutes / 60)} h ago`);
  if (now - time < 7 * DAY) return t(`Used ${Math.round(minutes / 1440)} days ago`);
  return t(`Used on ${monthDay(time)}`);
}

// The line under a passkey's name: "Added 11-30 · Used 3 h ago".
export function passkeyLine(passkey, options = {}) {
  const t = options.t || (text => text);
  const added = timeOf(passkey && passkey.created_at);
  return [Number.isFinite(added) ? t(`Added ${monthDay(added)}`) : '', usedText(passkey && passkey.last_used_at, options)].filter(Boolean).join(' · ');
}

// A name is one line of at most 60 characters ('' keeps the server's name for it).
export const nameProblem = name => (name.length > 60 || /[\r\n]/.test(name) ? 'A passkey name is one line of at most 60 characters.' : '');

// The error codes of the passkey routes in words (common.jsx `errorText` would show the bare code in English; the Chinese page also has the codes in
// public/js/i18n-zh-server.js). PASSKEY_UNAVAILABLE carries the server's own `reason`. '' for any other error.
const ERRORS = {
  PASSKEY_UNAVAILABLE: 'Passkeys cannot be used at this address.',
  PASSKEY_INVALID: 'The passkey could not be checked. Try again.',
  PASSKEY_LIMIT: 'There are already 10 passkeys. Remove one first.',
  PASSKEY_EXISTS: 'This passkey was already added.',
  PASSKEY_NOT_FOUND: 'This passkey is no longer there.',
  PASSKEY_NAME_INVALID: 'A passkey name is one line of 1 to 60 characters.',
};
export function passkeyErrorText(error) {
  const code = error && error.message;
  if (code === 'PASSKEY_UNAVAILABLE' && error.data && typeof error.data.reason === 'string' && error.data.reason) return error.data.reason;
  return Object.hasOwn(ERRORS, code) ? ERRORS[code] : '';
}
export const noLogin = error => Boolean(error && error.message === 'PASSKEY_NO_LOGIN');

// The passkeys of Settings → Account and security (Passkeys.jsx; "The page" in docs/design/passkey-login.md): the requests to the server, in one place,
// and the words of a row. No React. `request(method, url, body)` is common.jsx `api` (passed in, so the unit test needs no fetch); `credentials` is
// `navigator.credentials`; `t` translates.
import { dayWords, sinceWords, timeOf } from './ago.mjs';
import { creationOptions, creationResult } from './passkey-codec.mjs';

export { timeOf };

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

// The line under a passkey's name: "Added Nov 30 · used 3 h ago", or "never used".
export function passkeyLine(passkey, { now = Date.now(), t = text => text, locale = 'en-US' } = {}) {
  const added = timeOf(passkey && passkey.created_at);
  const used = timeOf(passkey && passkey.last_used_at);
  const since = Number.isFinite(used) ? sinceWords(used, t, { now, locale }) : '';
  if (!Number.isFinite(added)) return since ? t('last used {1}').replace('{1}', since) : t('never used');
  const day = dayWords(added, { now, locale });
  return (since ? t('Added {1} · used {2}').replace('{2}', since) : t('Added {1} · never used')).replace('{1}', day);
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

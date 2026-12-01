// "Sign in faster next time" ("A passkey after a code sign-in" in docs/design/passkey-login.md): after a sign-in with an authenticator code, a browser that can
// use passkeys on this address and has none yet is offered one, once per browser, in a notice whose action opens Settings at the Passkeys card.
// The login page (public/js/auth.js) leaves the one-time marker `ta-code-login` (session storage, this tab) after a code sign-in, never after a passkey, a
// recovery code or a hand-over; the page reads and removes it at start. `ta-passkey-hint-shown` (this browser) keeps the hint from coming again.
import { supported } from './passkey-codec.mjs';
import { listPasskeys } from './passkeys.mjs';

export const MARKER_KEY = 'ta-code-login';
export const SHOWN_KEY = 'ta-passkey-hint-shown';
export const HINT_TEXT = 'Sign in faster next time';
export const HINT_ACTION = 'Add a passkey';

// Whether to show the hint: the marker was there, it was not shown on this browser before, WebAuthn is available, the address is one a passkey works on
// (`listing.usable`: https or localhost, a host name that can be an rp id) and no passkey exists for it yet.
export function shouldOffer({ marker, shown, canUse, listing }) {
  if (!marker || shown || !canUse) return false;
  return Boolean(listing && listing.usable === true && Array.isArray(listing.passkeys) && listing.passkeys.length === 0);
}

// `ui`: the page's store; `keys`: { get, set } of the browser-storage door (local-keys.mjs: get(key, area), set(key, value, area)).
export async function offerPasskey({ ui, keys, request, win = window }) {
  const marker = keys.get(MARKER_KEY, 'session');
  if (!marker) return false;
  keys.set(MARKER_KEY, null, 'session'); // once: a reload does not offer it again
  if (keys.get(SHOWN_KEY, 'local') || !supported(win)) return false;
  let listing;
  try { listing = await listPasskeys(request); } catch { return false; } // no login (local access), or the server is away: no hint
  if (!shouldOffer({ marker, shown: false, canUse: true, listing })) return false;
  keys.set(SHOWN_KEY, '1', 'local');
  ui.notify(HINT_TEXT, 'info', { action: { label: HINT_ACTION, run: () => ui.actions.openSettings('passkeys') } });
  return true;
}

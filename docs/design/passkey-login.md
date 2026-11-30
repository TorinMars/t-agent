# Passkey login

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

## Passkey login

"Sign in with a passkey" (WebAuthn) sits beside the 6-digit authenticator code: either logs in, and the code stays the way back in (and the only way when no passkey works). Authenticator mode only; local access mode has no login and every passkey route answers `409 PASSKEY_NO_LOGIN` there.

- **Who adds them.** Passkeys are added, listed, renamed and removed only by a logged-in session (a code, a passkey or a hand-over login). Removing one needs nothing more: the code remains.
- **Bound to the address.** The RP ID is the host name of the page the person used, so a passkey made on `https://t01.example.com` works only there. Each engine keeps its own list in its own database, and one engine reached by two host names has a list per name (`rp_id` of each row; the login offers only the ones of the current host). Nothing is synced between engines. The origin is the one `middleware/client-origin.js` already trusts: the request's protocol (one trusted proxy hop, `trust proxy` 1) and its `Host`; a default port is dropped. An IP address, or plain http on anything but `localhost`, cannot use passkeys: the reason is "Passkeys need the https address of this computer".
- **The same login.** A passkey login is `clientAuth.authenticatePasskey` (services/client-auth.js) and then the same `saveLogin` as a code: a regenerated session with the same grant (owner, authenticator version, `authenticatedAt` now, so it counts as a recent verification, 30 days), bound to its device by the access log (`login_ok`, detail "With a passkey"). The failed-attempt limit is the code's own: 10 tries a quarter of an hour per address and 100 in all, passkey and code failures counted together, `429 AUTH_RATE_LIMITED` with `Retry-After: 900`; a success clears the address. A failed passkey is a `login_failed` in the access log. Replacing the authenticator (a new version) ends passkey sessions as it ends code sessions, but keeps the passkeys.
- **Hand-over.** A passkey session is an authenticator-mode login, so the "One login for linked engines" hand-over ([failover-and-one-login.md](failover-and-one-login.md)) is issued from it as from a code login. The receiving engine's own passkeys are separate.

### WebAuthn, without a library

`lib/webauthn.js` (node:crypto only): a CBOR decoder (definite lengths, depth 16, no indefinite items), the authenticator data (rpIdHash, flags UP 0x01, UV 0x04, BE 0x08, BS 0x10, AT 0x40, ED 0x80, signCount, attested credential data, extensions), COSE keys ES256 (-7, EC2 P-256), EdDSA (-8, OKP Ed25519) and RS256 (-257, RSA of at least 2048 bits) imported as JWK and kept as SPKI DER, and the signature check (ES256 DER signatures, PKCS#1 v1.5 for RS256).

- **Registration.** Attestation `none`: any `fmt` is accepted and the attestation statement is ignored, only the credential's public key is kept. Required: clientDataJSON `type` `webauthn.create`, the challenge, the origin; rpIdHash = SHA-256 of the RP ID; flags UP and UV (`userVerification: 'required'`) and AT; the credential id the page sends equals the attested one; a supported algorithm. `residentKey: 'required'`, so the login needs no user name. `user.id` is 16 bytes derived from the owner (not secret, the same for every passkey); `excludeCredentials` lists the stored ones.
- **Login.** `allowCredentials` empty (discoverable credentials). The credential is looked up by id (and must belong to the current RP ID); a `userHandle`, when sent, must be ours; clientDataJSON `webauthn.get`, challenge and origin; rpIdHash; UP and UV; the signature over `authenticatorData || SHA-256(clientDataJSON)`. The counter: when the stored and the received counters are both non-zero, the received one must be larger, or the login is refused and a warning is logged (the passkey's name and the two numbers, never an id, a challenge or a signature). Then `sign_count`, `last_used_at` and `backed_up` are updated. Authenticators that always send 0 (most synced passkeys) are accepted.
- **Challenges.** 32 random bytes, kept in the browser session (`session.passkeyChallenge`: purpose, challenge, RP ID, origin, expiry), 5 minutes, taken off the session at the first try whatever its result. A session made before the login only to hold a login challenge gets a 5-minute cookie lifetime.

### Storage

Table `client_passkeys`, created by `services/passkeys.js` (`CREATE TABLE IF NOT EXISTS`, as `client_auth` is; a new table only, so no schema generation change): `id` (base64url credential id, primary key), `owner_id`, `rp_id`, `public_key` (SPKI DER), `alg`, `sign_count`, `name`, `transports` (JSON list of the known transports), `backed_up` (the BS flag), `created_at`, `last_used_at` (milliseconds). At most 10 passkeys (`409 PASSKEY_LIMIT`). A new passkey is named after the browser that made it ("iPhone Safari", "Mac Chrome", "Windows Edge"; "Passkey" when nothing is known); a name is trimmed, 1 to 60 characters, no control characters (`400 PASSKEY_NAME_INVALID`). This machine's access data: not synced ("Other stores" in [server-state-keys.md](server-state-keys.md)).

### API

Mounted on the auth router (`/auth/...` once logged in, `<login path>/...` before the login; the router's origin rule applies, so a cross-site request is `403 CLIENT_ORIGIN_REQUIRED`). Errors are `{ error }` with an `AUTH_*` / `PASSKEY_*` code; the Chinese text is in `public/js/i18n-zh-server.js`. Base64url strings everywhere.

| Route | Who | Answer |
| --- | --- | --- |
| `GET <login path>/status` | anyone | adds `passkeys: { count, usable }`: the passkeys of the current host name (a count, never ids) and whether this address can use passkeys at all; `{ count: 0, usable: false }` outside authenticator mode. The login page shows the button when both are set. |
| `POST <login path>/passkey/login/options` `{}` | before the login | `{ publicKey: { challenge, rpId, timeout: 300000, userVerification: 'required', allowCredentials: [] } }`; `400 PASSKEY_UNAVAILABLE` (with `reason` when the address is unusable) when the address cannot use passkeys or has none: the page keeps the code form. |
| `POST <login path>/passkey/login/verify` `{ credential: { id, rawId, type, response: { clientDataJSON, authenticatorData, signature, userHandle } }, return_to? }` | before the login | `{ success: true, redirect }` as `POST /login`; `401 PASSKEY_INVALID`; `429 AUTH_RATE_LIMITED`. |
| `GET /auth/passkeys` | logged in | `{ passkeys: [{ id, name, rp_id, created_at, last_used_at, backed_up }], usable, rp_id \| reason }` (ISO times, `last_used_at` null until used). |
| `POST /auth/passkeys/register/options` `{}` | logged in | `{ publicKey: { rp: { id, name: 'T-Agent' }, user: { id, name: <engine name>, displayName: 'T-Agent (<engine name>)' }, challenge, pubKeyCredParams: [-7, -8, -257], authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' }, excludeCredentials, attestation: 'none', timeout: 300000 } }`; `409 PASSKEY_LIMIT`; `400 PASSKEY_UNAVAILABLE` with `reason`. |
| `POST /auth/passkeys/register/verify` `{ credential: { id, rawId, type, response: { clientDataJSON, attestationObject, transports? } }, name? }` | logged in | `{ passkey }`; `400 PASSKEY_INVALID` (the session stays logged in), `409 PASSKEY_EXISTS`, `409 PASSKEY_LIMIT`, `400 PASSKEY_NAME_INVALID`. |
| `PATCH /auth/passkeys/:id` `{ name }` | logged in | the list as `GET`; `404 PASSKEY_NOT_FOUND`, `400 PASSKEY_NAME_INVALID`. |
| `DELETE /auth/passkeys/:id` | logged in | the list as `GET`; `404 PASSKEY_NOT_FOUND`. |

Logged out, `/auth/...` is hidden by the login gate (404) and the managing routes on the login path answer `401 AUTH_REQUIRED`. `/v1/info` lists the capability `auth:passkey`; nothing about passkeys goes over `/v1`.

### Limits

- No attestation check: any authenticator that does user verification is accepted (by design for a single-user product).
- Adding a passkey needs a logged-in session, not a recent verification: a hand-over session can add one.
- A passkey made on one host name does not work on another name of the same engine, nor on a linked engine; each needs its own.
- Tests: `test/passkey.test.js` (a software authenticator with P-256, RSA and Ed25519 keys; registration and every refusal, login, counter, replay, expiry, the shared limit, the 10-passkey cap, rename and remove, logged-out and local mode, the hand-over after a passkey login) and the real-server wiring in `test/client-auth-http.test.js`.

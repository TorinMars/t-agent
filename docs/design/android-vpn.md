# Android VPN (the subscription and its profile)

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

> Code: `services/vpn.js`, `routes/vpn.js` (server), `scripts/h5-shell/Vpn.jsx` (the page's card), `lib/server-state-keys.js` (the three keys), `test/vpn.test.js`, `test/vpn-sync.test.js`, `scripts/test-h5-vpn-browser.cjs`. The Android side (the VPN service, the bundled core, the native screen) is **not built yet**: see "Not built yet".

## What this is

The T-Agent Android app is to get a VPN that runs the open-source mihomo core. The person enters the **subscription address** of a Clash profile once, in Settings on the page. T-Agent keeps the address encrypted on the server and shares it with every linked engine ("One experience on every device and engine" in AGENTS.md); each engine fetches the profile itself; the phone gets the profile from its engine, so the phone never needs the address and the provider never sees the phone's engine address.

Decisions made with the owner (2026-12-09):

- **Separate process, not linked.** mihomo is GPL-3.0. The official prebuilt Android executable is shipped unmodified and runs as its own process; it is not linked into the app (no gomobile, cgo or JNI binding). T-Agent's own code keeps its own terms. (Not built yet.)
- **The profile goes through T-Agent's settings sync**, not through a file the person copies to the phone.
- **A native, minimal screen** on the phone. (Not built yet.)

## The setting `vpn:<owner>`

A shared setting in `system_state`, encrypted with the session secret like `translator:<owner>` (`lib/token-crypto.js`): `{ subscription_url, update_hours, apps }`. `update_hours` is 6, 12, 24 (the default), 48, or 0 for manual updates; anything else is refused (`VPN_HOURS_INVALID`). The address must be `http:` or `https:` (`VPN_URL_INVALID`), at most 2048 characters, without spaces.

Settings sync group `vpn` (`SCOPES`, `defaultRegistry` in `services/settings-sync.js`): `secret: true` (it travels only inside the encrypted envelope; the test reads the wire and finds no address), **not** `core`. Choice: the address is a credential the person types, which would make it a core group, but a core group is written only on the main engine (`lib/main-settings-routes.js`, the page's `main-engine.mjs`, the lock of the card). That machinery is a lot for one field and the newest edit winning is enough here, so `vpn` is edited on any engine and the newer value wins as a whole (the same rule as the plain groups). Change it to `core` if the owner wants the main-engine rule. A value from a peer is checked like a local save (`importFromSync`); a bad one is refused (`INVALID_SYNC_VALUE`); `null` (the subscription was cleared) clears the address and the cached profile. An engine that receives a new address fetches the profile on its own.

## The apps the VPN carries

Part of the same shared value: `apps: { mode: 'all' | 'allow' | 'deny', packages: [name] }` (every app; only the listed apps; every app except the listed ones). Package names only (`^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$`, at most 255 characters), at most 500, kept sorted without repeats; anything else is `VPN_APPS_INVALID`. It is chosen on the phone (the picker of the VPN screen) and sent to the engine, so every device and phone has the same choice ("One experience on every device and engine" in AGENTS.md): `GET` and `PUT` (or `POST`: the app has no PATCH) `/api/android-app/vpn-apps` with the login cookie (`createVpnAppsRouter` in `routes/vpn.js`, behind the login gate). The page card shows only `apps: { mode, count }` of `GET /api/vpn/config`, read-only. The row exists while there is an address or a choice other than the default, so clearing the address keeps the apps; a clear from a peer clears both. T-Agent's own package is never in the list by rule: the phone keeps it outside the tunnel (see the phone side).

## The profile (engine side)

`services/vpn.js` `refresh`: a GET of the address with the user agent `clash.meta` (what Clash subscription servers expect), `Accept-Encoding: identity` (a gzip, deflate or br answer is still read), at most 5 redirects, only `http` and `https` also after a redirect, 30 seconds for the whole request, at most 5 MB (more is `VPN_FETCH_TOO_LARGE`, not read further). Only status 200 counts. The text must parse as YAML (JSON is YAML) into a map with `proxies` (a list) or `proxy-providers` (a map), otherwise `This subscription is not a Clash profile` (`VPN_NOT_CLASH`). The parser is the `yaml` package (`^1.10.3`, now a dependency instead of a transitive dev one; also run against 2.x), with anchors limited to 100 aliases and merge keys on. The profile text is never changed by the engine: the phone makes its own overrides.

Not blocked: private and loopback addresses. The address is typed by the signed-in owner, who has a terminal on the machine anyway, and a subscription on the local network is legitimate; nothing of the answer comes back to the page except the counts and the error text. (`lib/safe-fetch.js` of the rule files is stricter because that fetch is https-only by design.)

The cache is `vpn_profile_v1:<owner>` (runtime, encrypted because the profile holds the proxies' keys, never synced): `{ url_hash, text, sha256, updated_at, checked_at, proxies, groups, error }`. `updated_at` is the time of the last good fetch and moves only when the content changed; `checked_at` is the last try; `error` is the last failure (`{ message, at }`) and a good fetch clears it. A failed fetch keeps the last good copy. A copy made for another address (`url_hash`) is ignored, and a result that arrives after the address was changed is dropped. Callers share one fetch per owner and address. A forced refresh within 30 seconds of the last try is not made again.

Refreshes: on save (a new address is fetched before the answer; a failed fetch keeps the address and shows the error), "Update now", on demand when an app asks and there is no copy, when an address arrives by the sync, and by the timer: `start()` (from `server.js`) checks 30 seconds after start and every 10 minutes; a profile is due `update_hours` after its last try, an hour after a failure at the latest, never for 0.

## Page routes (`routes/vpn.js`, `/api/vpn`, behind the login)

- `GET /config` → `{ has_subscription, subscription_hint, update_hours, apps: { mode, count }, profile: { updated_at, proxies, groups, error }, token: { has_token, created_at } }`. The hint is the scheme and host plus the last 4 characters (`https://sub.example.com/…ab12`); `groups` is the list of group names; `error` is a message. The full address and the profile never go to the page.
- `PUT /config { subscription_url?, update_hours? }`: an empty address clears the subscription (address, cache); the answer is the same view.
- `POST /refresh`: fetches now (a failed fetch is in `profile.error`; no subscription is 404 `VPN_NO_SUBSCRIPTION`).
- `POST /token` → `{ token, created_at }`, `DELETE /token`: see below.
- Errors are JSON `{ error, message }` with English codes.

## The profile route for the app and for other Clash apps

`GET /api/android-app/vpn-profile`, mounted in `server.js` **before the login gate** (a Clash app has a token, not a login); the route checks itself and, without a token and without a login, answers with the gate's own 404.

- With `?token=<64 hex>`: the profile address of another Clash app (for example ClashMetaForAndroid) can be this URL instead of the provider's. The token is made on the page (`POST /api/vpn/token`), shown **once** with the full address built from the page's own origin, and only its SHA-256 is kept (`vpn_token_v1:<owner>`, device scope: the address names this engine). The compare is constant time. Making a new token ends the old one; `DELETE /token` removes it.
- With the login cookie (the Android app's web view cookie, like the rule files route): the same answer; `?refresh=1` makes the engine ask the address first (at most every 30 seconds). A token holder cannot make the engine ask.
- 200 `text/yaml; charset=utf-8` with `ETag: "<sha256>"` and `Cache-Control: no-store`; `If-None-Match` (weak or strong, a list, `*`) gives 304. 404 `{ error: 'VPN_NO_SUBSCRIPTION' }` without a subscription. 502 `{ error: 'VPN_PROFILE_UNAVAILABLE', message }` when there is no copy and the fetch failed. 401 for a wrong token. 429 after 20 failed token tries from one address in 10 minutes, and for more than 120 requests a minute from one address (`clientAddress` of `lib/client-ip.js`).

## The page's card

`scripts/h5-shell/Vpn.jsx`: "VPN (Android app)" in the Android app part of Settings → Info, under "Skip ads: rules" (the same place and the same pattern: shared data with a "Shared across devices" label, drawn with the app's part; part id `vpn` in `settings-tabs.mjs`, search entry in `settings-search.mjs`). A field for the address (empty after saving; the saved hint is the helper text; typing replaces it), "Update every" (a native select), Remove subscription (asks first), Update now, Save (disabled until something changed), a status line (updated time, N proxies, M groups, or "Last update failed: ..." in the error colour), and the sync note. Below: "Profile address for other Clash apps": Make an address / Make a new address / Remove the address, the address in a read-only field with Copy right after it is made, and later only the day it was made. Chinese texts are in `public/js/i18n-zh-ui.js` and `public/js/i18n-zh-server.js`.

## State keys

`vpn:<owner>` shared (settings sync, encrypted); `vpn_token_v1:<owner>` device (the hash of the token of this engine's profile address); `vpn_profile_v1:<owner>` runtime (the cache). All three are in `lib/server-state-keys.js` and `docs/design/server-state-keys.md`.

## Tests

`test/vpn.test.js` (checks of the address and the profile, encryption at rest, the page view, the stub provider with good YAML, not Clash, too large, a timeout, a gzip answer, redirects and `http` only, the cache and the ETag, the shared fetch and the 30 second rule, the timer with a fake clock, the token, the routes and the login gate order), `test/vpn-sync.test.js` (two engines: the address travels encrypted, the cache does not, a clear travels), `test/settings-sync.test.js`, `test/main-engine.test.js` (the group lists), `test/server-state-keys.test.js`, `test/i18n.test.js`, `scripts/test-h5-vpn-browser.cjs` (the card at 412px, Chinese, in the app).

## Not built yet

Everything on the phone: the `MihomoVpnService`, the launcher that passes the tun file descriptor to the mihomo process, the config overrides, the native screen and Quick Settings tile, the fetch of the official mihomo binary at build time, the open source notices (GPL-3.0 text, the upstream tag and source archive), the changes to `apps/android` and its README, and `docs/design/android-app.md`. Nothing here has run on a phone.

## Limits

- The subscription provider sees the engine's address (not the phone's). An engine behind a firewall that the provider blocks cannot fetch the profile; the error is on the card.
- The token address works only while the other phone can reach this engine, and anyone with the address can read the profile (the card says so). It can be made again at any time.
- Parsing a profile of 5 MB blocks the event loop for about a second; typical profiles are far smaller.

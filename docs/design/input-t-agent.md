# T-Input and T-Agent

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**Voice input and word sync are built, differently from what was first designed** ("Voice input" and "Learned words" in [input.md](input.md)); pairing is not built. The design below was written before the merge. In one app the Android keyboard needs no pairing and no token of its own: it asks the app's main process, over a provider that is not exported, to use the login it has ("Voice input" in [app-merge.md](app-merge.md), which replaces the pairing and speech-token parts here for Android; the Mac gets the loopback route described there). The word sync part below is the built one.

## What T-Agent has today

- **Speech.** The engine keeps the provider settings and keys. `POST /api/speech/token` answers with a 60-second token (Alibaba Bailian, Fun-ASR) or a
  signed address (Tencent Cloud); the client then opens its own WebSocket to the provider with 16 kHz mono 16-bit PCM, so audio does not pass through
  T-Agent and the real key never leaves it (`services/speech.js`, `public/js/voice-input.js`). An engine with no settings borrows them from a linked
  one. The route needs the page's login cookie and same-origin proof, so **a native app cannot call it today**.
- **Pairing.** Phone apps scan a `t-agent://pair?d=...` QR code and get the full login cookie in a web view (`services/app-pairing.js`).
  T-Agent Browser trades an 8-character one-time code for its own bearer token, stored hashed, revocable (`services/browser-bridge.js`).
- **Bookmark sync** (t-browser). App to engine: its bearer token, this computer only, records split into buckets, only differing buckets sent. Engine
  to engine: sealed requests between linked engines, merged per record with tombstones.
- **Settings sync.** One value per setting group, the newest wins. Good for settings, wrong for word lists (a whole list would replace another).
- **Main engine.** Personal data (mind maps, learning data) lives on the engine marked as main; other engines forward to it. Phone apps pair with the
  main engine only.

## Pairing T-Input

A new, narrow credential, modelled on the browser's token and not on the phone apps' login cookie: a stolen keyboard token must not open a terminal.

1. In T-Agent, the T-Input page shows "Pair a device": an 8-character code and a QR code `t-input://pair?d=...` (name, instance id, addresses, code,
   expiry). The code works once, for 5 minutes.
2. The device posts it to `POST /api/input/pair` with its name, platform and version and gets a token. T-Agent keeps only the hash.
3. The token opens `/api/input/*` and nothing else. It can be revoked on that page, and attempts are rate limited and recorded in the access log.

A device pairs with the **main engine**. With no main engine marked, both devices pair with the same engine. Engine-to-engine sync of words is not
part of the first version.

## Voice input

1. On the person's action the app calls `POST /api/input/speech-token` (the same service function as the page's route, with the same borrowing from
   linked engines).
2. The app records and streams to the provider with the protocol the page already uses. Audio captured while the token is fetched is buffered so the
   first words are not lost.
3. The recognised text is shown as composing text and committed when the person accepts it. Screen behaviour belongs to the screen design.

Both providers have different protocols. The first build implements the one the owner uses and tells the engine so (`engines` in the request, which
T-Agent already understands). To confirm (S6): a temporary Bailian token from a native client, and the language setting for mixed Chinese and English.

Without T-Agent reachable, voice input says so and typing goes on. No on-device recognition in the first version.

## Word sync

Built as "Learned words" in [input.md](input.md), which holds the behaviour, file format and merge rule. librime's own `sync_user_data` is not used: it merges by
count only and has no time, so a deletion could not travel.

**The store** (`services/input-words.js`, `routes/input-words.js`): the newest snapshot of each device, nothing merged on the server, in
`<data home>/input-words/` of the main engine (0700, files 0600, each AES-256-GCM with the session secret). Limits: 8 MB a snapshot, 16 devices. It only reads a
snapshot's header and counts its lines. `epoch` grows on delete-all; a removed device id is remembered (the last 64).

| Route (below the mount) | What it does |
|---|---|
| `GET /` | `{ epoch, devices: [{ id, name, platform, updated_at, hash, words }], removed: [id] }` |
| `PUT /devices/:id` `{ name, platform }` | registers the device (clears its removed mark) and answers `{ epoch }` |
| `PUT /devices/:id/snapshot` `{ epoch, words }` | stores it; 409 `INPUT_WORDS_DELETED` after a delete-all, 410 `INPUT_WORDS_DEVICE_REMOVED` for a device not registered |
| `GET /devices/:id/snapshot` | `{ words }` |
| `DELETE /devices/:id`, `DELETE /` | removes one device and its snapshot; everything |

Mounts: `/api/android-app/words` (the phone's login, the main-engine gate, HTTPS / private network / loopback only) and `/api/input/words` (the Mac: loopback and
the token of this run, as the speech token). An engine that is not the main one hands a Mac's request to the main engine through the sealed personal-home call
(feature `input-words`); with the main engine away the answer is 503 `INPUT_WORDS_MAIN_OFFLINE`.

## Changes T-Agent needs

Not built: pairing and tokens for input devices and a T-Input app page in T-Agent (devices are listed and removed on the phone and in the Mac's menu).

# T-Input and T-Agent

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**Voice input is built, differently from what is below** ("Voice input" in [input.md](input.md)); word sync and pairing are not built. The design below was written before the merge. In one app the Android keyboard needs no pairing and no token of its own: it asks the app's main process, over a provider that is not exported, to use the login it has ("Voice input" in [app-merge.md](app-merge.md), which replaces the pairing and speech-token parts here for Android; the Mac gets the loopback route described there). The word sync part still holds.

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

librime already writes a user dictionary as a text snapshot (`rime_ice.userdb.txt`) and merges the snapshots of other installations
(`sync_user_data`). Proposal:

- T-Agent is a plain store: the newest snapshot of each paired device, and nothing to merge on the server.
- A round: the app writes its snapshot, uploads it if it changed, downloads the other devices' changed snapshots into its own sync folder, and calls
  `sync_user_data`. Runs after some typing, at a fixed interval, and on demand; never while composing.
- Merging keeps the **larger** count and weight for a word, so a repeated round changes nothing (read in `user_db.cc`, 1.19.0).

**Deletions do not travel by themselves.** librime marks a deleted word with a negative count of the same size, and the merge only replaces a count
that is strictly smaller. Another device therefore keeps the word. So T-Input keeps its own list of deletions (word, code, time): it uploads it, and
after every merge applies the deletions newer than the word's last use on this device. To confirm with a test on two folders (S7).

Custom phrases are a separate small list, merged entry by entry with times and tombstones.

The alternative, our own per-word records and merge as bookmarks do, is more work and duplicates what librime does; it is the fallback if S7 fails.

## Changes T-Agent needs

None are made now. Each goes through t-agent's own rules (gate for new features, both languages, server state registry).

1. Device pairing and tokens for input devices: routes `/api/input/pair` (before the login, like the browser's) and `/api/input/*` (token only),
   reachable from a phone through the access gate. Unlike the bookmark route they cannot be limited to this computer.
2. `POST /api/input/speech-token`.
3. The word store: `GET /api/input/words` (devices, hashes), `PUT /api/input/words/snapshot`, `GET /api/input/words/snapshot/:device`, deletions and
   custom phrases; size limits (proposal: 8 MB a snapshot, 16 devices); files in the data home on the main engine, outside settings sync and database
   backups.
4. A T-Input app page in T-Agent (`lib/apps-registry.mjs`): pair, list, revoke, delete the stored words.
5. Design documents, Chinese texts, tests; a capability such as `input:devices` so an older engine is told apart.

t-browser is the model for a separate repository talking to T-Agent: a written contract and, only if T-Agent must load code of ours, copies with a
sync check. T-Input needs no copies at first.

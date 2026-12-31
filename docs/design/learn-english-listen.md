# Learn English: Listen

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** Listen, the listening radio of Learn (server): the recent words (by answers in 3 / 7 / 14 days or the due cards, wrong first), the model's stories and dialogues that use every word, the strict reading of its answer, coverage computed on the server and the retry, the stored sets, one WAV per track from the Bailian voice joined with silence, the cues, the audio cache, Range requests, the API contract, the company computer's forwarding in parts, tests.

## Listen

A "listening radio" for the words the person learnt recently: the chat model writes short stories and dialogues (180 to 280 words each) that together
use every recent word at least once, the Bailian voice ([learn-english-voice.md](learn-english-voice.md)) reads them, and the page plays them as one
playlist of WAV files, like music (in the background, on the lock screen, with seeking). This file is the server half and the contract the page
relies on. Code: `services/learn-listen.js` (words, prompt, reading the answer, coverage, sets, tracks), `services/learn-listen-audio.js` (WAV
parsing and joining, the cache, Range parsing), `routes/learn-listen.js` (mounted by `routes/learn.js` at `/api/learn/listen`), the home routes in
`routes/learn-sync.js` and `services/learn-sync.js` (`engineHome`, `loadListen`). `/v1/info` lists `learn:listen`.

**Recent words** (`selectRows`): the owner's word cards (`kind = 'word'`, not suspended, no CJK in `en`).
- `days` 3, 7 (default) or 14: cards with at least one answer (`learn_reviews.at`) in the last `days` × 24 hours. `wrong` = any of those answers was
  wrong (`correct = 0`). Order: wrong first, then the newest answer first, then the card id.
- `days = 'due'`: learnt cards (`reps > 0`) with `due_at <= now`. `wrong` = `last_correct = 0`. Order: wrong first, then the most overdue.
- `max` 1..30 (default 15). Anything else: 400 "Unknown listening range" / "The number of words must be 1 to 30".
- The model also gets each word's Chinese meaning (`zh`) and an example sentence of the word's own: a generated one (`context_source =
  'generated'`), or the person's sentence when it is one of their sentence cards; never a task title.

**The prompt** (`systemPrompt`, `userMessage`): the person's level (`learn.storedLevel`, "Your level" in [learn-english.md](learn-english.md); B1 when
none) bounds the grammar and every other word; each word used at least once in its base or a natural inflected form with the given meaning;
`tracks` = clamp(ceil(words / 3), 2, 8) tracks, kinds alternating from "story"; 180–280 words a track, each with one grammar point (`grammar`, a short English name, and `zh_grammar`, one or two Chinese sentences that explain it; both optional when read, dropped when the name has CJK or is empty); story lines are narration with `speaker:
null`, dialogue lines turns of "A" and "B" (both speak); lines at most 300 characters, never empty; American English; no Chinese in the English text
or titles; a short English `title` and a one-sentence simplified-Chinese `zh_gist`. The user message is JSON `{ tracks, words: [{ word, meaning,
example }] }`. The model is the translator's `converse` (non-streamed; 180 s timeout, temperature 0.7, max 8000 tokens). It gets no time, name or
login.

**Reading the answer** (`readTracks`, strict): the JSON object in the answer (code fences or text around it allowed); 2..8 tracks; `kind` 'story' |
'dialogue'; `title` 1..80 characters without CJK; `zh_gist` 1..200; 1..50 lines; each line's `text` whitespace-collapsed, 1..300 characters, with a
letter, without CJK; a dialogue line's speaker 'A' | 'B' (case-insensitive) and both present; a story line's speaker empty / null (or 'A',
'N', 'Narrator') and stored as `null`; 80..450 words a track (the prompt asks 180–280; the band allows the model's drift). Any failure makes the
whole answer unreadable (502 "The model's answer could not be read. Try again."; the log gets the reason code, e.g. `track 2 speaker`). Tracks
whose kinds do not alternate are reordered to alternate (each kind keeps its order; the rest of one kind at the end).

**Coverage** (`cover`, `uses`): computed here, never taken from the model. A word counts as used in a track when one of the track's tokens (or one
part of a hyphenated token) is the word or one of its forms: -s, -es, -ed, -d, -ing, -er, -est, -ly, 's, y → ies / ied / ier / iest, e dropped
before -ing / -ed / -er, a doubled last consonant (stop → stopped), f / fe → ves, and a table of common irregular forms (went, written, better,
children, ...). A phrase ("look up") must appear as consecutive tokens, each part in one of its forms. Each track gets `words_used` (card ids);
`missing` lists the ids no track uses.

**The retry**: when the first answer is unreadable or leaves words out, the model is asked once more in the same conversation (the first answer as
the assistant message, then "These words are not used in any track: [...]" or "That answer did not follow the rules ..."). The better of the two
(readable, fewer missing) is kept; if both are unreadable: 502. Words still missing after the retry are returned in `missing`.

**Sets**: `system_state` `learn_listen_sets_v1:<owner>` = `{ sets: [...] }`, newest first, at most 20 (runtime scope in
[server-state-keys.md](server-state-keys.md): a cache made by this engine's model; a company computer asks its home). A stored set also has `sig`
(sha256 of the sorted word ids, the range and the level), which is never answered. A make with the same `sig` within 6 hours answers the stored
set (`reused: true`, its `speed` updated to the new one) unless `fresh: true`. One make at a time per owner (409 "A listening set is being made.
Wait for it to finish."); at most 6 makes that ask the model a minute per owner (429 "Too many listening sets in a minute. Wait a moment and try
again."); a reused set counts for neither.

**Audio of a track** (`track`): every line is read by `speak()` of `services/learn-speech.js` (its 50 MB line cache is reused), at most 4 at a
time, `engine: 'bailian'`, the region of the Learn settings (`voice_region`), `speed` 'normal' | 'slow'. Voices: a story and speaker A use the
person's `voice_id_bailian` (Cindy by default); speaker B a voice of the other sex with the same accent (American female → `Brian_v3.1`, American
male → `Cindy_v3.1`, British female → `Eric_v3.1`, British male → `Emily_v3.1`). The WAV of each line is read by its RIFF chunks (`parseWav`:
`fmt ` and `data` found by walking the chunks, so a LIST chunk or a header longer than 44 bytes is fine; a `data` size larger than the file reads
to its end; PCM only, also WAVE_FORMAT_EXTENSIBLE with the PCM sub-format) and the samples are joined (`joinWav`) with 350 ms of silence between
two lines of the same speaker and 600 ms on a change of speaker (a story's lines count as one speaker), into one WAV with a canonical 44-byte
header in the format of the lines (Bailian's is 24 kHz, 16-bit, mono; lines of different formats are 502 "The audio of this track could not be put
together"; a track over 32 MB too). Cues: `[{ i, start, end }]`, `i` the line index, seconds rounded to milliseconds; `duration` the end of the last
line. The track is kept in `<data dir>/learn-listen/<sha256>.wav` with its cues in `<sha256>.json` (the name hashes the region, both voices, the
speed and the lines: a changed voice setting makes new audio), folder 0700, files 0600, written through a temporary file and a rename; at most 200
MB, the least recently played pairs removed after each write (a hit touches both files). Two requests for the same track while it is being made
are one build. No voice key: 409 "Set up the Bailian voice in Learn settings to listen" (checked before the first line); a failure of the voice
keeps its status and message from [learn-english-voice.md](learn-english-voice.md) (503 busy, 504, 422, 409 "Bailian key missing or wrong", ...)
and nothing is cached. The log gets statuses and reason codes only.

## API

All behind the page login, the usual JSON `{ error }` on a failure (English message; the Chinese is in `public/js/i18n-zh-server.js`).

- `GET /api/learn/listen/words?days=3|7|14|due&max=1..30` → `{ words: [{ id, word, zh, wrong }], days, ready: { voice, model } }`. `days` is the
  number (3, 7, 14) or `'due'`. `ready.voice`: the Bailian key is saved (`speech.status(owner).bailian.ready`); `ready.model`: the translator is set
  up. On a company computer whose home is away: `{ words: [], days, ready: { voice: false, model: false }, offline: true }`; a home without Listen:
  the same with `home_older: true` instead of `offline`.
- `POST /api/learn/listen/make { days?, max?, speed?: 'normal' | 'slow', fresh?: boolean }` → `{ set, reused }`. Refusals in this order: 400 bad
  range / max / speed; 400 "No recent words to listen to. Practise some words first."; 409 "Set up the Bailian voice in Learn settings to listen";
  503 "Translation service not configured yet"; (reuse); 409 busy; 429; then the model's errors (502 unreadable, 504 / 5xx of the provider).
- `set` = `{ id (16 hex), created_at (ISO), days, level (CEFR or null), speed, words: [{ id, word, zh, wrong }], tracks: [{ id ('t1'..'t8'), kind:
  'story' | 'dialogue', title, zh_gist, grammar, zh_grammar, lines: [{ speaker: null | 'A' | 'B', text }], words_used: [ids] }], missing: [ids] }`.
- `GET /api/learn/listen/sets` → `{ sets: [{ id, created_at, days, word_count, titles: [track titles] }] }`, newest first.
- `GET /api/learn/listen/sets/:id` → `{ set }`; 404 "Listening set not found".
- `GET /api/learn/listen/cues?set=&track=&speed=` → `{ duration, cues: [{ i, start, end }] }` (makes the audio when it is not cached, so it can take
  as long as the audio; the page may call it and `/audio` in parallel: they are one build). 404 "Listening set not found" / "Track not found".
- `GET /api/learn/listen/audio?set=&track=&speed=` → `audio/wav`, `Accept-Ranges: bytes`, `ETag: "<sha256>"`, `Cache-Control: private,
  max-age=3600`. `Range: bytes=a-b` / `a-` / `-n` → 206 with `Content-Range: bytes a-b/size`; a range outside the file → 416 with `Content-Range:
  bytes */size`; several ranges, none, or an `If-Range` other than the ETag → 200 with the whole file. HEAD works the same without a body.
- `speed` of `/cues` and `/audio` defaults to the set's `speed` (the one of its last make); the ETag differs per speed.
- 503 "Listening is not available" when the server has no Listen service.

## Company computer

Like the voice, everything is made on the home (the model, the key and the sets are there; card ids in the answers are the home's), through
`askHome` and the home routes `GET /v1/learn-sync/listen-words?days=&max=`, `POST /v1/learn-sync/listen-make`, `GET /v1/learn-sync/listen-sets`,
`GET /v1/learn-sync/listen-set?id=`, `GET /v1/learn-sync/listen-cues?set=&track=&speed=`, `GET /v1/learn-sync/listen-audio?set=&track=&speed=&part=`
(link tokens only, as the other learn-sync routes). The links carry JSON of at most 6 MB, so `listen-audio` answers one part of the WAV: `{ type:
'audio/wav', etag, size, part, parts, audio: <base64 of at most 3 MB> }`. The company computer asks part 0, then the others (each must have the same
`etag` and `size`), checks the whole is a WAV of `size` bytes, keeps it in its own `learn-listen` cache (named by the set, track, speed and the
voice and region of the synced Learn settings) and serves it with ranges like a home; a second request (Safari asks many ranges) is served from
that cache without the home. While the home is away: 503 "Listening is made on a normal computer, which cannot be reached right now" (the words
route answers `offline: true` instead); a home without Listen (its `NOT_FOUND`): 409 "The normal computer that keeps your learning data needs an
update first" (the words route answers `home_older: true`); a 404 of the home's own ("Listening set not found", "Track not found") stays 404.
Timeouts: make 200 s, cues and the first audio part 240 s, the other parts 60 s.

**Codes of the 409 answers.** The server answers 409 for three different things, so each answer carries a stable `code` next to `error` (`{ error, code }`;
the status codes are unchanged): `LISTEN_NO_VOICE` (no Bailian voice), `LISTEN_BUSY` ("A listening set is being made. Wait for it to finish.") and
`LISTEN_HOME_OLDER` (a home without Listen). The code is a `LearnError.code` (`CODES` in `services/learn-listen.js`); `routes/learn.js` and
`routes/learn-sync.js` send it, `askHome` of `services/learn-sync.js` passes the home's code on to a company computer's page. The page
(`listenError` in `scripts/h5-shell/learn-listen-api.mjs`) maps the code to the state: `LISTEN_BUSY` -> 'making', `LISTEN_HOME_OLDER` -> 'older',
`LISTEN_NO_VOICE` -> 'voice'. A home of an older version sends no code: the page then compares the English text of the answer (not its Chinese
translation), and any other 409 stays 'voice'.

**A make that is already running.** The server runs one make per owner and finishes it even when the page is gone. When the page's make is answered
"busy" (Listen was closed during a make and opened again, or another device started it), it stays in the existing "making" state and polls `GET /sets`
every 4 s (`MAKE_POLL_MS` in `LearnListen.jsx`) until a set that was not there before appears for the chosen range, which it then shows as if it had
made it. A new set of another range means the running make ended: the page asks to make again. After 6 minutes (`MAKE_WAIT_MS`, the server's own
limit: two model tries of 180 s) it shows the error "The mix is taking too long. Try again.". Polling stops when the player closes. While a make runs the
range chips and "Make a new mix" are disabled (the chips use the disabled state MUI draws), so no second paid make can be started from the page. The
wait card says a mix usually takes one to three minutes (the model's timeout is 180 s with one retry, "The retry" above), and after 35 s that it can take a
few minutes.

## Tests

`test/learn-listen.test.js` (the words by recency, wrong first, the due cards, the checks; the prompt and the user message, privacy; the strict
reading; inflections and phrases; coverage and `missing`; the retry; the refusals before the model; reuse, `fresh` and the newest sets; one make at
a time and the rate limit; the voice of B; the declared key; the Chinese messages) and `test/learn-listen-audio.test.js` (WAV chunks, a LIST chunk
and a streamed size; joining with the gaps, header sizes, duration and cues; Range parsing; the cache's modes and eviction; a track through the
voice with two voices, the cache and one build; the voice missing or failing; the parts; the routes with 206, 416 and If-Range; a company
computer's forwarding, parts, cache, older and away home; the home routes of the sync; `/v1/info`). Every model and voice is a stub.

**Not verified**: no real model or Bailian call was made, so the quality and level of the texts, the time a set and its first track take, and the
real cost are unknown; playing on a real iPhone (background, lock screen, seeking with ranges) is the page's to check.

## The listening range setting

`listen_days` (`LISTEN_SETTINGS` in `services/learn.js`, part of `CHECKED_SETTINGS` and `KEPT_SETTINGS`): the range of the recent words, `3`, `7` (default), `14` or `'due'`. It is shared with the other learning settings over the service links, so every device shows the same choice; an older peer that sends none keeps the stored value. The page reads and writes it through the Learn settings (`LearnListen.jsx`).

## Longer tracks, grammar and looping (v2.184.0)

Tracks are 180 to 280 words (about 1.5 to 2 minutes) and each practises one grammar point; the page shows it under the gist (`#h5-learn-listen-grammar`). The player starts with repeat set to all, so the playlist loops like music; the repeat button still cycles all, track and off.

## Listen on every page (interaction pass, 2026-12-01)

The page half of Listen. Code: `scripts/h5-shell/LearnListen.jsx` (the screen), `learn-listen-engine.mjs` (the player), `listen-dock.mjs` and `ListenDock.jsx` (the shell's side), `learn-listen.mjs` (pure helpers; tests in `test/h5-learn-listen.test.js` and `scripts/test-h5-learn-listen-browser.cjs`).

- **Nothing is made behind the person's back.** Opening Listen, and choosing a range, only read: the words (`GET /words`) and the newest stored mix of the range of any day (`pickLatestSet`; the server keeps the newest 20 mixes of all ranges, `MAX_SETS`, with no age limit). It is shown under "Latest mix" with "From today | yesterday | <date> · N tracks · M min". The contained button "Make today's mix" (a mix of today exists: "Make a new mix", `fresh: true`; no stored mix: "Make a mix") with the caption "<N> recent words · uses the model and the voice · about 1 to 3 minutes, you can leave and come back" is the only way a make starts. "Play all" is outlined. A make that is already running (another device) is met by the busy answer and waited for as before, never started twice.
- **The player lives in the shell.** One audio element, the playlist, the cues, the Media Session and the audio session are owned by `learn-listen-engine.mjs`, in the Listen chunk, loaded when Listen first opens and kept for the page's life, so the sound survives leaving Learn. The first screen only has `listen-dock.mjs` (a tiny store) and `ListenDock.jsx`. The screen is a view onto the engine: its mix is the engine's when nothing else is playing; a mix of another range is shown without stopping the sound until a track of it is played.
- **The mini bar** (`#h5-listen-dock`) is shown on every destination while a mix is loaded and the Listen screen is not on screen: phone: the lowest row of the page, 64px and the bottom safe-area inset; computer: 56px along the bottom edge right of the rail. "Listen", "Track N · title", a progress line, Play / Pause, Close (stops and unloads; the Media Session and audio session are given back). A tap on the text opens Listen (`openLearn('listen')`). While shown, `html[data-listen-bar]` and `--h5-listen-bar` make `.h5-app` and the destination pages end above it (`h5.css`, `h5.js` `listenSpace`), so the terminal refits once when it comes or goes (tested). Limit: on the wide layout the bar covers the bottom 56px of Settings and the Attention panel, which do not know the variable. Settings and the T-Attention side sheet on the computer end above it too (`--h5-listen-bar` in Settings.jsx and h5.css; checked in scripts/test-h5-learn-listen-browser.cjs).
- **The position** (mix id, track, time, speed, repeat) is the shared page state key `h5-listen-position` (JSON text, the newest write wins, `mergePosition`), written at most every 5 s while playing and on a pause, a new track, a repeat change and `pagehide`. After a reload nothing plays by itself: the Learn entry and Listen show "Continue · Track N, m:ss", a tap resumes.
- **Lines.** "Replay this line" seeks to the start of the current cue; repeat has a fourth state "Line" (Off, All, Track, Line; checked every 60 ms while it plays); the headset's `seekbackward` goes to the start of the line, or the line before when within 1 s of it, `seekforward` to the next line; a tap on the playing track pauses or resumes it. A line move (the keys Left and Right, Replay line, the headset's seek keys, a tap on a line) that comes before the real cues of the track arrived is kept (`addLineWish`, at most 16 moves) and applied once from the position at that moment when they arrive (`resolveLineWish`), never as a seek to an estimated start; it is dropped when the track changes, and when the request fails the estimated starts are used. Repeat "Line" does not loop before the cues are known.
- **The word sheet.** A recent word (a chip, or a marked word of the current line) opens a bottom sheet (phone) or a popover (computer) with the word, its phonetics (the card from `GET /api/learn/cards?kind=word&q=`, no model), part of speech and Chinese meaning (the card's own meaning, a leading "adj." split off), the sentence of the track, "Hear it" (Learn's word voice route) and "Add to review" (an existing card that is suspended is un-suspended; no card: `POST /api/learn/cards` with source `lookup`; a card that is there and active reads "In your review", disabled). Playback goes on.
- **Computer keys** while Listen is on screen and no field has the focus: Space, Left / Right (line), Shift with them (track), R (repeat mode); Escape as before.
- **The voice settings.** "Open voice settings" leaves Listen for Learn's voice settings; saving the key there (`voiceStatusChanged` with a ready status) returns to Listen.

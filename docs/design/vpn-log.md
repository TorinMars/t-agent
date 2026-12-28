# The VPN log

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md). The engine's core is in [vpn-engine-core.md](vpn-engine-core.md).

> Code: `services/vpn-log.js` (the files and the checks), `routes/vpn-log.js` (the phone's upload, the read route, the tcli relay), `services/vpn-core.js` (the engine's hooks), `scripts/tcli-vpn.js` (`tcli vpn`), and on the phone `apps/android/app/src/main/java/local/tagent/android/VpnLog.kt` and `core/VpnLogEvents.kt`. Tests: `test/vpn-log.test.js`, `VpnLogEventsTest.kt`.

It also holds the breaks of the notifications' live connection (kind `break`), because this is the phone's one uploaded log.

Why: to see later whether the VPN works normally and where it can be better (when the phone starts and stops it, how often it is woken, whether it reads each new profile, whether the app crashes). It is a record, not a feature with a screen: no setting, no switch, no app and no pin ("The gate for new features" in `docs/design/apps-and-navigation.md`: it is part of the VPN app; `tcli vpn` is the VPN entry's tcli group in `lib/apps-registry.mjs`).

**Where.** `<data home>/vpn-core/logs/vpn-YYYY-MM-DD.jsonl` on the main engine (`services/vpn-log.js`): the local date, mode 0600, kept 14 days (older files are deleted at the first write and once a day), at most 20 MB a day (after that nothing is written but a `dropped` line `{ count }`, the first and every 1000th lost line). No server state keys: files only. A test process writes none (`dataHome.runningTests()`).

**Line.** `{ t: ISO, src: "engine" | "phone", dev?, kind, ...fields }`; a phone's line also has `up`, when the engine received it (the difference is the upload delay). A field that is not listed for its kind is dropped; a string is cut to 200 characters; a number that is not finite is dropped.

**Privacy rule.** Node and group NAMES, counts, times and a few fixed words only. Never the subscription address, a server address, a port, a password, a uuid, the controller's secret, any profile text, an SSID or an IP address. The profile is named by the first 8 characters of its content key only. `test/vpn-log.test.js` runs a profile with made-up servers, passwords and a uuid through the core and checks that none of them is in the files.

**Engine kinds** (`src: "engine"`; written by `services/vpn-core.js` through the option `vpnLog`, and `profile` by `services/vpn.js`):

| kind | fields |
| --- | --- |
| `twin` | the engine's core (the engine proxy): `event` (`start`, `stop`, `exit`, `profile`, `reload`), `reason?` (why it was stopped: `profile`, `off`, `tun-mode`, `not-ready`, ...), `profile?` (key prefix), `code?`, `proxy?`, `ok?` and `fallback?` (of a `reload`: the quiet change was taken in place, or the reload failed and the core restarts) |
| `profile` | the content of the subscription changed on a fetch: `quiet` (only servers moved under the same parent domain: no event was sent), `sections` (how many of the five changed) |
| `tun` | every start and stop of the TUN core (`services/vpn-core-tun.js`): `event` (`requested`, `start`, `step`, `script`, `ready`, `adopted`, `core-ended`, `stop`, `stopped`, `start-failed`, `stop-failed`), `step?`, `result?` (`begin`, `ok`, `failed`), `ms?`, `pid?`, `error?` (the `TUN_*` code), `number?` (AppleScript's), `message?`, `info?` (counts, size and hash prefix of the config, data file names and sizes, the steps the root script reached) and `output?` (cleaned lines of the prompt or of the core: at most 800 characters; `message` and the card's line are cut shorter). No quoted text, path, address, host name, node name or secret. A provider file is only called that. "Why a start or stop failed" in [vpn-engine-proxy.md](vpn-engine-proxy.md) |
| `dropped` | `count`: lines lost to the daily cap |

Until 2026-12-26 the engine also wrote `round`, `node`, `choice`, `push`, `push-held`, `in-use`, `node-failed` and `test-now` (its node tests for the phone, "What was removed and why" in [vpn-engine-core.md](vpn-engine-core.md)). Files that still hold them (14 days) are read like any other: the read route takes these words in `kind`, and `summary` leaves them out.

**Phone kinds** (`src: "phone"`; recorded by `VpnLog.kt` and `core/VpnLogEvents.kt`):

| kind | fields |
| --- | --- |
| `start` | `mode` (always `self`); apps up to v2.364 also wrote `engine` and `reason` (`engine-fresh`, `switch-off`, `no-engine`, `unreachable`, `engine-not-testing`, `stale`, `refused`), `engine_age_s?`, `test_now` (`fresh`, `stale`, `timeout`, `none`) |
| `stop` | `reason` (`off`, `error`, `start-failed`), `run_s` |
| `profile` | the phone fetched the profile: `why` (`start`, `age` and, up to v2.364, `dial-failure`: of its own accord, every answered fetch is written; `event`: the engine's `vpn-profile` event; `update`: a fetch of the VPN screen; these two are written only when the text is new or refused), `changed` (the engine had a newer one), `applied` (`reload`: sent to the running core, `none`: nothing to apply, or a start, which reads the copy itself, `refused`: the phone cannot read the new text and the last copy stays; a reload that the core refuses ends in a restart, which the phone's own log says) |
| `net` | the network changed: `type` (`wifi`, `cell`, `other`, `none`) |
| `crash` | the app's crash recorder ("The crash recorder" in [android-crash-reports.md](android-crash-reports.md)): `source` (`handler`: an uncaught exception, with `thread`, `app`, `code` (version code), `os` (`14 (34)`), `exc` (the outer class), `root` (the class of the root cause), `msg` cut to 300 and `stack` (the whole cause chain, each throwable with its class, message and first frames, at most 8000 characters); `exit`: the system's record of how the process ended, with `reason` `crash`, `crash-native` or `anr`, `description` cut to 300, `bare` (for a crash: the handler left no record) and, for native crashes and ANRs, `trace` cut to 4096). These fields have their own cut (`long(n)` in `services/vpn-log.js`); every other string stays at 200. The text has no cookie, token or query string (the phone hides them before it sends). Every accepted crash line also goes to the crash store of the main engine (`services/android-crashes.js`); `tcli crash` reads it. |
| `poll` | once an hour while the VPN runs, from the Battery counters: `polls`, `events`, `wait_s`, `cuts` |
| `break` | a break of the notifications' live connection that ended, recorded whether the VPN is on or not; `t` is when it began. `dur_s`; `first` and `last` (the reason of the first and the last failed try: `read_timeout`, `connect_timeout`, `no_host`, `refused`, `no_route`, `connect_failed`, `reset`, `certificate`, `tls`, `bad_answer`, `no_login`, `other`, or `http_<status>`; left out for a start without a failure); `tries` (failed tries); `poll_s` (how long the first failed try ran); `net` (`wifi`, `cell`, `other`, `none` at the beginning; left out while unknown); `net_changed`; `screen` (on at the beginning); `orange` (it lasted long enough for the floating line's segment to turn orange); `start` (a start of the service caused it); `end` (`back`, `needs`: a state that needs the person, `stopped`); `skipped?` (breaks the limit left out before this one). The rules and the limits are "The record of a break" in [android-app.md](android-app.md) |

Kinds written by apps up to v2.364 only (the engine still takes them):

| kind | fields |
| --- | --- |
| `apply` | the engine's choices applied: `groups`, `changed: [{ group, from, to }]` (only when something moved) |
| `select-switch` | `group`, `from`, `to`, `why` (`engine-dead`, `back`, `dial-failure`) |
| `dial-fail` | the rule "3 failed dials in 60 s" fired: `node`, `targets`, `local_test` (`ok`, `fail`), `ms` |
| `bad-expire` | a node of the bad list was tested again: `node`, `retest` (`ok`, `fail`) |
| `hint` | the "engine not reachable" hint turned on or off: `shown`, `reason` (`unreachable`, `stale`), `for_s` (when cleared) |
| `mode-switch` | the person changed "Let the engine choose nodes": `to` |

**The phone's upload.** The app keeps its events in memory (at most 500) and in `noBackup/vpn/log-pending.jsonl` (at most 1 MB, the oldest dropped), so nothing is lost while the engine cannot be reached or the process dies. It sends them with `POST /api/android-app/vpn-log` only at moments it wakes anyway: the end of a poll, the end of a break of the connection, the screen turning on (while the VPN's service has run), and the start and the end of the VPN (these two ignore the 20 s gap between uploads; a break that ends within the gap goes with the next upload, at the latest at the end of the next poll). Uploads are cut at 500 events and 200 KB. 200, 400 and 413 remove the batch (a rejected one will never be taken); 429, 5xx, no answer and the main-engine refusal keep it. A 404 (an engine without the log) stops the uploads for the process and the file keeps the events until its cap. An engine that has the log and does not know a kind (one older than `break`) rejects those events one by one, stores the rest of the batch and answers 200: the app drops the whole batch, so only the unknown ones are lost. With the VPN off the log records and uploads as with it on (the end of a poll is the wake-up then); only the hourly `poll` summary needs the VPN. No timer and no wake-up of its own: the hourly `poll` summary is made at those same wake-ups.

**`tcli vpn`** (`scripts/tcli-vpn.js`, `tcli vpn help`): `log [--since 24h|7d|<ISO>] [--src engine|phone] [--kind k] [--limit N]` prints the raw lines; `summary [--since 24h] [--json]` prints a report: the time covered, the breaks of the notifications' connection (their number, how many turned the line orange, started the service or began with the screen off, the first reasons and the longest), the engine's profile changes (quiet and normal) and its core's starts, stops, exits and reloads, the phone's starts by mode and reason and its stops, the phone's profile fetches by reason (with the refused ones), network changes, the hourly wake-up summaries, the crashes of the app (count by source, the last exception and the first line of the trace that is the app's own code), and the delay between the phone's events and their upload. It reads through the relay `GET /api/tcli/vpn/log` of the engine the terminal runs on (the terminal credential, this machine only); on an engine that is not the main one it says so (409), and the command is run on the main engine (for example with `tcli engine`).

## Tests

- `test/vpn-log.test.js`: the writer with a fake clock (days, mode, the 14-day cleanup, the daily cap and its `dropped` lines), the privacy rule, the phone's events checked one by one, the upload route (login, `X-Requested-With`, 500 events, 256 KB, the rate), the read route's filters and its 409, the engine core's hooks, and `tcli vpn log` and `summary` on a fixture and through the relay. On the phone: the JVM test `VpnLogEventsTest` (the events, the pending list's caps, the file read, the upload batches, the hourly summary), and `LinkTrailTest` (a break's record and its limits).

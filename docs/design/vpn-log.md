# The VPN log

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md). The twin core and its node tests are in [vpn-engine-core.md](vpn-engine-core.md).

> Code: `services/vpn-log.js` (the files and the checks), `routes/vpn-log.js` (the phone's upload, the read route, the tcli relay), `services/vpn-core.js` (the engine's hooks), `scripts/tcli-vpn.js` (`tcli vpn`), and on the phone `apps/android/app/src/main/java/local/tagent/android/VpnLog.kt` and `core/VpnLogEvents.kt`. Tests: `test/vpn-log.test.js`, `VpnLogEventsTest.kt`.

Why: to see later whether the VPN works normally and where it can be better (how often the phone is woken, which nodes flap, whether the engine and the phone agree, how long the "engine not reachable" hint was up). It is a record, not a feature with a screen: no setting, no switch, no app and no pin ("The gate for new features" in `docs/design/apps-and-navigation.md`: it is part of the VPN app; `tcli vpn` is the VPN entry's tcli group in `lib/apps-registry.mjs`).

**Where.** `<data home>/vpn-core/logs/vpn-YYYY-MM-DD.jsonl` on the main engine (`services/vpn-log.js`): the local date, mode 0600, kept 14 days (older files are deleted at the first write and once a day), at most 20 MB a day (after that nothing is written but a `dropped` line `{ count }`, the first and every 1000th lost line). No server state keys: files only. A test process writes none (`dataHome.runningTests()`).

**Line.** `{ t: ISO, src: "engine" | "phone", dev?, kind, ...fields }`; a phone's line also has `up`, when the engine received it (the difference is the upload delay). A field that is not listed for its kind is dropped; a string is cut to 200 characters; a number that is not finite is dropped.

**Privacy rule.** Node and group NAMES, counts, times and a few fixed words only. Never the subscription address, a server address, a port, a password, a uuid, the controller's secret, any profile text, an SSID or an IP address. The twin's profile is named by the first 8 characters of its content key only. `test/vpn-log.test.js` runs a profile with made-up servers, passwords and a uuid through the core and checks that none of them is in the files.

**Engine kinds** (`src: "engine"`; written by `services/vpn-core.js` through the option `vpnLog`):

| kind | fields |
| --- | --- |
| `round` | one per node round: `ms`, `total`, `alive`, `dead`, `retests`, `stability: { stable, flapping }` (the nodes that are stable by the choice rule, and the nodes with 2 or more deaths in the last 60 minutes; a summary, never one line per node) |
| `node` | a node became dead or alive again: `node`, `from` (`alive`, `dead`, `unknown`), `to`, `delay?`, `fails?`, `oks?` (a node that answers the first time is not news) |
| `choice` | a group's choice moved: `group`, `from`, `to`, `reason` (`dead`: the node before is dead or left the group; `unstable`: it flaps, 2 or more deaths in 60 minutes, and a stable member exists; `faster`: url-test, faster by max(tolerance, 50 ms) and 30 % within the same tier (tiers rank stable nodes by deaths in the last 6 hours), at most once per 30 minutes; `steadier`: url-test moved to a better tier, no speed margin, counts against the same 30 minutes; `recovered`: fallback went back to an earlier member that was stable for 10 minutes; "Node tests" in [vpn-engine-core.md](vpn-engine-core.md)) |
| `push` | the event `vpn-nodes` was sent: `urgent`, `reason` (the push rule's word), `bytes`, `with_data`, `dead_count` |
| `push-held` | a change waits for the batch: `reason` (`too soon` or `debounce`); at most one line per 5 minutes |
| `in-use` | a phone's list changed the union of nodes in use: `count`, `added`, `removed` |
| `node-failed` | a phone's report: `node`, `retest` (`dead`: the engine agrees; `alive`: it works from the engine; `error`: not a known node or no core), `ms` |
| `test-now` | `fresh`, `ms`, `joined` (the round was already running) |
| `twin` | `event` (`start`, `stop`, `exit`, `switch`, `profile`, `reload`), `reason?` (why it was stopped: `profile`, `proxy-switch`, `off`, `not-ready`, ...), `profile?` (key prefix), `code?`, `on?`, `proxy?`, `ok?` and `fallback?` (of a `reload`: the quiet change was taken in place, or the reload failed and the twin restarts) |
| `profile` | the content of the subscription changed on a fetch: `quiet` (only servers moved under the same parent domain: no event was sent), `sections` (how many of the five changed) |

**Phone kinds** (`src: "phone"`; recorded by `VpnLog.kt` and `core/VpnLogEvents.kt`):

| kind | fields |
| --- | --- |
| `start` | `mode` (always `self`); apps up to v2.364 also wrote `engine` and `reason` (`engine-fresh`, `switch-off`, `no-engine`, `unreachable`, `engine-not-testing`, `stale`, `refused`), `engine_age_s?`, `test_now` (`fresh`, `stale`, `timeout`, `none`) |
| `stop` | `reason` (`off`, `error`, `start-failed`), `run_s` |
| `profile` | the phone fetched the profile: `why` (`start`, `age` and, up to v2.364, `dial-failure`: of its own accord, every answered fetch is written; `event`: the engine's `vpn-profile` event; `update`: a fetch of the VPN screen; these two are written only when the text is new or refused), `changed` (the engine had a newer one), `applied` (`reload`: sent to the running core, `none`: nothing to apply, or a start, which reads the copy itself, `refused`: the phone cannot read the new text and the last copy stays; a reload that the core refuses ends in a restart, which the phone's own log says) |
| `net` | the network changed: `type` (`wifi`, `cell`, `other`, `none`) |
| `crash` | the app's crash recorder ("The crash recorder" in [android-crash-reports.md](android-crash-reports.md)): `source` (`handler`: an uncaught exception, with `thread`, `app`, `code` (version code), `os` (`14 (34)`), `exc` (the outer class), `root` (the class of the root cause), `msg` cut to 300 and `stack` (the whole cause chain, each throwable with its class, message and first frames, at most 8000 characters); `exit`: the system's record of how the process ended, with `reason` `crash`, `crash-native` or `anr`, `description` cut to 300, `bare` (for a crash: the handler left no record) and, for native crashes and ANRs, `trace` cut to 4096). These fields have their own cut (`long(n)` in `services/vpn-log.js`); every other string stays at 200. The text has no cookie, token or query string (the phone hides them before it sends). Every accepted crash line also goes to the crash store of the main engine (`services/android-crashes.js`); `tcli crash` reads it. |
| `poll` | once an hour while the VPN runs, from the Battery counters: `polls`, `events`, `wait_s`, `cuts` |

Kinds written by apps up to v2.364 only (the engine still takes them):

| kind | fields |
| --- | --- |
| `apply` | the engine's choices applied: `groups`, `changed: [{ group, from, to }]` (only when something moved) |
| `select-switch` | `group`, `from`, `to`, `why` (`engine-dead`, `back`, `dial-failure`) |
| `dial-fail` | the rule "3 failed dials in 60 s" fired: `node`, `targets`, `local_test` (`ok`, `fail`), `ms` |
| `bad-expire` | a node of the bad list was tested again: `node`, `retest` (`ok`, `fail`) |
| `hint` | the "engine not reachable" hint turned on or off: `shown`, `reason` (`unreachable`, `stale`), `for_s` (when cleared) |
| `mode-switch` | the person changed "Let the engine choose nodes": `to` |

**The phone's upload.** The app keeps its events in memory (at most 500) and in `noBackup/vpn/log-pending.jsonl` (at most 1 MB, the oldest dropped), so nothing is lost while the engine cannot be reached or the process dies. It sends them with `POST /api/android-app/vpn-log` only at moments it wakes anyway: the end of a poll, the screen turning on, and the start and the end of the VPN (these two ignore the 20 s gap between uploads). Uploads are cut at 500 events and 200 KB. 200, 400 and 413 remove the batch (a rejected one will never be taken); 429, 5xx, no answer and the main-engine refusal keep it. A 404 (an older engine) stops the uploads for the process and the file keeps the events until its cap. No timer and no wake-up of its own: the hourly `poll` summary is made at those same wake-ups.

**`tcli vpn`** (`scripts/tcli-vpn.js`, `tcli vpn help`): `log [--since 24h|7d|<ISO>] [--src engine|phone] [--kind k] [--limit N]` prints the raw lines; `summary [--since 24h] [--json]` prints a report: the pushes per hour (urgent or batched, and why), the rounds (average duration, alive and dead), the nodes that change state most with their dead time, the choice changes per group with reasons, the phone's starts by mode and reason, the switches and dial failures per node, the node-failed reports and how often the engine agreed, the profile changes (quiet and normal), the twin's reloads against restarts and the phone's profile fetches by reason, the use of "test now", the hint's time, the crashes of the app (count by source, the last exception and the first line of the trace that is the app's own code), the phone's wake-ups, and the delay between the phone's events and their upload. The rates (pushes per hour) divide by the span the lines actually cover (the first to the last line), not by the `--since` window, so a log shorter than the window is not read as quiet. It reads through the relay `GET /api/tcli/vpn/log` of the engine the terminal runs on (the terminal credential, this machine only); on an engine that is not the main one it says so (409), and the command is run on the main engine (for example with `tcli engine`).

## Tests

- `test/vpn-log.test.js`: the writer with a fake clock (days, mode, the 14-day cleanup, the daily cap and its `dropped` lines), the privacy rule, the phone's events checked one by one, the upload route (login, `X-Requested-With`, 500 events, 256 KB, the rate), the read route's filters and its 409, the twin core's hooks (every engine kind), and `tcli vpn log` and `summary` on a fixture and through the relay. On the phone: the JVM test `VpnLogEventsTest` (the events, the pending list's caps, the file read, the upload batches, the hourly summary).

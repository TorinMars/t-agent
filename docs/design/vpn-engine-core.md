# The VPN's twin core on the main engine

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

> Code: `scripts/vpn-core.json` (the pin), `services/vpn-core-binary.js` (the download), `services/vpn-core-config.js` (the twin's config, pure), `services/vpn-core.js` (the lifecycle, the node tests, the push, warm runs), `services/vpn-core-files.js` (the files the phone mirrors), `services/vpn-core-host.js` (a proxy on the engine's computer), `routes/vpn-engine-core.js`, the `vpn` part of `routes/android-notices.js`, the switch in `services/vpn.js`; tests `test/vpn-core.test.js`, the opt-in real run `test/vpn-core-real.test.js`. The phone: `core/EngineNodes.kt` (pure, `EngineNodesTest`), `EngineNodesRunner.kt`, `core/EngineFiles.kt` (pure, `EngineFilesTest`), `EngineFilesRunner.kt`, the `engineTests` option of `core/VpnConfig.kt`, the "Main engine" section of `VpnActivity.kt`.

## What this is

The phone's VPN core used to do all of the VPN's background work itself: the periodic delay tests of its url-test and fallback groups (a radio wake-up per group and interval, all day). Since v2.237 the **main engine** runs a *twin* of the phone's core: the same profile, no tunnel and no inbound at all. The twin tests the nodes with real proxy requests, and the phone only takes the result (the user's request, T-Attention task 315). Since v2.238 the twin's downloads (the rule sets and node sets of the profile's http providers, and the geo databases) are mirrored to the phone too, so the phone's core does not fetch them itself. The phone's core still switches by itself when the chosen node fails for it: **the engine's result is a starting point, not a rule** (the VPN screen says so).

Step 1 (v2.235) was the event channel on the app's long poll ("Events" in [android-app.md](android-app.md)); this is step 2.

## The program

- **mihomo v1.19.34**, the official release binary of its publisher (MetaCubeX on GitHub), the same version as the phone's core (`apps/android/core/go.mod`; `test/vpn-core.test.js` checks the two agree).
- mihomo is a separate program under the **GNU GPL-3.0**. Nothing of it is in this repository: the engine downloads it from the publisher's GitHub release and runs it as a process of its own. T-Agent does not link it. Its source is at https://github.com/MetaCubeX/mihomo/tree/v1.19.34.
- **The pin**, `scripts/vpn-core.json`: the release address, and per system the asset with its size and SHA-256, plus the size and SHA-256 of the program inside. These are the asset digests GitHub lists for the release, checked again here.

| System | Asset | SHA-256 of the asset |
| --- | --- | --- |
| macOS arm64 | `mihomo-darwin-arm64-v1.19.34.gz` | `1a7a20eca63fbbaec90137717465bfde488d0db2a3a79b8fadebf9b2545b6e4c` |
| macOS x64 | `mihomo-darwin-amd64-compatible-v1.19.34.gz` | `703bceaa494732fa456f47e6ac2f06bf0bc5593d4c927d5f61e10f1a31039c37` |
| Linux arm64 | `mihomo-linux-arm64-v1.19.34.gz` | `daaf78a6240a282cdfd75bcbf98fe321f6bd52765cc29e79f344191198f0b50f` |
| Linux x64 | `mihomo-linux-amd64-compatible-v1.19.34.gz` | `2763f5b414527f7baf6dc57e3f82f3ab561eedf34bfd7c2f2cde1f7e592efe06` |

  The x64 builds are the "compatible" ones (no AVX2 needed). Windows is not pinned: the status says "Not supported on this engine's system", and the phone tests by itself.
- **The download** (`services/vpn-core-binary.js`) goes to `<data home>/vpn-core/`. It happens only once a phone's VPN was seen, and only on an engine whose update checks are on (never in a test process). Only github.com and GitHub's release hosts are allowed, redirects included.
  - It resumes: the part file plus a small note of its hash and validator, sent as `Range` with `If-Range`.
  - The `.gz` is checked against its SHA-256 and then unpacked while hashing. The program's size and SHA-256 must match before it is made executable (0755) and renamed to `mihomo-<version>`.
  - A failure shows in the status ("Failed: <reason>") and is retried after a pause of 60 s that doubles up to 6 h.
  - Once per server process the program's hash is checked again before its first start.

## The twin's config

`twinConfig` in `services/vpn-core-config.js` is pure, with tests. It drops the same inbound keys as the phone's `VpnConfig.kt` (the test compares the two lists): `port`, `socks-port`, `mixed-port`, `redir-port`, `tproxy-port`, `listeners`, `tunnels`, `authentication`, `bind-address`, every `external-controller-*` variant but the one it sets, `external-ui*`, `external-doh-server`, `interface-name`, `routing-mark`, `tun`, `iptables`, `ebpf`, the keep-alive keys, and the DNS `listen`.

It sets:
- `allow-lan: false`;
- `external-controller` on 127.0.0.1 at a free port, with a random `secret` for each start. The secret is in the 0600 config, never on the command line (`ps` would show it) and never in a log;
- `log-level: warning`, `find-process-mode: off`, `disable-keep-alive: true`, `mode: rule`;
- `profile.store-selected: false` and `store-fake-ip: false`;
- `ntp.write-to-system: false`;
- DNS completed the way the phone does it.

Proxies, providers, groups, rules and the geo settings, `geo-auto-update` included, stay as the profile says.

The config is `vpn-core/home/twin.yaml` (0600), removed when the twin stops. mihomo starts as `mihomo-<version> -d vpn-core/home -f vpn-core/home/twin.yaml`, with a clean environment: no `CLASH_*` overrides and no proxy variables. Its output is kept in memory (the last 20 lines) and is not written to disk.

## Lifecycle

`services/vpn-core.js` runs on the main engine only (the one that serves the phone apps, `appsMain()`). It needs the switch on and a profile cached on the engine.
- **When.** The app adds `vpn=1` to its poll while its VPN runs (`Notices.pollUrl`). `GET /api/android-app/vpn-nodes` counts as such a poll too.
  - A phone counts as on for 10 minutes after its last such poll.
  - The twin starts when one is on and stops 15 minutes after the last.
  - An older app never says `vpn=1`, so the twin never starts for it.
- **Warm runs.** After a profile change and once a day, the twin also runs for 5 minutes without a phone, so its downloads are fresh when a phone asks. It does so only while a phone's VPN was seen within 7 days. A run for a phone counts as the day's warm run.
- **One twin.** The engine has one owner (`vpn.owner()`), so there is one twin for that owner's profile. A profile with another **content key** restarts it (the proxies, groups, rules, proxy providers and rule providers; `contentKeyOf` in `services/vpn.js`, "The profile (engine side)" in [android-vpn.md](android-vpn.md)). A fetch that changed only a comment, a usage line, `dns` or another section outside those five renews the engine's text but does not restart the twin, which keeps running with the text it started with; the next restart takes the newest text. A copy without a key is compared by its SHA-256. The warm run after a profile change goes by the same key.
- **Watch.** A tick every 15 s.
  - A twin that does not answer `GET /version` within 180 s, or that ends, is started again after 5 s. The pause doubles up to 10 minutes and goes back to 5 s after 10 minutes of a stable run.
  - The status shows the reason the twin ended, with the last line of its output.
- **Exit.** A server that exits kills its twin (a synchronous kill in the exit handler).
- **A stray twin of an earlier run** is killed at start only when all three hold:
  1. its pid comes from our pid file `vpn-core/twin.pid`;
  2. the program the file names is a `mihomo-<version>` in our folder;
  3. the process's command line is exactly that program with our `-d` folder and our config.

  A process is never matched by the name "mihomo". Another mihomo on the computer (a proxy app of the person, such as Clash Verge's `verge-mihomo`) is never touched, also when a stale pid file holds its pid (test "a foreign mihomo ... is never killed").

## Node tests

- **Which groups.** For each `url-test` and `fallback` group (`testedGroups`):
  - the test address is the group's `url`, else the health-check `url` of its first provider, else `https://www.gstatic.com/generate_204`;
  - the interval is the group's own (at least 60 s), else 300 s;
  - the timeout is the group's, else 5000 ms.
- **The test.** On each group's interval the twin is asked `GET /group/<name>/delay?url=…&timeout=…`. mihomo tests every member and keeps the alive set. Then `GET /proxies/<name>` gives `now`, mihomo's own choice by its own rules: the fastest within the tolerance for url-test, the first alive in order for fallback.
- **Load-balance** groups stay with the phone. mihomo cannot pin them (`PUT /proxies` needs a SelectAble group: Selector, URLTest or Fallback; `adapter/outboundgroup/util.go`, `hub/route/proxies.go`).
- **The push.** The event `vpn-nodes` (person scope) carries `{ groups: { group: node }, at }`. When that does not fit the event's 3500 bytes, the event goes without data and the app fetches `GET /api/android-app/vpn-nodes`. The rule (`decidePush`):
  - push when the choice changed;
  - at most once per 10 minutes;
  - except at once when a node sent before is now dead.
- **The phone** (`EngineNodesRunner`):
  1. At each VPN start it asks `GET /api/android-app/vpn-nodes`, waiting at most 5 s (`EngineNodes.useEngine`). The engine's tests are used when the live connection runs and the engine says it tests. When the engine did not answer, they are used only if they were current less than 30 minutes ago. A 404 of an older engine, or the switch off, means the phone tests by itself, as before.
  2. For a run that uses the engine, the config turns the phone's periodic checks off (`engineTests`, `EngineNodes.turnOffPeriodicChecks`). Each url-test and fallback group gets an interval of 365 days wherever mihomo would check periodically, and so does each enabled provider health check (except a provider that a load-balance group uses). There is no "off" in mihomo for a group that lists proxies: its parser turns 0 into 300 s (`adapter/outboundgroup/parser.go`).
  3. Two checks remain: the one check when the core starts, and the check after failed dials (`max-failed-times`, `GroupBase.onDialFailed`), which does not depend on the interval. So the phone still leaves a dead node by itself.
  4. After the core answers, the engine's choice is pinned with `PUT /proxies/<group>` (only url-test and fallback groups, and only to a node of their own). mihomo keeps a pin only while the node passes its test: url-test's `fast()` uses it only while it is alive, and fallback's `findAliveProxy` drops a dead pin.
  5. A run where the phone tests by itself first drops the pins an earlier run left: `DELETE /proxies/<group>`, because the phone's `store-selected` keeps pins in the core's cache.
  6. The event `vpn-nodes` pins the new choice in the running core, without a restart.
- **The engine goes quiet.** A poll's answer carries `vpn: { testing, tested_ago_s }`, so the phone knows how fresh the tests are without a wake-up of its own. When the engine has not tested for 30 minutes, the phone runs one test round of its own core: `/group/<name>/delay` for each url-test and fallback group, at most every 30 minutes. It does this only at a wake-up it has anyway: a poll that ends, or the screen turning on. When the engine is current again, its choice is fetched and pinned again. mihomo's delay test clears a pin by itself (`getGroupDelay` calls `ForceSet("")`).

## Files

- **What.** `services/vpn-core-files.js` lists the files in the twin's folder that the phone can use: each `type: http` proxy provider and rule provider of the profile, and the geo databases (`Country.mmdb`, `geoip.metadb`, `geoip.db`, `GeoIP.dat`, `GeoSite.dat`, `ASN.mmdb`).
  - A provider's file is its `path` inside the folder, else `proxies/<md5 of url>` or `rules/<md5 of url>` (`constant/path.go` `GetPathByHash`). A path outside the folder is not offered.
  - mihomo writes a provider's file only after it parsed it (`component/resource/fetcher.go`), so a file that exists is one the engine could load. A provider the engine cannot load has no file and is not offered; the phone keeps downloading it itself.
  - Each entry is `{ name, kind, key, sha256, size, source }`. `source` is the SHA-256 of the provider's url: the phone uses the file only for the provider with the same url, and the url itself is not sent. The hash of a file is kept while its size and time stay.
  - With the switch off the list is empty.
- **The event** `vpn-files` (person, no data) is sent when the list (names and hashes) changed. The first look after a start only remembers the list. Then a change is sent at most every 10 minutes.
- **The phone** (`EngineFilesRunner`, decisions in `core/EngineFiles.kt`) syncs at each VPN start, on the event, and at a wake-up it has anyway (a poll's end, the screen on) while files wait for Wi-Fi, at most every 30 minutes.
  1. It reads the list and keeps it as `noBackup/vpn/engine-files.json`.
  2. It downloads each file the profile needs that it lacks or has in another version. A file up to 1 MB comes on any network. A larger one comes on an unmetered network, or at once when it is missing (the core would download it itself now anyway).
  3. The download goes to `<file>.part`, resumed with `Range` and `If-Range` (the hash is the ETag). The SHA-256 is checked before a rename puts it in place.
  4. Provider files go to `<core folder>/engine/<name>`; geo databases go to the core's folder, where mihomo reads them. Mirrored provider files the engine no longer lists are removed.
- **The config.** At a VPN start, each http provider with a verified mirror of the same source becomes `type: file` with `path: ./engine/<name>`; its `url`, `interval`, `proxy` and `header` are removed, and its health check stays. When every geo database the engine lists is there, `geo-auto-update` is turned off (`VpnConfig.Options.engineFiles` and `engineGeo`, `EngineFiles.rewrite`).
- **A changed file in a running VPN.** When a provider that the running config reads from its mirror changes, it is reloaded with `PUT /providers/{proxies|rules}/<name>` (mihomo re-reads a file provider: `Fetcher.Update`). A provider mirrored for the first time is used from the next start.

## Routes and events

| Route or event | What |
| --- | --- |
| `GET /api/android-app/vpn-engine-core` | `{ enabled, serves_apps, supported, has_profile, core: { state: unsupported\|missing\|downloading\|ready\|failed, version, percent?, error? }, twin: off\|starting\|running, phone_vpn_on, error, nodes, host_proxy }` |
| `PUT` or `POST /api/android-app/vpn-engine-core` | `{ enabled: boolean }`: the switch; the answer is the status. Needs `X-Requested-With`. |
| `GET /api/android-app/vpn-nodes` | `{ enabled, testing, groups, at, tested_ago_s }` |
| `GET /api/android-app/vpn-files` | `{ files: [{ name, kind: proxy-provider\|rule-provider\|geo, key, sha256, size, source? }] }` |
| `GET /api/android-app/vpn-file?name=` | one file of the list; `Range`, `If-Range`, the hash as the `ETag`; any other name is 404 |
| poll `GET /api/android-notices?...&events=1&vpn=1` | the answer adds `vpn: { testing, tested_ago_s }` |
| event `vpn-nodes` (person) | `{ groups, at }` or no data |
| event `vpn-files` (person) | no data |

All these routes are the app's (login, the main-engine gate `APP_MAIN_ENGINE_ONLY`). An older engine answers 404, and a new app then does everything itself.

## The switch and state

- **The switch.** "Test nodes and download rule sets on the main engine", on by default (v2.237 called it "Test nodes on the main engine": the files came in v2.238). Its supporting text: "T01 connects to your nodes to test them. A provider that limits devices may count it as one."
- It is stored as `engine_core: false` inside the shared setting `vpn:<owner>`, only while it is off, so the settings sync group `vpn` carries it to every engine. A value from a peer without the field means on.
- **The twin's state** is runtime: in the server's memory, plus the pid file and the program in `vpn-core/`. There is no new state key.

## The VPN screen

The section "Main engine" (`VpnActivity.buildEngineCore`) appears only when the engine answers the status route. Its rows:
- the switch;
- the engine's core: "Ready, mihomo v1.19.34", "Downloading 40%", "Failed: <reason>", "Not supported on this engine's system", or "Off";
- "Nodes tested 2 min ago by T01: Auto → HK 01 + 2 more";
- "T01 runs its own proxy: its node tests may not be accurate", when the engine saw one;
- "Files from the engine: 5 (2 waiting for Wi-Fi)";
- "This phone": what the phone does itself now (the starting-point sentence, or why it tests by itself).

Battery (Settings › Battery) counts the engine's choices applied, the phone's own test rounds, and the files mirrored with their bytes by network type (`PowerCounts.extra`).

## Tests

- `test/vpn-core.test.js` (unit tests, through the runner) covers:
  - the pin against `go.mod`;
  - the download: resume, both hashes, failures and the retry pause;
  - the config and the DROPPED list against Kotlin's;
  - the tested groups and the push rule;
  - the lifecycle with a fake process: start, tests, push, stop, disabled cases, crash backoff, profile change, exit, the stray twin and a foreign mihomo;
  - no credentials in any log;
  - the switch in the setting;
  - the routes (403 without `X-Requested-With`, 409 when this is not the main engine, 404 without login);
  - the poll's `vpn=1`;
  - the host proxy check;
  - the files: which are offered, the event and its gap, warm runs, and the routes with Range and the ETag.
- `test/vpn-core-real.test.js` is opt-in: `TAGENT_VPN_CORE_REAL=1 npm run test:quick -- --timeout 600 test/vpn-core-real.test.js`. It downloads the real pinned program into a temporary folder and runs the twin with a made-up profile. The nodes are local HTTP proxies on 127.0.0.1 (fast, 400 ms slow, dead), and the test address and the providers are a local server. It checks:
  - the choice: url-test takes the fastest, fallback the first alive;
  - that each CONNECT came straight from 127.0.0.1;
  - the provider files and their hashes, and the list the phone mirrors;
  - that only the controller listens;
  - the clean stop, with the config removed.

  It ran on a macOS x64 engine for v2.237: the download took 43 s, the delays were 3 ms and 404 ms, and the dead node failed.
- On the phone: the JVM tests `EngineNodesTest`, `EngineFilesTest`, `PowerReportTest`, `EngineEventsTest` and `NoticesTest`.

## Limits

- **A proxy on the engine's own computer.** The twin's tests and downloads leave the engine like any other program's traffic. When a proxy app there captures traffic with a TUN device (the default route or split routes through `utun*` or `tun*`), the delays describe "through that proxy", and a dead node can look alive. That cannot be fixed from here. The status reports what it sees (`services/vpn-core-host.js`: read-only, cached 10 minutes), and the screen then says "T01 runs its own proxy: its node tests may not be accurate". What it checks:
  - macOS: `route -n get 1.1.1.1` and `route -n get default` (TUN: either leaves through a tunnel interface), `scutil --proxy` (system proxy settings) and the process names;
  - Linux: `/proc/net/route` (TUN: a default route, or the pair `0.0.0.0/1` + `128.0.0.0/1`, on a tunnel interface), the server's own `HTTP(S)_PROXY` and `ALL_PROXY` variables, and the process names. The desktop's proxy settings are not read.

  Why the public address and not only `default`: many proxy apps leave the default route on the real interface and add more specific split routes. Clash Verge's TUN on macOS adds `1/8, 2/7, 4/6, 8/5, 16/4, 32/3, 64/2, 128.0/1` via its `utun` device, so `route -n get default` says `en0` while `route -n get 1.1.1.1` says `utun4` (seen on the Mac mini TM1). The probe address is numeric, so no DNS lookup is made, and `route -n get` only reads the routing table. Linux policy routing (`ip rule`) is not read.

  The system proxy settings alone do not carry the twin's traffic: mihomo does not read them, and the twin's environment has no proxy variables. They are reported because they show a proxy app that may also turn TUN on. Connections to 127.0.0.1 are never affected; the real run checks that.
- **The engine's network is not the phone's.** A node fast from the engine may be slow from the phone, and the engine cannot see a block on the phone's network. Hence the starting point: the phone's core still leaves a node that fails for it.
- **Device limits.** The engine connects to the nodes as one more device. A provider that limits devices may count it; the switch's text says so.
- **Not proved on a device yet.** The app side ran only as JVM tests and an APK build; there was no device. A real engine and phone have to prove:
  - the phone's poll carries `vpn=1` while the VPN is on, and the twin starts and stops with it;
  - the pins hold, and a dead pinned node is left by the phone's core;
  - "This phone" changes after 30 quiet minutes, and the Battery counters move;
  - the radio wake-ups go down with the screen off;
  - the files are mirrored (small ones on cellular, large ones on Wi-Fi), the providers run as `type: file`, a changed rule set is reloaded without a restart, and the phone's core downloads nothing the engine offers.

# The VPN's twin core on the main engine

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

> Code: `lib/engine-proxy.js` (the engine proxy's traffic rules), `services/vpn-core-proxy-setting.js` (its setting), `services/vpn-core-system-proxy.js` (the system proxy mode), `services/vpn-core-tun.js` (the TUN mode), `scripts/vpn-core.json` (the pin), `services/vpn-core-binary.js` (the download), `services/vpn-core-config.js` (the twin's config, pure), `services/vpn-core.js` (the lifecycle, the node tests, the per-node tests, the push), `services/vpn-core-files.js` (the files the phone mirrors), `services/vpn-core-host.js` (a proxy on the engine's computer), `routes/vpn-engine-core.js`, the `vpn` part of `routes/android-notices.js`, the switch in `services/vpn.js`; tests `test/vpn-core.test.js`, `test/vpn-core-nodes.test.js`, `test/vpn-engine-proxy.test.js`, `test/vpn-computer-modes.test.js`, `test/engine-proxy.test.js`, `test/engine-proxy-terminal.test.js`, the opt-in real run `test/vpn-core-real.test.js`. The phone: `core/EngineNodes.kt` (pure, `EngineNodesTest`), `EngineNodesRunner.kt`, `core/EngineFiles.kt` (pure, `EngineFilesTest`), `EngineFilesRunner.kt`, the `engineTests` option of `core/VpnConfig.kt`, the "Main engine" section of `VpnActivity.kt`.

## What this is

The phone's VPN core used to do all of the VPN's background work itself: the periodic delay tests of its url-test and fallback groups (a radio wake-up per group and interval, all day). Since v2.237 the **main engine** runs a *twin* of the phone's core: the same profile, no tunnel and no inbound at all. The twin tests the nodes with real proxy requests, and the phone only takes the result (the user's request, T-Attention task 315). Since the node watch of 2026-12-19 (T-Attention task 421) the twin runs **all the time** (not only while a phone's VPN is on) and tests **every node of the subscription one by one**, a full round a minute, so the engine knows which nodes work at every moment and tells the phone at once when the set of dead nodes changes. Since v2.238 the twin's downloads (the rule sets and node sets of the profile's http providers, and the geo databases) are mirrored to the phone too, so the phone's core does not fetch them itself. The phone's core still switches by itself when the chosen node fails for it: **the engine's result is a starting point, not a rule** (the VPN screen says so).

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

`services/vpn-core.js` runs the phone's twin on the main engine only (the one that serves the phone apps, `appsMain()`). It needs the switch on and a profile cached on the engine. The engine proxy's core runs on any engine ("The engine proxy" below); on a non-main engine there is never a twin.
- **When.** Always: the twin runs whenever the switch is on, this engine serves the phone apps, a profile is cached and the program exists. It does not wait for a phone and does not stop after one (until 2026-12-19 it started with a phone's VPN and stopped 15 minutes after the last poll, with warm runs of 5 minutes a day; both rules are gone).
  - The app still adds `vpn=1` to its poll while its VPN runs, and `GET /api/android-app/vpn-nodes` counts as such a poll. Such a poll is only noted: the status `phone_vpn_on` (on for 10 minutes after the last one) and an immediate tick when no twin runs.
  - The program is downloaded only once a phone's VPN was seen (or the engine proxy is on), so an engine that never had a phone fetches nothing. After that the twin starts by itself, also after a restart of the server.
- **One twin.** The engine has one owner (`vpn.owner()`), so there is one twin for that owner's profile. A profile with another **content key** restarts it (the proxies, groups, rules, proxy providers and rule providers; `contentKeyOf` in `services/vpn.js`, "The profile (engine side)" in [android-vpn.md](android-vpn.md)). A fetch that changed only a comment, a usage line, `dns` or another section outside those five renews the engine's text but does not restart the twin, which keeps running with the text it started with; the next restart takes the newest text. A copy without a key is compared by its SHA-256.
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
- **Every node, one by one** (`runNodeTests`, `nodesToTest`, `nextNodeState` in `services/vpn-core.js`; the user's request, T-Attention task 421).
  - *Which nodes.* The twin's `GET /proxies` lists everything the core knows: the profile's `proxies` and the nodes its proxy providers loaded. Groups (`Selector`, `URLTest`, `Fallback`, `LoadBalance`, `Relay`) and the built-ins (`DIRECT`, `REJECT`, `REJECT-DROP`, `PASS`, `COMPATIBLE`) are skipped. A node with a `dialer-proxy` is tested like any other; mihomo handles the chain. The list is read again at the start of every test run, so a changed profile or provider is followed.
  - *The test.* `GET /proxies/<node>/delay?url=…&timeout=5000`. The address is the `url` of the first url-test or fallback group whose `all` lists the node, else `https://www.gstatic.com/generate_204`.
  - *The rhythm.* A full round every 60 s (each node has its own next time, so the rounds do not drift into the tick of 15 s), at most 8 tests at the same time. The tests run beside the tick, not inside it, so a long round never holds up the proxy watch or the group tests.
  - *Alive and dead.* A node that answered is alive with its delay. A node that fails is tested again after 10 s (a timer asks for a tick then); two failures in a row make it **dead** (delay 0). Until the second failure what was known stays (a new node with one failure is not listed yet). A dead node is tested every round, and one success makes it alive again. The state is memory only (`state.nodes`: alive, delay, fails, at, next time); a restart of the twin keeps it, so dead nodes do not look alive for a moment.
  - *The routes.* `GET /api/android-app/vpn-nodes` has `nodes: { "<name>": { alive, delay } }` and `nodes_at` (the end of the last test run, ISO). The status has `nodes: { enabled, testing, groups, groups_at, tested_ago_s, total, alive, dead, at }`: the counts, not the list, and `at` is `nodes_at` (the time of the group choice moved to `groups_at`).
- **Load-balance** groups stay with the phone. mihomo cannot pin them (`PUT /proxies` needs a SelectAble group: Selector, URLTest or Fallback; `adapter/outboundgroup/util.go`, `hub/route/proxies.go`).
- **The push.** The event `vpn-nodes` (person scope) carries `{ groups: { group: node }, dead: [names], at }`; `dead` is the whole current list. When that does not fit the event's 3500 bytes, the event goes without data and the app fetches `GET /api/android-app/vpn-nodes`. The rule (`decideNodePush`, which wraps `decidePush`):
  - the choice of a group changed: push, at most once per 10 minutes, except at once when a node sent before is now dead (`decidePush`, unchanged);
  - the set of dead nodes changed (a node died, or a dead node lives again): push at once;
  - a change of delays alone is never pushed (the route has them);
  - **debounce**: at most one push per 5 s. A change inside the window waits (a timer for what is left) and goes out in one push with everything that came meanwhile; what was sent last (`state.sent`: groups, dead, time) is the base of the comparison.
- **The phone** (`EngineNodesRunner`):
  1. At each VPN start it asks `GET /api/android-app/vpn-nodes`, waiting at most 5 s (`EngineNodes.useEngine`). The engine's tests are used when the live connection runs and the engine says it tests. When the engine did not answer, they are used only if they were current less than 30 minutes ago. A 404 of an older engine, or the switch off, means the phone tests by itself, as before.
  2. For a run that uses the engine, the config turns the phone's periodic checks off (`engineTests`, `EngineNodes.turnOffPeriodicChecks`). Each url-test and fallback group gets an interval of 365 days wherever mihomo would check periodically, and so does each enabled provider health check (except a provider that a load-balance group uses). There is no "off" in mihomo for a group that lists proxies: its parser turns 0 into 300 s (`adapter/outboundgroup/parser.go`).
  3. Two checks remain: the one check when the core starts, and the check after failed dials (`max-failed-times`, `GroupBase.onDialFailed`), which does not depend on the interval. So the phone still leaves a dead node by itself.
  4. After the core answers, the engine's choice is pinned with `PUT /proxies/<group>` (only url-test and fallback groups, and only to a node of their own). mihomo keeps a pin only while the node passes its test: url-test's `fast()` uses it only while it is alive, and fallback's `findAliveProxy` drops a dead pin.
  5. A run where the phone tests by itself first drops the pins an earlier run left: `DELETE /proxies/<group>`, because the phone's `store-selected` keeps pins in the core's cache.
  6. The event `vpn-nodes` pins the new choice in the running core, without a restart.
  7. **Select groups** (`core/SelectFailover.kt`, applied by `EngineNodesRunner.watch` at a start, at an event and when the engine is current again; only while the VPN runs with the engine's tests, and only when the engine sends `nodes` or `dead`: an older engine changes nothing). The route's `nodes` (`{ name: { alive, delay } }`) and the event's `dead` list say which nodes the engine cannot reach. A Selector group whose current node (`now` of `GET /proxies/<group>`) is dead is switched with `PUT /proxies/<group>` to the alive member with the lowest engine delay. A member that is a group counts as alive when its own current node is alive (resolved down the chain, a cycle counts as not alive). `DIRECT`, `REJECT`, `REJECT-DROP` and `PASS` are never left and never chosen; a group with no alive member is left alone. A url-test or fallback group pinned to a dead node and without a new choice is unpinned (`DELETE`), so mihomo chooses again.
  8. **The person's pick comes back.** A switch remembers the original pick and the replacement per group (`VpnStore.selectPicks`, per profile content, small JSON). When the engine says the original works again and the group is still on the replacement, the group is switched back and the pick is forgotten. When the group is on neither (the person chose by hand), or back on the original, the pick is forgotten. Each switch is counted in Battery (`select-switches`).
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
| `GET /api/android-app/vpn-engine-core` | `{ enabled, serves_apps, supported, has_profile, core: { state: unsupported\|missing\|downloading\|ready\|failed, version, percent?, error? }, twin: off\|starting\|running, phone_vpn_on, error, nodes: { ..., total, alive, dead, at }, host_proxy, proxy }` |
| `PUT` or `POST /api/android-app/vpn-engine-core` | `{ enabled?: boolean, proxy_enabled?: boolean, proxy_mode?: 'process' \| 'system' \| 'tun', force?: boolean }`: the twin's switch and/or the engine proxy's switch and mode ("The three modes" below); the answer is the status. Needs `X-Requested-With`. |
| `GET`, `PUT` or `POST /api/vpn/engine-core` | the same two routes for the page (login of the page, no main-engine gate); the status carries `proxy` ("The engine proxy" below) |
| `GET /api/android-app/vpn-nodes` | `{ enabled, testing, groups, at, tested_ago_s, nodes: { name: { alive, delay } }, nodes_at }` |
| `GET /api/android-app/vpn-files` | `{ files: [{ name, kind: proxy-provider\|rule-provider\|geo, key, sha256, size, source? }] }` |
| `GET /api/android-app/vpn-file?name=` | one file of the list; `Range`, `If-Range`, the hash as the `ETag`; any other name is 404 |
| poll `GET /api/android-notices?...&events=1&vpn=1` | the answer adds `vpn: { testing, tested_ago_s }` |
| event `vpn-nodes` (person) | `{ groups, dead, at }` or no data |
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
- "Node health": "41 working, 0 not reachable (tested 1 min ago)", from the `nodes` of the engine's last round (left out for an older engine);
- "Last switch": "GPT: switched from A to B (A not reachable from the engine)", or "GPT: back to A (B works again)"; kept until the app process ends;
- "T01 runs its own proxy: its node tests may not be accurate", when the engine saw one;
- "Files from the engine: 5 (2 waiting for Wi-Fi)";
- "This phone": what the phone does itself now (the starting-point sentence, or why it tests by itself).

Battery (Settings › Battery) counts the engine's choices applied, the select-group switches, the phone's own test rounds, and the files mirrored with their bytes by network type (`PowerCounts.extra`).

## The engine proxy

The person's request (2026-12-12, T-Attention task 397): "add a proxy function with the mihomo core, so that all of T-Agent's traffic and T-Agent's terminals use this proxy". The engine runs its core as a local proxy for itself. This is the engine part; the page's card is in the page bundle.

### What it is

- **One core process.** The twin core of this document gets one more inbound while the switch is on: `mixed-port` (HTTP and SOCKS on one port) with `bind-address: 127.0.0.1` and `allow-lan: false`. `twinConfig(text, { port, secret, proxyPort })` adds exactly these two keys when `proxyPort` is given; without it the config is the twin's, with no inbound at all (the parity test with the phone's `VpnConfig.kt` holds for the default). The proxy config keeps everything else of the twin: `mode: rule`, the profile's proxies, groups, providers and rules, and the automatic url-test and fallback choices.
- **Loopback only, no authentication**, like the person's own local proxy app. Any program on this computer, of any user, can use the port. Nothing but 127.0.0.1 listens (`allow-lan: false`; the real test checks the listening sockets).
- **The core's own outgoing connections stay direct**: its environment is clean (no proxy variables) as before, so it never proxies itself. If this computer runs a TUN-mode VPN of another app, the core's traffic goes through that VPN like any other program's; this is not detected and not changed (the TUN mode of this engine refuses to start next to one, "The three modes").
- **Any engine** with a pinned program for its system can run it (since 2026-12-16, T-Attention task 413; before, only the main engine could): every engine fetches the VPN profiles it uses itself ("Several subscriptions" in [android-vpn.md](android-vpn.md)). Where the system has no pinned program (Windows) `proxy.available` is false and the switch is refused (409 `VPN_PROXY_UNAVAILABLE`); turning it off always works. Only the phone's parts stay on the main engine (`servesApps()`: the node tests, the mirrored files, the pushes, the warm runs): a non-main engine never starts the core for a phone. The download of the program follows the same rule as before (only after a need was seen: here the proxy's switch; only when update checks are on); the macOS-only modes and the pinned-program checks are unchanged.

### The setting

`system_state` key `vpn_engine_proxy_v1` = `{ enabled, port, mode?, subscription? }` (`services/vpn-core-proxy-setting.js`), scope **device**: it describes this computer's network, so each engine has its own and it is not synced. No row is the default: off, mode `process` (a missing or unknown `mode` means `process`; `process` is stored as no `mode`), subscription `default` (a missing or damaged `subscription` means `default`; it is stored only when another one is chosen). `subscription` is the id of a subscription of the shared list that this engine's proxy starts with ("The chosen subscription" below); the choice is the engine's own (device scope), the list is shared. `port` is the port the proxy listens on; null means the default `17890` is tried first (never 7890 or 7897, which Clash apps use). When the stored or default port is busy at a start, a free port is found, used and stored; the next start tries the stored one first. A bind that fails after the check (the core logs it and goes on without the inbound) is seen in the core's output: `PROXY_PORT_BUSY`, the port is forgotten and the next start picks another.

### Lifecycle

The core runs whenever **the switch is on OR the twin is wanted** (always, while the switch and the profile allow). With the switch on it starts at once, even without a phone, and the existing watch keeps it alive (a core that ends or does not answer within 180 s is started again with the same growing pauses). A ready proxy whose port stops accepting connections for three ticks in a row (the process is still there) is started again too. The switch changing while the core runs restarts it with the other config: with the port to add it, without to drop it (the simpler of the two options: a restart with the twin config; the new start waits until the old process has ended, so it does not meet its own port). A new profile content key restarts it as before. With the twin's own switch (`engine_core`) off the proxy still runs; it then tests no nodes for a phone and mirrors no files.

The program is downloaded on first need with the existing logic of `vpn-core-binary.js` (the download itself uses the GitHub route and the local proxy app of `lib/local-proxy.js`). A start that waits for the download is tried again when the download ends.

### States

The status of `GET /api/vpn/engine-core` (and of the app's route) has a field `proxy`:

```json
{ "available": true, "enabled": true, "state": "ready", "port": 17890, "error": null,
  "since": "2026-12-12T10:00:05.000Z", "profile": true, "other": null,
  "mode": "process", "system_proxy": { "state": "off", "error": null }, "tun": { "state": "off", "error": null } }
```

| `state` | When | `error` |
| --- | --- | --- |
| `off` | the switch is off | null |
| `starting` | on; the program is being fetched or the core is starting, but not ready | null |
| `ready` | the core answers `GET /version` AND the port accepts a connection | null |
| `failed` | on; the core ended, did not answer, the port was busy, the program could not be fetched, or the first fetch of the chosen (added) subscription failed | `PROXY_START_FAILED`, `PROXY_PORT_BUSY`, `PROXY_DOWNLOAD_FAILED`, `PROXY_SUBSCRIPTION_FAILED` |
| `no_profile` | on, but no profile of the chosen subscription is cached on this engine (the default: none set up yet), or the chosen subscription was deleted; nothing runs | null, or `PROXY_SUBSCRIPTION_MISSING` when the chosen subscription is gone |
| `unsupported` | this engine cannot run the core (no pinned program for its system, e.g. Windows) | `PROXY_UNSUPPORTED` when the switch is stored as on |

`mode`, `system_proxy` and `tun` belong to "The three modes": `mode` is the mode in force (a stored mode this engine cannot run counts as `process`), `system_proxy.state` is `off`, `starting`, `on`, `failed` or `unsupported`, `tun.state` is `off`, `starting`, `ready`, `failed` or `unsupported`; their `error` is a short code, never a path or a secret. `since` is the time of the last change of `state`; `port` is the port in use (else the stored one, else null); `profile` says whether a VPN profile is cached. `error` is a short code, never a message with a path or a secret. The status never contains the controller secret, a path or a proxy address. A new start after a failure shows `starting` again.

`other` says whether **another proxy** exists on this computer, as a kind only, never its address: `null`, `'env'`, `'local_app'` or `'system'`; if several apply, in this order.
- `env`: a proxy variable (`HTTP(S)_PROXY`, `ALL_PROXY`, either case) in the engine's own environment that neither the engine proxy nor the start-up look for a proxy app (`applyAtStartSync`, which `lib/local-proxy.js` remembers in `autoApplied()`) put there. While the engine proxy is ready the check is about the values it replaced.
- `local_app`: `applyAtStartSync` found a proxy app, or something accepts a connection on `127.0.0.1:7897` or `:7890` now.
- `system`: the macOS system proxy: `scutil --proxy` shows `HTTPEnable`, `HTTPSEnable`, `SOCKSEnable` or `ProxyAutoConfigEnable` as 1. Read only, 3 s limit; a failure, and every other system, give null.
The listener and the system proxy are looked at in the background at most every 60 s (`createOtherProxy` in `lib/engine-proxy.js`; a tick starts a look, the status reads the last one). A test process looks at nothing.

When another proxy exists and the person switches the engine proxy on, **the engine proxy wins** (the switch is an explicit choice) for the engine's own requests and for terminals started afterwards; the other proxy is never changed or stopped. When the engine proxy leaves `ready` (stopped, failed, switched off) exactly the previous variables are back in `process.env`: the person's own, or the ones `applyAtStartSync` set (so the engine goes back to the local proxy app). No file is ever edited.

### The chosen subscription

The person's request (2026-12-16, T-Attention task 413): each engine chooses its own subscription for its proxy; the person's aim is a work computer that sends only the traffic of one rule group of a Clash profile through the nodes (that routing is step B, not built; the engine's choice record can later get a `routing` field next to `subscription`).

- **The choice.** `PUT /api/vpn/engine-core { proxy_subscription: <id> }` (alone, or with `proxy_enabled` and `proxy_mode`; the id of a subscription of the shared list or `default`) stores `subscription` in `vpn_engine_proxy_v1`. An unknown id is 404 `VPN_SUBSCRIPTION_NOT_FOUND`, a bad one 400 `VPN_PROXY_INVALID`. With the TUN mode running the choice is refused (409 `VPN_SUBSCRIPTION_TUN_ACTIVE`: the TUN core keeps the profile it started with, "The three modes"), so what is shown is what runs.
- **One core process at a time, never two profiles in it** (`plan()` in `services/vpn-core.js`). The core of this engine is one process. Chosen = default: as before, one core in `vpn-core/home` with the default profile, the phone's duties and, with the switch on, the proxy port. Chosen = another subscription (and the switch on, and its profile cached): the core runs THAT profile in its own folder `vpn-core/home-proxy` (config, provider files and geo databases apart) with the proxy port, **for the proxy alone**: the phone's twin duties are paused (no node tests, no pushes, no warm runs, `files()` empty, `nodes.testing` false, so the phone tests by itself, as when the twin's switch is off), and the status says so (`proxy.twin_paused: true`; the page shows a line). Why not two processes: the lifecycle (one `state.run`, one pid file, the watch, the port choice, the system proxy and TUN that follow the proxy's core) assumes one core, and a second process would double all of it for a state that is rare (an engine that has a phone AND chooses another subscription); the folder apart keeps the files the phone mirrors from ever coming from the other profile. The cost is only that a phone's node tests pause on such an engine. When the proxy goes back to the default, or off, the core restarts with the default profile and the phone's duties return. A core is restarted when the chosen id or the content key of its profile changes (two subscriptions with the same content are still two runs).
- **The pid file** of a core in `home-proxy` also names that folder (`home`), and the leftover check compares the exact command of that folder; a pid file of the default folder keeps the old shape.
- **A missing choice is never replaced.** A deleted (or never existing) subscription gives `no_profile` + `PROXY_SUBSCRIPTION_MISSING` and the proxy does not run: not with the default, not with another subscription. If the phone's twin is wanted meanwhile, only the plain twin (no proxy port) runs. A chosen added subscription never fetched on this engine is `starting` while its one fetch runs (`ensureProfile`), then the core starts; a failed first fetch is `failed` with `PROXY_SUBSCRIPTION_FAILED` (the timer retries within the hour).
- **Status.** `proxy.subscription: { id, name (null: deleted), proxies, groups }` (the counts of the cached profile of that subscription) and `proxy.twin_paused`; no address and no key.
- **Not verified on a real machine**: a real core with a second profile, and the switch from one subscription to another while traffic flows (the unit tests use a fake process).

### Where the traffic goes

All of it is in `lib/engine-proxy.js`, driven by the state of the core: **activated exactly while `ready`**, deactivated at any other state, at once, also when the core ends (`child.on('exit')`) and at the server's exit.

1. **The environment of the process.** While ready: `HTTP_PROXY`, `HTTPS_PROXY` = `http://127.0.0.1:<port>`, `ALL_PROXY` = `socks5h://127.0.0.1:<port>`, their lower-case twins, and `NO_PROXY` / `no_proxy` = `localhost,127.0.0.1,::1,.local,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16` (the constant of `lib/local-proxy.js`). Whatever was there is saved and replaced; on leaving `ready` the saved values come back exactly (a variable that was not there is deleted). Everything started afterwards inherits it: `git` of the update check, the Claude Code query (plan usage), `curl`, `tcli`, and the shells of the terminals. The terminals' environment is built from `process.env` (`launchBase` in `routes/terminal.js`: the plain path, and `terminalEnvFor(runAs, process.env)` for the run-as-another-user path, which keeps these variables), Claude terminals included. The core itself is started with its own clean environment, and the `ssh` tunnels and links between engines are not started by the engine.
2. **Node's own requests** ignore the variables. While ready, `http.request`, `http.get`, `https.request`, `https.get` and the global dispatcher of `fetch` (undici's `Symbol.for('undici.globalDispatcher.1')`, which Node 24's `fetch` reads) are wrapped. For each request the host is looked at (`shouldProxy(host, { own, direct })`, pure): a public name or address goes through the proxy, using the agent and the dispatcher that Node itself builds for a proxy (`http.setGlobalProxyFromEnv`, captured and taken back: HTTP is sent in absolute form, HTTPS through `CONNECT`). **Never** through the proxy: `localhost`, `*.localhost`, `*.local`, loopback, 10/8, 172.16/12, 192.168/16, 169.254/16, 100.64/10 (Tailscale and carrier-grade NAT), 0/8, multicast and broadcast, the IPv6 equivalents (`::1`, `::`, `fe80::/10`, `fc00::/7`, `ff00::/8`, mapped IPv4), a name without a dot (a computer of the local network), odd numeric forms (`2130706433`, `0x7f.1`), the addresses and name of this computer (`os.networkInterfaces()`, `os.hostname()`), and the host of every linked engine (the table `remote_servers`, read at most every 30 s). The decision is made **for each request** from the state of that moment, so the switch needs no restart of the engine and a core that is not ready makes every request direct (fail open). The wrappers are installed when the proxy becomes ready and removed when it leaves `ready`; with the switch off nothing of the process is changed.
3. **The GitHub call sites** (`githubRequestOptions` of `lib/local-proxy.js`) hand their own `agent` over; a request with an `agent` option is never touched by the wrappers, so nothing is proxied twice. While ready the variable they read is the engine proxy's, so they use it; otherwise they behave as before (the person's variables or the local proxy app).
4. **The local proxy app.** At start `lib/local-proxy.js` may have put the variables of a proxy app into the environment. While the engine proxy is ready it wins; when it is off or not ready the environment is exactly what it was.

### What is NOT covered

- **`fetch` and the agents.** Covered: the global `fetch` (undici as bundled with Node 24.24), `http` and `https` `request`/`get` without an `agent` option. **Not covered:** a request that names its own `agent` (the GitHub call sites use the proxy through the variable, as above, others stay as they are), a library that built its own agent or its own sockets (`net.connect`, `tls.connect`, raw UDP, DNS lookups, `ws` with a plain `ws://` upgrade through an HTTP forward proxy), a module that took `request` out of `http` before the proxy became ready (`const { request } = require('http')` at load time), `NODE_USE_ENV_PROXY`, and an npm `undici` package of its own (none is installed here).
- **Programs that ignore proxy variables** go direct in the `process` mode. For the whole computer use the other two modes ("The three modes"); a program that ignores the system proxy settings still goes direct in `system` mode, and `tun` carries all of IPv4 (see its limits).
- **A terminal keeps the environment it was started with.** A shell that is already running does not get the variables when the proxy becomes ready and does not lose them when it stops (a stopped core then makes such a shell's proxied connections fail until the person unsets the variables or opens a new terminal). The page says so.
- **A shell startup file of the person** (`~/.zshrc` and the like) that sets proxy variables runs after the engine's environment is built and wins inside that terminal. This cannot be fixed without editing the person's files, which the engine never does; it is a known limit.
- **Another proxy of the computer** is not replaced in the `process` mode: its address is not touched, only the variables of the engine's process while the engine proxy is ready. In the `system` mode it is replaced only after the person agrees, and put back.

### The three modes

The person's request (2026-12-14, T-Attention task 409): use the engine's computer with the engine proxy as a whole, chosen in the Engine proxy card (the radio group under the switch, shown only where the engine sends `system_proxy` and `tun` and neither is `unsupported`). Only on macOS and only on the main engine (the same limit as the engine proxy); elsewhere both modes are `unsupported`, the route refuses them (409 `VPN_PROXY_MODE_UNAVAILABLE`) and turning off always works. The setting is `mode` of `vpn_engine_proxy_v1`; the route is `PUT /api/vpn/engine-core { proxy_mode: 'process' | 'system' | 'tun', force?: boolean }` (with or without `proxy_enabled`; the answer is the status). Changing the mode restarts nothing except what the mode needs.

1. **`process`** (the default): everything above. Only the engine's process and what it starts use the proxy.
2. **`system`** (`services/vpn-core-system-proxy.js`): the network proxy settings of macOS, HTTP, HTTPS and SOCKS, of every enabled network service point at `127.0.0.1:<the core's mixed port>`, with the exclusion list `localhost, 127.0.0.1, ::1, *.local, 10/8, 172.16/12, 192.168/16, 169.254/16, 100.64/10`. Only `networksetup` is used: no administrator rights. The engine's own requests still follow the `process` rules while ready (Node ignores the system settings).
   - *When*: set only while the proxy state is `ready` (the next tick after it), restored at once when it leaves `ready` (the core ended or stopped), at a mode change, at switch off, at the server's exit (`shutdownSync`, synchronous) and at the next start (crash recovery: `recover()` in `start()`, then applied again once ready).
   - *What is saved*: before the first change `system-proxy.json` (0600, in the core's folder of the data home) holds, for each service, the three proxies (enabled, server, port) and the bypass list. Restore writes them back and removes the file; a service that is gone is skipped, a restore that fails keeps the file for the next start. A proxy that was never configured keeps a switched-off `127.0.0.1` entry (`networksetup` cannot unset a server); it is off.
   - *Another proxy*: when a proxy of someone else is on in any service (HTTP, HTTPS, SOCKS or a PAC file), turning the mode on is refused with 409 `SYSTEM_PROXY_IN_USE` and nothing is changed, unless the request has `force: true` (the page asks first); their values are saved and come back. A proxy with a user name is never replaced (409 `SYSTEM_PROXY_AUTH`): the password cannot be read back. A failed change is rolled back and shown as `system_proxy: { state: 'failed', error: 'SYSTEM_PROXY_FAILED' }` (also `SYSTEM_PROXY_RESTORE_FAILED`).
3. **`tun`** (`services/vpn-core-tun.js`; this is the computer's "VPN" mode): the core gets a `tun` section (stack `mixed`, `auto-route`, `auto-detect-interface`, `dns-hijack`, `strict-route: false`) and the traffic of the whole computer goes through its rules. A real macOS NetworkExtension VPN needs Apple entitlements this project does not have, so a tunnel device of the core is how the VPN mode is done; the page and these docs say so.
   - *A second process.* The non-root twin (with the mixed port) keeps running as before; the TUN core is another process of the same pinned program, started as root from a root-owned folder (`/Library/Application Support/T-Agent/tun-core`, root:wheel 0755; see "Root-owned program and config" below) and with its own config (`tun.yaml`, 0600) and its own controller secret. It starts only when the person turned the mode on, the switch is on and the proxy state is `ready`.
   - *The password.* Our code never asks for or sees a password: the start and the stop are `osascript -e 'do shell script "…" with administrator privileges'`, so macOS shows its own prompt, at the start and again at the stop. Once per request: a cancelled prompt is `tun: { state: 'failed', error: 'TUN_NOT_AUTHORIZED' }` (nothing is changed, nothing runs), another failure `TUN_START_FAILED`; neither is tried again until the person asks again (a new request: the switch or the mode). A stop that fails or is cancelled is `TUN_STOP_FAILED` and the core stays known. A stored `tun` mode at a new server start without a surviving core is stored as `process`: the prompt never shows without the person.
   - *Only our own process is signalled.* Its pid is in `vpn-core/tun.pid`; the stop script compares the process's command line with the exact command we started (`<root-owned program> -d <root-owned home> -f <tun.yaml>`) before it sends a signal, never by the name "mihomo". A shell watch started with the core ends it when this server's process is gone (nobody is asked then: the server exits or crashes, the watch ends the tunnel); a core that survived anyway is taken over at the next start by its pid file and exact command line.
   - *Another tunnel.* Turning the mode on is refused with 409 `TUN_IN_USE` when a public address already leaves through a tunnel device (`route -n get 1.1.1.1` and `default`, as `host_proxy` sees it) and the core is not ours.
   - *Safety: what stays outside the tunnel.* This computer holds SSH reverse tunnels to a server and service links to other engines, and a TUN once broke them. The tunnel config therefore has: `route-exclude-address` and DIRECT rules (put before the profile's own) for loopback, 10/8, 172.16/12, 192.168/16, 169.254/16, 100.64/10 and multicast; the addresses of the hosts of every linked engine (the table `remote_servers` and the service links of `service_links_v1`, resolved to IPv4 when the core starts) and the peers of the connections that `ssh` holds at that moment (`lsof`, best effort), as `route-exclude-address` and DIRECT rules; the names of those hosts as `DOMAIN` DIRECT rules and in `dns.fake-ip-filter`, so they resolve to their real address; and `auto-detect-interface: true`, so the core's own connections (nodes, downloads, DNS) leave through the real interface, not through its own tunnel. This is the unit test of the generated config. The addresses are read once at the start: a tunnel or link added later is not excluded until the person turns the mode off and on.
   - *The twin's node tests.* Next to a TUN the twin is given `interface-name` (the real interface, from `route -n get default`, remembered), so its test requests bypass the tunnel device and the delays stay the ones of the real network; the twin restarts once when the mode changes.
   - *The engine's own variables.* With a tunnel carrying everything the engine's environment is not changed (`tun`); the `process` and `system` modes change it as above.
   - *Not done.* A profile change while the tunnel runs does not restart it (that would ask for the password again): turn the mode off and on. The root core's files in `tun-core/home` (geo databases, cache, the last `tun.yaml` with its per-start secret, 0600) belong to root and stay; the next start replaces the config. IPv6 is not routed through the tunnel.
   - *Root-owned program and config.* What runs as root is never a file a program of the person can write. The one administrator prompt runs one script that (1) makes `tun-core` (root:wheel 0755, refused when it is a symlink), (2) copies the pinned program from `vpn-core/` to `tun-core/mihomo-<version>` (root:wheel 0755) and checks the copy as root: its size and SHA-256 must equal `binary_size` and `binary_sha256` of `scripts/vpn-core.json`; (3) makes `tun-core/home` (root:wheel 0700) and copies the config there from a temporary 0600 file of ours (`vpn-core/tun-stage.yaml`), checking the copy against the SHA-256 of the text we wrote, then removes the temporary file; (4) starts only the copy in `tun-core`. When a check fails the script prints `TUN_CORE_VERIFY_FAILED`, removes the copy and starts nothing (the status is `failed` with that code; the client text falls back to the generic start failure). The pid file and the exact-command-line checks (start watch, stop script, adoption) use the root-owned paths; a pid file that names the `vpn-core/` original is not adopted. What is guaranteed: replacing `vpn-core/mihomo-<version>` or the staged config after the check changes nothing that runs as root, and a replaced program is refused at the next start. What is not: a program that is replaced before the prompt is shown is caught by the hash only after the person approved (the prompt is still macOS's own and shows the script).

### Safety

A core that is down must never make the engine worse than before: the in-process requests are direct whenever the state is not `ready`; terminals started while `ready` point at the port (and fail, rather than go direct, if the core dies later: see the limit above); the existing watch restarts the core; the status says `failed` or `starting`. The core's controller secret is only in the 0600 config, as before.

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
  - the files: which are offered, the event and its gap, and the routes with Range and the ETag.
- `test/vpn-core-nodes.test.js`: the node list and its test addresses, the two-failure rule and recovery, the push decision (dead set, debounce, delays alone, group moves), and whole runs on a fake clock with a stub controller (all nodes tested, 8 at a time, rounds every 60 s, the retest after 10 s, dead and alive again pushed, too large data, a node that left the profile).
- `test/vpn-core-real.test.js` is opt-in: `TAGENT_VPN_CORE_REAL=1 npm run test:quick -- --timeout 600 test/vpn-core-real.test.js`. It downloads the real pinned program into a temporary folder and runs the twin with a made-up profile. The nodes are local HTTP proxies on 127.0.0.1 (fast, 400 ms slow, dead), and the test address and the providers are a local server. It checks:
  - the choice: url-test takes the fastest, fallback the first alive;
  - that each CONNECT came straight from 127.0.0.1;
  - the provider files and their hashes, and the list the phone mirrors;
  - that only the controller listens;
  - the clean stop, with the config removed.

  It ran on a macOS x64 engine for v2.237: the download took 43 s, the delays were 3 ms and 404 ms, and the dead node failed.
- `test/vpn-engine-proxy-subscription.test.js`: the chosen subscription (the core in its own folder with only its profile, the phone's duties paused and back, a restart at a change of the choice or of the content, a deleted or never fetched or failed one, a non-main engine, the setting row, the choice and its refusals, the route, a left core of the other folder). `test/vpn-subscriptions.test.js`: the subscription list (service, routes, merge, two devices).
- `test/vpn-engine-proxy.test.js`: the config with the mixed-port (127.0.0.1, `allow-lan` false, nothing else changed), the setting row, the states (off, starting, ready only when the core answers and the port accepts, failed after an end, `no_profile`, `unsupported`, the download failure, a busy port that moves and is stored), the traffic that follows the state, the restarts at a change of switch or profile, the status contract (no secret, path or address) and the routes of the page and the app.
- `test/engine-proxy.test.js`: `shouldProxy` (public yes; loopback, private ranges, `.local`, link-local, IPv6 loopback no), the environment (taken over and given back exactly, with the person's variables and the start-up look's), `proxy.other` for each kind with injected probes (no real `scutil`), and requests through a stub proxy for a public name (`http`, `https`, `fetch`) and straight for a loopback server, an explicit agent untouched, no double proxying of the GitHub call sites, fail open after `deactivate`. `test/engine-proxy-terminal.test.js`: the terminals' environment while ready and after.
- `test/vpn-computer-modes.test.js`: the TUN config (the tun section and every exclusion, the private ranges, linked addresses and names, `auto-detect-interface`), the exclusions read from the tables and `lsof`, the system proxy with a fake `networksetup` (apply, exact restore, another proxy and `force`, a PAC file, a password, crash recovery, a failed change), the TUN core with a fake administrator prompt (one prompt per request, cancelled, the exact-command check before a stop, adopting, `TUN_IN_USE`), the lifecycle (applied only while ready, restored at every exit, the twin bound to the real interface, status contract) and the route (`proxy_mode`, `force`, the 409 codes). No real network setting is changed, no tunnel is started and `osascript` never runs; `scripts/test-h5-engine-proxy-browser.cjs` has the mode choice (the `PUT`, the warning, the confirmation before `force`).
- **Not proved on a real machine**: a real system proxy change on a Mac, a real TUN start with the macOS prompt, and the routes of the SSH tunnels and service links next to it. The first run of each is to be watched by the person.
- The real run also starts the proxy: the state is `ready`, only the controller and the proxy listen (both on 127.0.0.1), and an HTTP request through the mixed-port reaches a local server.
- On the phone: the JVM tests `EngineNodesTest`, `EngineFilesTest`, `PowerReportTest`, `EngineEventsTest` and `NoticesTest`.

## Limits

- **A proxy on the engine's own computer.** The twin's tests and downloads leave the engine like any other program's traffic. When a proxy app there captures traffic with a TUN device (the default route or split routes through `utun*` or `tun*`), the delays describe "through that proxy", and a dead node can look alive. That cannot be fixed from here. The status reports what it sees (`services/vpn-core-host.js`: read-only, cached 10 minutes), and the screen then says "T01 runs its own proxy: its node tests may not be accurate". What it checks:
  - macOS: `route -n get 1.1.1.1` and `route -n get default` (TUN: either leaves through a tunnel interface), `scutil --proxy` (system proxy settings) and the process names;
  - Linux: `/proc/net/route` (TUN: a default route, or the pair `0.0.0.0/1` + `128.0.0.0/1`, on a tunnel interface), the server's own `HTTP(S)_PROXY` and `ALL_PROXY` variables, and the process names. The desktop's proxy settings are not read.

  Why the public address and not only `default`: many proxy apps leave the default route on the real interface and add more specific split routes. Clash Verge's TUN on macOS adds `1/8, 2/7, 4/6, 8/5, 16/4, 32/3, 64/2, 128.0/1` via its `utun` device, so `route -n get default` says `en0` while `route -n get 1.1.1.1` says `utun4` (seen on the Mac mini TM1). The probe address is numeric, so no DNS lookup is made, and `route -n get` only reads the routing table. Linux policy routing (`ip rule`) is not read.

  The system proxy settings alone do not carry the twin's traffic: mihomo does not read them, and the twin's environment has no proxy variables. They are reported because they show a proxy app that may also turn TUN on. Connections to 127.0.0.1 are never affected; the real run checks that.
- **The engine proxy and the computer's own proxy.** See "The engine proxy": `proxy.other` reports one, the engine proxy wins while ready and gives the previous variables back; the core's own connections follow the computer's network (a TUN-mode VPN of another app there carries them too; this engine's own TUN mode keeps them on the real interface, "The three modes").
- **The engine's network is not the phone's.** A node fast from the engine may be slow from the phone, and the engine cannot see a block on the phone's network. Hence the starting point: the phone's core still leaves a node that fails for it.
- **Device limits.** The engine connects to the nodes as one more device. A provider that limits devices may count it; the switch's text says so. Since the node watch the engine does so **all the time**, not only while a phone's VPN is on.
- **Traffic of the node tests.** One small request per node per minute (the delay test is a `generate_204` style request through the node), so a profile of N nodes costs about N tests a minute (82 nodes: about 82 a minute, a few kilobytes each), plus the group tests and an extra test 10 s after each failure. The twin is a CPU and memory cost of a small mihomo process on the engine all day. A provider that blocks frequent requests, or that lists the engine as a device, sees the engine all the time.
- **The engine's view.** A node that works from the engine may not work from the phone's network (and the other way round). `dead` means dead for the engine; the phone's own core still leaves a node that fails for it.
- **Not proved on a device yet.** The app side ran only as JVM tests and an APK build; there was no device. A real engine and phone have to prove:
  - the phone's poll carries `vpn=1` while the VPN is on, and the twin keeps running without a phone;
  - the pins hold, and a dead pinned node is left by the phone's core;
  - "This phone" changes after 30 quiet minutes, and the Battery counters move;
  - the radio wake-ups go down with the screen off;
  - the files are mirrored (small ones on cellular, large ones on Wi-Fi), the providers run as `type: file`, a changed rule set is reloaded without a restart, and the phone's core downloads nothing the engine offers.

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

`services/vpn-core.js` runs the phone's twin on the main engine only (the one that serves the phone apps, `appsMain()`). It needs the switch on and a profile cached on the engine. The engine proxy's core runs on any engine ([vpn-engine-proxy.md](vpn-engine-proxy.md)); on a non-main engine there is never a twin.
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

- **Which groups.** For each `url-test` and `fallback` group (`testedGroups`: name, type, the group's `url`, `interval`, `timeout` and `tolerance`). The groups are **not tested on their own any more** (v2.273): every member that is a node is tested by the round below, so a group test would only repeat it, and mihomo's own `now` (the pick right after a group test, which chose a fast node even when it had just come back) is no longer read. The engine chooses itself, below.
- **The choice** (`chooseGroupNode`, `stabilityOf` in `services/vpn-core.js`; T-Attention task 426; the owner's log of 13 hours showed two groups changing their choice 160 times and 34 urgent pushes for dead nodes). It runs at the end of every node round and after a phone's dial-failure report. The members of a group are the `all` list of the twin's `GET /proxies` (provider nodes included, in the profile's order).
  1. **Stable node.** The engine keeps, per node, the good tests in a row, the last 5 good delays and the alive-to-dead changes of the last 60 minutes (memory only; a restart of the twin keeps it). A node is *stable* when it is alive, has had at least 5 good tests in a row (5 rounds, about 5 minutes) and has at most 1 alive-to-dead change in the last 60 minutes. A node that is alive and not flapping but has a failure waiting for its retest is *held*: a current choice is kept through one failed test, so a lost packet never moves a group. Nodes that are not stable are used only when no member is stable.
  2. **url-test group.** The candidates are the stable alive members (the built-ins `DIRECT`, `REJECT` and the like are never picked unless they are the only members), compared by the **median of the node's last 5 good delays**, not one sample. The current choice stays while it is alive and held. It moves to the best candidate for speed only when that one is faster by at least `max(the group's tolerance, 50 ms)` and by at least 30 % of the current delay, and at most once per 30 minutes per group (reason `faster`, never urgent). A current choice that is dead or left the group is replaced at once (reason `dead`, urgent as before: the node sent before is dead); one that is alive but flapping (2 or more deaths in the hour) is replaced at once with reason `unstable` (not urgent, because the node still answers). With no member alive the choice stays.
  3. **fallback group.** The first member in the profile's order that is stable, else the first alive. The current choice stays while it is alive and held even when an earlier member comes back, until that earlier member has been stable for 10 minutes; then the group goes back to it (reason `recovered`, not urgent). Dead or flapping current choices are replaced at once (`dead`, `unstable`). `DIRECT` and the other built-ins stay as the profile lists them: they always answer, but never count as stable, so they are chosen only when no real member is alive.
  4. **Nested groups and providers.** A member that is a group is resolved through its own choice (the engine's for a url-test or fallback group, mihomo's `now` for a select group): it is dead for the outer group when that node is dead. Provider nodes are plain nodes of the list.
  5. The state `state.current` and `state.alive` (the members that answer) feed the same push rules as before.
- **Every node, one by one** (`runNodeTests`, `nodesToTest`, `nextNodeState` in `services/vpn-core.js`; the user's request, T-Attention task 421).
  - *Which nodes.* The twin's `GET /proxies` lists everything the core knows: the profile's `proxies` and the nodes its proxy providers loaded. Groups (`Selector`, `URLTest`, `Fallback`, `LoadBalance`, `Relay`) and the built-ins (`DIRECT`, `REJECT`, `REJECT-DROP`, `PASS`, `COMPATIBLE`) are skipped. A node with a `dialer-proxy` is tested like any other; mihomo handles the chain. The list is read again at the start of every test run, so a changed profile or provider is followed.
  - *The test.* `GET /proxies/<node>/delay?url=…&timeout=5000`. The address is the `url` of the first url-test or fallback group whose `all` lists the node, else `https://www.gstatic.com/generate_204`.
  - *The rhythm.* A full round every 60 s (each node has its own next time, so the rounds do not drift into the tick of 15 s), at most 8 tests at the same time. The tests run beside the tick, not inside it, so a long round never holds up the proxy watch or the group tests.
  - *Alive and dead.* A node that answered is alive with its delay. A node that fails is tested again after 10 s (a timer asks for a tick then); two failures in a row make it **dead** (delay 0). Until the second failure what was known stays (a new node with one failure is not listed yet). A dead node is tested every round, and one success makes it alive again. The state is memory only (`state.nodes`: alive, delay, fails, at, next time); a restart of the twin keeps it, so dead nodes do not look alive for a moment.
  - *The routes.* `GET /api/android-app/vpn-nodes` has `nodes: { "<name>": { alive, delay } }`, `nodes_at` (the end of the last test run, ISO), `tested_ago_s` (the age of the last finished node round: it is the age of `at`, the end of the round that made the choice), `round_s` (the round interval, 60) and `twin_started_s` (how long ago the twin started, null with no twin). The status has `nodes: { enabled, testing, groups, groups_at, tested_ago_s, total, alive, dead, at }`: the counts, not the list, and `at` is `nodes_at` (the time of the group choice moved to `groups_at`).
- **Load-balance** groups stay with the phone. mihomo cannot pin them (`PUT /proxies` needs a SelectAble group: Selector, URLTest or Fallback; `adapter/outboundgroup/util.go`, `hub/route/proxies.go`).
- **The push.** The event `vpn-nodes` (person scope) carries `{ groups: { group: node }, dead: [names], at }`; `dead` is the whole current list. When that does not fit the event's 3500 bytes, the event goes without data and the app fetches `GET /api/android-app/vpn-nodes`. The rule (`decideNodePush`, which wraps `decidePush`), written to keep the push quiet when most of a profile's nodes (free or unstable ones, 82 in the owner's case) are not what a phone uses:
  - **Urgent, at once** (debounced, below): the choice of a group moved because the node sent before for it is now dead (`decidePush`'s `'dead'`), or a node in the **in-use set** (below) is dead now and was not in the dead list last sent.
  - **Everything else waits**: an unused node dying, any recovery, a group choice that moved only because another member got faster. It rides on the next push; when something is still unsent, one push at most every 30 minutes (`pushGapMs`).
  - a change of delays alone is never pushed (the route has them);
  - **debounce**: at most one push per 5 s. A change inside the window waits (a timer for what is left) and goes out in one push with everything that came meanwhile; what was sent last (`state.sent`: groups, dead, time) is the base of the comparison.
  - **The in-use set.** The phones tell the engine which leaf nodes their running core actually uses (`POST /api/android-app/vpn-in-use`, below); the engine keeps the union of every phone's list seen in the last 10 minutes, in memory only. The nodes a group was last sent as a choice count as in use too, with no report needed. With no report from any phone (an older app), only the sent group choices are urgent, as before.
- **Recovery needs proof.** A dead node lives again only after 3 good tests in a row (`nodeOksToLive`, about 3 minutes); one failure in between resets the count. Dead stays after 2 failures in a row, as before.
- **Counters for checking** (`pushCounts`, in `status.nodes` of the engine-core routes): `pushes_24h` and `urgent_24h` (the `vpn-nodes` events of the last 24 hours and how many were urgent), `phone_failures_24h` (the phone's dial-failure reports the engine's own test did not confirm), `forced_24h` (the "test now" rounds). The VPN screen's "Node health" row appends "pushed 3 times today" (optional; the owner may read it from the status instead).
- **The phone** (`EngineNodesRunner`):
  1. At each VPN start, the phone asks whether to use the engine's tests (`EngineNodes.useEngine`). It is the person's choice: **"Let the engine choose nodes"**, a switch in the VPN screen's "Main engine" section, on by default, stored per phone (`VpnStore.engineChooses`, like the mode Rule/Global/Direct: it is not synced, because it describes how this phone runs its own core). With the switch off, the run starts in self mode and the engine is never asked.
  2. With the switch on, the phone asks the engine for a fresh result with at most 5 s to spend: **"test now"** (`POST /api/android-app/vpn-test-now`, below) when the cached result is older than 2 minutes or unknown (`EngineNodes.startUsesTestNow`; up to 3.5 s, the rest of the 5 s for the plain `GET` that follows if it did not answer in time), else the plain `GET /api/android-app/vpn-nodes`. The engine's tests are used when the live connection runs and the answer says `enabled && testing` with a result fresh within 5 minutes (`EngineNodes.STALE_MS` = `EngineMode.FRESH_MS`); when the engine did not answer at all, they are used only if they were current less than 5 minutes ago. A 404 of an older engine, no fresh answer, or the switch off: the run starts in self mode, same as before (this is not a change of the switch, and the next start tries the engine again).
  3. For a run in engine mode, the config turns every url-test and fallback group into a plain `select` group with the same members (`EngineNodes.convertGroups`; `proxies`, `use`, `filter` stay, `url`, `interval`, `tolerance`, `lazy`, `timeout`, `max-failed-times` and `expected-status` go), so the phone's core does no delay test and no automatic switching for them at all; the `365-day interval` trick of turning periodic checks off is no longer needed for the groups themselves. Each enabled provider health check still gets the long interval (except a provider a load-balance group uses); load-balance groups stay with the phone, as they cannot be a select group or be chosen for by `PUT /proxies`.
  4. After the core answers, each group the run converted is set to the engine's choice with `PUT /proxies/<group>` (`EngineNodes.pins`): the engine's named choice when it is a member and alive by the engine's health (or by the phone's own view of it, below); otherwise the first member that works, else the first member. A group already on that node gets no call.
  5. A run in self mode first drops the choices an earlier run left in the core's cache: `DELETE /proxies/<group>` for every url-test and fallback group (`profile.store-selected` would otherwise keep them).
  6. The event `vpn-nodes` sets the new choices in the running core, without a restart, and the select groups of the *profile itself* (the person's own Selector groups, never the ones the run converted) are moved away from a dead current node (`core/SelectFailover.kt`, "the original pick comes back" rule, unchanged).
  7. **Reporting the nodes in use** (`POST /api/android-app/vpn-in-use`, `SelectFailover.inUse`): at VPN start, after each switch or pin the phone makes, and on a wake-up it has anyway when the set changed or the last report is 5 minutes old (no new timer). The leaf node of every group's `now`, resolved through nested groups, without `DIRECT`/`REJECT`/`REJECT-DROP`/`PASS`, at most 64 names of at most 200 characters. The engine answers 204; a 404 (an older engine) stops the phone asking again in that process.
  8. **"Test now"** (`POST /api/android-app/vpn-test-now`): the VPN screen's "Test now" row asks the engine to run a full node round and the group tests at once, and applies the fresh answer like an event (same shape as the plain `GET`, plus `fresh`). It is also used at a start (above) and right after a phone-side dial failure when no other node works for the phone (below). No timer.
  9. **The phone's own network** (`core/DialFailures.kt`): the engine tests from its own network, so a node that works there but not for this phone (an operator block, a filtered Wi-Fi) looks fine to it. At the same wake-ups as the in-use report, the phone reads the end of its running core's log (mihomo writes dial errors at the level the phone uses) for failed dials through a node a group uses now. Three failures of one node within 60 s to at least two different targets (`DialFailures.suspects`; one site down fails on every node, so one target alone proves nothing) make it suspect: the phone tests that node itself once (`GET /proxies/<node>/delay`); if that too fails, the node goes in the phone's **bad list** (memory only, `EngineNodesRunner`'s `bad` map, 30 minutes each) and every group on it moves at once to the best other node (engine health with the bad list counted, `DialFailures.effective`, then `SelectFailover.plan`/`EngineNodes.pins`); the phone also reports it, `POST /api/android-app/vpn-node-failed` (below). After 30 minutes, at a wake-up, the phone tests the node once more and drops it from the list when it works.
     - **Without the engine reachable**, the same failover still works: the replacement comes from the last engine data the phone has (`lastHealth`, kept across events that bring only the dead list); with none, or every node bad, the phone tests the group's own members itself (`GET /group/<name>/delay`) and takes the fastest (`DialFailures.fastest`). This is a node switch only, never a change of mode.
     - A failure is ignored while no network that is not the VPN itself is validated (`ConnectivityManager`): without one, every dial fails for every node and nothing is learnt from it.
  10. **The hint, never an action.** In engine mode, when the live connection has been "Can't reach" for 2 minutes, or no answer of the engine arrived for longer than the poll's current wait plus 2 minutes (the UNREACHABLE path), or the engine itself reports that its last node round is older than 5 minutes (`EngineMode.hint`, STALE), the "This phone" row says so. **Freshness is what the engine reports, not how long ago the phone asked** (v2.273; the first version compared `now - (answer time - tested_ago_s)` with 5 minutes, and `tested_ago_s` was the age of the last *group* test, up to 300 s, while the poll's answer comes only when its wait ends, up to 300 s: the hint showed 40 times in 13 hours, 7 h 27 min in all, while the engine tested 2852 rounds). The phone keeps the last report (`VpnRuntime.engineReport`: when the answer came, `tested_ago_s`, `twin_started_s`) from each poll answer, fetch and event; STALE needs that latest report itself to say more than 5 minutes, and an engine that reports a twin start less than 3 minutes ago (a profile change restarts the twin and its rounds) gets no hint until then. The row says so and suggests turning the switch off ("T01 not reachable for 3 min: nodes are not being tested. Turn off 'Let the engine choose nodes' to test on this phone."). This is a hint only: the mode never changes by itself, and there is no system notification.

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
| `GET`, `PUT` or `POST /api/vpn/engine-core` | the same two routes for the page (login of the page, no main-engine gate); the status carries `proxy` ([vpn-engine-proxy.md](vpn-engine-proxy.md)) |
| `GET /api/android-app/vpn-nodes` | `{ enabled, testing, groups, at, tested_ago_s, round_s, twin_started_s, nodes: { name: { alive, delay } }, nodes_at }` |
| `POST /api/android-app/vpn-in-use` | `{ nodes: [name] }` (at most 64 names of at most 200 characters): the leaf nodes this phone's core uses now; 204, or 400 for an invalid list. Needs `X-Requested-With`. |
| `POST /api/android-app/vpn-node-failed` | `{ node }` (at most 200 characters): a dial through `node` failed on this phone; the engine tests it at once, outside the 60 s round; 202, or 429 over 10 a minute per phone. Needs `X-Requested-With`. |
| `POST /api/android-app/vpn-test-now` | a full node round and the group tests at once; answers like the plain `GET` plus `fresh: true\|false` (200), or `{ running: true }` (202) when the round did not end within 20 s — its result then goes out by the normal push rules. At most one forced round per 30 s per engine; inside that window the latest result is answered at once with `fresh: false`. Needs `X-Requested-With`. |
| `POST /api/android-app/vpn-log` | `{ events: [{ t, kind, ...fields }] }` (at most 500 events and 256 KB): the phone's own events for the VPN log ([vpn-log.md](vpn-log.md)); every event is checked, unknown kinds and wrong types are rejected one by one, unknown fields are dropped; `{ accepted, rejected }` (200), 400 for a body that is not a list of at most 500, 413 over 256 KB, 429 over 30 uploads a minute per phone. Needs `X-Requested-With`; the device label is the header `X-T-Agent-Device`. |
| `GET /api/vpn/log?since=&src=&kind=&limit=` | the log's lines, oldest first (`since`: `30m`, `24h`, `7d` or an ISO date; `src`: `engine` or `phone`; `kind`; `limit` up to 20000, the newest ones when there are more): `{ lines, count, since }`. The page's login, no phone gate, but 409 `APP_MAIN_ENGINE_ONLY` on an engine that does not serve the phone apps (the log is on the main engine). `tcli vpn` reads it through the relay `GET /api/tcli/vpn/log` (the terminal credential, this machine only). |
| `GET /api/android-app/vpn-files` | `{ files: [{ name, kind: proxy-provider\|rule-provider\|geo, key, sha256, size, source? }] }` |
| `GET /api/android-app/vpn-file?name=` | one file of the list; `Range`, `If-Range`, the hash as the `ETag`; any other name is 404 |
| poll `GET /api/android-notices?...&events=1&vpn=1` | the answer adds `vpn: { testing, tested_ago_s, round_s, twin_started_s }` |
| event `vpn-nodes` (person) | `{ groups, dead, at }` or no data |
| event `vpn-files` (person) | no data |

All these routes are the app's (login, the main-engine gate `APP_MAIN_ENGINE_ONLY`). An older engine answers 404, and a new app then does everything itself.

## The switch and state

- **The switch.** "Test nodes and download rule sets on the main engine", on by default (v2.237 called it "Test nodes on the main engine": the files came in v2.238). Its supporting text: "T01 connects to your nodes to test them. A provider that limits devices may count it as one."
- It is stored as `engine_core: false` inside the shared setting `vpn:<owner>`, only while it is off, so the settings sync group `vpn` carries it to every engine. A value from a peer without the field means on.
- **The twin's state** is runtime: in the server's memory, plus the pid file and the program in `vpn-core/`. There is no new state key.

## The VPN screen

The section "Main engine" (`VpnActivity.buildEngineCore`) appears only when the engine answers the status route. Its rows:
- the switch "Test nodes and download rule sets on the main engine" (the server-side switch, shared by every engine);
- the engine's core: "Ready, mihomo v1.19.34", "Downloading 40%", "Failed: <reason>", "Not supported on this engine's system", or "Off";
- "Nodes tested 2 min ago by T01: Auto → HK 01 + 2 more";
- "Node health": "41 working, 0 not reachable (tested 1 min ago)", from the `nodes` of the engine's last round (left out for an older engine); optionally appends "pushed 3 times today" from `pushes_24h`;
- **"Let the engine choose nodes"**: the per-phone switch, on by default. Supporting text "Off: this phone tests the nodes itself, as before." Changing it while the VPN runs reloads the running core into the other mode at once.
- **"Test now"**: a text-button row that asks the engine to test every node at once and apply the result; shows "Testing…" while it runs, then the normal rows refresh with the counts.
- "Last switch": "GPT: switched from A to B (A not reachable from the engine)", "GPT: switched from A to B (A failed on this phone)" when the phone's own dial-failure failover made the switch, or "GPT: back to A (B works again)"; kept until the app process ends;
- "T01 runs its own proxy: its node tests may not be accurate", when the engine saw one;
- "Files from the engine: 5 (2 waiting for Wi-Fi)";
- "This phone": in engine mode, "The engine chooses the node of each automatic group of this phone; the phone does not test them" — or, as a **hint only**, "T01 not reachable for 3 min: nodes are not being tested. Turn off 'Let the engine choose nodes' to test on this phone." (`EngineMode.hint`; never an automatic switch). The hint appears only when the engine itself reports results older than 5 minutes (after a twin start it gets 3 minutes), or when no answer arrived for longer than the poll's wait plus 2 minutes; how long ago the phone last asked does not matter. With the switch off, "This phone tests nodes itself: 'Let the engine choose nodes' is off", or the engine's own switch off, or "could not be asked when the VPN started" (a run that fell back to self mode at its start).

Battery (Settings › Battery) counts the engine's choices applied, the select-group switches (including the phone's own dial-failure failover), the phone's own test rounds, and the files mirrored with their bytes by network type (`PowerCounts.extra`).

## The engine proxy

See [vpn-engine-proxy.md](vpn-engine-proxy.md): a mixed-port on the same core, its states, the chosen subscription, the three modes (process, system, TUN) and what is not covered.

## The VPN log

See [vpn-log.md](vpn-log.md): the engine's and the phone's events as JSON lines, kept 14 days, and `tcli vpn log` and `summary`.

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
- `test/vpn-core-nodes.test.js`: the node list and its test addresses, the two/three-test rules and recovery, the push decision (in-use set, the 30-minute batch, debounce, delays alone, group moves, no phone report), the in-use route, the node-failed route (its immediate test, rate limit, gate), the test-now route (joining a running round, the 30 s window, the 20 s time-out), and whole runs on a fake clock with a stub controller (all nodes tested, 8 at a time, rounds every 60 s, the retest after 10 s, in-use vs unused deaths, recovery after three good tests, too large data, a node that left the profile, the 24-hour counters).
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
- On the phone: the JVM tests `EngineNodesTest` (the mode flags, pins/unpins, the config conversion into select groups, "test now" timing), `EngineModeTest` (the hint: reported freshness, the unreachable path, the twin-restart grace; the fastest-member failover), `DialFailuresTest` (the log parsing, the 3-in-60s/two-target rule, the bad list and its expiry, the health with the bad list counted), `SelectFailoverTest` (including the in-use computation and its resend rule, and the `skip` of engine-chosen groups), `EngineFilesTest`, `PowerReportTest`, `EngineEventsTest` and `NoticesTest`.

## Limits

- **A proxy on the engine's own computer.** The twin's tests and downloads leave the engine like any other program's traffic. When a proxy app there captures traffic with a TUN device (the default route or split routes through `utun*` or `tun*`), the delays describe "through that proxy", and a dead node can look alive. That cannot be fixed from here. The status reports what it sees (`services/vpn-core-host.js`: read-only, cached 10 minutes), and the screen then says "T01 runs its own proxy: its node tests may not be accurate". What it checks:
  - macOS: `route -n get 1.1.1.1` and `route -n get default` (TUN: either leaves through a tunnel interface), `scutil --proxy` (system proxy settings) and the process names;
  - Linux: `/proc/net/route` (TUN: a default route, or the pair `0.0.0.0/1` + `128.0.0.0/1`, on a tunnel interface), the server's own `HTTP(S)_PROXY` and `ALL_PROXY` variables, and the process names. The desktop's proxy settings are not read.

  Why the public address and not only `default`: many proxy apps leave the default route on the real interface and add more specific split routes. Clash Verge's TUN on macOS adds `1/8, 2/7, 4/6, 8/5, 16/4, 32/3, 64/2, 128.0/1` via its `utun` device, so `route -n get default` says `en0` while `route -n get 1.1.1.1` says `utun4` (seen on the Mac mini TM1). The probe address is numeric, so no DNS lookup is made, and `route -n get` only reads the routing table. Linux policy routing (`ip rule`) is not read.

  The system proxy settings alone do not carry the twin's traffic: mihomo does not read them, and the twin's environment has no proxy variables. They are reported because they show a proxy app that may also turn TUN on. Connections to 127.0.0.1 are never affected; the real run checks that.
- **The engine proxy and the computer's own proxy.** See [vpn-engine-proxy.md](vpn-engine-proxy.md): `proxy.other` reports one, the engine proxy wins while ready and gives the previous variables back; the core's own connections follow the computer's network (a TUN-mode VPN of another app there carries them too; this engine's own TUN mode keeps them on the real interface, "The three modes").
- **The engine's network is not the phone's.** A node fast from the engine may be slow from the phone, and the engine cannot see a block on the phone's network. The phone's own dial-failure failover (`core/DialFailures.kt`) covers this: three failed dials through a node in 60 s to two different targets, confirmed by one test of the phone's own, move the groups on it away, without needing the engine (the last engine data it has, or its own test of the group's members).
- **Device limits.** The engine connects to the nodes as one more device. A provider that limits devices may count it; the switch's text says so. Since the node watch the engine does so **all the time**, not only while a phone's VPN is on.
- **Traffic of the node tests.** One small request per node per minute (the delay test is a `generate_204` style request through the node), so a profile of N nodes costs about N tests a minute (82 nodes: about 82 a minute, a few kilobytes each), plus the group tests and an extra test 10 s after each failure. The twin is a CPU and memory cost of a small mihomo process on the engine all day. A provider that blocks frequent requests, or that lists the engine as a device, sees the engine all the time.
- **The push stays quiet.** Most of a large profile's nodes (free or unstable ones) are not what any phone uses; only a node in the in-use set, or the node sent before as a choice, wakes a phone at once when it dies. Everything else batches into one push at most every 30 minutes, so a flapping unused node no longer wakes every phone every few minutes. `pushes_24h`/`urgent_24h`/`phone_failures_24h`/`forced_24h` in the status let the owner check how often it actually pushes.
- **The engine's view.** A node that works from the engine may not work from the phone's network (and the other way round). `dead` means dead for the engine; the phone's own core still leaves a node that fails for it.
- **Not proved on a device yet.** The app side ran only as JVM tests and an APK build; there was no device. A real engine and phone have to prove:
  - the phone's poll carries `vpn=1` while the VPN is on, and the twin keeps running without a phone;
  - the pins hold, and a dead pinned node is left by the phone's core;
  - "This phone" changes after 30 quiet minutes, and the Battery counters move;
  - the radio wake-ups go down with the screen off;
  - the files are mirrored (small ones on cellular, large ones on Wi-Fi), the providers run as `type: file`, a changed rule set is reloaded without a restart, and the phone's core downloads nothing the engine offers.

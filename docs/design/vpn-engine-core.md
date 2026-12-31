# The mihomo core of an engine

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** The mihomo core of an engine, run only for the engine proxy: the pinned official program (downloaded on demand, both hashes checked, GPL-3.0, not in the repository), its config, its lifecycle (a stray core killed only when exactly ours), the route, the tests, the limits, and what was removed on 2026-12-26 (the engine no longer tests or chooses the phone's nodes).

> Code: `services/vpn-core.js` (the lifecycle), `services/vpn-core-config.js` (the config, pure), `scripts/vpn-core.json` (the pin), `services/vpn-core-binary.js` (the download), `services/vpn-core-proxy-setting.js` (the setting), `services/vpn-core-system-proxy.js` and `services/vpn-core-tun.js` (the computer-wide modes), `services/vpn-core-host.js` (the routing look-ups those use), `lib/engine-proxy.js` (the engine's own traffic), `routes/vpn-engine-core.js`; tests `test/vpn-core.test.js`, `test/vpn-engine-proxy.test.js`, `test/vpn-engine-proxy-subscription.test.js`, `test/vpn-computer-modes.test.js`, `test/engine-proxy.test.js`, `test/engine-proxy-terminal.test.js`, the opt-in real run `test/vpn-core-real.test.js`.

## What this is

An engine runs the mihomo core for one purpose only: the **engine proxy**, the computer's own proxy of the Engine proxy app ([vpn-engine-proxy.md](vpn-engine-proxy.md)). While the proxy's switch is off no core runs, nothing is tested, and the program is not downloaded. Any engine with a pinned program for its system can run it, the main engine or not.

The VPN of the Android app has its own core on the phone ([android-vpn.md](android-vpn.md)). The engine's part for the phone is the profile: it fetches the subscription, keeps the copy and serves it (`GET /api/android-app/vpn-profile`, the event `vpn-profile`). The engine does not choose the phone's nodes ("What was removed and why" below).

Some names keep `twin` from the time the core was also a twin of the phone's: the files `twin.pid` and `twin.yaml`, the status field `twin`, the log kind `twin`, the function `twinConfig`.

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

  The x64 builds are the "compatible" ones (no AVX2 needed). Windows is not pinned: the proxy is then `unsupported`.
- **The download** (`services/vpn-core-binary.js`) goes to `<data home>/vpn-core/`. It happens only when the proxy is on and has a profile, and only on an engine whose update checks are on (never in a test process). Only github.com and GitHub's release hosts are allowed, redirects included.
  - It resumes: the part file plus a small note of its hash and validator, sent as `Range` with `If-Range`.
  - The `.gz` is checked against its SHA-256 and then unpacked while hashing. The program's size and SHA-256 must match before it is made executable (0755) and renamed to `mihomo-<version>`.
  - A failure shows in the status ("Failed: <reason>") and is retried after a pause of 60 s that doubles up to 6 h.
  - Once per server process the program's hash is checked again before its first start.

## The config

`twinConfig` in `services/vpn-core-config.js` is pure, with tests. It drops the same inbound keys as the phone's `VpnConfig.kt` (the test compares the two lists): `port`, `socks-port`, `mixed-port`, `redir-port`, `tproxy-port`, `listeners`, `tunnels`, `authentication`, `bind-address`, every `external-controller-*` variant but the one it sets, `external-ui*`, `external-doh-server`, `interface-name`, `routing-mark`, `tun`, `iptables`, `ebpf`, the keep-alive keys, and the DNS `listen`.

It sets:
- `allow-lan: false`;
- the proxy port: `mixed-port` with `bind-address: 127.0.0.1` ("The engine proxy" in [vpn-engine-proxy.md](vpn-engine-proxy.md));
- `external-controller` on 127.0.0.1 at a free port, with a random `secret` for each start. The secret is in the 0600 config, never on the command line (`ps` would show it) and never in a log;
- `log-level: warning`, `find-process-mode: off`, `disable-keep-alive: true`, `mode: rule`;
- `profile.store-selected: false` and `store-fake-ip: false`;
- `ntp.write-to-system: false`;
- DNS completed the way the phone does it.

Proxies, providers, groups, rules and the geo settings, `geo-auto-update` included, stay as the profile says, so mihomo tests and chooses the nodes of its groups itself.

The config is `vpn-core/home/twin.yaml` (or `vpn-core/home-proxy/twin.yaml`, 0600), removed when the core stops. mihomo starts as `mihomo-<version> -d <folder> -f <folder>/twin.yaml`, with a clean environment: no `CLASH_*` overrides and no proxy variables. Its output is kept in memory (the last 20 lines) and is not written to disk.

## Lifecycle

`services/vpn-core.js` runs at most one core. It looks every 15 s, and soon after a change.

- **When.** The proxy's switch is on, this engine's system has a pinned program, and a profile of the chosen subscription is cached on this engine. Then: the program is made ready (downloaded if needed), and the core is started.
- **The folder.** A core of the subscription the phones use runs in `vpn-core/home`, a core of another one in `vpn-core/home-proxy` ("The chosen subscription" in [vpn-engine-proxy.md](vpn-engine-proxy.md)). Before `home` gets another subscription it is emptied except the geo databases (the marker `home/subscription` says whose files it holds).
- **Restarts.** Another subscription, another folder, a profile with another **content key** (`contentKeyOf` in `services/vpn.js`, "The profile (engine side)" in [android-vpn.md](android-vpn.md)) or a change to or from the TUN mode restarts the core. A fetch that changed only a comment, a usage line, `dns` or another section outside the content does not. A **quiet change** (only the servers of proxies moved, "A quiet change" in [android-vpn.md](android-vpn.md)) is taken **in place**: the new config is written for the same ports and secret and sent with `PUT /configs?force=false`; a core that is not ready, or a controller that does not answer or refuses, falls back to the restart.
- **Watch.** A core that does not answer `GET /version` within 180 s, or that ends, is started again after 5 s. The pause doubles up to 10 minutes and goes back to 5 s after 10 minutes of a stable run. A ready proxy whose port stops accepting connections for three ticks is started again too.
- **Off.** The switch off, a profile that is gone or a deleted subscription stops the core (SIGTERM, SIGKILL after 3 s).
- **Exit.** A server that exits kills its core (a synchronous kill in the exit handler).
- **A stray core of an earlier run** is killed at start only when all three hold:
  1. its pid comes from our pid file `vpn-core/twin.pid`;
  2. the program the file names is a `mihomo-<version>` in our folder;
  3. the process's command line is exactly that program with our `-d` folder and our config.

  A process is never matched by the name "mihomo". Another mihomo on the computer (a proxy app of the person, such as Clash Verge's `verge-mihomo`) is never touched, also when a stale pid file holds its pid (test "a foreign mihomo ... is never killed").

The state is runtime: the server's memory, the pid file and the program in `vpn-core/`. The only stored setting is the proxy's (`vpn_engine_proxy_v1`, "The setting" in [vpn-engine-proxy.md](vpn-engine-proxy.md)).

## Routes

| Route | What |
| --- | --- |
| `GET /api/vpn/engine-core` | `{ supported, core: { state: unsupported\|missing\|downloading\|ready\|failed, version, percent?, error? }, twin: off\|starting\|running, error, proxy }`; `proxy` is in "States" of [vpn-engine-proxy.md](vpn-engine-proxy.md) |
| `PUT` or `POST /api/vpn/engine-core` | `{ proxy_enabled?: boolean, proxy_mode?: 'process' \| 'system' \| 'tun', proxy_subscription?: <id>, force?: boolean }`; a body with none of the first three is 400 `VPN_PROXY_INVALID`; the answer is the status. Needs `X-Requested-With`. |

Both are the page's (the page's login, any engine). The phone's log routes are in [vpn-log.md](vpn-log.md), its profile routes in [android-vpn.md](android-vpn.md).

## The VPN log

See [vpn-log.md](vpn-log.md): the events of the engine's core (starts, reloads, stops, exits), the engine's profile changes and the phone's events, kept 14 days.

## Tests

- `test/vpn-core.test.js` (unit tests, through the runner): the pin against `go.mod`; the download (resume, both hashes, failures and the retry pause); the config and the DROPPED list against Kotlin's; the lifecycle with a fake process (nothing runs or is fetched while the proxy is off, crash backoff, profile change, the reload in place, exit, the stray core and a foreign mihomo); no credentials in any log; an old `engine_core` value in the vpn setting; the real server (the removed app routes are 404, a poll with `vpn=1`, a PUT with only `enabled`).
- `test/vpn-engine-proxy.test.js`, `test/vpn-engine-proxy-subscription.test.js`, `test/engine-proxy.test.js`, `test/engine-proxy-terminal.test.js`, `test/vpn-computer-modes.test.js`: in [vpn-engine-proxy.md](vpn-engine-proxy.md) and their own headers.
- `test/vpn-core-real.test.js` is opt-in: `TAGENT_VPN_CORE_REAL=1 npm run test:quick -- --timeout 600 test/vpn-core-real.test.js`. It downloads the real pinned program into a temporary folder and runs the proxy with a made-up profile whose nodes are local HTTP proxies. It checks that the state gets `ready`, that only the controller and the proxy listen (both on 127.0.0.1), that an HTTP request through the mixed-port reaches a local server, and the clean stop with the config removed.

## Limits

- **Not proved on a real machine** since the core lost the phone's duties: a real core started by this code, a real reload in place, and the computer-wide modes next to it.
- A core that runs under another proxy app with a TUN device sends its connections through it like any other program. This engine's own TUN mode keeps them on the real interface ("The three modes" in [vpn-engine-proxy.md](vpn-engine-proxy.md)).

## What was removed and why

**The owner's decision, 2026-12-26: the phone chooses its nodes itself.** Since v2.237 the main engine had run a "twin" of the phone's core: the same profile, no tunnel. It tested every node every minute, chose a node for each `url-test` and `fallback` group, pushed the choice to the phone, took the phone's reports and mirrored its provider files and geo databases to the phone. A log of 76 hours showed what that brought:

- 15,739 node rounds (about 90,000 small test requests a day) and 176 pushes;
- the engine's network is not the phone's: of 6 nodes the phone reported as failing, the engine found 0 failing;
- all 12 switches of a hand-picked group were made by the phone's own rule;
- the phone waited for the engine at every start.

The Android app chooses by itself since v2.364.6: it runs the profile's groups as written, asks the engine only for the profile, and ignores the old events.

**What went:** the node tests and node states; the group choices and their stability rules; the pushes and their counters; the nodes in use, "test now" and the node-failed reports; the freshness values; the file mirror; the warm runs and "the phone's VPN is on"; the look for a proxy on the engine's computer that only the phone's screen showed; the switch "Test nodes and download rule sets on the main engine" (`engine_core` of the vpn setting: a stored or synced value is accepted and dropped); the routes `/api/android-app/vpn-engine-core`, `vpn-nodes`, `vpn-in-use`, `vpn-node-failed`, `vpn-test-now`, `vpn-files`, `vpn-file`; the events `vpn-nodes` and `vpn-files`; the log kinds `round`, `node`, `choice`, `push`, `push-held`, `in-use`, `node-failed`, `test-now`; the field `proxy.twin_paused` of the status, with the page's line about it (a page of an older version reads nothing there, which it takes as false).

**An app of an older version against this engine** (up to v2.364.5) does what it does against an engine that never had these parts:

- its calls of the removed routes get 404, and it then does everything itself (tests its own nodes and fetches its own files);
- its long poll may send `vpn=1`: it is accepted and ignored, and the answer has no `vpn` part;
- it gets no `vpn-nodes` or `vpn-files` event;
- it still fetches the profile, and still uploads its log ([vpn-log.md](vpn-log.md)).

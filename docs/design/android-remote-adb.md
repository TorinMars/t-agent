# Remote ADB

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** Remote ADB: a computer uses `adb` on the Android phone over the internet with no extra app: the phone's Wireless debugging forwarded to the main engine through one WebSocket (the app's service, the NSD discovery of the adb ports, the stream frames with credit), the engine's listeners on 127.0.0.1 only and their ports (`remote_adb_v1`), the state routes, the stream upgrade for linked engines, `tcli adb`, the screen and the ongoing row, the gate for new features, safety, what needs a real phone.

A computer can use `adb` on the person's Android phone over the internet, with no extra app: the T-Agent Android app forwards the phone's own adb connection (Android's Wireless debugging) to the main engine, and the computer runs `adb` against the engine. The user's request (2026-12-21): "remote networking without an extra app; the computer can debug the phone wirelessly". Code: `lib/remote-adb-frames.js`, `services/remote-adb.js`, `services/remote-adb-relay.js`, `services/remote-adb-relay-shared.js`, `routes/remote-adb.js`, `scripts/tcli-adb.js` (engine); `AdbForwardService.kt`, `AdbActivity.kt`, `AdbRuntime.kt`, `core/AdbFrames.kt`, `core/AdbForward.kt`, `core/AdbRemote.kt`, `core/WsClient.kt` (phone). "Without Wi-Fi" below adds the TCP mode. Tests: `test/remote-adb.test.js`, `AdbFramesTest.kt`, `AdbForwardTest.kt`, `AdbRemoteTest.kt`, `WsClientTest.kt`, `OngoingRowTest.kt`.

## The gate for new features

Answers to the three questions of "The gate for new features" in [apps-and-navigation.md](apps-and-navigation.md):

1. **Core or app?** An app: the registry entry `remote-adb` (`kind: 'app'`, `screen: 'native'`, `platforms: ['android']`). Nobody needs it to use T-Agent.
2. **A pinned place?** No (`pinnable: false`, no `nav`). The page lists it in All apps and search inside the Android app (`openApp:remote-adb`), like T-Music or VPN.
3. **Where are its settings?** On its own native screen (App settings › Remote ADB). The ports the engine listens on are a setting of the engine (below), changed through the app's route; there is no new group in Settings and nothing in General.

Default off (`default: 'off'`): a niche feature that opens a door to the phone. Text in both languages (`values` and `values-zh` of the app, `public/js/i18n-zh-ui.js` for the registry title and summary). tcli group `adb`. Test area: the files above are in the sources of the "plugins-and-tools" area of `scripts/test-manifest.js` (the `services/remote-*.js` and `routes/remote-*.js` globs of the service-links area cover the rest). The data is on the server: `remote_adb_v1` in `system_state` (device scope: free ports are a fact of one computer).

## What the person does

1. On the phone: Settings › Developer options › Wireless debugging on (Android 11 or later), connected to a Wi-Fi network.
2. In the T-Agent app: App settings › Remote ADB › "Forward adb to the engine" on. It is off until then, and it turns itself off after the chosen time (30 minutes, 1 hour (default), 4 hours or never).
3. Once for each computer: in Wireless debugging open "Pair device with pairing code", and on the computer run `adb pair 127.0.0.1:<engine pairing port> <code>`.
4. On the computer: `adb connect 127.0.0.1:<engine connect port>`. The screen shows both commands with the engine's real ports, and a tap copies one.

On a computer that runs another linked engine, `tcli adb pair <code>` and `tcli adb connect` do the same and open the forwarder themselves ("Other computers").

adb's own pairing keys still apply: the computer is paired with the phone's adb daemon as with a cable-free local setup, and nothing in T-Agent replaces that. T-Agent only carries the bytes.

## The wire

One WebSocket between the app and the main engine carries many streams, one for each TCP connection that adb makes. Binary messages are `[type: 1 byte][stream id: 4 bytes, big endian][payload]` (the Node side is `lib/remote-adb-frames.js`, the Kotlin twin `core/AdbFrames.kt`; both tests pin the same bytes):

| Type | From | Payload | Meaning |
| --- | --- | --- | --- |
| 1 `OPEN` | engine | kind (0 connect, 1 pairing) | a new stream; the app dials the adb daemon's port of that kind |
| 2 `DATA` | both | 1 to 16 KiB | bytes of the stream |
| 3 `CREDIT` | both | uint32 | the receiver has dealt with that many more bytes |
| 4 `CLOSE` | both | reason (0 normal, 1 refused, 2 failed, 3 busy, 4 off) | the stream ends |

Text messages are JSON control messages: from the app `{ type: 'hello' | 'ports', v: 1, connect_port, pair_port }` (the ports of the phone's adb daemon, or null), from the engine `{ type: 'hello', v: 1, window, host }` and `{ type: 'state', connect_port, pair_port, connections }` (the ports the engine listens on, which the screen shows in the commands).

Flow control is the credit of the service-link tunnel ([service-links-tunnel.md](service-links-tunnel.md)), per stream: a side may send one window (256 KiB) before it needs credit, and credit goes back when the other side has written the bytes (the TCP socket or the adb daemon). A slow side therefore stops the other after one window, and a side that sends more than it was allowed loses the stream. At most 16 streams. A malformed frame closes the whole WebSocket (1002); a stream of a frame that crossed its close is ignored. Both sides ping (the engine every 20 s, the app every 25 s) and drop a silent connection; the app reconnects with a wait of 1 s growing to 30 s, with up to a quarter more at random.

The bytes of a stream are never logged or stored, on either side (`test/remote-adb.test.js` fails when the engine's sources log).

## The engine

`services/remote-adb.js`, shared as `sharedRemoteAdb()`.

- **The phone's socket.** `GET /api/android-app/adb/ws` (a WebSocket upgrade in `server.js`, after the access check like every upgrade). It takes only the Android app (user agent `T-AgentAndroid/`, else 403) with a login (the session cookie of the app's web view, the same as its other routes; else 404) on the main engine (the rule of `middleware/phone-apps-main-only.js`: another engine is the main one, 409). The newest phone replaces an older one (close 4000).
- **The listeners.** While a phone is connected the engine listens on two ports of **127.0.0.1 only**, never another address: the connect port and the pairing port (defaults 15555 and 15556, from the `remote_adb_v1` setting; a busy one falls back to the next even numbers and then to a free port, and the status shows the port in use). They are closed when the phone leaves, turns forwarding off or the engine stops. A connection to the connect port while the phone has no Wireless debugging, and a connection to the pairing port while the phone shows no pairing dialog, are closed at once and open nothing on the phone. When the phone's port of a kind changes or goes away, the streams of that kind end.
- **The setting.** `remote_adb_v1` in `system_state` ({ connectPort, pairPort }, nothing stored while both are the defaults; two different ports from 1024 to 65535). Declared in `lib/server-state-keys.js` (device scope) and in [server-state-keys.md](server-state-keys.md). `PATCH` or `POST /api/android-app/adb/settings` { connect_port, pair_port } changes it; it applies at the phone's next connection.
- **The state.** `GET /api/android-app/adb` (the app, behind the login and the main-engine gate) and `GET /v1/remote-adb/status` (a linked engine, Bearer token, scope `terminal:execute`): `{ online, device, connected_at, host, connect_port, pair_port, wanted, phone: { connect_port, pair_port }, connections }`.

## Other computers

Another linked engine reaches the same streams over the service link, with no change to the tunnel's rules (the stream is a plain `/v1/` WebSocket path with a `?kind=` query, the `Authorization` header is on its allowlist).

- `GET /v1/remote-adb/stream?kind=connect|pair` (WebSocket upgrade): the main engine takes the Bearer token of the link (scope `terminal:execute`: whoever may run commands on an engine may use its phone's adb, nothing wider), refuses with 409 when it is not the main engine, the phone is offline or has no port of that kind, and otherwise turns the socket into a stream of the phone's connection (binary messages in both directions are the bytes).
- `tcli adb connect [--port N]` and `tcli adb pair <code> [--port N]` ask the local engine `POST /api/tcli/adb/endpoint` { kind, port? } (the terminal credential, this machine only, like the other tcli relays). On the main engine the answer is its own listener (a `--port` that is not the listener's port is refused). On another engine `services/remote-adb-relay.js` opens a local listener on 127.0.0.1, preferably on the same port as the main engine so every computer has the same commands, and each connection to it opens a WebSocket to the main engine (`services/remote-adb-relay-shared.js`, over the tunnel or directly) and copies the bytes. tcli then runs `adb connect 127.0.0.1:<port>` (or `adb pair 127.0.0.1:<port> <code>`; the program is `adb`, or the path in the `ADB` variable). `tcli adb status` and `tcli adb stop` (stops the local forwarder) complete the group; `tcli adb help` says what the person must do on the phone, and the refusals tell the same (`ADB_PHONE_OFFLINE`, `ADB_NO_WIRELESS_DEBUGGING`, `ADB_NO_PAIRING_PORT`, `ADB_MAIN_NOT_LINKED`, `ADB_MAIN_OFFLINE`, `ADB_PORT_BUSY`, `ADB_PORT_FIXED`).

## The phone

- **Finding the ports** (`AdbForwardService`, `core/AdbRemote.kt` `AdbPorts`). `NsdManager` discovers `_adb-tls-connect._tcp` (the connect port) and `_adb-tls-pairing._tcp` (the pairing port; it exists only while the system's "Pair device with pairing code" dialog is open). The ports are random and change, so discovery keeps running while the switch is on. The same network also shows other phones' Wireless debugging: a service counts only when its address is the loopback or one of this phone's own addresses. The newest service of a kind wins, a lost one is forgotten, and each change is sent to the engine as a `ports` message and ends the streams of the kind that changed.
- **The connection** (`core/WsClient.kt`, a small RFC 6455 client: the app has no WebSocket library). It opens `wss://` or `ws://` to the engine's address with the login cookie of the web view, `User-Agent: T-AgentAndroid/<version>` and the device name header (the TLS certificate is checked against the host name with the platform's verifier). The refusals are shown: 409 "not the main engine", 404 or 403 "refused: sign in again or update the engine". Several addresses of an engine are tried in turn. Nothing writes to the network on the main thread (Android refuses it with a RuntimeException, which ended the whole app when Remote ADB stopped): the service hands every send and every close of the connection to the background, the close message of a stop too. `WsClient.close()` never throws, on any thread: a refused write only means that no close message goes out, and the socket is closed all the same.
- **The streams** (`core/AdbForward.kt`). For each `OPEN` it dials `127.0.0.1:<the daemon's port of that kind>` (off the reader's thread, 3 s), copies bytes both ways with the credit above (a reader thread of the adb socket waits for credit, which is the back pressure) and closes the stream when either side ends. Sockets and the WebSocket are behind small interfaces, so the logic is covered on the JVM.
- **The service.** A foreground service of type `remoteMessaging` with the app's one ongoing row (`OngoingNotice`; the notifications and the VPN share it, and so does this: alone it is "Remote ADB: Forwarding adb to the engine" with "Turn off Remote ADB" and a tap that opens the screen; next to the others it adds the button and, when nothing else is the text, "Remote ADB on"; `core/OngoingRow.kt`, the pure rule). No wake lock, no second notification. The switch and its auto-off time are kept in the app's own preference file (`tagent_adb`), so the app start and the boot bring the forwarding back (`AdbForwardService.sync`) while it is on and its time has not passed; a forwarding whose time passed is turned off, not resumed.
- **The screen** (`AdbActivity`, App settings › Remote ADB, `SettingsItem.REMOTE_ADB`, door `remote-adb` in `AppDoors`): the switch (a person without a paired engine cannot turn it on), "Turn off after", the state (Wireless debugging found with its port or not found, a button that opens Developer options, the pairing dialog's port or "closed", the engine connection, the number of adb connections) and the two commands with the engine's ports, a tap copies one. The line of the item in App settings: Off, On · waiting for Wireless debugging, On.

## Without Wi-Fi

Android turns Wireless debugging off when Wi-Fi goes away, so the daemon's TLS port disappears and nothing can reach it. Without root, the one way to keep adb reachable on mobile data is the daemon's classic TCP mode: `adb tcpip 5555` makes adbd listen on port 5555 on all interfaces (the phone's loopback too), independent of Wi-Fi.

- **Switching it on.** While Wi-Fi is on and the person is connected through the engine, `tcli adb tcpip [port]` runs `adb -s 127.0.0.1:<engine connect port> tcpip <port>`, waits up to about 20 s until the phone reports the mode `tcp`, then runs `adb disconnect` and `adb connect 127.0.0.1:<engine connect port>` again. No cable is needed (one over USB works too). In TCP mode adb uses RSA key authorization instead of pairing: the first connection from a computer shows "Allow USB debugging?" on the phone, and the person ticks "Always allow". `tcli adb status` prints the mode.
- **The setting.** `tcp_port` (default 5555, 1024 to 65535) next to the two engine ports in `remote_adb_v1` (`tcpPort`), changed with `PATCH` or `POST /api/android-app/adb/settings` { tcp_port }. The engine tells the app in its `hello` and in each `state` message (`tcp_port`); `tcli adb tcpip` refuses a port other than that one (the phone looks only for it).
- **The phone's mode** (`AdbPorts.Snapshot.mode`): `wireless` (the TLS service is found), `tcp` (127.0.0.1:<tcp port> accepts a connection) or `none`. The probe opens and closes a socket and sends no data. It runs at the start, on every change of the default network, 1.5, 4 and 9 s after the last daemon port went away (`adb tcpip` restarts the daemon), and on a slow interval: every 30 s while no port is known, every 5 minutes otherwise (`AdbRemote.tcpCheckMs`). A connect stream is dialled to the TCP port when it is open, else to the Wireless debugging port; pairing is TLS mode only. If both exist, TCP wins.
- **On the wire.** Nothing changes in the frames. The phone's `hello` and `ports` messages carry `mode`, and `connect_port` is the port connect streams are dialled to (the TCP port in TCP mode), so an older engine works. The engine's status has `mode` (`phone.mode`, and `mode` at the top of `GET /api/android-app/adb`, `/v1/remote-adb/status` and `tcli adb status --json`); an app of 2.276.0 sends no mode, and the engine reads `wireless` from a connect port and `none` from none.
- **The forwarding itself.** It does not depend on Wi-Fi: the WebSocket goes out over any network, and the service has no Wi-Fi-only condition. A default-network callback closes the socket when the network changes (Wi-Fi to mobile data and back), so the reconnect does not wait for the silent timeout.
- **What survives.** Wi-Fi off, a change between Wi-Fi and mobile data, a new engine connection. **What does not.** A reboot of the phone, `adb usb` (back to the normal mode), and Wireless debugging being on afterwards only until the next `adb tcpip`. Android limits stated plainly: the mode needs one `adb tcpip` after each restart (a computer with a cable, or Wi-Fi and this feature, does it); TCP mode is plain adb over the engine's stream, and anything on the phone that listens on the TCP port (5555) would look like TCP mode. In TCP mode the pairing keys are not used, so the approval prompt on the phone is the protection.

## Safety

- Off by default, and it turns itself off after the chosen time (the default is one hour).
- The engine listens on 127.0.0.1 only, and a relay on another engine too; nothing on the network can connect to those ports. A person on the same computer, or one who can run commands there, can: they could also reach the engine's own port, and adb's pairing keys still decide whether the phone accepts them.
- The WebSocket of the phone needs the app's login and the main engine; the stream of a linked engine needs its link token with the scope to run commands.
- Pairing keys are adb's own: T-Agent does not see them (they are inside the TLS that adb runs through the stream) and does not store or log the bytes.

## Not covered by tests

Everything that needs a real phone and a real adb (TCP mode too: `adb tcpip` through the engine, the prompt "Allow USB debugging?", the probe on a real loopback, a switch between Wi-Fi and mobile data): the NSD discovery of the two services, the dial of the daemon, a real `adb pair` and `adb connect` through the engine, the foreground service on a real phone (Android 14 and later), the row next to the VPN and the notifications, the screen's layout. The wire, the streams, the credit, the engine's listeners, the refusals, the relay and tcli are covered by `test/remote-adb.test.js` and the JVM tests above with fake sockets and real loopback sockets.

**Task visibility.** `/v1/remote-adb` holds no task data (only the status of the phone forward and a byte stream), so the per-task visibility guard does not apply; `test/task-visibility.test.js` lists `/remote-adb` as a reviewed mount.

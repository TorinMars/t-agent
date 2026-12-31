# Handoff notes

Reviewed on 2026-12-31: the merge and release statements below were checked against git.

Newest first. The current version is in `VERSION.json`; the "Recent versions" lines at the end of `DESIGN.md` say what each of the latest releases did (the older lines are in [versions-archive.md](versions-archive.md)). Sections dated before 2026-12-18, and those without a date in the heading, are in [HANDOFF-archive.md](HANDOFF-archive.md).

For the Claude / developer taking over: read `AGENTS.md` (development and release rules) and this file first, then start working.

## The Mac input method updates itself (2026-12-31, branch `feat/mac-input-autoupdate`)

- Built: an installed T-Input is rebuilt, signed with the local identity and replaced after an update ("Updating" in `docs/design/input.md`).
- Checked: unit tests, `check.sh`, `build.sh`, and `build-mac-input.js --install` into a temporary home.
- NOT verified: that macOS starts the new copy after the process ends (InputMethodKit), the input source staying enabled, the microphone prompt after the change of signature, the menu item on screen, a build under PM2.

## The clipboard history panel of the Mac (2026-12-24, branch `feat/clip-history`, released in v2.349.0)

- Built: pins and the panel's API (schema 33), and the native panel in the desktop window on Shift+Command+V (`widgets/macos/ClipHistory*.swift`; "The history panel on the Mac" in `docs/design/shared-clipboard.md`). The tick has `clips.app`.
- NOT verified: the panel on a real screen (keyboard without activating the app, the shortcut and hold-and-cycle, clicks outside, over a full-screen app, a second display), an input method composing, VoiceOver, a real paste with the Accessibility permission. Only `--self-test` and `--render-sample` were run.
- After the update the window is rebuilt: the Accessibility permission of `t-attention-widget` has to be given again before Option+Return or the bubble can paste.
- Another clipboard manager that holds Shift+Command+V (Maccy set to it) keeps the key; the window says so on stderr only.

## The private network together with the T-Agent VPN (2026-12-24, branch `feat/mesh-with-vpn`, released in v2.347.0)

- Built: with the T-Agent VPN on, the private network goes beside it (the netstack helper with a loopback proxy; the VPN core sends the mesh addresses to it), changes between the two ways by itself, and reports `via` ("Together with the T-Agent VPN" in `docs/design/private-network.md`).
- Checked: JVM and Go tests; on the emulator only with stand-ins.
- NOT verified: the real hub, a real phone and its maker's battery rules, another VPN app, a restart of a phone, the home network overlap on real Wi-Fi, battery use.

## T-Agent Browser is built by t-browser only (2026-12-25, branch `feat/remove-browser-app`, released in v2.356.0)

- The app's source, build and automatic rebuild are removed here; the server keeps what it needs to use a paired app ("T-Agent Browser lives in t-browser" in `AGENTS.md`, `docs/design/browser-app-updates.md`).
- Engines keep an installed app at its version; leftovers of the old rebuild are not removed.

## The choice bubbles of the microphone (2026-12-24, branch `feat/voice-bubbles`, released in v2.339.0)

- Built: holding any microphone of the session's input records, four separate pills come out of it, and letting go in place translates and sends ("The choice bubbles of the microphone" in `docs/design/page-terminal-and-bottom-bar.md`; `voice-bubbles.mjs`, `voice-hold.mjs`, `VoiceBubbles.jsx`). `voice-input.js` hands each press over with the event `voice-press`; the dimmed hold-to-talk screen (`voice-overlay.js`) is gone.
- Changed on purpose: letting go in place always translates and sends, also with "Review before sending" on; a phone's release used to send as spoken. With a pointer a click on the microphone starts a hands-free recording whose second click translates and sends (it used to only stop).
- NOT verified: a real phone, iOS Safari (the keyboard opening after "To input box", the haptic tick, a long press over the button), a real microphone and a real recognition service.
- A new microphone control needs only `data-voice-mic` and `onPointerDown={pressMic}` (plus `data-voice-caption` when it shows the listening line itself, `data-voice-clear="<id>"` to keep the bubbles off its row).

## Shared clipboard, phase 1 (2026-12-22, branch `feat/shared-clipboard`, T-Attention 460, released in v2.282.0)

- Built: the app `clipboard` (default off), history on every engine with a pull and poke sync, the Mac helper `apps/clipboard-macos/main.swift`, the page, `tcli clip`, the phone API (`docs/design/shared-clipboard.md`).
- NOT verified: the helper on the real system clipboard under macOS privacy rules (only a named pasteboard, text; no image), and two real linked engines (the sync is tested in one process).
- Phase 2, the Android app, was released in v2.285.0.

## Private network, phase 2: the phone (2026-12-21, branch `feat/mesh-phase2`, T-Attention 452, released in v2.280.0)

- Built: the phone joins as a member (`10.8.8.20`, `kind: 'phone'`), through a second VpnService (`MeshVpnService`) and the Go helper `tagent-mesh-tun` (`libtagentmesh.so`, started with the tun fd like the VPN core); the key pair is made on the phone; the engine registers it on the hub, can wake it (page, `tcli mesh wake`) over the app's live connection (topic `mesh-wake`), and removes it. Design and rules about another VPN (Clash): "The phone as a member (phase 2)" in `docs/design/private-network.md`.
- Verified live on the emulator with a temporary member `10.8.8.29` (removed again): handshake with the hub, ping and curl from the VPS to the emulator, ping to the hub, stop with the notice "Turn your VPN back on" after replacing the T-Agent VPN. NOT tried: the owner's real phone, the idle stop (10 min), a wake request from the page, Clash itself.
- Pitfalls: Android refuses netlink route sockets to apps, so the helper hides the WireGuard bind type (`plainBind` in `apps/mesh/mesh/tunnode.go`); the app's registration for the real phone is made by the engine on first join (the phone needs the app signed in and the app Private network on).

## Private network, phase 1 (2026-12-21, branch `feat/mesh-phase1`, T-Attention 440, released in v2.279.0)

- Built and tested: the VPS hub (WireGuard `tagent0` on UDP 13820, nftables, the hub script, the restricted control key; every change and its undo in `docs/design/private-network.md`), the Go helper `apps/mesh` (userspace stack, inbound to `10.8.8.10`, gateway to `192.168.1.0/24`, SOCKS5 and HTTP proxy, control socket), the engine app `mesh`, `tcli mesh`, the page, the release attachment (`npm run build:mesh`).
- NOT verified live: UDP 13820 does not reach the VPS from TM1 (no packet seen on the VPS), probably because the security group opens 13000-14000 for TCP only. Open UDP 13000-14000 (or 13820) there, then run `~/.tagent/mesh` helper once by hand or turn the app on, and check: `wg show tagent0`, ping, the T-Agent page via `10.8.8.10:3000`, the home router via the gateway, SOCKS to `10.8.8.1`, throughput (the VPS peaks at 200 Mbps).
- After the release the installed engine starts the helper itself: turn the app Private network on (All apps), the engine downloads `tagent-mesh` of its version from the GitHub Release and joins. TM1 already holds `~/.tagent/mesh/control_key`, `known_hosts` and `wg.key`, and is registered on the hub as `10.8.8.10`.
- Pitfalls: the VPS `/etc/sysctl.conf` sets `ip_forward = 0` last, so forwarding is switched on per interface by `PostUp`; a promiscuous gVisor stack loops its own outbound packets, hence the two stacks; `go mod tidy` needs the checksum database (retry when the proxy resets).

## Android crash reports (branch feat/crash-reports, 2026-12-21, released in v2.278.0)

- Built, merged and released in v2.278.0: the phone's whole cause chain and one file per crash, the crash store (`services/android-crashes.js`), the retrace (`lib/crash-retrace.js`), `tcli crash`, the T-Attention alert, the mapping attached to the GitHub Release, About > Last crash. See `docs/design/android-crash-reports.md`.
- Unverified: a real crash on a phone, the download of a mapping from a real GitHub Release (only a fake download is tested), the About row on a device. Versions released before this have no mapping asset.

## Remote ADB (2026-12-21, branch `feat/remote-adb`, released in v2.276.0)

- What: a computer uses `adb` on the Android phone over the internet with no extra app. The app forwards the phone's Wireless debugging to the main engine over one WebSocket; the engine listens on 127.0.0.1 (15555 connect, 15556 pairing); another linked engine reaches it through `tcli adb connect`. The design is `docs/design/android-remote-adb.md`.
- Done and tested: the frames and streams with credit (`lib/remote-adb-frames.js`, `services/remote-adb.js`, `core/AdbFrames.kt`, `core/AdbForward.kt`), the engine routes and upgrades (`routes/remote-adb.js`, `server.js`), the relay for other engines, `tcli adb`, the registry entry (off by default), the app's service and screen, and the shared ongoing row. Tests: `test/remote-adb.test.js` and the Kotlin tests `Adb*Test.kt`, `WsClientTest.kt`, `OngoingRowTest.kt`.
- NOT verified: anything with a real phone: the NSD discovery of `_adb-tls-connect._tcp` and `_adb-tls-pairing._tcp` (the resolve call may behave differently per maker), a real `adb pair` and `adb connect` through the engine, the foreground service on Android 14 and later, the row next to the VPN, the layout of the screen, the relay over a real service-link tunnel (the tests use fake sockets and loopback only).
- Pitfall to watch: the system's pairing dialog gives a new port each time; the app sends it as soon as NSD reports it, and a stream of the old port ends.

## The input row over the prompt (2026-12-24, branch `feat/input-row`, released in v2.340.0)

- What: one input row for a phone and a computer on the terminal's own prompt row, with a green filled mark (ours) or a red hollow one (the terminal's own input), a docked row for a plain shell, and on a phone the terminal's own keyboard floating over a terminal that is moved, not resized ("The input row over the prompt" in `docs/design/page-terminal-and-bottom-bar.md`; prototype `pr-obu4jjqt7n`, version 6). It replaces the computer's line with a handle and the phone's key row, tools row and draft box (those stay behind the switch "Input line over the prompt" in the session's More menu, off).
- NOT verified: a real phone (iOS Safari, the Home Screen app, the Android app's WebView): the timing of the keyboard swap with a real system keyboard, zooming on the 12px field, the look at a real 3x screen; a real Claude Code session; the light theme.
- Left: "Send as typed" has no control on a phone's row; the first keyboard swap before a system keyboard was measured can move the row once; the chat still has its own composer (the row's parts have the slots for it).

## Older sections

The sections dated before 2026-12-18 and those without a date in the heading, down to the first notes of 2026-10, are in [HANDOFF-archive.md](HANDOFF-archive.md). Search it with `grep -n '^## ' docs/HANDOFF-archive.md`.

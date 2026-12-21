# The private network (mesh)

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md). It follows the pattern of the engine proxy ([vpn-engine-proxy.md](vpn-engine-proxy.md)): a helper program that the engine supervises, its own app and its own settings page.

> Code: `lib/mesh-net.js` (addressing rules), `services/mesh.js` (state, join, supervisor), `services/mesh-hub.js` (the control channel to the hub), `services/mesh-binary.js` (the helper program), `routes/mesh.js`, `scripts/mesh/tagent-mesh-peer.sh` (the hub script), `scripts/mesh/build.js`, `apps/mesh/` (the Go helper), `scripts/tcli-mesh.js`, `scripts/h5-shell/MeshApp.jsx` + `mesh-model.mjs`. Tests: `test/mesh-*.test.js`, `test/tcli-mesh.test.js`, `test/h5-mesh-model.test.js`, `scripts/test-h5-mesh-browser.cjs`, `apps/mesh/mesh/mesh_test.go` (through `test/mesh-go.test.js`).

The owner's request (2026-12-21, T-Attention task 440): reach the home computer, the home LAN and later the phone from anywhere, with no root on the computer, through the owner's Beijing VPS. Phase 1 (this file) is the hub, TM1 as a member and as the gateway to the home LAN. Phase 2 is the Android app as a two-way member.

## Design

- **Hub and spoke.** Every flow goes through the VPS (WireGuard, kernel module). Members never connect to each other. The hub forwards only mesh-to-mesh packets; it is not an internet exit.
- **Addresses.** Subnet `10.8.8.0/24` (a setting, `mesh_v1.subnet`; validated by `lib/mesh-net.js`: private, /16 to /28, no overlap with the home LAN `192.168.1.0/24`, the VPS LAN `10.2.0.0/22` or Clash's `198.18.0.0/16`). Hub `10.8.8.1`, TM1 `10.8.8.10`, the phone will be `10.8.8.20`, every other member the first free address from `.30`, fixed once given (`allocate`). `.0`, `.1` and `.255` are never members.
- **The hub.** VPS `82.156.109.160`, WireGuard `tagent0` on **UDP 13820**. Peak bandwidth of the VPS: **200 Mbps** (the owner, 2026-12-21). Its private key never leaves the VPS.
- **The member on this computer** is a userspace WireGuard program, `tagent-mesh`, run by the engine as the owner's user: no root, no utun device, no firewall rules, no system routes. It holds its own network stack (gVisor through wireguard-go's `netstack`), so nothing on the computer sees the mesh unless it goes through the helper's local proxy.
- **Not on the company computer K01, nor on any engine but the one that holds the hub's control key.** In phase 1 only that engine (the main engine, TM1) acts; `mesh_v1` is device scope for that reason.
- **Later phases** (not built): the Android app joins as a two-way member (`10.8.8.20`), woken on demand through its live connection to the main engine (battery); the control plane keeps room for "a peer wants device X" (a member record has a `kind` and an engine-neutral `id`).

## The hub script (VPS)

`scripts/mesh/tagent-mesh-peer.sh`, installed as `/usr/local/sbin/tagent-mesh-peer` (root, 755). It is the only thing the control key can run (`restrict,command="/usr/local/sbin/tagent-mesh-peer"` in root's `authorized_keys`). It reads `SSH_ORIGINAL_COMMAND`, accepts only `[A-Za-z0-9+/=. _-]`, and allows exactly:

| Command | Does |
| --- | --- |
| `info` | `{"publicKey","port","subnet","address"}` of the hub |
| `list` | the peers: `publicKey`, `address`, `routes`, `latestHandshake`, `rx`, `tx`, `endpoint` |
| `add <pubkey> <ip>/32 [route ...]` | adds or replaces a peer |
| `remove <pubkey>` | removes a peer and its routes |

Validation: a public key is 43 base64 characters and `=`; the address is inside `10.8.8.0/24`, not `.0`, `.1` or `.255`, written without leading zeros, not used by another peer; routes are canonical IPv4 CIDRs inside `10/8`, `172.16/12` or `192.168/16`, not overlapping `10.8.8.0/24`, `10.2.0.0/22` or `198.18.0.0/16`, at most 8, no duplicates. It keeps `/etc/wireguard/tagent0.peers` (one line per peer), regenerates `/etc/wireguard/tagent0.conf` from `tagent0.base` (the `[Interface]` part with the private key) and the peers atomically (mode 600), runs `wg syncconf tagent0 <(wg-quick strip tagent0)`, then `ip route replace/del` for the peers' routes on `tagent0` (after a reboot `wg-quick` brings the routes back from the generated config). One line per change goes to syslog (`tagent-mesh`, the first 8 characters of the key, no keys). A lock (`/run/tagent-mesh-peer.lock`) serialises calls. `test/mesh-hub-script.test.js` runs it with fake `wg`, `wg-quick`, `ip` and `logger` (the script is written for bash 3.2 and 5).

### What was changed on the VPS (2026-12-21) and how to undo it

| Change | Where | Undo |
| --- | --- | --- |
| `wireguard-tools` installed (tools only; the kernel module was already available) | apt | `apt-get remove wireguard-tools` |
| Firewall: `udp dport 13820 accept` (comment "T-Agent mesh WireGuard") before the final drop line of the input chain; the forward chain policy `accept` became `drop`, with `iifname "tagent0" oifname "tagent0" accept` (mesh to mesh only) | `/etc/nftables.conf` (backup `/etc/nftables.conf.bak-tagent-mesh-20261221`) | `cp -p` the backup back and `nft -f /etc/nftables.conf` |
| The change was applied with an armed rollback (`systemd-run --on-active=180 --unit tagent-nft-rollback nft -f <backup>`); a new SSH connection worked, so the rollback timer was stopped. It was not used | systemd transient timer | gone |
| Forwarding: `/etc/sysctl.d/99-tagent-mesh.conf` holds only a comment. `net.ipv4.ip_forward = 1` there is overridden by `/etc/sysctl.conf` (read last, sets 0) and that file was not in the approved list, so forwarding is switched on **for the mesh interface only**: `PostUp = sysctl -w net.ipv4.conf.%i.forwarding=1` in `tagent0.base`. (A deviation, and tighter than the global switch.) | `/etc/sysctl.d/99-tagent-mesh.conf`, `/etc/wireguard/tagent0.base` | delete the file; remove the PostUp |
| WireGuard interface `tagent0` (`10.8.8.1/24`, port 13820, key pair made on the VPS with umask 077: `/etc/wireguard/tagent0.key`, `.pub`), no NAT; `systemctl enable --now wg-quick@tagent0` | `/etc/wireguard/` (mode 700), `wg-quick@tagent0.service` | `systemctl disable --now wg-quick@tagent0`; remove `/etc/wireguard/tagent0.*` |
| The hub script | `/usr/local/sbin/tagent-mesh-peer` | delete it |
| The control key's public half as root's last `authorized_keys` line (comment `tagent-mesh`); no other line was touched (backup `/root/.ssh/authorized_keys.bak-tagent-mesh-20261221`) | `/root/.ssh/authorized_keys` | delete that line |

Left alone: nginx, sshd, mihomo, the SSH reverse tunnels (14001, 15022, 15900), fail2ban, the Tencent agents. TM1 is registered on the hub as a peer (`10.8.8.10/32`, route `192.168.1.0/24`).

## The control key and the mesh folder (TM1)

`<data home>/mesh/` (normally `~/.tagent/mesh`, mode 700): `control_key` (ed25519, 600, restricted on the hub as above), `known_hosts` (the hub's host key, pinned from `~/.config/mac-remote-tunnels/known_hosts.beijing`; `StrictHostKeyChecking=yes`), `wg.key` (this member's WireGuard private key, 600, made by the engine on first join; never synced, never logged, never in the state), `helper.json` (the helper's configuration with the key, 600, removed when the helper ends) and `helper.sock` (the helper's control socket, 600). A computer without `control_key` and `known_hosts` shows "has no control key" and does nothing.

## The helper (`apps/mesh`)

A Go module (`tagent-mesh`): `mesh/` is a library package (the Android app can reuse it in phase 2) and `cmd/tagent-mesh` a small main. Upstream `golang.zx2c4.com/wireguard` (MIT; the licence is in `apps/mesh/LICENSE.wireguard`) with its `tun/netstack` and gVisor.

- **Configuration** (JSON, `-config <file>` or stdin): private key, address, MTU (1280), hub endpoint and key, allowed IPs (`10.8.8.0/24`), keepalive (25 s: TM1 is always on), gateway routes, local proxy port, control socket, denied inbound ports. Checked on start; the key is never printed.
- **Two stacks behind one WireGuard device** (`mesh/gateway.go`). Stack A owns the member address: outbound dials, ping and inbound flows to the address. Stack B is promiscuous and owns no address: it terminates flows to the gateway networks. They are separate because a promiscuous stack treats every destination as local and would loop its own outbound packets (found by test). A split device sends each packet from WireGuard to the stack that owns its destination.
- **Inbound to `10.8.8.10`**: TCP and UDP to any port are forwarded to `127.0.0.1:<same port>`; ICMP echo is answered by the stack. Any member can therefore reach any local service of this computer (the owner asked for this; `denyPorts` can close ports). Treat the mesh like the local network.
- **Gateway**: inbound to the gateway routes (default `192.168.1.0/24`, a setting) is forwarded by dialing the real destination from this computer with normal sockets (TCP and UDP). LAN devices see this computer as the source and need no routes. **ICMP echo to LAN devices is not forwarded** (a ping to a LAN address gets no reply; a TCP or UDP connection works). Routes cannot be loopback, multicast or larger than a /8.
- **Outbound from this computer into the mesh**: a mixed proxy on `127.0.0.1:<port>` (default 13831): SOCKS5 (CONNECT and UDP ASSOCIATE) and HTTP CONNECT, told apart by the first byte, no authentication (loopback only, like the engine proxy), IP literals only (the mesh has no names).
- **Status**: a unix socket (`{"cmd":"status"}`, `{"cmd":"ping","addr":"10.8.8.1","count":3}`, `{"cmd":"stop"}`) and one JSON event per line on stdout (`up`, then `status` every 10 s). Logs go to stderr without secrets.
- **Tests**: `apps/mesh/mesh/mesh_test.go` runs two members back to back over loopback UDP (no network): inbound TCP and UDP to localhost, a denied port, the gateway (the dial is replaced), the target rules, ping and status, the proxy (SOCKS5 and HTTP CONNECT, a name refused), the control socket and the configuration checks. `test/mesh-go.test.js` runs `go vet`, `go test -race` and both macOS builds (skipped without Go or with `TA_SKIP_MESH_GO`).

## Distribution

Installed engines are checkouts without Go. `npm run build:mesh` (`scripts/mesh/build.js`) builds `tagent-mesh-darwin-arm64` and `tagent-mesh-darwin-amd64` with a `.sha256` file each into `apps/mesh/dist/release/` (and `apps/mesh/dist/tagent-mesh` for this computer; `dist` is not committed). `scripts/release-publish.js` builds them when missing and attaches the four files to the GitHub Release of the version (programs first, checksums last). The engine (`services/mesh-binary.js`) downloads the files of its own version on demand into `<data home>/mesh/tagent-mesh-<version>`, checks the SHA-256 of the checksum file against the program, makes it executable, and retries after a growing pause (60 s, doubling, at most 6 h). In a development checkout `apps/mesh/dist/tagent-mesh` is used as it is. A test process and an engine with update checks off never download.

## The engine (control plane)

- **App `mesh`** ("Private network") in `lib/apps-registry.mjs`: kind app, **default off**, pinnable but not pinned, platforms `web` (phase 2 adds `android`), its settings on its own app page, `tcli: 'mesh'`, test area `mesh`. The switch is the app switch (`apps_enabled_v1`), shared, not a route of its own.
- **State**: `system_state` `mesh_v1`, **device** scope (declared in `lib/server-state-keys.js` and `docs/design/server-state-keys.md`): subnet, hub (host, port, public key), this computer's gateway routes and proxy port, the members (engine-neutral `id` = the engine's instance id, `name`, `kind`, `publicKey`, `address`, `routes`). The private key is only in `wg.key`.
- **Supervisor** (`services/mesh.js`): a 10 s tick. App on, supported, control key present: make sure the program is there, join (`info` of the hub, key pair, address, `add` on the hub only when the registration changed), write `helper.json`, start the helper; restart after it ends with a pause of 2 s doubling to 60 s; stop (SIGTERM, then SIGKILL after 3 s) when the app goes off; stop with the engine. States: `off`, `unsupported`, `needs-key`, `downloading`, `starting`, `running`, `error` (with a sentence). Changing the gateway routes or the proxy port restarts the helper and registers the new routes on the hub.
- **Routes** (`routes/mesh.js`): `GET /api/mesh` (status, members with the hub's handshake and counters), `PUT /api/mesh` (`gateway_routes`, `proxy_port`), `POST /api/mesh/ping`; the same read and ping for a terminal at `/api/tcli/mesh`.
- **The page** (`MeshApp.jsx`, one section drawn in the app's dialog and in its Settings page): the switch, the state line, subnet, hub, this computer's address, the last handshake, the local proxy address, the members with address and handshake, the gateway routes field with Save, and plain notes on what is not done (the phone is not a member yet; every flow goes through the hub; only this computer can be a member). It reads the status every 3 s while starting and every 15 s otherwise, nothing while hidden. The Chinese is in `public/js/i18n-zh-ui.js` and `i18n-zh-server.js`.
- **`tcli mesh`**: `status`, `members`, `ping <address> [--count N]`, `forward <local port> <mesh address>:<port>` (a local TCP forward through the helper's SOCKS5 proxy), `help`.

## Security notes

- The control key can run only the four verbs of the hub script; it cannot give a shell. The hub's host key is pinned. The hub accepts only the hub script's checked values; a member cannot make the hub route anything but the private networks it validates.
- The hub forwards mesh-to-mesh only; the VPS is not an internet exit. UDP 13820 is open to the world (WireGuard answers only to a known key).
- Members reach each other's local services. A member that is lost is removed with `remove <pubkey>` on the hub (no UI for it in phase 1).
- A member behind the home LAN gateway exposes the LAN to every member: that is the purpose, and the reason for the route list being explicit.

## Limits (phase 1)

- Only the engine with the control key (TM1) can be a member; the phone is phase 2. No name resolution inside the mesh. No IPv6. No ICMP to LAN devices. A removed member is removed on the hub by hand. If the VPS or its UDP path is down, the helper keeps retrying (WireGuard handshake), state `starting`.
- **Live verification** (2026-12-21, after the owner opened UDP 13820 in the cloud security group; the first attempt had failed because the group opened 13000-14000 for TCP only). Run on TM1 with the helper from `apps/mesh/dist` and its `helper.json`:
  - Handshake with the hub in under 8 s; the hub saw the endpoint of the home router's public address.
  - VPS to `10.8.8.10`: `ping -c 5` 0% loss, rtt 12.1 / 12.4 / 12.9 ms (min/avg/max). VPS to the owner's T-Agent through the member address (`http://10.8.8.10:3000/`): HTTP 302 in 27 ms.
  - VPS to the home router through the gateway route (`http://192.168.1.1/`): HTTP 200 in 67 ms. `ping 192.168.1.1` from the VPS gets no answer (the known "no ICMP to LAN devices" limit).
  - TM1 through the SOCKS proxy `127.0.0.1:13831` to the hub: TCP to `10.8.8.1:22` succeeds.
  - Throughput, 50 MB: hub to TM1 (SSH over the SOCKS proxy) 150 MB in 6.9 s = about 175 Mbit/s (a single 50 MB run: 2.0 s = 200 Mbit/s, the VPS peak); TM1 to hub 4.0 s = about 105 Mbit/s; VPS to TM1's local web server through `10.8.8.10` 13.5 to 14 MB/s = about 108 Mbit/s. The upload figure is the home uplink, not the mesh. The helper used about 90 to 100% of one CPU core at 175 to 200 Mbit/s and 126 MB of memory: at the VPS's 200 Mbit/s peak the userspace stack is close to its limit, so it is a possible bottleneck on faster links but not on this one.
  - Not a bug, but a limit to know: the hub's firewall input chain drops every new TCP connection from a member to the hub's own address except ports 22, 80 and 443 (the hub is a forwarder, not a server); only members and the LAN behind a member are reachable through the hub.

## Phase 2 plan

The Android app joins as a member: the Go package `apps/mesh/mesh` as a library (a `tun.Device` from the VPN service's file descriptor instead of the userspace stack, or the same userspace stack with the app's own proxy), address `10.8.8.20`, registered by the main engine on the hub (`add` with the phone's key), woken on demand through the app's live connection to the main engine when another member wants it (the keepalive stays off on the phone), and `kind: 'phone'` in the member list. A "remove member" action and member names in the page follow.

// Package tunhook starts mihomo's tun listener on the VpnService's descriptor with a tunnel that hands HTTP and HTTPS connections to the capture package
// first ("The core" in docs/design/android-vpn.md). Ported from the owner's ClashMetaForAndroid fork (core/src/main/golang/native/tun), where the
// same wrapper runs inside the app's process; here it runs in the core's own process and asks the app for the UID of a connection over a unix socket.
package tunhook

import (
	"context"
	"io"
	"net"
	"net/netip"
	"strconv"

	"tagent-core/capture"
	"tagent-core/routes"
	"tagent-core/uid"

	"github.com/metacubex/mihomo/common/utils"
	"github.com/metacubex/mihomo/component/ca"
	"github.com/metacubex/mihomo/component/resolver"
	C "github.com/metacubex/mihomo/constant"
	P "github.com/metacubex/mihomo/constant/provider"
	LC "github.com/metacubex/mihomo/listener/config"
	"github.com/metacubex/mihomo/listener/sing_tun"
	"github.com/metacubex/mihomo/tunnel"
)

// Start opens the tun listener with `options` (the `tun` block of the config, with its file descriptor) and the capturing tunnel.
func Start(options LC.Tun, manager *capture.Manager, uids *uid.Client, record *routes.Recorder) (io.Closer, error) {
	options.Enable = true
	return sing_tun.New(options, &captureTunnel{Tunnel: tunnel.Tunnel, providers: tunnel.Tunnel, manager: manager, uids: uids, record: record})
}

type captureTunnel struct {
	C.Tunnel
	providers P.Tunnel
	manager   *capture.Manager
	uids      *uid.Client
	record    *routes.Recorder
}

// noteSource keeps the app of a connection for the route log. Asked once per source address, and only while connections are recorded.
func (t *captureTunnel) noteSource(metadata *C.Metadata) {
	if !t.record.Recording() || !metadata.SourceValid() {
		return
	}
	source := metadata.SourceAddress()
	if !t.record.Seen(source) {
		t.record.Source(source, t.uidOf(metadata))
	}
}

func (t *captureTunnel) uidOf(metadata *C.Metadata) int {
	if metadata.RawSrcAddr == nil || metadata.RawDstAddr == nil || t.uids == nil {
		return -1
	}
	return t.uids.Query(metadata.RawSrcAddr, metadata.RawDstAddr)
}

// routed applies the routing of a tunnel that capture widened: an app that is inside only for capture connects directly, and an unknown UID is refused.
func (t *captureTunnel) routed(metadata *C.Metadata) (*C.Metadata, int) {
	id := t.uidOf(metadata)
	if proxy := t.manager.Routing().Proxy(id); proxy != "" {
		copied := *metadata
		copied.SpecialProxy = proxy
		metadata = &copied
	}
	return metadata, id
}

func (t *captureTunnel) Providers() map[string]P.ProxyProvider    { return t.providers.Providers() }
func (t *captureTunnel) RuleProviders() map[string]P.RuleProvider { return t.providers.RuleProviders() }
func (t *captureTunnel) RuleUpdateCallback() *utils.Callback[P.RuleProvider] {
	return t.providers.RuleUpdateCallback()
}

func (t *captureTunnel) HandleUDPPacket(packet C.UDPPacket, metadata *C.Metadata) {
	t.noteSource(metadata)
	if t.manager.Routing().Mode != "" {
		metadata, _ = t.routed(metadata)
	}
	if t.manager.Enabled() {
		t.manager.ObserveUDP(int(metadata.DstPort), func() int { return t.uidOf(metadata) })
	}
	t.Tunnel.HandleUDPPacket(packet, metadata)
}

func (t *captureTunnel) HandleTCPConn(conn net.Conn, metadata *C.Metadata) {
	t.noteSource(metadata)
	id := -1
	if t.manager.Enabled() || t.manager.Routing().Mode != "" {
		metadata, id = t.routed(metadata)
	}
	if !t.manager.Enabled() {
		t.Tunnel.HandleTCPConn(conn, metadata)
		return
	}
	original := *metadata
	dial := func(ctx context.Context, address string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(address)
		if err != nil {
			return nil, err
		}
		n, err := strconv.ParseUint(port, 10, 16)
		if err != nil {
			return nil, err
		}
		meta := original
		meta.Host = host
		meta.DstPort = uint16(n)
		// Keep a real destination IP chosen by the app; a fake IP is resolved again by mihomo from the inspected host name.
		if resolver.IsFakeIP(meta.DstIP) {
			meta.DstIP = netip.Addr{}
			meta.DNSMode = C.DNSFakeIP
		}
		if ip, err := netip.ParseAddr(host); err == nil {
			meta.DstIP = ip
			meta.Host = ""
		}
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		local, remote := net.Pipe()
		go t.Tunnel.HandleTCPConn(remote, &meta)
		return local, nil
	}
	if !t.manager.Handle(conn, id, int(metadata.DstPort), dial, func(c net.Conn) { t.Tunnel.HandleTCPConn(c, metadata) }, ca.GetCertPool(), metadata.DstIP.String(), metadata.Host) {
		t.Tunnel.HandleTCPConn(conn, metadata)
	}
}

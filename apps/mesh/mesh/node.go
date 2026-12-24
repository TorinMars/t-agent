package mesh

import (
	"context"
	"fmt"
	"net"
	"net/netip"
	"reflect"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unsafe"

	"golang.zx2c4.com/wireguard/conn"
	"golang.zx2c4.com/wireguard/device"
	"golang.zx2c4.com/wireguard/tun"
	"golang.zx2c4.com/wireguard/tun/netstack"
	"gvisor.dev/gvisor/pkg/tcpip"
	"gvisor.dev/gvisor/pkg/tcpip/adapters/gonet"
	"gvisor.dev/gvisor/pkg/tcpip/stack"
	"gvisor.dev/gvisor/pkg/tcpip/transport/tcp"
	"gvisor.dev/gvisor/pkg/tcpip/transport/udp"
	"gvisor.dev/gvisor/pkg/waiter"
)

// Dialer is where the proxies dial into the mesh.
type Dialer interface {
	DialContext(ctx context.Context, network, address string) (net.Conn, error)
}

// Node is one running member.
type Node struct {
	cfg     Config
	self    netip.Addr
	gateway []netip.Prefix
	deny    map[int]bool
	dev     *device.Device
	tnet    *netstack.Net
	stk     *stack.Stack
	started time.Time

	tcpFlows atomic.Int64
	udpFlows atomic.Int64
	proxy    *Proxy
	dialOut  func(network, target string) (net.Conn, error) // real sockets; tests give their own to newNode
	mu       sync.Mutex
	closed   bool

	counting  *countingTun // a phone's member only (cfg.NoInbound)
	keepalive atomic.Int64 // the persistent keepalive in seconds as it is now

	beforePingRead func() // tests only: runs after an echo is sent, before its reply is read; nil otherwise
}

// New brings the member up: WireGuard to the hub, the userspace stack, the inbound forwarders.
func New(cfg Config) (*Node, error) {
	return newNode(cfg, func(network, target string) (net.Conn, error) {
		return (&net.Dialer{Timeout: 8 * time.Second}).Dial(network, target)
	})
}

// newNode is New with the dialer of the forwarded flows given. It is set before the node serves and
// never changes after that, so the forwarders read it without a lock.
func newNode(cfg Config, dialOut func(network, target string) (net.Conn, error)) (*Node, error) {
	if err := cfg.Normalize(); err != nil {
		return nil, err
	}
	self := netip.MustParseAddr(cfg.Address)
	tdev, tnet, err := netstack.CreateNetTUN([]netip.Addr{self}, nil, cfg.MTU)
	if err != nil {
		return nil, err
	}
	stk, err := stackOf(tnet)
	if err != nil {
		tdev.Close()
		return nil, err
	}
	// From here on the device is only used and closed through the gate (gate.go).
	gated, err := gateNetTun(tdev)
	if err != nil {
		tdev.Close()
		return nil, err
	}
	tdev = gated
	n := &Node{dialOut: dialOut, cfg: cfg, self: self, tnet: tnet, stk: stk, started: time.Now(), deny: map[int]bool{}}
	for _, p := range cfg.DenyPorts {
		n.deny[p] = true
	}
	for _, g := range cfg.GatewayRoutes {
		n.gateway = append(n.gateway, netip.MustParsePrefix(g))
	}
	// Inbound to this member's own address: stack A hands unmatched TCP and UDP flows to the forwarders.
	// Not on a phone beside its VPN (NoInbound): the stack then refuses them, and only answers pings.
	if !cfg.NoInbound {
		stk.SetTransportProtocolHandler(tcp.ProtocolNumber, tcp.NewForwarder(stk, 0, 1024, n.handleTCP).HandlePacket)
		stk.SetTransportProtocolHandler(udp.ProtocolNumber, udp.NewForwarder(stk, n.handleUDP).HandlePacket)
	}
	var wgDev tun.Device = tdev
	if cfg.NoInbound {
		n.counting = &countingTun{Device: tdev}
		n.counting.last.Store(time.Now().Unix())
		wgDev = n.counting
	}
	n.keepalive.Store(int64(cfg.Keepalive))
	if len(n.gateway) > 0 {
		gw, err := newGatewayStack(cfg.MTU, n.handleTCP, n.handleUDP)
		if err != nil {
			tdev.Close()
			return nil, err
		}
		wgDev = newSplitDevice(tdev, n.gateway, gw)
	}

	logger := device.NewLogger(device.LogLevelError, "mesh: ")
	var bind conn.Bind = conn.NewDefaultBind()
	if cfg.Protect != "" {
		// The hub socket leaves the phone outside its VPN: no packet is sent from a socket the app did not take out.
		bind = newProtectedBind(cfg.Protect)
	}
	n.dev = device.NewDevice(wgDev, bind, logger)
	if err := n.dev.IpcSet(cfg.ipc()); err != nil {
		n.dev.Close()
		return nil, fmt.Errorf("wireguard config: %w", err)
	}
	if err := n.dev.Up(); err != nil {
		n.dev.Close()
		return nil, err
	}
	if cfg.ProxyPort > 0 {
		p, err := ListenProxyAuth("127.0.0.1:"+strconv.Itoa(cfg.ProxyPort), n, cfg.ProxyUser, cfg.ProxyPassword, cfg.AllowedIPs)
		if err != nil {
			n.dev.Close()
			return nil, err
		}
		n.proxy = p
	}
	return n, nil
}

// stackOf reads the gVisor stack out of the netstack Net. The package keeps it private, and the
// forwarders need it. The shape is pinned by go.sum and by TestStackOf.
func stackOf(tnet *netstack.Net) (*stack.Stack, error) {
	f := reflect.ValueOf(tnet).Elem().FieldByName("stack")
	if !f.IsValid() {
		return nil, fmt.Errorf("netstack has no stack field (wireguard module changed)")
	}
	s, ok := reflect.NewAt(f.Type(), unsafe.Pointer(f.UnsafeAddr())).Elem().Interface().(*stack.Stack)
	if !ok || s == nil {
		return nil, fmt.Errorf("netstack stack field has an unexpected type")
	}
	return s, nil
}

func (n *Node) Self() netip.Addr { return n.self }

// ProxyAddr is the local proxy address, "" when off.
func (n *Node) ProxyAddr() string {
	if n.proxy == nil {
		return ""
	}
	return n.proxy.Addr()
}

// DialContext dials through the mesh (the userspace stack). Only IP literals: names are not resolved here.
func (n *Node) DialContext(ctx context.Context, network, address string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return nil, err
	}
	ip, err := netip.ParseAddr(host)
	if err != nil {
		return nil, fmt.Errorf("%q is not an IP address", host)
	}
	pn, err := strconv.Atoi(port)
	if err != nil {
		return nil, err
	}
	ap := netip.AddrPortFrom(ip.Unmap(), uint16(pn))
	switch {
	case strings.HasPrefix(network, "tcp"):
		return n.tnet.DialContextTCPAddrPort(ctx, ap)
	case strings.HasPrefix(network, "udp"):
		return n.tnet.DialUDPAddrPort(netip.AddrPortFrom(n.self, 0), ap)
	}
	return nil, fmt.Errorf("network %q not supported", network)
}

// target decides where an inbound flow to dst goes. ok=false: refuse it.
func (n *Node) target(dst netip.Addr, port uint16) (string, bool) {
	dst = dst.Unmap()
	if dst == n.self {
		if n.deny[int(port)] {
			return "", false
		}
		return net.JoinHostPort("127.0.0.1", strconv.Itoa(int(port))), true
	}
	for _, g := range n.gateway {
		if g.Contains(dst) {
			return net.JoinHostPort(dst.String(), strconv.Itoa(int(port))), true
		}
	}
	return "", false
}

func addrOf(a tcpip.Address) netip.Addr {
	ip, _ := netip.AddrFromSlice(a.AsSlice())
	return ip.Unmap()
}

func (n *Node) handleTCP(r *tcp.ForwarderRequest) {
	id := r.ID()
	target, ok := n.target(addrOf(id.LocalAddress), id.LocalPort)
	if !ok {
		r.Complete(true)
		return
	}
	go func() {
		out, err := n.dialOut("tcp", target)
		if err != nil {
			r.Complete(true)
			return
		}
		wq := new(waiter.Queue)
		ep, terr := r.CreateEndpoint(wq)
		if terr != nil {
			out.Close()
			r.Complete(true)
			return
		}
		r.Complete(false)
		in := gonet.NewTCPConn(wq, ep)
		n.tcpFlows.Add(1)
		defer n.tcpFlows.Add(-1)
		pipe(in, out)
	}()
}

func (n *Node) handleUDP(r *udp.ForwarderRequest) {
	id := r.ID()
	target, ok := n.target(addrOf(id.LocalAddress), id.LocalPort)
	if !ok {
		return
	}
	out, err := n.dialOut("udp", target)
	if err != nil {
		return
	}
	wq := new(waiter.Queue)
	ep, terr := r.CreateEndpoint(wq)
	if terr != nil {
		out.Close()
		return
	}
	in := gonet.NewUDPConn(wq, ep)
	n.udpFlows.Add(1)
	go func() {
		defer n.udpFlows.Add(-1)
		relayUDP(in, out, 60*time.Second)
	}()
}

// SetKeepalive sets the persistent keepalive towards the hub (0 = off). Turning it on sends one at once, so the hub
// learns where this member is now and can reach it.
func (n *Node) SetKeepalive(seconds int) error {
	if seconds < 0 || seconds > 65535 {
		return fmt.Errorf("keepalive out of range")
	}
	if err := n.dev.IpcSet(fmt.Sprintf("public_key=%s\nupdate_only=true\npersistent_keepalive_interval=%d\n", hexKey(n.cfg.Hub.PublicKey), seconds)); err != nil {
		return err
	}
	n.keepalive.Store(int64(seconds))
	return nil
}

// Status is the state the engine shows.
type Status struct {
	Up            bool     `json:"up"`
	Address       string   `json:"address"`
	Proxy         string   `json:"proxy"`
	LastHandshake int64    `json:"lastHandshake"` // unix seconds, 0 = never
	RxBytes       int64    `json:"rxBytes"`
	TxBytes       int64    `json:"txBytes"`
	TCPFlows      int64    `json:"tcpFlows"`
	UDPFlows      int64    `json:"udpFlows"`
	StartedAt     int64    `json:"startedAt"`
	GatewayRoutes []string `json:"gatewayRoutes"`
	LastTraffic   int64    `json:"lastTraffic,omitempty"` // unix seconds of the last packet of use (a phone's members; keepalives do not count)
	Keepalive     int64    `json:"keepalive"`             // the persistent keepalive in seconds now, 0 = off
}

func (n *Node) Status() Status {
	s := Status{Up: true, Address: n.self.String(), Proxy: n.ProxyAddr(), TCPFlows: n.tcpFlows.Load(),
		UDPFlows: n.udpFlows.Load(), StartedAt: n.started.Unix(), GatewayRoutes: n.cfg.GatewayRoutes, Keepalive: n.keepalive.Load()}
	if n.counting != nil {
		s.LastTraffic = n.counting.last.Load()
	}
	if out, err := n.dev.IpcGet(); err == nil {
		for _, line := range strings.Split(out, "\n") {
			k, v, ok := strings.Cut(line, "=")
			if !ok {
				continue
			}
			x, _ := strconv.ParseInt(v, 10, 64)
			switch k {
			case "last_handshake_time_sec":
				s.LastHandshake = x
			case "rx_bytes":
				s.RxBytes += x
			case "tx_bytes":
				s.TxBytes += x
			}
		}
	}
	return s
}

// Close stops the member. The order:
//  1. the proxy stops accepting;
//  2. device.Close closes the tun device first: the split device (when there are gateway routes) stops
//     handing packets to WireGuard but goes on reading stack A, closes stack B, then closes the gate
//     of stack A, which waits for the sends that are running and lets no new one start, and only then
//     closes stack A (without gateway routes WireGuard closes the gate itself and its tun reader
//     goes on reading meanwhile);
//  3. WireGuard stops its peers and waits for its goroutines.
//
// Forwarded flows, pings and timers of the stack may still be running all the way: the gate (gate.go)
// is what makes it safe that they send while the member closes.
func (n *Node) Close() {
	n.mu.Lock()
	if n.closed {
		n.mu.Unlock()
		return
	}
	n.closed = true
	n.mu.Unlock()
	if n.proxy != nil {
		n.proxy.Close()
	}
	n.dev.Close()
}

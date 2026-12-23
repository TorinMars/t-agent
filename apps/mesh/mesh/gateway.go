package mesh

import (
	"net/netip"
	"os"
	"sync"

	"golang.zx2c4.com/wireguard/tun"
	"gvisor.dev/gvisor/pkg/buffer"
	"gvisor.dev/gvisor/pkg/tcpip"
	"gvisor.dev/gvisor/pkg/tcpip/header"
	"gvisor.dev/gvisor/pkg/tcpip/link/channel"
	"gvisor.dev/gvisor/pkg/tcpip/network/ipv4"
	"gvisor.dev/gvisor/pkg/tcpip/stack"
	"gvisor.dev/gvisor/pkg/tcpip/transport/icmp"
	"gvisor.dev/gvisor/pkg/tcpip/transport/tcp"
	"gvisor.dev/gvisor/pkg/tcpip/transport/udp"
)

// A member has two userspace stacks behind one WireGuard device.
//
//	stack A (the netstack package): owns the member's mesh address. Outbound dials, ping, and
//	  inbound flows to the member's own address (forwarded to 127.0.0.1).
//	stack B (this file): promiscuous, owns no address. It terminates flows for the gateway
//	  networks so they can be dialed from the real network. It never dials into the mesh,
//	  which is why it is a separate stack: a promiscuous stack would treat every destination
//	  as local and loop its own outbound packets.
//
// splitDevice sends each packet that comes from WireGuard to the stack that owns its destination.

type splitDevice struct {
	a       tun.Device
	gateway []netip.Prefix
	b       *gatewayStack

	out       chan []byte
	closeOnce sync.Once
	done      chan struct{}
}

func newSplitDevice(a tun.Device, gateway []netip.Prefix, b *gatewayStack) *splitDevice {
	d := &splitDevice{a: a, gateway: gateway, b: b, out: make(chan []byte, 256), done: make(chan struct{})}
	// Packets that stack A sends toward WireGuard. This reads until stack A itself is closed, not only
	// until the split device is: stack A sends through an unbuffered channel, while holding the locks of
	// its flows, and its Close waits for the sends that are running (gate.go), so without a reader Close
	// never returns.
	go func() {
		bufs := [][]byte{make([]byte, 2048)}
		sizes := []int{0}
		for {
			n, err := a.Read(bufs, sizes, 0)
			if err != nil || n == 0 {
				return
			}
			p := append([]byte(nil), bufs[0][:sizes[0]]...)
			select {
			case d.out <- p:
			case <-d.done: // closing: the packet is dropped
			}
		}
	}()
	if b != nil {
		b.send = func(p []byte) {
			select {
			case d.out <- p:
			case <-d.done:
			}
		}
	}
	return d
}

func (d *splitDevice) isGateway(p []byte) bool {
	if d.b == nil || len(p) < 20 || p[0]>>4 != 4 {
		return false
	}
	dst := netip.AddrFrom4([4]byte{p[16], p[17], p[18], p[19]})
	for _, g := range d.gateway {
		if g.Contains(dst) {
			return true
		}
	}
	return false
}

func (d *splitDevice) File() *os.File           { return nil }
func (d *splitDevice) MTU() (int, error)        { return d.a.MTU() }
func (d *splitDevice) Name() (string, error)    { return d.a.Name() }
func (d *splitDevice) Events() <-chan tun.Event { return d.a.Events() }
func (d *splitDevice) BatchSize() int           { return 1 }

func (d *splitDevice) Read(bufs [][]byte, sizes []int, offset int) (int, error) {
	select {
	case p := <-d.out:
		sizes[0] = copy(bufs[0][offset:], p)
		return 1, nil
	case <-d.done:
		return 0, os.ErrClosed
	}
}

func (d *splitDevice) Write(bufs [][]byte, offset int) (int, error) {
	for _, buf := range bufs {
		p := buf[offset:]
		if d.isGateway(p) {
			d.b.inject(p)
			continue
		}
		if _, err := d.a.Write([][]byte{buf}, offset); err != nil {
			return 0, err
		}
	}
	return len(bufs), nil
}

func (d *splitDevice) Close() error {
	d.closeOnce.Do(func() { close(d.done) })
	if d.b != nil {
		d.b.close()
	}
	return d.a.Close()
}

// gatewayStack is stack B.
type gatewayStack struct {
	stk    *stack.Stack
	ep     *channel.Endpoint
	handle *channel.NotificationHandle
	send   func([]byte)
}

func newGatewayStack(mtu int, tcpH func(*tcp.ForwarderRequest), udpH func(*udp.ForwarderRequest)) (*gatewayStack, error) {
	g := &gatewayStack{}
	g.stk = stack.New(stack.Options{
		NetworkProtocols:   []stack.NetworkProtocolFactory{ipv4.NewProtocol},
		TransportProtocols: []stack.TransportProtocolFactory{tcp.NewProtocol, udp.NewProtocol, icmp.NewProtocol4},
	})
	sack := tcpip.TCPSACKEnabled(true)
	if e := g.stk.SetTransportProtocolOption(tcp.ProtocolNumber, &sack); e != nil {
		return nil, tcpErr("sack", e)
	}
	g.ep = channel.New(1024, uint32(mtu), "")
	g.handle = g.ep.AddNotify(g)
	if e := g.stk.CreateNIC(1, g.ep); e != nil {
		return nil, tcpErr("CreateNIC", e)
	}
	if e := g.stk.SetPromiscuousMode(1, true); e != nil {
		return nil, tcpErr("promiscuous", e)
	}
	if e := g.stk.SetSpoofing(1, true); e != nil {
		return nil, tcpErr("spoofing", e)
	}
	g.stk.AddRoute(tcpip.Route{Destination: header.IPv4EmptySubnet, NIC: 1})
	g.stk.SetTransportProtocolHandler(tcp.ProtocolNumber, tcp.NewForwarder(g.stk, 0, 1024, tcpH).HandlePacket)
	g.stk.SetTransportProtocolHandler(udp.ProtocolNumber, udp.NewForwarder(g.stk, udpH).HandlePacket)
	return g, nil
}

func (g *gatewayStack) inject(p []byte) {
	pkb := stack.NewPacketBuffer(stack.PacketBufferOptions{Payload: buffer.MakeWithData(append([]byte(nil), p...))})
	g.ep.InjectInbound(header.IPv4ProtocolNumber, pkb)
	pkb.DecRef()
}

// WriteNotify is called by the channel endpoint when a packet is ready toward WireGuard.
func (g *gatewayStack) WriteNotify() {
	pkt := g.ep.Read()
	if pkt == nil {
		return
	}
	view := pkt.ToView()
	pkt.DecRef()
	p := append([]byte(nil), view.AsSlice()...)
	view.Release()
	if g.send != nil {
		g.send(p)
	}
}

func (g *gatewayStack) close() {
	g.stk.RemoveNIC(1)
	g.stk.Close()
	g.ep.RemoveNotify(g.handle)
	g.ep.Close()
}

func tcpErr(what string, e tcpip.Error) error { return &stackError{what, e.String()} }

type stackError struct{ what, msg string }

func (e *stackError) Error() string { return e.what + ": " + e.msg }

package mesh

import (
	"bytes"
	"fmt"
	"net/netip"
	"time"

	"golang.org/x/net/icmp"
	"golang.org/x/net/ipv4"
	"gvisor.dev/gvisor/pkg/tcpip"
	gvipv4 "gvisor.dev/gvisor/pkg/tcpip/network/ipv4"
	gvicmp "gvisor.dev/gvisor/pkg/tcpip/transport/icmp"
	"gvisor.dev/gvisor/pkg/waiter"
)

var pingData = []byte("tagent-mesh")

// Ping sends ICMP echo requests through the mesh and returns the round trip times (0 = lost: no reply
// with the echo's identifier and sequence number came within the timeout).
//
// It has its own endpoint on the stack because netstack.PingConn waits for the "data arrived" event
// before it tries to read: a reply that is there before the wait begins is missed, and every later
// read of that connection is then one reply behind.
func (n *Node) Ping(target netip.Addr, count int, timeout time.Duration) ([]time.Duration, error) {
	if !target.Is4() {
		return nil, fmt.Errorf("ping: %v is not an IPv4 address", target)
	}
	var wq waiter.Queue
	ep, terr := n.stk.NewEndpoint(gvicmp.ProtocolNumber4, gvipv4.ProtocolNumber, &wq)
	if terr != nil {
		return nil, fmt.Errorf("ping endpoint: %s", terr)
	}
	defer ep.Close()
	if terr := ep.Bind(tcpip.FullAddress{Addr: tcpip.AddrFrom4(n.self.As4())}); terr != nil {
		return nil, fmt.Errorf("ping bind: %s", terr)
	}
	if terr := ep.Connect(tcpip.FullAddress{Addr: tcpip.AddrFrom4(target.As4())}); terr != nil {
		return nil, fmt.Errorf("ping connect: %s", terr)
	}
	// The stack sends the endpoint's local port as the identifier of every echo, whatever we put there.
	local, terr := ep.GetLocalAddress()
	if terr != nil {
		return nil, fmt.Errorf("ping address: %s", terr)
	}
	id := int(local.Port)

	// Registered once, before the first echo: from here on no arrival goes unnoticed.
	entry, arrived := waiter.NewChannelEntry(waiter.EventIn)
	wq.EventRegister(&entry)
	defer wq.EventUnregister(&entry)

	res := make([]time.Duration, 0, count)
	for seq := 1; seq <= count; seq++ {
		msg := icmp.Message{Type: ipv4.ICMPTypeEcho, Body: &icmp.Echo{ID: id, Seq: seq, Data: pingData}}
		b, err := msg.Marshal(nil)
		if err != nil {
			return nil, err
		}
		start := time.Now()
		if _, terr := ep.Write(bytes.NewReader(b), tcpip.WriteOptions{}); terr != nil {
			return nil, fmt.Errorf("ping write: %s", terr)
		}
		if n.beforePingRead != nil {
			n.beforePingRead()
		}
		var rtt time.Duration
		if awaitEcho(ep, arrived, id, seq, start.Add(timeout)) {
			rtt = time.Since(start)
		}
		res = append(res, rtt)
		if seq < count {
			time.Sleep(200 * time.Millisecond)
		}
	}
	return res, nil
}

// awaitEcho reads until the reply of echo (id, seq) is found or the deadline passes. It reads what is
// queued before it waits, also once more at the deadline, and drops everything else, such as the late
// reply of an earlier echo.
func awaitEcho(ep tcpip.Endpoint, arrived <-chan struct{}, id, seq int, deadline time.Time) bool {
	timer := time.NewTimer(time.Until(deadline))
	defer timer.Stop()
	buf := make([]byte, 1500)
	for expired := false; ; {
		w := tcpip.SliceWriter(buf)
		r, terr := ep.Read(&w, tcpip.ReadOptions{})
		switch terr.(type) {
		case nil:
			if isEchoReply(buf[:r.Count], id, seq) {
				return true
			}
		case *tcpip.ErrWouldBlock:
			if expired {
				return false
			}
			select {
			case <-arrived:
			case <-timer.C:
				expired = true
			}
		default:
			return false
		}
	}
}

func isEchoReply(packet []byte, id, seq int) bool {
	m, err := icmp.ParseMessage(1, packet) // 1: ICMP for IPv4
	if err != nil || m.Type != ipv4.ICMPTypeEchoReply {
		return false
	}
	e, ok := m.Body.(*icmp.Echo)
	return ok && e.ID == id && e.Seq == seq && bytes.Equal(e.Data, pingData)
}

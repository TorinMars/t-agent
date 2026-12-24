package mesh

// The UDP relay of a proxy with a password ("Together with the T-Agent VPN" in docs/design/private-network.md): who may use an association, how long it
// lives and where it sends.

import (
	"context"
	"io"
	"net"
	"sync"
	"testing"
	"time"
)

// dialRecord stands for the mesh: it records what is dialed and keeps what is sent to it.
type dialRecord struct {
	mu    sync.Mutex
	dials []string
	sent  []string
}

func (d *dialRecord) DialContext(_ context.Context, network, address string) (net.Conn, error) {
	near, far := net.Pipe()
	d.mu.Lock()
	d.dials = append(d.dials, network+" "+address)
	d.mu.Unlock()
	go func() {
		b := make([]byte, 2048)
		for {
			n, err := far.Read(b)
			if err != nil {
				return
			}
			d.mu.Lock()
			d.sent = append(d.sent, string(b[:n]))
			d.mu.Unlock()
		}
	}()
	return near, nil
}

func (d *dialRecord) seen() (dials, sent []string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	return append([]string(nil), d.dials...), append([]string(nil), d.sent...)
}

func (d *dialRecord) waitSent(t *testing.T, n int) []string {
	t.Helper()
	for deadline := time.Now().Add(stepLimit); ; time.Sleep(10 * time.Millisecond) {
		if _, sent := d.seen(); len(sent) >= n {
			return sent
		}
		if time.Now().After(deadline) {
			t.Fatalf("%d datagrams did not arrive", n)
		}
	}
}

func relayProxy(t *testing.T, d Dialer, first time.Duration) int {
	t.Helper()
	p, err := ListenProxyAuth("127.0.0.1:0", d, "app", "test-password", []string{"10.8.8.0/24", "192.168.1.0/24"})
	if err != nil {
		t.Fatal(err)
	}
	if first > 0 { // before the first client connects
		p.udpFirst = first
	}
	t.Cleanup(p.Close)
	return p.ln.Addr().(*net.TCPAddr).Port
}

func udpClient(t *testing.T) *net.UDPConn {
	t.Helper()
	c, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Close() })
	return c
}

func send(c *net.UDPConn, relay int, ip [4]byte, payload string) {
	b := append([]byte{0, 0, 0, 1}, ip[:]...)
	b = append(b, 0, 53)
	c.WriteToUDP(append(b, payload...), &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: relay})
}

// relayGone reports that nothing listens on the relay's port any more (the port can be taken again).
func relayGone(t *testing.T, relay int) {
	t.Helper()
	for deadline := time.Now().Add(stepLimit); ; time.Sleep(10 * time.Millisecond) {
		c, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: relay})
		if err == nil {
			c.Close()
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("the relay socket is still open")
		}
	}
}

var meshHost = [4]byte{10, 8, 8, 10}

func TestRelayKeepsTheFirstSenderOnly(t *testing.T) {
	d := &dialRecord{}
	_, code, relay := socksDial(t, relayProxy(t, d, 0), "app", "test-password", 3, "0.0.0.0", 0)
	if code != 0 {
		t.Fatalf("udp associate: %d", code)
	}
	first, other := udpClient(t), udpClient(t)
	send(first, relay, meshHost, "one")
	d.waitSent(t, 1)
	send(other, relay, meshHost, "stranger")
	send(first, relay, meshHost, "two")
	if sent := d.waitSent(t, 2); len(sent) != 2 || sent[0] != "one" || sent[1] != "two" {
		t.Fatalf("sent %v", sent)
	}
	// The other sender gets no answer either.
	other.SetReadDeadline(time.Now().Add(200 * time.Millisecond))
	if n, _, err := other.ReadFromUDP(make([]byte, 100)); err == nil {
		t.Fatalf("answered %d bytes", n)
	}
}

func TestRelaySendsOnlyIntoThePrivateNetwork(t *testing.T) {
	d := &dialRecord{}
	_, code, relay := socksDial(t, relayProxy(t, d, 0), "app", "test-password", 3, "0.0.0.0", 0)
	if code != 0 {
		t.Fatalf("udp associate: %d", code)
	}
	c := udpClient(t)
	for _, ip := range [][4]byte{{8, 8, 8, 8}, {127, 0, 0, 1}, {10, 8, 9, 1}} {
		send(c, relay, ip, "outside")
	}
	send(c, relay, [4]byte{192, 168, 1, 7}, "home")
	if sent := d.waitSent(t, 1); len(sent) != 1 || sent[0] != "home" {
		t.Fatalf("sent %v", sent)
	}
	if dials, _ := d.seen(); len(dials) != 1 || dials[0] != "udp 192.168.1.7:53" {
		t.Fatalf("dialed %v", dials)
	}
}

func TestRelayClosesWithItsControlConnection(t *testing.T) {
	d := &dialRecord{}
	control, code, relay := socksDial(t, relayProxy(t, d, 0), "app", "test-password", 3, "0.0.0.0", 0)
	if code != 0 {
		t.Fatalf("udp associate: %d", code)
	}
	send(udpClient(t), relay, meshHost, "one")
	d.waitSent(t, 1)
	control.Close()
	relayGone(t, relay)
}

func TestRelayWithoutADatagramEnds(t *testing.T) {
	control, code, relay := socksDial(t, relayProxy(t, &dialRecord{}, 300*time.Millisecond), "app", "test-password", 3, "0.0.0.0", 0)
	if code != 0 {
		t.Fatalf("udp associate: %d", code)
	}
	if _, err := control.Read(make([]byte, 1)); err != io.EOF {
		t.Fatalf("the control connection: %v", err)
	}
	relayGone(t, relay)
}

func TestRelayWithADatagramStays(t *testing.T) {
	d := &dialRecord{}
	_, code, relay := socksDial(t, relayProxy(t, d, 300*time.Millisecond), "app", "test-password", 3, "0.0.0.0", 0)
	if code != 0 {
		t.Fatalf("udp associate: %d", code)
	}
	c := udpClient(t)
	send(c, relay, meshHost, "one")
	d.waitSent(t, 1)
	time.Sleep(700 * time.Millisecond)
	send(c, relay, meshHost, "two")
	d.waitSent(t, 2)
}

// The node's own dialer takes a UDP flow to any address (WireGuard then has no peer for it and drops the packets), so the relay has to refuse.
func TestNodeDialerDoesNotRefuseAnOutsideAddress(t *testing.T) {
	_, phone, _, _ := phonePair(t)
	ctx, cancel := context.WithTimeout(context.Background(), stepLimit)
	defer cancel()
	c, err := phone.DialContext(ctx, "udp", "8.8.8.8:53")
	if err != nil {
		t.Fatalf("the dialer refuses now; the relay's check can be revisited: %v", err)
	}
	c.Close()
}

func TestRelayDefaultWaitsTenSeconds(t *testing.T) {
	p, err := ListenProxyAuth("127.0.0.1:0", &dialRecord{}, "app", "test-password", []string{"10.8.8.0/24"})
	if err != nil {
		t.Fatal(err)
	}
	defer p.Close()
	plain, err := ListenProxy("127.0.0.1:0", &dialRecord{})
	if err != nil {
		t.Fatal(err)
	}
	defer plain.Close()
	if p.udpFirst != 10*time.Second || p.udpAllowed == nil {
		t.Fatalf("with a password: %v", p.udpFirst)
	}
	// The computer's proxy, without one, is as before.
	if plain.udpFirst != 0 || plain.udpAllowed != nil {
		t.Fatal("the proxy without a password changed")
	}
}

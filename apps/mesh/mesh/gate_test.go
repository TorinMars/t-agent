package mesh

import (
	"net/netip"
	"testing"
	"time"

	"golang.zx2c4.com/wireguard/tun/netstack"
)

// Close while a packet is being sent: without the gate the netstack device closes the channel under the
// running send, which panics.
func TestGateNetTun(t *testing.T) {
	self := netip.MustParseAddr("10.8.8.10")
	dev, tnet, err := netstack.CreateNetTUN([]netip.Addr{self}, nil, 1420)
	if err != nil {
		t.Fatal(err)
	}
	gate, err := gateNetTun(dev)
	if err != nil {
		t.Fatal(err)
	}
	c, err := tnet.DialUDPAddrPort(netip.AddrPortFrom(self, 0), netip.MustParseAddrPort("10.8.8.20:9"))
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()

	// Nobody reads the device, so this send stays inside WriteNotify.
	sent := make(chan struct{})
	go func() { c.Write([]byte("held")); close(sent) }()
	for deadline := time.Now().Add(stepLimit); gate.mu.TryLock(); time.Sleep(time.Millisecond) {
		gate.mu.Unlock()
		if time.Now().After(deadline) {
			t.Fatal("the send never reached the gate")
		}
	}

	closed := make(chan struct{})
	go func() { gate.Close(); close(closed) }()
	select {
	case <-closed:
		t.Fatal("Close returned while a send was running")
	case <-time.After(100 * time.Millisecond):
	}
	bufs, sizes := [][]byte{make([]byte, 2048)}, []int{0}
	if n, err := gate.Read(bufs, sizes, 0); n != 1 || err != nil {
		t.Fatalf("Read = %d, %v", n, err)
	}
	for _, ch := range []chan struct{}{sent, closed} {
		select {
		case <-ch:
		case <-time.After(stepLimit):
			t.Fatal("the send or Close did not return after the packet was read")
		}
	}
	// Later sends and a second Close do nothing.
	closeWithin(t, "a send and a Close after Close", func() {
		gate.WriteNotify()
		c.Write([]byte("late"))
		gate.Close()
	})
}

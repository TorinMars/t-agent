package mesh

import (
	"encoding/binary"
	"fmt"
	"net"
	"net/netip"
	"os"
	"strings"
	"testing"
	"time"

	"golang.org/x/net/icmp"
	"golang.org/x/net/ipv4"
	"golang.zx2c4.com/wireguard/tun"
)

// fakeTun is a tun device made of two queues: the test puts packets "from the phone" into out and reads what WireGuard delivers to the phone from in.
type fakeTun struct {
	out    chan []byte // packets the phone sends (read by WireGuard)
	in     chan []byte // packets delivered to the phone
	events chan tun.Event
	closed chan struct{}
}

func newFakeTun() *fakeTun {
	return &fakeTun{out: make(chan []byte, 16), in: make(chan []byte, 16), events: make(chan tun.Event), closed: make(chan struct{})}
}
func (f *fakeTun) File() *os.File           { return nil }
func (f *fakeTun) MTU() (int, error)        { return 1280, nil }
func (f *fakeTun) Name() (string, error)    { return "fake0", nil }
func (f *fakeTun) Events() <-chan tun.Event { return f.events }
func (f *fakeTun) BatchSize() int           { return 1 }
func (f *fakeTun) Close() error {
	select {
	case <-f.closed:
	default:
		close(f.closed)
	}
	return nil
}
func (f *fakeTun) Read(bufs [][]byte, sizes []int, offset int) (int, error) {
	select {
	case p := <-f.out:
		sizes[0] = copy(bufs[0][offset:], p)
		return 1, nil
	case <-f.closed:
		return 0, os.ErrClosed
	}
}
func (f *fakeTun) Write(bufs [][]byte, offset int) (int, error) {
	for _, b := range bufs {
		f.in <- append([]byte(nil), b[offset:]...)
	}
	return len(bufs), nil
}

func echoPacket(t *testing.T, src, dst string, id, seq int) []byte {
	t.Helper()
	body, err := (&icmp.Message{Type: ipv4.ICMPTypeEcho, Code: 0, Body: &icmp.Echo{ID: id, Seq: seq, Data: []byte("tagent")}}).Marshal(nil)
	if err != nil {
		t.Fatal(err)
	}
	// Built by hand: x/net's Header.Marshal writes the length in the host's byte order on macOS.
	hb := make([]byte, 20)
	hb[0] = 0x45
	binary.BigEndian.PutUint16(hb[2:4], uint16(20+len(body)))
	hb[8], hb[9] = 64, 1
	copy(hb[12:16], net.ParseIP(src).To4())
	copy(hb[16:20], net.ParseIP(dst).To4())
	var sum uint32
	for i := 0; i < 20; i += 2 {
		sum += uint32(binary.BigEndian.Uint16(hb[i : i+2]))
	}
	for sum > 0xffff {
		sum = (sum & 0xffff) + (sum >> 16)
	}
	binary.BigEndian.PutUint16(hb[10:12], ^uint16(sum))
	return append(hb, body...)
}

// A member on a tun device talks to a userspace member over loopback: a ping from the "phone" is answered by the other member's stack, the reply comes out of the tun
// device, the status shows the handshake and the traffic time, and the control socket reports the same.
func TestTunMemberPingsAUserspaceMember(t *testing.T) {
	sp, spub := keyPair(t)
	pp, ppub := keyPair(t)
	sport, pport := freeUDPPort(t), freeUDPPort(t)
	server, err := New(Config{PrivateKey: sp, Address: "10.8.8.10", ListenPort: sport, AllowedIPs: []string{"10.8.8.20/32"}, Hub: Hub{PublicKey: ppub, Endpoint: fmt.Sprintf("127.0.0.1:%d", pport)}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { closeWithin(t, "Close of the server member", server.Close) })
	ft := newFakeTun()
	phone, err := NewOnTun(Config{PrivateKey: pp, Address: "10.8.8.20", ListenPort: pport, AllowedIPs: []string{"10.8.8.0/24", "192.168.1.0/24"},
		Hub: Hub{PublicKey: spub, Endpoint: fmt.Sprintf("127.0.0.1:%d", sport)}, Keepalive: 1}, ft)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { closeWithin(t, "Close of the tun member", phone.Close) })

	before := phone.Status().LastTraffic
	ft.out <- echoPacket(t, "10.8.8.20", "10.8.8.10", 7, 1)
	select {
	case reply := <-ft.in:
		hdr, err := ipv4.ParseHeader(reply)
		if err != nil || hdr.Src.String() != "10.8.8.10" || hdr.Dst.String() != "10.8.8.20" {
			t.Fatalf("unexpected reply %v %v", hdr, err)
		}
		msg, err := icmp.ParseMessage(1, reply[hdr.Len:])
		if err != nil || msg.Type != ipv4.ICMPTypeEchoReply {
			t.Fatalf("not an echo reply: %v %v", msg, err)
		}
	case <-time.After(10 * time.Second):
		t.Fatalf("no echo reply through the tun device; phone %+v server %+v", phone.Status(), server.Status())
	}
	st := phone.Status()
	if st.LastHandshake == 0 || st.RxBytes == 0 || st.TxBytes == 0 || st.LastTraffic < before || st.Address != "10.8.8.20" {
		t.Fatalf("status %+v", st)
	}
	if _, err := phone.Ping(netip.MustParseAddr("10.8.8.10"), 1, time.Second); err == nil {
		t.Fatal("ping on a tun member must say it is not available")
	}

	// The control socket serves a tun member too.
	dir, derr := os.MkdirTemp("/tmp", "mt")
	if derr != nil {
		t.Fatal(derr)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	sock := dir + "/c.sock"
	ctl, err := ListenControl(sock, phone)
	if err != nil {
		t.Fatal(err)
	}
	defer ctl.Close()
	c, err := net.Dial("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	c.SetDeadline(time.Now().Add(stepLimit))
	fmt.Fprintln(c, `{"cmd":"status"}`)
	buf := make([]byte, 2048)
	n, _ := c.Read(buf)
	if got := string(buf[:n]); !(len(got) > 10 && strings.Contains(got, `"lastTraffic"`) && strings.Contains(got, `"address":"10.8.8.20"`)) {
		t.Fatalf("control status %q", got)
	}
}

func contains(s, sub string) bool {
	return len(s) >= len(sub) && (func() bool {
		for i := 0; i+len(sub) <= len(s); i++ {
			if s[i:i+len(sub)] == sub {
				return true
			}
		}
		return false
	})()
}

// Traffic time moves only with packets through the tun device: keepalives do not touch it.
func TestTunTrafficTimeIgnoresKeepalives(t *testing.T) {
	ft := newFakeTun()
	ct := &countingTun{Device: ft}
	ct.last.Store(1)
	bufs := [][]byte{make([]byte, 64)}
	ping := echoPacket(t, "10.8.8.20", "10.8.8.10", 1, 1)
	go func() { ft.out <- ping }()
	if n, err := ct.Read(bufs, []int{0}, 0); n != 1 || err != nil {
		t.Fatalf("read %d %v", n, err)
	}
	if ct.last.Load() <= 1 {
		t.Fatal("a packet through the tun device must set the traffic time")
	}
}

// Only the phone's own traffic restarts the idle time: not what Android sends into every new interface (IPv6 solicitations, multicast reports).
func TestTunTrafficTimeCountsOnlyIPv4Unicast(t *testing.T) {
	ping := echoPacket(t, "10.8.8.20", "10.8.8.10", 1, 1)
	ipv6 := make([]byte, 48)
	ipv6[0] = 0x60
	multicast := echoPacket(t, "10.8.8.20", "224.0.0.22", 1, 1)
	broadcast := echoPacket(t, "10.8.8.20", "255.255.255.255", 1, 1)
	for name, c := range map[string]struct {
		packet []byte
		counts bool
	}{"ping": {ping, true}, "ipv6": {ipv6, false}, "multicast": {multicast, false}, "broadcast": {broadcast, false}, "short": {ping[:12], false}} {
		fake := newFakeTun()
		tunnel := &countingTun{Device: fake}
		fake.out <- c.packet
		bufs, sizes := [][]byte{make([]byte, 2048)}, []int{0}
		if _, err := tunnel.Read(bufs, sizes, 16); err != nil {
			t.Fatal(err)
		}
		if got := tunnel.last.Load() != 0; got != c.counts {
			t.Errorf("read %s: counted %v, want %v", name, got, c.counts)
		}
		tunnel.last.Store(0)
		if _, err := tunnel.Write([][]byte{append(make([]byte, 16), c.packet...)}, 16); err != nil {
			t.Fatal(err)
		}
		if got := tunnel.last.Load() != 0; got != c.counts {
			t.Errorf("write %s: counted %v, want %v", name, got, c.counts)
		}
	}
}

package mesh

import (
	"bufio"
	"context"
	"crypto/ecdh"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func keyPair(t *testing.T) (priv, pub string) {
	t.Helper()
	k, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return base64.StdEncoding.EncodeToString(k.Bytes()), base64.StdEncoding.EncodeToString(k.PublicKey().Bytes())
}

func freeUDPPort(t *testing.T) int {
	c, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	return c.LocalAddr().(*net.UDPAddr).Port
}

// stepLimit bounds the waits of these tests: a test that cannot make progress fails with the name of
// what it waited for, instead of at the time limit of the whole run. It is generous because the race
// detector makes the userspace stacks hundreds of times slower, and CI machines have few cores.
const stepLimit = 30 * time.Second

// closeWithin runs a Close and fails the test when it does not return.
func closeWithin(t *testing.T, what string, closeIt func()) {
	t.Helper()
	done := make(chan struct{})
	go func() { closeIt(); close(done) }()
	select {
	case <-done:
	case <-time.After(stepLimit):
		buf := make([]byte, 1<<20)
		t.Errorf("%s did not return within %v; goroutines:\n%s", what, stepLimit, buf[:runtime.Stack(buf, true)])
	}
}

// pair makes two members that talk to each other over loopback UDP: "server" plays TM1 (inbound
// forwarding and gateway), "client" plays another member.
func pair(t *testing.T, serverCfg func(*Config), clientCfg func(*Config)) (server, client *Node) {
	t.Helper()
	return pairDial(t, serverCfg, clientCfg, nil)
}

// pairDial is pair with the server's dialer of forwarded flows replaced (nil: the real one). It goes in
// before the node serves: a running node's fields must not change.
func pairDial(t *testing.T, serverCfg func(*Config), clientCfg func(*Config), serverDial func(network, target string) (net.Conn, error)) (server, client *Node) {
	t.Helper()
	sp, spub := keyPair(t)
	cp, cpub := keyPair(t)
	sport, cport := freeUDPPort(t), freeUDPPort(t)
	sc := Config{PrivateKey: sp, Address: "10.8.8.10", ListenPort: sport, AllowedIPs: []string{"10.8.8.0/24"},
		Hub: Hub{PublicKey: cpub}, GatewayRoutes: []string{"192.168.77.0/24"}}
	cc := Config{PrivateKey: cp, Address: "10.8.8.20", ListenPort: cport, AllowedIPs: []string{"10.8.8.10/32", "192.168.77.0/24"},
		Hub: Hub{PublicKey: spub, Endpoint: fmt.Sprintf("127.0.0.1:%d", sport)}, Keepalive: 1}
	if serverCfg != nil {
		serverCfg(&sc)
	}
	if clientCfg != nil {
		clientCfg(&cc)
	}
	var s *Node
	var err error
	if serverDial != nil {
		s, err = newNode(sc, serverDial)
	} else {
		s, err = New(sc)
	}
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { closeWithin(t, "Close of the server member", s.Close) })
	c, err := New(cc)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { closeWithin(t, "Close of the client member", c.Close) })
	return s, c
}

func echoServer(t *testing.T) (port int) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func() { defer c.Close(); io.Copy(c, c) }()
		}
	}()
	return ln.Addr().(*net.TCPAddr).Port
}

func roundTrip(t *testing.T, c net.Conn, msg string) {
	t.Helper()
	c.SetDeadline(time.Now().Add(stepLimit))
	if _, err := c.Write([]byte(msg)); err != nil {
		t.Fatal(err)
	}
	buf := make([]byte, len(msg))
	if _, err := io.ReadFull(c, buf); err != nil {
		t.Fatal(err)
	}
	if string(buf) != msg {
		t.Fatalf("got %q want %q", buf, msg)
	}
}

func TestStackOf(t *testing.T) {
	s, _ := pair(t, nil, nil)
	if s.stk == nil {
		t.Fatal("no stack")
	}
}

func TestInboundTCPReachesLocalhost(t *testing.T) {
	port := echoServer(t)
	_, client := pair(t, nil, nil)
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	c, err := client.DialContext(ctx, "tcp", fmt.Sprintf("10.8.8.10:%d", port))
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	roundTrip(t, c, "hello through the mesh")
	roundTrip(t, c, strings.Repeat("x", 100000))
}

// sendingServer is a local service that keeps sending on every connection until it breaks.
func sendingServer(t *testing.T) (port int) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func() {
				defer c.Close()
				for chunk := make([]byte, 4096); ; {
					if _, err := c.Write(chunk); err != nil {
						return
					}
				}
			}()
		}
	}()
	return ln.Addr().(*net.TCPAddr).Port
}

// A member that stops while inbound flows are sending must still stop: its stack goes on sending
// while the WireGuard device is closing.
func TestCloseWhileInboundFlowsAreSending(t *testing.T) {
	port := sendingServer(t)
	server, client := pair(t, nil, nil) // the server has gateway routes, so it runs behind splitDevice
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	for i := 0; i < 4; i++ {
		c, err := client.DialContext(ctx, "tcp", fmt.Sprintf("10.8.8.10:%d", port))
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { c.Close() })
		c.SetDeadline(time.Now().Add(stepLimit))
		if _, err := io.ReadFull(c, make([]byte, 4096)); err != nil {
			t.Fatalf("waiting for the first data of flow %d: %v", i, err)
		}
		c.SetDeadline(time.Time{})
		go io.Copy(io.Discard, c) // keeps the window open, so the server keeps sending
	}
	closeWithin(t, "Close of the server member while 4 inbound flows are sending", server.Close)
}

// sendingOnClose is a stack side that behaves like the netstack device: a packet goes out through an
// unbuffered channel, and Close still sends packets (the last segments of open flows) before it returns.
type sendingOnClose struct {
	*fakeTun
	packets chan []byte
}

func (s sendingOnClose) Read(bufs [][]byte, sizes []int, offset int) (int, error) {
	p, ok := <-s.packets
	if !ok {
		return 0, os.ErrClosed
	}
	sizes[0] = copy(bufs[0][offset:], p)
	return 1, nil
}

func (s sendingOnClose) Close() error {
	// More than splitDevice can queue (256), so the outcome does not depend on the scheduler.
	for i := 0; i < 600; i++ {
		s.packets <- []byte{0x45}
	}
	close(s.packets)
	return nil
}

func TestSplitDeviceReadsItsStackUntilTheStackIsClosed(t *testing.T) {
	d := newSplitDevice(sendingOnClose{newFakeTun(), make(chan []byte)}, nil, nil)
	closeWithin(t, "Close of a split device whose stack sends while closing", func() { d.Close() })
}

func TestInboundUDPReachesLocalhost(t *testing.T) {
	pc, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	defer pc.Close()
	go func() {
		buf := make([]byte, 2000)
		for {
			n, from, err := pc.ReadFromUDP(buf)
			if err != nil {
				return
			}
			pc.WriteToUDP(buf[:n], from)
		}
	}()
	_, client := pair(t, nil, nil)
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	c, err := client.DialContext(ctx, "udp", fmt.Sprintf("10.8.8.10:%d", pc.LocalAddr().(*net.UDPAddr).Port))
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	roundTrip(t, c, "udp datagram")
}

func TestDeniedPortAndClosedPort(t *testing.T) {
	port := echoServer(t)
	_, client := pair(t, func(c *Config) { c.DenyPorts = []int{port} }, nil)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if c, err := client.DialContext(ctx, "tcp", fmt.Sprintf("10.8.8.10:%d", port)); err == nil {
		c.Close()
		t.Fatal("a denied port was forwarded")
	}
}

func TestGatewayDialsRealDestination(t *testing.T) {
	port := echoServer(t)
	// The "LAN device" 192.168.77.5 is the local echo server in this test.
	dialed := make(chan string, 1) // the first dialed target
	_, client := pairDial(t, nil, nil, func(network, target string) (net.Conn, error) {
		select {
		case dialed <- target:
		default:
		}
		return net.Dial(network, fmt.Sprintf("127.0.0.1:%d", port))
	})
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	c, err := client.DialContext(ctx, "tcp", "192.168.77.5:8080")
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	roundTrip(t, c, "to the lan")
	if got := <-dialed; got != "192.168.77.5:8080" {
		t.Fatalf("dialed %q", got)
	}
}

func TestTargetRules(t *testing.T) {
	s, _ := pair(t, func(c *Config) { c.DenyPorts = []int{22} }, nil)
	cases := []struct {
		ip   string
		port uint16
		want string
		ok   bool
	}{
		{"10.8.8.10", 3000, "127.0.0.1:3000", true},
		{"10.8.8.10", 22, "", false},
		{"192.168.77.9", 80, "192.168.77.9:80", true},
		{"192.168.78.9", 80, "", false},
		{"8.8.8.8", 53, "", false},
		{"10.8.8.1", 22, "", false},
	}
	for _, c := range cases {
		got, ok := s.target(netip.MustParseAddr(c.ip), c.port)
		if ok != c.ok || got != c.want {
			t.Errorf("%s:%d = %q,%v want %q,%v", c.ip, c.port, got, ok, c.want, c.ok)
		}
	}
}

// pingUntilAnswered pings until one echo is answered, and fails the test after stepLimit. One Ping call
// is not enough on a slow machine: the first one includes the handshake, and a reply that arrives before
// the netstack PingConn starts to read is never seen, nor is any later one on the same connection. So
// every attempt is a new call, which has its own connection.
func pingUntilAnswered(t *testing.T, from *Node, target netip.Addr) {
	t.Helper()
	for deadline := time.Now().Add(stepLimit); ; {
		rtts, err := from.Ping(target, 2, 3*time.Second)
		if err != nil || len(rtts) != 2 {
			t.Fatalf("ping: %v %v", rtts, err)
		}
		if rtts[0] > 0 || rtts[1] > 0 {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("no ping of %v was answered within %v", target, stepLimit)
		}
	}
}

func TestPingAndStatus(t *testing.T) {
	server, client := pair(t, nil, nil)
	pingUntilAnswered(t, client, netip.MustParseAddr("10.8.8.10"))
	st := server.Status()
	if st.LastHandshake == 0 || st.RxBytes == 0 {
		t.Fatalf("status %+v", st)
	}
	if st.Address != "10.8.8.10" {
		t.Fatal(st.Address)
	}
}

func TestProxySocksHTTPAndControl(t *testing.T) {
	port := echoServer(t)
	_, client := pair(t, nil, func(c *Config) { c.ProxyPort = 0 })
	p, err := ListenProxy("127.0.0.1:0", client)
	if err != nil {
		t.Fatal(err)
	}
	defer p.Close()
	target := fmt.Sprintf("10.8.8.10:%d", port)

	// SOCKS5 CONNECT with an IPv4 address
	c, err := net.Dial("tcp", p.Addr())
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	c.SetDeadline(time.Now().Add(stepLimit))
	c.Write([]byte{5, 1, 0})
	r := bufio.NewReader(c)
	b := make([]byte, 2)
	io.ReadFull(r, b)
	if b[0] != 5 || b[1] != 0 {
		t.Fatalf("method reply %v", b)
	}
	req := append([]byte{5, 1, 0, 1, 10, 8, 8, 10}, byte(port>>8), byte(port))
	c.Write(req)
	rep := make([]byte, 10)
	io.ReadFull(r, rep)
	if rep[1] != 0 {
		t.Fatalf("socks reply %v", rep)
	}
	roundTrip(t, readerConn{c, r}, "through socks")

	// HTTP CONNECT
	h, err := net.Dial("tcp", p.Addr())
	if err != nil {
		t.Fatal(err)
	}
	defer h.Close()
	h.SetDeadline(time.Now().Add(stepLimit))
	fmt.Fprintf(h, "CONNECT %s HTTP/1.1\r\nHost: %s\r\n\r\n", target, target)
	hr := bufio.NewReader(h)
	status, _ := hr.ReadString('\n')
	if !strings.Contains(status, "200") {
		t.Fatalf("status %q", status)
	}
	hr.ReadString('\n')
	roundTrip(t, readerConn{h, hr}, "through http connect")

	// a name is refused (the mesh has no names)
	h2, _ := net.Dial("tcp", p.Addr())
	defer h2.Close()
	h2.SetDeadline(time.Now().Add(stepLimit))
	fmt.Fprintf(h2, "CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n")
	st2, _ := bufio.NewReader(h2).ReadString('\n')
	if !strings.Contains(st2, "502") {
		t.Fatalf("name status %q", st2)
	}
}

type readerConn struct {
	net.Conn
	r io.Reader
}

func (c readerConn) Read(p []byte) (int, error) { return c.r.Read(p) }

func TestParseUDPHeader(t *testing.T) {
	host, port, off, err := parseUDPHeader([]byte{0, 0, 0, 1, 10, 8, 8, 1, 0x00, 0x35, 'a', 'b'})
	if err != nil || host != "10.8.8.1" || port != 53 || off != 10 {
		t.Fatal(host, port, off, err)
	}
	if _, _, _, err := parseUDPHeader([]byte{0, 0, 1, 1, 10, 8, 8, 1, 0, 53}); err == nil {
		t.Fatal("fragment accepted")
	}
}

func TestControlSocket(t *testing.T) {
	server, client := pair(t, nil, nil)
	_ = server
	sock := filepath.Join(t.TempDir(), "c.sock")
	ctl, err := ListenControl(sock, client)
	if err != nil {
		t.Fatal(err)
	}
	defer ctl.Close()
	ask := func(line string) map[string]any {
		c, err := net.Dial("unix", sock)
		if err != nil {
			t.Fatal(err)
		}
		defer c.Close()
		// A ping of one echo may take its own 2 s on top of the dial.
		c.SetDeadline(time.Now().Add(stepLimit))
		fmt.Fprintln(c, line)
		var m map[string]any
		json.NewDecoder(c).Decode(&m)
		return m
	}
	if m := ask(`{"cmd":"status"}`); m["address"] != "10.8.8.20" {
		t.Fatalf("%v", m)
	}
	if m := ask(`{"cmd":"ping","addr":"10.8.8.10","count":1}`); m["rtts"] == nil {
		t.Fatalf("%v", m)
	}
	if m := ask(`{"cmd":"nope"}`); m["error"] == nil {
		t.Fatalf("%v", m)
	}
}

func TestConfigValidation(t *testing.T) {
	priv, pub := keyPair(t)
	good := Config{PrivateKey: priv, Address: "10.8.8.10", Hub: Hub{PublicKey: pub, Endpoint: "1.2.3.4:13820"}, AllowedIPs: []string{"10.8.8.0/24"}, GatewayRoutes: []string{"192.168.1.0/24"}}
	if err := good.Normalize(); err != nil {
		t.Fatal(err)
	}
	bad := []func(*Config){
		func(c *Config) { c.PrivateKey = "abc" },
		func(c *Config) { c.Address = "fe80::1" },
		func(c *Config) { c.Hub.Endpoint = "host.example:1" },
		func(c *Config) { c.AllowedIPs = nil },
		func(c *Config) { c.GatewayRoutes = []string{"127.0.0.0/8"} },
		func(c *Config) { c.GatewayRoutes = []string{"0.0.0.0/0"} },
		func(c *Config) { c.MTU = 100 },
	}
	for i, f := range bad {
		c := good
		f(&c)
		if err := c.Normalize(); err == nil {
			t.Errorf("case %d accepted", i)
		}
	}
}

package mesh

// The member of a phone beside its VPN ("Together with the T-Agent VPN" in docs/design/private-network.md), against a member on loopback UDP that stands
// for the rest of the private network. The app's protect socket is stood in for by a unix server that takes the descriptor and answers.

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"syscall"
	"testing"
	"time"
)

type fakeApp struct {
	mu      sync.Mutex
	answer  byte
	sockets []int // the local port of each socket handed over, as it was then
}

func shortDir(t *testing.T) string {
	t.Helper()
	dir, err := os.MkdirTemp("", "m") // a unix socket path has a short limit
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	return dir
}

func startFakeApp(t *testing.T, answer byte) (*fakeApp, string) {
	t.Helper()
	path := filepath.Join(shortDir(t), "p.sock")
	ln, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	app := &fakeApp{answer: answer}
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			u := c.(*net.UnixConn)
			data, oob := make([]byte, 1), make([]byte, 64)
			_, n, _, _, err := u.ReadMsgUnix(data, oob)
			if err == nil {
				msgs, _ := syscall.ParseSocketControlMessage(oob[:n])
				for _, m := range msgs {
					fds, _ := syscall.ParseUnixRights(&m)
					for _, fd := range fds {
						port := -1
						if sa, err := syscall.Getsockname(fd); err == nil {
							if in4, ok := sa.(*syscall.SockaddrInet4); ok {
								port = in4.Port
							}
						}
						app.mu.Lock()
						app.sockets = append(app.sockets, port)
						app.mu.Unlock()
						syscall.Close(fd)
					}
				}
				u.Write([]byte{app.answer})
			}
			u.Close()
		}
	}()
	return app, path
}

func (a *fakeApp) handed() []int {
	a.mu.Lock()
	defer a.mu.Unlock()
	return append([]int(nil), a.sockets...)
}

// phonePair is a phone beside its VPN (client) and another member (server, the hub and TM1 in one).
func phonePair(t *testing.T) (server, phone *Node, app *fakeApp, proxyPort int) {
	t.Helper()
	app, path := startFakeApp(t, 0)
	proxyPort = freeTCPPort(t)
	server, phone = pair(t, nil, func(c *Config) {
		c.Keepalive, c.ListenPort, c.NoInbound, c.Protect = 0, 0, true, path
		c.ProxyPort, c.ProxyUser, c.ProxyPassword = proxyPort, "app", "test-password"
	})
	return server, phone, app, proxyPort
}

func freeTCPPort(t *testing.T) int {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	return l.Addr().(*net.TCPAddr).Port
}

// socksDial speaks SOCKS5 to the proxy with a name and password and asks for cmd towards host:port; the reply code and the bound port.
func socksDial(t *testing.T, proxy int, user, password string, cmd byte, host string, port int) (net.Conn, byte, int) {
	t.Helper()
	c, err := net.Dial("tcp", fmt.Sprintf("127.0.0.1:%d", proxy))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Close() })
	c.SetDeadline(time.Now().Add(stepLimit))
	br := bufio.NewReader(c)
	read := func(n int) []byte {
		b := make([]byte, n)
		if _, err := io.ReadFull(br, b); err != nil {
			t.Fatalf("socks: %v", err)
		}
		return b
	}
	c.Write([]byte{5, 1, 2})
	if method := read(2); method[1] != 2 {
		t.Fatalf("method %v", method)
	}
	auth := append([]byte{1, byte(len(user))}, user...)
	auth = append(append(auth, byte(len(password))), password...)
	c.Write(auth)
	if read(2)[1] != 0 {
		return c, 0xff, 0
	}
	req := append([]byte{5, cmd, 0, 1}, netip.MustParseAddr(host).AsSlice()...)
	c.Write(append(req, byte(port>>8), byte(port)))
	reply := read(10)
	c.SetDeadline(time.Now().Add(stepLimit))
	return c, reply[1], int(reply[8])<<8 | int(reply[9])
}

func TestPhoneMemberProxyNeedsItsCredentials(t *testing.T) {
	_, _, _, proxy := phonePair(t)
	// No authentication offered: no method is accepted.
	c, err := net.Dial("tcp", fmt.Sprintf("127.0.0.1:%d", proxy))
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	c.SetDeadline(time.Now().Add(stepLimit))
	c.Write([]byte{5, 1, 0})
	answer := make([]byte, 2)
	if _, err := io.ReadFull(c, answer); err != nil || answer[1] != 0xff {
		t.Fatalf("no authentication: %v %v", answer, err)
	}
	if _, code, _ := socksDial(t, proxy, "app", "wrong", 1, "10.8.8.10", 80); code != 0xff {
		t.Fatalf("a wrong password was taken: %d", code)
	}
	h, err := net.Dial("tcp", fmt.Sprintf("127.0.0.1:%d", proxy))
	if err != nil {
		t.Fatal(err)
	}
	defer h.Close()
	h.SetDeadline(time.Now().Add(stepLimit))
	fmt.Fprint(h, "CONNECT 10.8.8.10:80 HTTP/1.1\r\nHost: 10.8.8.10:80\r\n\r\n")
	line, _ := bufio.NewReader(h).ReadString('\n')
	if line != "HTTP/1.1 407 Proxy Authentication Required\r\n" {
		t.Fatalf("HTTP CONNECT: %q", line)
	}
}

func TestPhoneMemberCarriesTCPAndUDPAndReportsItsState(t *testing.T) {
	server, phone, app, proxy := phonePair(t)
	// Quiet until a packet needs the hub.
	time.Sleep(1500 * time.Millisecond)
	if s := phone.Status(); s.TxBytes != 0 || s.LastHandshake != 0 || s.Keepalive != 0 {
		t.Fatalf("an unused member sent something: %+v", s)
	}
	// The hub socket was handed to the app before it was bound (and so before anything left on it).
	if handed := app.handed(); len(handed) != 1 || handed[0] != 0 {
		t.Fatalf("sockets handed over: %v", handed)
	}
	port := echoServer(t)
	c, code, _ := socksDial(t, proxy, "app", "test-password", 1, "10.8.8.10", port)
	if code != 0 {
		t.Fatalf("connect: %d", code)
	}
	roundTrip(t, c, "through the phone's proxy")

	before := phone.Status().LastTraffic
	if before == 0 {
		t.Fatal("no lastTraffic")
	}
	udp, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	defer udp.Close()
	echo, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	defer echo.Close()
	go func() {
		b := make([]byte, 2048)
		for {
			n, from, err := echo.ReadFromUDP(b)
			if err != nil {
				return
			}
			echo.WriteToUDP(b[:n], from)
		}
	}()
	_, code, relay := socksDial(t, proxy, "app", "test-password", 3, "0.0.0.0", 0)
	if code != 0 {
		t.Fatalf("udp associate: %d", code)
	}
	echoPort := echo.LocalAddr().(*net.UDPAddr).Port
	datagram := append([]byte{0, 0, 0, 1, 10, 8, 8, 10, byte(echoPort >> 8), byte(echoPort)}, "over udp"...)
	answer := make([]byte, 2048)
	deadline := time.Now().Add(stepLimit)
	for {
		udp.WriteToUDP(datagram, &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: relay})
		udp.SetReadDeadline(time.Now().Add(time.Second))
		n, _, err := udp.ReadFromUDP(answer)
		if err == nil {
			if string(answer[10:n]) != "over udp" {
				t.Fatalf("answer %q", answer[:n])
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("no answer over UDP")
		}
	}

	// Nothing from another member reaches the phone's own services.
	ctx, cancel := context.WithTimeout(context.Background(), stepLimit)
	defer cancel()
	if in, err := server.DialContext(ctx, "tcp", net.JoinHostPort("10.8.8.20", strconv.Itoa(port))); err == nil {
		in.Close()
		t.Fatal("a connection into the phone was accepted")
	}
}

func TestPhoneMemberKeepaliveByCommand(t *testing.T) {
	server, phone, _, _ := phonePair(t)
	sock := filepath.Join(shortDir(t), "c.sock")
	ctl, err := ListenControl(sock, phone)
	if err != nil {
		t.Fatal(err)
	}
	defer ctl.Close()
	ask := func(request string) map[string]any {
		c, err := net.Dial("unix", sock)
		if err != nil {
			t.Fatal(err)
		}
		defer c.Close()
		c.SetDeadline(time.Now().Add(stepLimit))
		fmt.Fprintln(c, request)
		out := map[string]any{}
		if err := json.NewDecoder(c).Decode(&out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	if s := ask(`{"cmd":"status"}`); s["keepalive"] != 0.0 || s["lastHandshake"] != 0.0 || s["lastTraffic"] == nil {
		t.Fatalf("status %v", s)
	}
	if a := ask(`{"cmd":"keepalive","seconds":25}`); a["ok"] != true {
		t.Fatalf("on: %v", a)
	}
	// Turned on, it goes to the hub at once: the handshake follows, and the phone answers a ping.
	pingUntilAnswered(t, server, netip.MustParseAddr("10.8.8.20"))
	if s := ask(`{"cmd":"status"}`); s["keepalive"] != 25.0 || s["lastHandshake"] == 0.0 {
		t.Fatalf("status after on %v", s)
	}
	if a := ask(`{"cmd":"keepalive","seconds":0}`); a["ok"] != true || ask(`{"cmd":"status"}`)["keepalive"] != 0.0 {
		t.Fatalf("off: %v", a)
	}
	if a := ask(`{"cmd":"keepalive"}`); a["error"] == nil {
		t.Fatalf("no seconds: %v", a)
	}
}

func TestPhoneMemberSendsNothingFromASocketTheAppDidNotTakeOut(t *testing.T) {
	hub, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	defer hub.Close()
	priv, _ := keyPair(t)
	_, pub := keyPair(t)
	_, refusing := startFakeApp(t, 1)
	for name, path := range map[string]string{"refused": refusing, "no app": filepath.Join(shortDir(t), "none.sock")} {
		cfg := Config{PrivateKey: priv, Address: "10.8.8.20", AllowedIPs: []string{"10.8.8.0/24"}, Keepalive: 1, NoInbound: true, Protect: path,
			Hub: Hub{PublicKey: pub, Endpoint: hub.LocalAddr().String()}}
		if n, err := New(cfg); err == nil {
			n.Close()
			t.Fatalf("%s: the member started", name)
		}
	}
	hub.SetReadDeadline(time.Now().Add(1500 * time.Millisecond))
	if n, _, err := hub.ReadFromUDP(make([]byte, 2048)); err == nil {
		t.Fatalf("a packet of %d bytes left from a socket that was not protected", n)
	}
}

func TestPhoneConfigValidation(t *testing.T) {
	priv, _ := keyPair(t)
	_, pub := keyPair(t)
	base := Config{PrivateKey: priv, Address: "10.8.8.20", AllowedIPs: []string{"10.8.8.0/24"}, Hub: Hub{PublicKey: pub}}
	onlyUser := base
	onlyUser.ProxyUser = "app"
	gateway := base
	gateway.NoInbound, gateway.GatewayRoutes = true, []string{"192.168.1.0/24"}
	for name, c := range map[string]Config{"a name without a password": onlyUser, "a gateway without inbound": gateway} {
		if err := c.Normalize(); err == nil {
			t.Errorf("%s was accepted", name)
		}
	}
}

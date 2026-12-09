package protect

import (
	"context"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/metacubex/mihomo/component/dialer"
	"golang.org/x/sys/unix"
)

// fakeApp plays the app's side: it reads the byte and the descriptor, checks that the descriptor is a socket, and answers with `answer` (or never, when
// `answer` is negative). It counts the descriptors it got.
func fakeApp(t *testing.T, answer int) (string, *int32) {
	t.Helper()
	dir, err := os.MkdirTemp("", "protect")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	path := filepath.Join(dir, "p.sock")
	listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close() })
	var got int32
	go func() {
		for {
			conn, err := listener.AcceptUnix()
			if err != nil {
				return
			}
			go func(conn *net.UnixConn) {
				defer conn.Close()
				data, oob := make([]byte, 4), make([]byte, unix.CmsgSpace(4*4))
				n, oobn, _, _, err := conn.ReadMsgUnix(data, oob)
				if err != nil || n != 1 {
					return
				}
				messages, err := unix.ParseSocketControlMessage(oob[:oobn])
				if err != nil || len(messages) != 1 {
					return
				}
				fds, err := unix.ParseUnixRights(&messages[0])
				if err != nil || len(fds) != 1 {
					return
				}
				kind, err := unix.GetsockoptInt(fds[0], unix.SOL_SOCKET, unix.SO_TYPE)
				unix.Close(fds[0])
				if err != nil || (kind != unix.SOCK_STREAM && kind != unix.SOCK_DGRAM) {
					return
				}
				atomic.AddInt32(&got, 1)
				if answer < 0 {
					time.Sleep(3 * time.Second)
					return
				}
				conn.Write([]byte{byte(answer)})
			}(conn)
		}
	}()
	return path, &got
}

// target is a TCP server on loopback to dial; the client below protects every socket, loopback included, so the whole path runs.
func target(t *testing.T) string {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close() })
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			conn.Close()
		}
	}()
	return listener.Addr().String()
}

func dialThrough(client *Client, address string) error {
	d := net.Dialer{Timeout: 5 * time.Second, Control: func(network, address string, raw syscall.RawConn) error { return client.ProtectRaw(raw) }}
	conn, err := d.Dial("tcp", address)
	if err == nil {
		conn.Close()
	}
	return err
}

func TestAProtectedSocketConnects(t *testing.T) {
	path, got := fakeApp(t, 0)
	if err := dialThrough(&Client{Path: path}, target(t)); err != nil {
		t.Fatalf("dial: %v", err)
	}
	if atomic.LoadInt32(got) != 1 {
		t.Fatalf("the app got %d descriptors, want 1", atomic.LoadInt32(got))
	}
}

func TestARefusedSocketFails(t *testing.T) {
	path, got := fakeApp(t, 1)
	err := dialThrough(&Client{Path: path}, target(t))
	if err == nil || !strings.Contains(err.Error(), "could not take the socket out") {
		t.Fatalf("dial: %v, want the refusal", err)
	}
	if atomic.LoadInt32(got) != 1 {
		t.Fatalf("the app got %d descriptors, want 1", atomic.LoadInt32(got))
	}
}

func TestNoAnswerInTimeFails(t *testing.T) {
	path, _ := fakeApp(t, -1)
	start := time.Now()
	err := dialThrough(&Client{Path: path, Timeout: 300 * time.Millisecond}, target(t))
	if err == nil || !strings.Contains(err.Error(), "no answer") {
		t.Fatalf("dial: %v, want no answer", err)
	}
	if time.Since(start) > 2*time.Second {
		t.Fatalf("waited %v", time.Since(start))
	}
}

func TestNoAppFails(t *testing.T) {
	dir := t.TempDir()
	if err := dialThrough(&Client{Path: filepath.Join(dir, "none.sock")}, target(t)); err == nil {
		t.Fatal("a dial without the app's socket must fail")
	}
}

func TestAPacketSocketIsProtected(t *testing.T) {
	path, got := fakeApp(t, 0)
	client := &Client{Path: path}
	lc := net.ListenConfig{Control: client.Control}
	conn, err := lc.ListenPacket(context.Background(), "udp4", "0.0.0.0:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	conn.Close()
	if atomic.LoadInt32(got) != 1 {
		t.Fatalf("the app got %d descriptors, want 1", atomic.LoadInt32(got))
	}
}

func TestNeeded(t *testing.T) {
	for _, c := range []struct {
		network, address string
		want             bool
	}{
		{"tcp", "203.0.113.7:443", true},
		{"tcp6", "[2001:db8::1]:443", true},
		{"udp", "", true},
		{"udp4", "0.0.0.0:0", true},
		{"udp6", "[::]:0", true},
		{"udp", ":0", true},
		{"tcp", "not an address", true},
		{"tcp", "127.0.0.1:9090", false},
		{"tcp4", "127.8.9.10:1", false},
		{"tcp6", "[::1]:9090", false},
		{"tcp6", "[::ffff:127.0.0.1]:9090", false},
		{"tcp", "localhost:80", false},
		{"unix", "/data/x.sock", false},
		{"unixgram", "/data/x.sock", false},
	} {
		if got := Needed(c.network, c.address); got != c.want {
			t.Errorf("Needed(%q, %q) = %v, want %v", c.network, c.address, got, c.want)
		}
	}
}

func TestControlLeavesLoopbackAlone(t *testing.T) {
	// No app socket at all: a loopback dial must still work, because it is never sent.
	client := &Client{Path: filepath.Join(t.TempDir(), "none.sock")}
	d := net.Dialer{Timeout: 5 * time.Second, Control: client.Control}
	conn, err := d.Dial("tcp", target(t))
	if err != nil {
		t.Fatalf("loopback dial: %v", err)
	}
	conn.Close()
}

func TestInstallSetsMihomosHook(t *testing.T) {
	old := dialer.DefaultSocketHook
	t.Cleanup(func() { dialer.DefaultSocketHook = old })
	dialer.DefaultSocketHook = nil
	Install("", nil, nil)
	if dialer.DefaultSocketHook != nil {
		t.Fatal("an empty path must install nothing")
	}
	path, got := fakeApp(t, 0)
	Install(path, nil, nil)
	if dialer.DefaultSocketHook == nil {
		t.Fatal("no hook")
	}
	// mihomo's own packet listen goes through the hook.
	conn, err := dialer.ListenPacket(context.Background(), "udp4", "0.0.0.0:0", netip.AddrPort{})
	if err != nil {
		t.Fatalf("mihomo listen: %v", err)
	}
	conn.Close()
	if atomic.LoadInt32(got) != 1 {
		t.Fatalf("the app got %d descriptors, want 1", atomic.LoadInt32(got))
	}
}

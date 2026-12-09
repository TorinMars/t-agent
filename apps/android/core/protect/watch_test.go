package protect

import (
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/metacubex/mihomo/component/dialer"
	"golang.org/x/sys/unix"
)

// lines collects what the client logs.
type lines struct {
	mu   sync.Mutex
	list []string
}

func (l *lines) logger(level string) Logger {
	return func(format string, args ...any) {
		l.mu.Lock()
		defer l.mu.Unlock()
		l.list = append(l.list, level+" "+fmt.Sprintf(format, args...))
	}
}

func (l *lines) has(part string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, line := range l.list {
		if strings.Contains(line, part) {
			return true
		}
	}
	return false
}

func (l *lines) count(part string) int {
	l.mu.Lock()
	defer l.mu.Unlock()
	n := 0
	for _, line := range l.list {
		if strings.Contains(line, part) {
			n++
		}
	}
	return n
}

// shortDir is a temporary folder with a short path (a unix socket's path is limited to about 100 bytes; t.TempDir's are longer on macOS).
func shortDir(t *testing.T) string {
	t.Helper()
	dir, err := os.MkdirTemp("", "pt")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	return dir
}

func waitFor(t *testing.T, what string, ok func() bool) {
	t.Helper()
	until := time.Now().Add(5 * time.Second)
	for !ok() {
		if time.Now().After(until) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestTheAppsSocketThatIsNotReadyYetIsWaitedFor(t *testing.T) {
	// The app's socket appears only after the first socket is handed over: the client tries again within its time instead of failing at once.
	ready, _ := fakeApp(t, 0)
	path := filepath.Join(shortDir(t), "late.sock")
	go func() {
		time.Sleep(300 * time.Millisecond)
		os.Symlink(ready, path)
	}()
	if err := dialThrough(&Client{Path: path}, target(t)); err != nil {
		t.Fatalf("dial: %v, want the late socket to answer", err)
	}
}

func TestAnAppSocketThatNeverComesFailsInTime(t *testing.T) {
	start := time.Now()
	err := dialThrough(&Client{Path: filepath.Join(shortDir(t), "none.sock"), Timeout: 400 * time.Millisecond}, target(t))
	if err == nil || !strings.Contains(err.Error(), "protect:") {
		t.Fatalf("dial: %v, want a protect error", err)
	}
	if waited := time.Since(start); waited < 300*time.Millisecond || waited > 2*time.Second {
		t.Fatalf("waited %v, want about the timeout", waited)
	}
}

func TestTheHookLogsTheFirstProtectedSocketAndEveryFailure(t *testing.T) {
	log := &lines{}
	path, _ := fakeApp(t, 0)
	client := &Client{Path: path, Info: log.logger("info"), Warn: log.logger("warning")}
	for i := 0; i < 3; i++ {
		conn, err := net.ListenPacket("udp4", "0.0.0.0:0")
		if err != nil {
			t.Fatal(err)
		}
		raw, _ := conn.(*net.UDPConn).SyscallConn()
		if err := client.Control("udp4", "203.0.113.9:53", raw); err != nil {
			t.Fatalf("control: %v", err)
		}
		conn.Close()
	}
	if log.count("protect: first socket protected (udp4 to 203.0.113.9:53") != 1 {
		t.Fatalf("want one line for the first protected socket, got %v", log.list)
	}
	refused, _ := fakeApp(t, 1)
	client.Path = refused
	conn, _ := net.ListenPacket("udp4", "0.0.0.0:0")
	defer conn.Close()
	raw, _ := conn.(*net.UDPConn).SyscallConn()
	if err := client.Control("udp4", "203.0.113.9:53", raw); err == nil {
		t.Fatal("a refused socket must fail")
	}
	if !log.has("warning protect: udp4 to 203.0.113.9:53 not protected (1 failed, 3 protected so far)") {
		t.Fatalf("no failure line: %v", log.list)
	}
	if got := client.Summary(); !strings.HasPrefix(got, "protect: 3 sockets protected, 1 not protected") {
		t.Fatalf("summary %q", got)
	}
}

func TestInstallLogsOneLine(t *testing.T) {
	log := &lines{}
	path, _ := fakeApp(t, 0)
	old := dialer.DefaultSocketHook
	t.Cleanup(func() { dialer.DefaultSocketHook = old })
	client := Install(path, log.logger("info"), log.logger("warning"))
	if client == nil || !log.has("info protect: hook installed") {
		t.Fatalf("no install line: %v", log.list)
	}
	if Install("", nil, nil) != nil {
		t.Fatal("an empty path installs nothing")
	}
}

// A real connection on this machine: the check reads its state and finds it connected, which ends the check.
func TestARealConnectionThatConnectsEndsTheCheck(t *testing.T) {
	if probeState(-1) != stateUnknown {
		t.Fatal("a bad descriptor must read as unknown")
	}
	log := &lines{}
	path, _ := fakeApp(t, 0)
	client := &Client{Path: path, Info: log.logger("info"), Warn: log.logger("warning")}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			defer conn.Close()
		}
	}()
	d := net.Dialer{Timeout: 5 * time.Second, Control: func(network, address string, raw syscall.RawConn) error {
		if err := client.ProtectRaw(raw); err != nil {
			return err
		}
		client.follow(network, address, raw)
		return nil
	}}
	conn, err := d.Dial("tcp", listener.Addr().String())
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close()
	waitFor(t, "the connected line", func() bool {
		return log.has("info protect: protected connections work: the first one connected to " + listener.Addr().String())
	})
	if !strings.Contains(client.Summary(), "protected connections connect") || client.Unanswered() {
		t.Fatalf("summary %q", client.Summary())
	}
	if client.watch.begin() {
		t.Fatal("the check is over once a connection connected")
	}
}

// fakeSocket follows a made-up connection whose states come from `states` (the last one repeats).
func fakeSocket(t *testing.T, client *Client, address string, states ...sockState) {
	t.Helper()
	fd, err := unix.Socket(unix.AF_INET, unix.SOCK_STREAM, 0)
	if err != nil {
		t.Fatal(err)
	}
	if !client.watch.begin() {
		unix.Close(fd)
		return
	}
	var step int32
	client.probe = func(int) sockState {
		i := int(atomic.AddInt32(&step, 1)) - 1
		if i >= len(states) {
			i = len(states) - 1
		}
		return states[i]
	}
	client.followFd(fd, address)
}

func checkClient(log *lines, failed *int32) *Client {
	return &Client{Info: log.logger("info"), Warn: log.logger("warning"), noAnswer: 100 * time.Millisecond, giveUp: 300 * time.Millisecond,
		OnFailing: func(string) { atomic.AddInt32(failed, 1) }}
}

func TestUnansweredConnectionsToTwoAddressesFailTheCheck(t *testing.T) {
	log, failed := &lines{}, new(int32)
	client := checkClient(log, failed)
	fakeSocket(t, client, "104.16.179.112:443", stateIdle, stateWaiting)
	if atomic.LoadInt32(failed) != 0 || !client.Unanswered() {
		t.Fatal("one unanswered address does not fail the check at once")
	}
	if !log.has("warning protect: a protected connection to 104.16.179.112:443 got no answer in 100ms (local address") {
		t.Fatalf("no unanswered line: %v", log.list)
	}
	fakeSocket(t, client, "104.16.179.112:443", stateWaiting)
	if atomic.LoadInt32(failed) != 0 {
		t.Fatal("the same address twice is one address")
	}
	fakeSocket(t, client, "104.16.180.112:443", stateWaiting)
	if atomic.LoadInt32(failed) != 1 {
		t.Fatalf("OnFailing called %d times, want 1", atomic.LoadInt32(failed))
	}
	if !log.has("protect: protected connections get no answer (2 unanswered, none connected)") || !strings.Contains(client.Summary(), "got no answer (2)") {
		t.Fatalf("lines %v, summary %q", log.list, client.Summary())
	}
	// The timer of the first one does not fail it a second time, and nothing more is followed.
	time.Sleep(400 * time.Millisecond)
	if atomic.LoadInt32(failed) != 1 || client.watch.begin() {
		t.Fatal("the check failed once and is over")
	}
}

func TestOneUnansweredConnectionAloneFailsAfterTheWait(t *testing.T) {
	log, failed := &lines{}, new(int32)
	client := checkClient(log, failed)
	fakeSocket(t, client, "104.16.179.112:443", stateWaiting)
	waitFor(t, "the check to give up", func() bool { return atomic.LoadInt32(failed) == 1 })
}

func TestAConnectionThatConnectsAfterAnUnansweredOneKeepsTheCheckFromFailing(t *testing.T) {
	log, failed := &lines{}, new(int32)
	client := checkClient(log, failed)
	fakeSocket(t, client, "192.0.2.1:443", stateWaiting)
	fakeSocket(t, client, "203.0.113.5:443", stateIdle, stateWaiting, stateConnected)
	time.Sleep(500 * time.Millisecond)
	if atomic.LoadInt32(failed) != 0 || client.Unanswered() {
		t.Fatal("a connected connection proves the path")
	}
	if !log.has("info protect: protected connections work: the first one connected to 203.0.113.5:443") {
		t.Fatalf("lines %v", log.list)
	}
	fakeSocket(t, client, "192.0.2.2:443", stateWaiting)
	if atomic.LoadInt32(failed) != 0 {
		t.Fatal("after the first connected connection nothing is checked")
	}
}

func TestAConnectionThatEndsWithoutConnectingProvesNothing(t *testing.T) {
	log, failed := &lines{}, new(int32)
	client := checkClient(log, failed)
	// Refused or unreachable: it waited, then ended. Not counted, and no line.
	fakeSocket(t, client, "192.0.2.1:443", stateWaiting, stateIdle)
	fakeSocket(t, client, "192.0.2.2:443", stateWaiting, stateIdle)
	// Never started connecting (idle all along), or a state that cannot be read: not counted either.
	fakeSocket(t, client, "192.0.2.3:443", stateIdle)
	fakeSocket(t, client, "192.0.2.4:443", stateUnknown)
	time.Sleep(400 * time.Millisecond)
	if atomic.LoadInt32(failed) != 0 || client.Unanswered() || log.has("no answer") {
		t.Fatalf("nothing should count: %v", log.list)
	}
}

func TestOnlyTCPConnectionsAreFollowedAndOnlyAFew(t *testing.T) {
	client := &Client{}
	conn, _ := net.ListenPacket("udp4", "0.0.0.0:0")
	defer conn.Close()
	raw, _ := conn.(*net.UDPConn).SyscallConn()
	client.follow("udp4", "203.0.113.9:53", raw)
	client.watch.mu.Lock()
	active := client.watch.active
	client.watch.mu.Unlock()
	if active != 0 {
		t.Fatal("a UDP socket is not followed")
	}
	for i := 0; i < maxFollowed; i++ {
		if !client.watch.begin() {
			t.Fatalf("place %d refused", i)
		}
	}
	if client.watch.begin() {
		t.Fatal("more than maxFollowed connections followed")
	}
}

func TestMarkText(t *testing.T) {
	// Not a socket: the mark cannot be read.
	if got := markText(-1); got != "mark unknown" {
		t.Fatalf("markText(-1) = %q", got)
	}
	if got := localAddress(-1); got != "-" {
		t.Fatalf("localAddress(-1) = %q", got)
	}
}

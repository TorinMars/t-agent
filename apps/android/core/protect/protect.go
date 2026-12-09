// Package protect keeps the core's own network sockets out of the VPN's tunnel ("The protect socket" in docs/design/android-vpn.md).
//
// The core is a process of the T-Agent app and has the app's Android UID. Android routes a VPN per UID, so once the app is one of the apps the VPN carries,
// every socket of the core (to the proxies, DNS, the geo downloads) would go back into the tunnel the core itself serves. Only the VPN app may take a socket
// out of it (VpnService.protect), so before each socket connects, the core hands its descriptor to the app over a unix socket (SCM_RIGHTS, the technique
// of shadowsocks-android's protect_path) and waits for one byte: 0 when the app protected it, anything else when it could not. A socket the app did not
// protect, or did not answer for in time, fails: a connection never loops silently into the tunnel.
//
// Install sets mihomo's dialer.DefaultSocketHook, which mihomo applies to each of its dials and packet listens (the hook ClashMetaForAndroid uses). Unix
// and loopback sockets are left alone: they never reach the tunnel.
//
// A protected socket can still fail to connect on some phones (see watch.go): the client logs what it sees, and reports when protected connections get no
// answer at all, so the app can keep T-Agent itself outside the tunnel instead.
package protect

import (
	"errors"
	"fmt"
	"net"
	"net/netip"
	"strings"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/metacubex/mihomo/component/dialer"
	"golang.org/x/sys/unix"
)

// Timeout is how long the app has to protect one socket (the whole exchange: connect, send, answer).
const Timeout = 2 * time.Second

// ExitCode is the core's exit code when its protected connections get no answer while T-Agent itself is inside the tunnel ("The protect socket" in
// docs/design/android-vpn.md): the app then starts the VPN again with T-Agent outside. The app's CoreProtect.EXIT_NOT_OUTSIDE has the same value.
const ExitCode = 3

// retryEvery is the pause between two tries to reach the app's socket while it is not there yet (the app sets it up before it starts the core, so this is
// only a safety net).
const retryEvery = 50 * time.Millisecond

// failuresLogged single failures are logged one by one; after them only every failuresEvery-th, the count goes on.
const (
	failuresLogged = 20
	failuresEvery  = 100
)

// Logger writes one line of the core's log.
type Logger func(format string, args ...any)

// Client hands descriptors to the app's socket at Path.
type Client struct {
	Path    string
	Timeout time.Duration // Timeout when zero
	// Info and Warn write the diagnostics to the core's log (nil: nothing is written).
	Info, Warn Logger
	// OnFailing is called once when protected connections get no answer (watch.go); nil: it is only logged.
	OnFailing func(reason string)

	protected atomic.Int64
	failed    atomic.Int64
	watch     watcher
	// probe reads a TCP socket's state; nil means the platform's (probeState). Tests set a fake, and shorter times than NoAnswerAfter and GiveUpAfter.
	probe            func(fd int) sockState
	noAnswer, giveUp time.Duration
}

// Install makes every socket mihomo opens go through `path` first and returns its client. An empty path installs nothing and returns nil (the core then
// behaves like plain mihomo).
func Install(path string, info, warn Logger) *Client {
	if path == "" {
		return nil
	}
	client := &Client{Path: path, Info: info, Warn: warn}
	dialer.DefaultSocketHook = client.Control
	client.info("protect: hook installed; every network socket of the core is handed to the app at %s before it connects", path)
	return client
}

// Control is a dialer.SocketControl: it protects the socket `raw` unless it is a unix or loopback socket, and follows the first TCP connections.
func (c *Client) Control(network, address string, raw syscall.RawConn) error {
	if !Needed(network, address) {
		return nil
	}
	var mark string
	err := c.protectRaw(raw, &mark)
	if err != nil {
		n := c.failed.Add(1)
		if n <= failuresLogged || n%failuresEvery == 0 {
			c.warn("protect: %s to %s not protected (%d failed, %d protected so far): %v", network, address, n, c.protected.Load(), err)
		}
		return err
	}
	if c.protected.Add(1) == 1 {
		c.info("protect: first socket protected (%s to %s, %s)", network, address, mark)
	}
	c.follow(network, address, raw)
	return nil
}

// Summary is the line of counts the core logs when it ends.
func (c *Client) Summary() string {
	return fmt.Sprintf("protect: %d sockets protected, %d not protected%s", c.protected.Load(), c.failed.Load(), c.watch.summary())
}

// Needed says whether a socket of `network` to or on `address` must be protected: everything except unix sockets and loopback addresses. An address that
// cannot be read is protected (the safe side).
func Needed(network, address string) bool {
	if strings.HasPrefix(network, "unix") {
		return false
	}
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		host = address
	}
	host = strings.Trim(host, "[]")
	if i := strings.IndexByte(host, '%'); i >= 0 {
		host = host[:i]
	}
	if strings.EqualFold(host, "localhost") {
		return false
	}
	if ip, err := netip.ParseAddr(host); err == nil {
		return !ip.Unmap().IsLoopback()
	}
	return true
}

// ProtectRaw protects the descriptor of `raw`.
func (c *Client) ProtectRaw(raw syscall.RawConn) error {
	return c.protectRaw(raw, nil)
}

// protectRaw protects the descriptor of `raw`; when `mark` is not nil it gets the socket's routing mark as read after the protection (a diagnostic).
func (c *Client) protectRaw(raw syscall.RawConn, mark *string) error {
	var failed error
	if err := raw.Control(func(fd uintptr) {
		failed = c.Protect(int(fd))
		if failed == nil && mark != nil {
			*mark = markText(int(fd))
		}
	}); err != nil {
		return fmt.Errorf("protect: %w", err)
	}
	return failed
}

// ErrRefused: the app answered that it could not protect the socket (the VPN is stopping, or Android refused).
var ErrRefused = errors.New("protect: the app could not take the socket out of the VPN")

// Protect sends `fd` to the app and waits for its answer. While the app's socket is not there yet (or not listening yet) it is tried again until the time
// is up.
func (c *Client) Protect(fd int) error {
	limit := c.Timeout
	if limit <= 0 {
		limit = Timeout
	}
	deadline := time.Now().Add(limit)
	var conn net.Conn
	for {
		var err error
		conn, err = net.DialTimeout("unix", c.Path, time.Until(deadline))
		if err == nil {
			break
		}
		if !notReady(err) || time.Now().Add(retryEvery).After(deadline) {
			return fmt.Errorf("protect: %w", err)
		}
		time.Sleep(retryEvery)
	}
	defer conn.Close()
	unixConn, ok := conn.(*net.UnixConn)
	if !ok {
		return errors.New("protect: not a unix socket")
	}
	_ = unixConn.SetDeadline(deadline)
	// One byte of data carries the descriptor: Android's LocalSocket reads the descriptors that come with the bytes it reads.
	if _, _, err := unixConn.WriteMsgUnix([]byte{1}, unix.UnixRights(fd), nil); err != nil {
		return fmt.Errorf("protect: %w", err)
	}
	answer := make([]byte, 1)
	if _, err := unixConn.Read(answer); err != nil {
		return fmt.Errorf("protect: no answer from the app: %w", err)
	}
	if answer[0] != 0 {
		return ErrRefused
	}
	return nil
}

// notReady: the app's socket does not exist yet, or nothing listens on it yet.
func notReady(err error) bool {
	return errors.Is(err, syscall.ENOENT) || errors.Is(err, syscall.ECONNREFUSED)
}

func (c *Client) info(format string, args ...any) {
	if c.Info != nil {
		c.Info(format, args...)
	}
}

func (c *Client) warn(format string, args ...any) {
	if c.Warn != nil {
		c.Warn(format, args...)
	}
}

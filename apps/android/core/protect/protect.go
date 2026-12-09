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
package protect

import (
	"errors"
	"fmt"
	"net"
	"net/netip"
	"strings"
	"syscall"
	"time"

	"github.com/metacubex/mihomo/component/dialer"
	"golang.org/x/sys/unix"
)

// Timeout is how long the app has to protect one socket (the whole exchange: connect, send, answer).
const Timeout = 2 * time.Second

// Client hands descriptors to the app's socket at Path.
type Client struct {
	Path    string
	Timeout time.Duration // Timeout when zero
}

// Install makes every socket mihomo opens go through `path` first. An empty path installs nothing (the core then behaves like plain mihomo).
func Install(path string) {
	if path == "" {
		return
	}
	client := &Client{Path: path}
	dialer.DefaultSocketHook = client.Control
}

// Control is a dialer.SocketControl: it protects the socket `raw` unless it is a unix or loopback socket.
func (c *Client) Control(network, address string, raw syscall.RawConn) error {
	if !Needed(network, address) {
		return nil
	}
	return c.ProtectRaw(raw)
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
	var failed error
	if err := raw.Control(func(fd uintptr) { failed = c.Protect(int(fd)) }); err != nil {
		return fmt.Errorf("protect: %w", err)
	}
	return failed
}

// ErrRefused: the app answered that it could not protect the socket (the VPN is stopping, or Android refused).
var ErrRefused = errors.New("protect: the app could not take the socket out of the VPN")

// Protect sends `fd` to the app and waits for its answer.
func (c *Client) Protect(fd int) error {
	limit := c.Timeout
	if limit <= 0 {
		limit = Timeout
	}
	deadline := time.Now().Add(limit)
	conn, err := net.DialTimeout("unix", c.Path, limit)
	if err != nil {
		return fmt.Errorf("protect: %w", err)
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

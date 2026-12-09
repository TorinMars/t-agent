package protect

import (
	"fmt"
	"net/netip"
	"strings"
	"sync"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

// The connection check ("The protect socket" in docs/design/android-vpn.md). A protected socket is not yet a working one: on a phone where Android still
// treats the core's sockets as inside the tunnel (the replies dropped on the way in, or the protection not applied), every TCP connection of the core waits
// for an answer that never comes, the core cannot download or reach a proxy, and nothing in mihomo says why. So the client follows the first protected TCP
// connections until one connects: each is read with a duplicate of its descriptor (the TCP state from the kernel) for at most NoAnswerAfter. One that
// connects proves the path and ends the check. One still waiting for the server's answer after NoAnswerAfter counts as unanswered; unanswered connections
// to FailAfter different addresses, or one that stays alone for GiveUpAfter without any connection connecting, mean the core's connections do not get out:
// the client says so and calls OnFailing. A connection that ends early (refused, unreachable) proves nothing either way and is not counted.

const (
	// NoAnswerAfter is how long a protected TCP connection may wait for the server's answer before it counts as unanswered.
	NoAnswerAfter = 5 * time.Second
	// GiveUpAfter is how long after the first unanswered connection the check waits for any connection to connect.
	GiveUpAfter = 20 * time.Second
	// FailAfter different unanswered addresses end the check at once.
	FailAfter = 2
	// maxFollowed connections are followed at the same time; more are left alone.
	maxFollowed = 8
	pollEvery   = 50 * time.Millisecond
)

// sockState is what a TCP socket's kernel state tells the check.
type sockState int

const (
	stateIdle      sockState = iota // not connecting (yet), or the attempt ended
	stateWaiting                    // the handshake was sent, no answer yet
	stateConnected                  // the handshake completed (also once it is closing)
	stateUnknown                    // not readable here
)

type watcher struct {
	mu         sync.Mutex
	connected  bool
	failing    bool
	active     int
	unanswered []string // the addresses, in order
	timer      *time.Timer
}

// follow starts following the protected socket `raw` of `network` to `address` when the check still runs.
func (c *Client) follow(network, address string, raw syscall.RawConn) {
	if !strings.HasPrefix(network, "tcp") || !c.watch.begin() {
		return
	}
	dup := -1
	_ = raw.Control(func(fd uintptr) {
		if d, err := unix.FcntlInt(fd, unix.F_DUPFD_CLOEXEC, 0); err == nil {
			dup = d
		}
	})
	if dup < 0 {
		c.watch.end()
		return
	}
	go c.followFd(dup, address)
}

// followFd reads the state of the duplicate `fd` until the connection to `address` connects, ends or counts as unanswered, then closes the duplicate (the
// connection itself belongs to mihomo and goes on).
func (c *Client) followFd(fd int, address string) {
	defer c.watch.end()
	defer unix.Close(fd)
	probe := c.probe
	if probe == nil {
		probe = probeState
	}
	start := time.Now()
	waited := false
	for {
		switch probe(fd) {
		case stateConnected:
			c.connectedTo(address, fd)
			return
		case stateWaiting:
			waited = true
		case stateIdle:
			if waited {
				return // ended without connecting: refused or unreachable, an answer of a kind
			}
		case stateUnknown:
			return
		}
		if c.watch.done() {
			return
		}
		if time.Since(start) >= c.noAnswerAfter() {
			if waited {
				c.unansweredBy(address, fd)
			}
			return
		}
		time.Sleep(pollEvery)
	}
}

func (c *Client) noAnswerAfter() time.Duration {
	if c.noAnswer > 0 {
		return c.noAnswer
	}
	return NoAnswerAfter
}

func (c *Client) giveUpAfter() time.Duration {
	if c.giveUp > 0 {
		return c.giveUp
	}
	return GiveUpAfter
}

func (c *Client) connectedTo(address string, fd int) {
	if !c.watch.connect() {
		return
	}
	c.info("protect: protected connections work: the first one connected to %s (local address %s, %s)", address, localAddress(fd), markText(fd))
}

func (c *Client) unansweredBy(address string, fd int) {
	c.warn("protect: a protected connection to %s got no answer in %s (local address %s, %s)", address, c.noAnswerAfter(), localAddress(fd), markText(fd))
	count, first, failing := c.watch.unanswer(address)
	if failing {
		c.fail(count)
		return
	}
	if first {
		c.watch.startTimer(c.giveUpAfter(), func() {
			if n, ok := c.watch.giveUp(); ok {
				c.fail(n)
			}
		})
	}
}

func (c *Client) fail(count int) {
	reason := fmt.Sprintf("protect: protected connections get no answer (%d unanswered, none connected): this phone does not let the core's own connections out while T-Agent itself is inside the VPN", count)
	c.warn("%s", reason)
	if c.OnFailing != nil {
		c.OnFailing(reason)
	}
}

// Unanswered says whether some protected connection got no answer and none connected (the check is still open, or it failed).
func (c *Client) Unanswered() bool {
	c.watch.mu.Lock()
	defer c.watch.mu.Unlock()
	return !c.watch.connected && len(c.watch.unanswered) > 0
}

// begin reserves a place to follow one more connection; false when the check is over or enough connections are followed.
func (w *watcher) begin() bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.connected || w.failing || w.active >= maxFollowed {
		return false
	}
	w.active++
	return true
}

func (w *watcher) end() {
	w.mu.Lock()
	w.active--
	w.mu.Unlock()
}

// done: the check is over (a connection connected, or it failed); the others stop following.
func (w *watcher) done() bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.connected || w.failing
}

// connect records a connected connection; true for the first, which ends the check.
func (w *watcher) connect() bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.connected || w.failing {
		return false
	}
	w.connected = true
	if w.timer != nil {
		w.timer.Stop()
	}
	return true
}

// unanswer records an unanswered connection to `address`: the number of different addresses, whether it is the first, and whether the check fails now.
func (w *watcher) unanswer(address string) (count int, first bool, failing bool) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.connected || w.failing {
		return len(w.unanswered), false, false
	}
	known := false
	for _, a := range w.unanswered {
		known = known || a == address
	}
	if !known {
		w.unanswered = append(w.unanswered, address)
	}
	first = len(w.unanswered) == 1 && !known
	if len(w.unanswered) >= FailAfter {
		w.failing = true
		if w.timer != nil {
			w.timer.Stop()
		}
		return len(w.unanswered), first, true
	}
	return len(w.unanswered), first, false
}

func (w *watcher) startTimer(after time.Duration, fn func()) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.timer == nil && !w.connected && !w.failing {
		w.timer = time.AfterFunc(after, fn)
	}
}

// giveUp ends the check as failed when nothing connected since the first unanswered connection.
func (w *watcher) giveUp() (int, bool) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.connected || w.failing {
		return 0, false
	}
	w.failing = true
	return len(w.unanswered), true
}

// summary is the check's part of the closing line.
func (w *watcher) summary() string {
	w.mu.Lock()
	defer w.mu.Unlock()
	switch {
	case w.connected:
		return "; protected connections connect"
	case w.failing:
		return fmt.Sprintf("; protected connections got no answer (%d)", len(w.unanswered))
	case len(w.unanswered) > 0:
		return fmt.Sprintf("; %d protected connections got no answer, none connected yet", len(w.unanswered))
	default:
		return ""
	}
}

// localAddress is the socket's own address ("-" when it has none): the phone's network address when the protection worked, the tunnel's (172.19.0.1)
// when the connection went into the tunnel.
func localAddress(fd int) string {
	sa, err := unix.Getsockname(fd)
	if err != nil {
		return "-"
	}
	switch a := sa.(type) {
	case *unix.SockaddrInet4:
		return netip.AddrPortFrom(netip.AddrFrom4(a.Addr), uint16(a.Port)).String()
	case *unix.SockaddrInet6:
		return netip.AddrPortFrom(netip.AddrFrom16(a.Addr), uint16(a.Port)).String()
	default:
		return "-"
	}
}

// protectedBit is the bit of Android's socket mark (netd's Fwmark.protectedFromVpn) that VpnService.protect sets.
const protectedBit = 0x20000

// markText describes the socket's routing mark: whether Android's protection is on it.
func markText(fd int) string {
	mark, ok := socketMark(fd)
	if !ok {
		return "mark unknown"
	}
	state := "not set"
	if mark&protectedBit != 0 {
		state = "set"
	}
	return fmt.Sprintf("mark 0x%x, protected bit %s", mark, state)
}

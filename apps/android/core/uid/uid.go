// Package uid asks the T-Agent app which app (Android UID) owns a connection of the tunnel. Only the app can know: Android answers
// ConnectivityManager.getConnectionOwnerUid to the VPN app, not to its child process. The app serves a unix socket in its private files folder; a request is
// one line "tcp <source> <destination>" (or "udp ..."), the answer one line with the UID, or -1 when it is not known. Answers are kept for a few seconds.
package uid

import (
	"bufio"
	"fmt"
	"net"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	cacheFor   = 5 * time.Second
	cacheLimit = 4096
	timeout    = 500 * time.Millisecond
)

type entry struct {
	uid int
	at  time.Time
}

// Client queries the app's socket at Path. The zero Path answers -1 for everything.
type Client struct {
	Path  string
	Dial  func(path string) (net.Conn, error) // net.Dial("unix", path) when nil; tests replace it
	Now   func() time.Time
	mu    sync.Mutex
	cache map[string]entry
}

func New(path string) *Client { return &Client{Path: path} }

func network(addr net.Addr) string {
	switch addr.Network() {
	case "udp", "udp4", "udp6":
		return "udp"
	case "tcp", "tcp4", "tcp6":
		return "tcp"
	}
	return ""
}

func (c *Client) now() time.Time {
	if c.Now != nil {
		return c.Now()
	}
	return time.Now()
}

// Query gives the UID that owns the connection from source to target, or -1.
func (c *Client) Query(source, target net.Addr) int {
	if c == nil || c.Path == "" || source == nil || target == nil {
		return -1
	}
	proto := network(source)
	if proto == "" {
		return -1
	}
	key := fmt.Sprintf("%s %s %s", proto, source.String(), target.String())
	now := c.now()
	c.mu.Lock()
	if hit, ok := c.cache[key]; ok && now.Sub(hit.at) < cacheFor {
		c.mu.Unlock()
		return hit.uid
	}
	c.mu.Unlock()
	id := c.ask(key)
	c.mu.Lock()
	if c.cache == nil || len(c.cache) >= cacheLimit {
		c.cache = make(map[string]entry)
	}
	c.cache[key] = entry{uid: id, at: now}
	c.mu.Unlock()
	return id
}

func (c *Client) ask(line string) int {
	dial := c.Dial
	if dial == nil {
		dial = func(path string) (net.Conn, error) { return net.DialTimeout("unix", path, timeout) }
	}
	conn, err := dial(c.Path)
	if err != nil {
		return -1
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(timeout))
	if _, err := conn.Write([]byte(line + "\n")); err != nil {
		return -1
	}
	answer, err := bufio.NewReader(limitAnswer(conn)).ReadString('\n')
	if err != nil && answer == "" {
		return -1
	}
	id, err := strconv.Atoi(strings.TrimSpace(answer))
	if err != nil || id < -1 {
		return -1
	}
	return id
}

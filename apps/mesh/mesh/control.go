package mesh

import (
	"bufio"
	"encoding/json"
	"net"
	"net/netip"
	"os"
	"strings"
	"time"
)

// Control is a unix socket (mode 600) for the engine and tcli: one JSON line per request, one per answer.
//
//	{"cmd":"status"}                          -> Status
//	{"cmd":"ping","addr":"10.8.8.1","count":3} -> {"rtts":[ms,...]} (0 = lost)
//	{"cmd":"keepalive","seconds":25}          -> {"ok":true} (a userspace member only; 0 turns it off)
//	{"cmd":"stop"}                            -> {"ok":true}, then the helper exits
type Control struct {
	ln   net.Listener
	node Source
	Stop chan struct{}
}

// Source is what the control socket reports on: a userspace member ([Node]) or a member on a tun device ([TunNode]).
type Source interface {
	Status() Status
	Ping(target netip.Addr, count int, timeout time.Duration) ([]time.Duration, error)
}

// keepaliveSetter is a member whose keepalive can be changed while it runs ([Node]).
type keepaliveSetter interface{ SetKeepalive(seconds int) error }

type controlRequest struct {
	Cmd     string `json:"cmd"`
	Addr    string `json:"addr"`
	Count   int    `json:"count"`
	Seconds *int   `json:"seconds"`
}

func ListenControl(path string, n Source) (*Control, error) {
	os.Remove(path)
	ln, err := net.Listen("unix", path)
	if err != nil {
		return nil, err
	}
	os.Chmod(path, 0o600)
	c := &Control{ln: ln, node: n, Stop: make(chan struct{}, 1)}
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go c.serve(conn)
		}
	}()
	return c, nil
}

func (c *Control) Close() { c.ln.Close() }

func (c *Control) serve(conn net.Conn) {
	defer conn.Close()
	conn.SetDeadline(time.Now().Add(30 * time.Second))
	line, err := bufio.NewReader(conn).ReadString('\n')
	if err != nil && line == "" {
		return
	}
	var req controlRequest
	enc := json.NewEncoder(conn)
	if err := json.Unmarshal([]byte(strings.TrimSpace(line)), &req); err != nil {
		enc.Encode(map[string]any{"error": "bad request"})
		return
	}
	switch req.Cmd {
	case "status":
		enc.Encode(c.node.Status())
	case "ping":
		addr, err := netip.ParseAddr(req.Addr)
		if err != nil || !addr.Is4() {
			enc.Encode(map[string]any{"error": "address must be an IPv4 address"})
			return
		}
		if req.Count < 1 || req.Count > 10 {
			req.Count = 3
		}
		conn.SetDeadline(time.Now().Add(time.Duration(req.Count)*3*time.Second + 5*time.Second))
		rtts, err := c.node.Ping(addr, req.Count, 2*time.Second)
		if err != nil {
			enc.Encode(map[string]any{"error": err.Error()})
			return
		}
		ms := make([]float64, len(rtts))
		for i, r := range rtts {
			ms[i] = float64(r.Microseconds()) / 1000
		}
		enc.Encode(map[string]any{"rtts": ms})
	case "keepalive":
		setter, ok := c.node.(keepaliveSetter)
		if !ok || req.Seconds == nil {
			enc.Encode(map[string]any{"error": "keepalive cannot be changed"})
			return
		}
		if err := setter.SetKeepalive(*req.Seconds); err != nil {
			enc.Encode(map[string]any{"error": err.Error()})
			return
		}
		enc.Encode(map[string]any{"ok": true})
	case "stop":
		enc.Encode(map[string]any{"ok": true})
		select {
		case c.Stop <- struct{}{}:
		default:
		}
	default:
		enc.Encode(map[string]any{"error": "unknown command"})
	}
}

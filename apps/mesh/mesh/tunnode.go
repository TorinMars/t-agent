package mesh

import (
	"errors"
	"net/netip"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"golang.zx2c4.com/wireguard/conn"
	"golang.zx2c4.com/wireguard/device"
	"golang.zx2c4.com/wireguard/tun"
)

// TunNode is a member on a real tun device: the phone's VPN service hands the Android app a tun file descriptor, the operating system holds the member address and
// routes the mesh and the gateway networks into it, and this program only moves packets between the tun device and WireGuard. No network stack of its own,
// no proxy, no gateway: "The phone as a member" in docs/design/private-network.md.
type TunNode struct {
	cfg     Config
	dev     *device.Device
	tun     *countingTun
	started time.Time
	mu      sync.Mutex
	closed  bool
}

// plainBind hides the concrete type of WireGuard's standard bind. wireguard-go starts a netlink route listener ("sticky sockets", for hosts with several
// routes to the hub) only for that type, and Android refuses it to apps (netlink route sockets cannot be bound since Android 11: "Unable to update bind:
// permission denied"). The phone has one tun device and one hub, so nothing is lost.
type plainBind struct{ conn.Bind }

// countingTun remembers when a packet of the phone's traffic last went through the tun device. WireGuard's keepalives never do. Android sends packets of its own into any
// new interface (IPv6 router solicitations and multicast listener reports, with a growing pause); they are not use of the tunnel, so only IPv4 unicast counts (the
// private network has no IPv6 and no multicast).
type countingTun struct {
	tun.Device
	last atomic.Int64
}

// isTraffic says whether an IP packet counts as use of the tunnel: IPv4, not to a multicast group or the broadcast address.
func isTraffic(packet []byte) bool {
	return len(packet) >= 20 && packet[0]>>4 == 4 && packet[16] < 224
}

func (c *countingTun) Read(bufs [][]byte, sizes []int, offset int) (int, error) {
	n, err := c.Device.Read(bufs, sizes, offset)
	for i := 0; i < n; i++ {
		if isTraffic(bufs[i][offset : offset+sizes[i]]) {
			c.last.Store(time.Now().Unix())
			break
		}
	}
	return n, err
}

func (c *countingTun) Write(bufs [][]byte, offset int) (int, error) {
	n, err := c.Device.Write(bufs, offset)
	if n > 0 {
		for _, b := range bufs {
			if len(b) > offset && isTraffic(b[offset:]) {
				c.last.Store(time.Now().Unix())
				break
			}
		}
	}
	return n, err
}

// NewOnTun brings the member up on dev. The hub's allowed IPs (cfg.AllowedIPs) are the mesh subnet and the gateway networks the phone may reach.
func NewOnTun(cfg Config, dev tun.Device) (*TunNode, error) {
	if err := cfg.Normalize(); err != nil {
		return nil, err
	}
	ct := &countingTun{Device: dev}
	ct.last.Store(time.Now().Unix())
	logger := device.NewLogger(device.LogLevelError, "mesh: ")
	d := device.NewDevice(ct, plainBind{conn.NewDefaultBind()}, logger)
	if err := d.IpcSet(cfg.ipc()); err != nil {
		d.Close()
		return nil, errors.New("wireguard config: " + err.Error())
	}
	if err := d.Up(); err != nil {
		d.Close()
		return nil, err
	}
	return &TunNode{cfg: cfg, dev: d, tun: ct, started: time.Now()}, nil
}

// Status is the same shape as a userspace member's, with LastTraffic.
func (n *TunNode) Status() Status {
	s := Status{Up: true, Address: n.cfg.Address, StartedAt: n.started.Unix(), GatewayRoutes: n.cfg.AllowedIPs, LastTraffic: n.tun.last.Load()}
	if out, err := n.dev.IpcGet(); err == nil {
		for _, line := range strings.Split(out, "\n") {
			k, v, ok := strings.Cut(line, "=")
			if !ok {
				continue
			}
			x, _ := strconv.ParseInt(v, 10, 64)
			switch k {
			case "last_handshake_time_sec":
				s.LastHandshake = x
			case "rx_bytes":
				s.RxBytes += x
			case "tx_bytes":
				s.TxBytes += x
			}
		}
	}
	return s
}

// Ping is not available: the phone's own ping goes through its operating system.
func (n *TunNode) Ping(netip.Addr, int, time.Duration) ([]time.Duration, error) {
	return nil, errors.New("ping is done by the operating system on this member")
}

func (n *TunNode) Close() {
	n.mu.Lock()
	if n.closed {
		n.mu.Unlock()
		return
	}
	n.closed = true
	n.mu.Unlock()
	n.dev.Close()
}

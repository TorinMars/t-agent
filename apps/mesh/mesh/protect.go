//go:build unix

package mesh

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"sync"
	"syscall"
	"time"

	"golang.zx2c4.com/wireguard/conn"
)

// The hub socket of a phone's member beside its VPN ("Together with the T-Agent VPN" in docs/design/private-network.md). The member has the app's
// Android UID, and the app can be one of the apps its VPN carries: its packets to the hub would then go into the tunnel, and from there back to
// the member. So before the socket is used, its descriptor goes to the app over a unix socket (SCM_RIGHTS), which calls VpnService.protect and
// answers one byte, 0 for done: the same door as the VPN core's ("The protect socket" in docs/design/android-vpn.md). A socket that was not
// taken out is never used.

// protectTimeout is how long the app has for one socket.
const protectTimeout = 3 * time.Second

func protectFd(path string, fd int) error {
	c, err := net.DialTimeout("unix", path, protectTimeout)
	if err != nil {
		return fmt.Errorf("protect: %w", err)
	}
	defer c.Close()
	u, ok := c.(*net.UnixConn)
	if !ok {
		return errors.New("protect: not a unix socket")
	}
	u.SetDeadline(time.Now().Add(protectTimeout))
	if _, _, err := u.WriteMsgUnix([]byte{1}, syscall.UnixRights(fd), nil); err != nil {
		return fmt.Errorf("protect: %w", err)
	}
	answer := make([]byte, 1)
	if _, err := u.Read(answer); err != nil {
		return fmt.Errorf("protect: no answer from the app: %w", err)
	}
	if answer[0] != 0 {
		return errors.New("protect: the app could not take the socket out of the VPN")
	}
	return nil
}

// protectedBind is WireGuard's network side with one IPv4 UDP socket that is protected before it is bound. (WireGuard's own bind gives no way to
// do that, and it also wants a netlink route listener that Android refuses to apps. The hub has an IPv4 address.)
type protectedBind struct {
	path string
	mu   sync.Mutex
	sock *net.UDPConn
}

func newProtectedBind(path string) *protectedBind { return &protectedBind{path: path} }

type protectedEndpoint struct{ addr netip.AddrPort }

func (e *protectedEndpoint) ClearSrc()           {}
func (e *protectedEndpoint) SrcToString() string { return "" }
func (e *protectedEndpoint) DstToString() string { return e.addr.String() }
func (e *protectedEndpoint) DstToBytes() []byte  { b, _ := e.addr.MarshalBinary(); return b }
func (e *protectedEndpoint) DstIP() netip.Addr   { return e.addr.Addr() }
func (e *protectedEndpoint) SrcIP() netip.Addr   { return netip.Addr{} }

func (b *protectedBind) ParseEndpoint(s string) (conn.Endpoint, error) {
	a, err := netip.ParseAddrPort(s)
	if err != nil {
		return nil, err
	}
	return &protectedEndpoint{a}, nil
}

func (b *protectedBind) BatchSize() int       { return 1 }
func (b *protectedBind) SetMark(uint32) error { return nil }

func (b *protectedBind) Open(port uint16) ([]conn.ReceiveFunc, uint16, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.sock != nil {
		return nil, 0, conn.ErrBindAlreadyOpen
	}
	lc := net.ListenConfig{Control: func(_, _ string, raw syscall.RawConn) error {
		var failed error
		if err := raw.Control(func(fd uintptr) { failed = protectFd(b.path, int(fd)) }); err != nil {
			return err
		}
		return failed
	}}
	pc, err := lc.ListenPacket(context.Background(), "udp4", fmt.Sprintf(":%d", port))
	if err != nil {
		return nil, 0, err
	}
	sock := pc.(*net.UDPConn)
	b.sock = sock
	receive := func(packets [][]byte, sizes []int, eps []conn.Endpoint) (int, error) {
		n, from, err := sock.ReadFromUDPAddrPort(packets[0])
		if err != nil {
			return 0, err
		}
		sizes[0] = n
		eps[0] = &protectedEndpoint{netip.AddrPortFrom(from.Addr().Unmap(), from.Port())}
		return 1, nil
	}
	return []conn.ReceiveFunc{receive}, uint16(sock.LocalAddr().(*net.UDPAddr).Port), nil
}

func (b *protectedBind) Close() error {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.sock == nil {
		return nil
	}
	err := b.sock.Close()
	b.sock = nil
	return err
}

func (b *protectedBind) Send(bufs [][]byte, ep conn.Endpoint) error {
	e, ok := ep.(*protectedEndpoint)
	if !ok {
		return conn.ErrWrongEndpointType
	}
	b.mu.Lock()
	sock := b.sock
	b.mu.Unlock()
	if sock == nil {
		return net.ErrClosed
	}
	for _, buf := range bufs {
		if _, err := sock.WriteToUDPAddrPort(buf, e.addr); err != nil {
			return err
		}
	}
	return nil
}

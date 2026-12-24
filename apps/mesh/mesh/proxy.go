package mesh

import (
	"bufio"
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/binary"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"time"
)

// Proxy is a mixed local proxy on 127.0.0.1: SOCKS5 (CONNECT and UDP ASSOCIATE) and HTTP CONNECT,
// told apart by the first byte. Everything is dialed through the mesh (the userspace stack).
// Only IP literals are accepted as destinations: the mesh has no names.
type Proxy struct {
	ln             net.Listener
	d              Dialer
	wg             sync.WaitGroup
	user, password string // when set, SOCKS5 asks for them (RFC 1929) and HTTP CONNECT is refused
	// With a password (the phone's member) a UDP association is also narrow: it ends when no datagram comes within udpFirst, and a datagram goes only
	// to a destination that udpAllowed takes (the networks of the private network).
	udpFirst   time.Duration
	udpAllowed func(netip.Addr) bool
}

// udpFirstDatagram is how long an association of a proxy with a password waits for its first datagram.
const udpFirstDatagram = 10 * time.Second

func ListenProxy(addr string, d Dialer) (*Proxy, error) { return listenProxy(&Proxy{d: d}, addr) }

// ListenProxyAuth is ListenProxy that serves only a SOCKS5 client with this name and password, and whose UDP relay sends only into networks
// (prefixes; see udpAssociate).
func ListenProxyAuth(addr string, d Dialer, user, password string, networks []string) (*Proxy, error) {
	p := &Proxy{d: d, user: user, password: password}
	if user != "" {
		var nets []netip.Prefix
		for _, n := range networks {
			pf, err := netip.ParsePrefix(n)
			if err != nil {
				return nil, fmt.Errorf("network %q: %w", n, err)
			}
			nets = append(nets, pf.Masked())
		}
		p.udpFirst = udpFirstDatagram
		p.udpAllowed = func(a netip.Addr) bool {
			for _, pf := range nets {
				if pf.Contains(a.Unmap()) {
					return true
				}
			}
			return false
		}
	}
	return listenProxy(p, addr)
}

func listenProxy(p *Proxy, addr string) (*Proxy, error) {
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return nil, err
	}
	p.ln = ln
	go p.serve()
	return p, nil
}

func (p *Proxy) Addr() string { return p.ln.Addr().String() }
func (p *Proxy) Close()       { p.ln.Close() }

func (p *Proxy) serve() {
	for {
		c, err := p.ln.Accept()
		if err != nil {
			return
		}
		go p.handle(c)
	}
}

func (p *Proxy) handle(c net.Conn) {
	defer c.Close()
	br := bufio.NewReader(c)
	c.SetReadDeadline(time.Now().Add(15 * time.Second))
	first, err := br.Peek(1)
	if err != nil {
		return
	}
	if first[0] == 5 {
		p.socks(c, br)
	} else if p.user != "" {
		fmt.Fprint(c, "HTTP/1.1 407 Proxy Authentication Required\r\nConnection: close\r\n\r\n")
	} else {
		p.httpConnect(c, br)
	}
}

func (p *Proxy) httpConnect(c net.Conn, br *bufio.Reader) {
	req, err := http.ReadRequest(br)
	if err != nil {
		return
	}
	if req.Method != http.MethodConnect {
		fmt.Fprint(c, "HTTP/1.1 405 Method Not Allowed\r\nAllow: CONNECT\r\nConnection: close\r\n\r\n")
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	out, err := p.d.DialContext(ctx, "tcp", req.Host)
	if err != nil {
		fmt.Fprint(c, "HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n")
		return
	}
	fmt.Fprint(c, "HTTP/1.1 200 Connection established\r\n\r\n")
	c.SetReadDeadline(time.Time{})
	pipe(bufferedConn{c, br}, out)
}

type bufferedConn struct {
	net.Conn
	br *bufio.Reader
}

func (b bufferedConn) Read(p []byte) (int, error) { return b.br.Read(p) }
func (b bufferedConn) CloseWrite() error {
	if c, ok := b.Conn.(interface{ CloseWrite() error }); ok {
		return c.CloseWrite()
	}
	return b.Conn.Close()
}

func readSocksAddr(br *bufio.Reader) (host string, port int, err error) {
	atyp, err := br.ReadByte()
	if err != nil {
		return
	}
	switch atyp {
	case 1:
		b := make([]byte, 4)
		if _, err = readFull(br, b); err != nil {
			return
		}
		host = net.IP(b).String()
	case 4:
		b := make([]byte, 16)
		if _, err = readFull(br, b); err != nil {
			return
		}
		host = net.IP(b).String()
	case 3:
		var l byte
		if l, err = br.ReadByte(); err != nil {
			return
		}
		b := make([]byte, l)
		if _, err = readFull(br, b); err != nil {
			return
		}
		host = string(b)
	default:
		err = errors.New("bad address type")
		return
	}
	pb := make([]byte, 2)
	if _, err = readFull(br, pb); err != nil {
		return
	}
	port = int(binary.BigEndian.Uint16(pb))
	return
}

func readFull(br *bufio.Reader, b []byte) (int, error) {
	n := 0
	for n < len(b) {
		m, err := br.Read(b[n:])
		n += m
		if err != nil {
			return n, err
		}
	}
	return n, nil
}

func socksReply(c net.Conn, code byte, addr net.Addr) {
	ip4 := net.IPv4zero.To4()
	port := 0
	switch a := addr.(type) {
	case *net.TCPAddr:
		if v := a.IP.To4(); v != nil {
			ip4 = v
		}
		port = a.Port
	case *net.UDPAddr:
		if v := a.IP.To4(); v != nil {
			ip4 = v
		}
		port = a.Port
	}
	b := []byte{5, code, 0, 1}
	b = append(b, ip4...)
	b = binary.BigEndian.AppendUint16(b, uint16(port))
	c.Write(b)
}

func (p *Proxy) socks(c net.Conn, br *bufio.Reader) {
	hdr := make([]byte, 2)
	if _, err := readFull(br, hdr); err != nil {
		return
	}
	methods := make([]byte, hdr[1])
	if _, err := readFull(br, methods); err != nil {
		return
	}
	if p.user == "" {
		c.Write([]byte{5, 0}) // no authentication: the proxy listens on 127.0.0.1 only
	} else if !p.authenticate(c, br, methods) {
		return
	}
	rh := make([]byte, 3)
	if _, err := readFull(br, rh); err != nil || rh[0] != 5 {
		return
	}
	host, port, err := readSocksAddr(br)
	if err != nil {
		return
	}
	c.SetReadDeadline(time.Time{})
	switch rh[1] {
	case 1:
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		out, err := p.d.DialContext(ctx, "tcp", net.JoinHostPort(host, fmt.Sprint(port)))
		cancel()
		if err != nil {
			code := byte(4)
			if strings.Contains(err.Error(), "refused") {
				code = 5
			}
			socksReply(c, code, nil)
			return
		}
		socksReply(c, 0, nil)
		pipe(bufferedConn{c, br}, out)
	case 3:
		p.udpAssociate(c, br)
	default:
		socksReply(c, 7, nil)
	}
}

// authenticate runs the name and password exchange of RFC 1929; false ends the connection.
func (p *Proxy) authenticate(c net.Conn, br *bufio.Reader, methods []byte) bool {
	if bytes.IndexByte(methods, 2) < 0 {
		c.Write([]byte{5, 0xff}) // none of the offered methods
		return false
	}
	c.Write([]byte{5, 2})
	field := func() (string, bool) {
		n, err := br.ReadByte()
		if err != nil {
			return "", false
		}
		b := make([]byte, n)
		_, err = readFull(br, b)
		return string(b), err == nil
	}
	version, err := br.ReadByte()
	if err != nil || version != 1 {
		return false
	}
	user, ok := field()
	if !ok {
		return false
	}
	password, ok := field()
	if !ok {
		return false
	}
	// Both are compared, in constant time.
	good := subtle.ConstantTimeCompare([]byte(user), []byte(p.user)) & subtle.ConstantTimeCompare([]byte(password), []byte(p.password))
	if good != 1 {
		c.Write([]byte{1, 1})
		return false
	}
	c.Write([]byte{1, 0})
	return true
}

// udpAssociate relays datagrams between the client's UDP socket and mesh UDP flows, one flow per destination. The client is the first sender on
// 127.0.0.1: a datagram of any other sender is dropped without an answer. The relay socket closes with the control connection.
func (p *Proxy) udpAssociate(c net.Conn, br *bufio.Reader) {
	pc, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		socksReply(c, 1, nil)
		return
	}
	defer pc.Close()
	socksReply(c, 0, pc.LocalAddr())
	var mu sync.Mutex
	flows := map[string]net.Conn{}
	var client *net.UDPAddr
	closed := false
	// No datagram at all: the association ends, and with it the control connection.
	var idle *time.Timer
	if p.udpFirst > 0 {
		idle = time.AfterFunc(p.udpFirst, func() { pc.Close(); c.Close() })
		defer idle.Stop()
	}
	go func() {
		buf := make([]byte, 65535)
		for {
			n, from, err := pc.ReadFromUDP(buf)
			if err != nil {
				return
			}
			if !from.IP.Equal(net.IPv4(127, 0, 0, 1)) {
				continue
			}
			mu.Lock()
			if client == nil {
				client = from
				if idle != nil {
					idle.Stop()
				}
			}
			isClient := client.String() == from.String()
			mu.Unlock()
			if !isClient || n < 10 || buf[2] != 0 {
				continue
			}
			host, port, off, err := parseUDPHeader(buf[:n])
			if err != nil {
				continue
			}
			if p.udpAllowed != nil {
				if ip, err := netip.ParseAddr(host); err != nil || !p.udpAllowed(ip) {
					continue
				}
			}
			data := append([]byte(nil), buf[off:n]...)
			key := net.JoinHostPort(host, fmt.Sprint(port))
			mu.Lock()
			if closed {
				mu.Unlock()
				return
			}
			f := flows[key]
			if f == nil {
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				f, err = p.d.DialContext(ctx, "udp", key)
				cancel()
				if err != nil {
					mu.Unlock()
					continue
				}
				flows[key] = f
				go func(f net.Conn, host string, port int) {
					rb := make([]byte, 65535)
					for {
						f.SetReadDeadline(time.Now().Add(60 * time.Second))
						m, err := f.Read(rb)
						if err != nil {
							return
						}
						head := []byte{0, 0, 0}
						if ip := net.ParseIP(host); ip != nil && ip.To4() != nil {
							head = append(head, 1)
							head = append(head, ip.To4()...)
						} else {
							head = append(head, 4)
							head = append(head, net.ParseIP(host).To16()...)
						}
						head = binary.BigEndian.AppendUint16(head, uint16(port))
						mu.Lock()
						cl := client
						mu.Unlock()
						if cl != nil {
							pc.WriteToUDP(append(head, rb[:m]...), cl)
						}
					}
				}(f, host, port)
			}
			mu.Unlock()
			f.Write(data)
		}
	}()
	// The association lives as long as the control connection.
	buf := make([]byte, 64)
	for {
		if _, err := br.Read(buf); err != nil {
			break
		}
	}
	mu.Lock()
	closed = true
	for _, f := range flows {
		f.Close()
	}
	mu.Unlock()
}

// parseUDPHeader reads the SOCKS5 UDP request header: RSV RSV FRAG ATYP ADDR PORT, then the data.
func parseUDPHeader(b []byte) (host string, port, off int, err error) {
	if len(b) < 10 || b[2] != 0 {
		return "", 0, 0, errors.New("bad udp header")
	}
	switch b[3] {
	case 1:
		host, off = net.IP(b[4:8]).String(), 8
	case 4:
		if len(b) < 22 {
			return "", 0, 0, errors.New("short")
		}
		host, off = net.IP(b[4:20]).String(), 20
	case 3:
		l := int(b[4])
		if len(b) < 5+l+2 {
			return "", 0, 0, errors.New("short")
		}
		host, off = string(b[5:5+l]), 5+l
	default:
		return "", 0, 0, errors.New("bad address type")
	}
	if len(b) < off+2 {
		return "", 0, 0, errors.New("short")
	}
	port = int(binary.BigEndian.Uint16(b[off : off+2]))
	return host, port, off + 2, nil
}

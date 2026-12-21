package mesh

import (
	"bytes"
	"errors"
	"io"
	"net"
	"sync"
	"time"

	"golang.org/x/net/icmp"
	"golang.org/x/net/ipv4"
	"golang.zx2c4.com/wireguard/tun/netstack"
)

// pipe copies both ways until one side ends, then closes both.
func pipe(a, b net.Conn) {
	var wg sync.WaitGroup
	wg.Add(2)
	cp := func(dst, src net.Conn) {
		defer wg.Done()
		io.Copy(dst, src)
		if c, ok := dst.(interface{ CloseWrite() error }); ok {
			c.CloseWrite()
		} else {
			dst.Close()
		}
	}
	go cp(a, b)
	go cp(b, a)
	wg.Wait()
	a.Close()
	b.Close()
}

// relayUDP carries datagrams both ways between two connected UDP sockets until idle for the timeout.
func relayUDP(in, out net.Conn, idle time.Duration) {
	defer in.Close()
	defer out.Close()
	var mu sync.Mutex
	last := time.Now()
	touch := func() { mu.Lock(); last = time.Now(); mu.Unlock() }
	done := make(chan struct{})
	go func() {
		t := time.NewTicker(idle / 4)
		defer t.Stop()
		for {
			select {
			case <-done:
				return
			case <-t.C:
				mu.Lock()
				expired := time.Since(last) > idle
				mu.Unlock()
				if expired {
					in.Close()
					out.Close()
					return
				}
			}
		}
	}()
	copyDatagrams := func(dst, src net.Conn, finished chan<- struct{}) {
		buf := make([]byte, 65535)
		for {
			n, err := src.Read(buf)
			if err != nil {
				break
			}
			touch()
			if _, err := dst.Write(buf[:n]); err != nil {
				break
			}
		}
		finished <- struct{}{}
	}
	fin := make(chan struct{}, 2)
	go copyDatagrams(out, in, fin)
	go copyDatagrams(in, out, fin)
	<-fin
	close(done)
}

func pingLoop(pc *netstack.PingConn, count int, timeout time.Duration) ([]time.Duration, error) {
	res := make([]time.Duration, 0, count)
	for seq := 1; seq <= count; seq++ {
		msg := icmp.Message{Type: ipv4.ICMPTypeEcho, Code: 0, Body: &icmp.Echo{ID: 0x7a31, Seq: seq, Data: []byte("tagent-mesh")}}
		b, err := msg.Marshal(nil)
		if err != nil {
			return nil, err
		}
		start := time.Now()
		if _, err := pc.Write(b); err != nil {
			return nil, err
		}
		pc.SetReadDeadline(start.Add(timeout))
		var rtt time.Duration
		for {
			buf := make([]byte, 1500)
			n, err := pc.Read(buf)
			if err != nil {
				break
			}
			m, err := icmp.ParseMessage(1, buf[:n])
			if err != nil {
				continue
			}
			if e, ok := m.Body.(*icmp.Echo); ok && m.Type == ipv4.ICMPTypeEchoReply && e.Seq == seq && bytes.Equal(e.Data, []byte("tagent-mesh")) {
				rtt = time.Since(start)
				break
			}
		}
		res = append(res, rtt)
		if seq < count {
			time.Sleep(200 * time.Millisecond)
		}
	}
	if len(res) == 0 {
		return nil, errors.New("no replies")
	}
	return res, nil
}

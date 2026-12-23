package mesh

import (
	"io"
	"net"
	"sync"
	"time"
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

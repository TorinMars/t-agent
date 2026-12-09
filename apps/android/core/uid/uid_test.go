package uid

import (
	"bufio"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// serve answers like the app does, counting the questions.
func serve(t *testing.T, answer func(line string) string) (string, *int32) {
	t.Helper()
	dir, err := os.MkdirTemp("", "uid")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	path := filepath.Join(dir, "u.sock")
	listener, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close() })
	var asked int32
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			atomic.AddInt32(&asked, 1)
			line, _ := bufio.NewReader(conn).ReadString('\n')
			conn.Write([]byte(answer(strings.TrimSpace(line)) + "\n"))
			conn.Close()
		}
	}()
	return path, &asked
}

func tcp(s string) net.Addr { a, _ := net.ResolveTCPAddr("tcp", s); return a }
func udp(s string) net.Addr { a, _ := net.ResolveUDPAddr("udp", s); return a }

func TestQueryAsksTheAppAndCaches(t *testing.T) {
	var got []string
	path, asked := serve(t, func(line string) string { got = append(got, line); return "10123" })
	now := time.Unix(1000, 0)
	c := &Client{Path: path, Now: func() time.Time { return now }}
	if id := c.Query(tcp("172.19.0.1:40000"), tcp("93.184.216.34:443")); id != 10123 {
		t.Fatalf("uid %d", id)
	}
	if got[0] != "tcp 172.19.0.1:40000 93.184.216.34:443" {
		t.Fatalf("line %q", got[0])
	}
	c.Query(tcp("172.19.0.1:40000"), tcp("93.184.216.34:443"))
	if atomic.LoadInt32(asked) != 1 {
		t.Fatalf("not cached: %d", *asked)
	}
	now = now.Add(6 * time.Second)
	c.Query(tcp("172.19.0.1:40000"), tcp("93.184.216.34:443"))
	if atomic.LoadInt32(asked) != 2 {
		t.Fatalf("cache did not expire: %d", *asked)
	}
	if id := c.Query(udp("172.19.0.1:5000"), udp("8.8.8.8:443")); id != 10123 || !strings.HasPrefix(got[len(got)-1], "udp ") {
		t.Fatalf("udp: %d %v", id, got)
	}
}

func TestUnknownAndBrokenAnswersAreMinusOne(t *testing.T) {
	for _, answer := range []string{"-1", "x", "", "-7", "99999999999999999999999"} {
		path, _ := serve(t, func(string) string { return answer })
		c := New(path)
		if id := c.Query(tcp("172.19.0.1:1"), tcp("1.1.1.1:80")); id != -1 {
			t.Fatalf("%q gave %d", answer, id)
		}
	}
	if id := New("").Query(tcp("172.19.0.1:1"), tcp("1.1.1.1:80")); id != -1 {
		t.Fatal("no socket")
	}
	if id := New("/nonexistent/socket").Query(tcp("172.19.0.1:1"), tcp("1.1.1.1:80")); id != -1 {
		t.Fatal("no app")
	}
	var nilClient *Client
	if nilClient.Query(nil, nil) != -1 {
		t.Fatal("nil")
	}
}

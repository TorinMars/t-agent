package control

import (
	"bufio"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func echo(command, payload string) string {
	return `{"command":"` + command + `","payload":"` + payload + `"}`
}

func TestAnswerReadsOneCommand(t *testing.T) {
	if got := Answer(strings.NewReader(`{"command":"list","payload":"x"}`+"\n"), echo); got != `{"command":"list","payload":"x"}` {
		t.Fatal(got)
	}
	if got := Answer(strings.NewReader(`{"command":"state"}`), echo); got != `{"command":"state","payload":""}` {
		t.Fatal("no newline at the end:", got)
	}
	for _, bad := range []string{"", "{}\n", "not json\n", `{"payload":"x"}` + "\n"} {
		if got := Answer(strings.NewReader(bad), echo); !strings.Contains(got, "not a command") {
			t.Fatalf("%q: %s", bad, got)
		}
	}
	big := `{"command":"configure","payload":"` + strings.Repeat("a", maxRequest) + `"}` + "\n"
	if got := Answer(strings.NewReader(big), echo); !strings.Contains(got, "too large") {
		t.Fatal(got[:80])
	}
}

func TestServeOverASocket(t *testing.T) {
	dir, err := os.MkdirTemp("", "ctl")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, "c.sock")
	os.WriteFile(path, []byte("stale"), 0o600) // a file left by an earlier run is replaced
	listener, err := Serve(path, echo)
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	info, _ := os.Stat(path)
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("mode %v", info.Mode())
	}
	for i := 0; i < 3; i++ {
		conn, err := net.Dial("unix", path)
		if err != nil {
			t.Fatal(err)
		}
		conn.Write([]byte(`{"command":"state","payload":""}` + "\n"))
		line, _ := bufio.NewReader(conn).ReadString('\n')
		conn.Close()
		if strings.TrimSpace(line) != `{"command":"state","payload":""}` {
			t.Fatal(line)
		}
	}
}

// Package control serves the capture commands to the T-Agent app over a unix socket in the app's private files folder ("The control socket" in
// docs/design/android-vpn.md). One request per connection: a JSON line {"command": "...", "payload": "..."}, answered by one JSON line, the result of
// capture.Manager.Command ({"error": "..."} on failure). Only a process of the same Android UID (the app) may talk to it: the socket file is 0600 and the
// peer's credentials are checked where the system gives them.
package control

import (
	"bufio"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"time"
)

const maxRequest = 256 * 1024

// Handler answers one command; capture.Manager.Command is the real one.
type Handler func(command, payload string) string

type request struct {
	Command string `json:"command"`
	Payload string `json:"payload"`
}

// Serve listens on `path` (a stale socket file is replaced) until the listener is closed.
func Serve(path string, handle Handler) (net.Listener, error) {
	_ = os.Remove(path)
	listener, err := net.Listen("unix", path)
	if err != nil {
		return nil, err
	}
	if err := os.Chmod(path, 0o600); err != nil {
		listener.Close()
		return nil, err
	}
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			go serveOne(conn, handle)
		}
	}()
	return listener, nil
}

func serveOne(conn net.Conn, handle Handler) {
	defer conn.Close()
	if !samePeer(conn) {
		return
	}
	_ = conn.SetDeadline(time.Now().Add(30 * time.Second))
	answer := Answer(io.LimitReader(conn, maxRequest+1), handle)
	_, _ = conn.Write(append([]byte(answer), '\n'))
}

// Answer reads one request line and gives the answer line (without its newline).
func Answer(in io.Reader, handle Handler) string {
	line, err := bufio.NewReaderSize(in, 64*1024).ReadString('\n')
	if err != nil && !errors.Is(err, io.EOF) {
		return errorLine("The request could not be read")
	}
	if len(line) > maxRequest {
		return errorLine("The request is too large")
	}
	var req request
	if err := json.Unmarshal([]byte(line), &req); err != nil || req.Command == "" {
		return errorLine("The request is not a command")
	}
	return handle(req.Command, req.Payload)
}

func errorLine(message string) string {
	data, _ := json.Marshal(map[string]string{"error": message})
	return string(data)
}

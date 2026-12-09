//go:build !linux

package control

import "net"

// samePeer: other systems (the tests on a Mac) rely on the 0600 socket file alone.
func samePeer(conn net.Conn) bool { return true }

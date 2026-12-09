package uid

import (
	"io"
	"net"
)

// limitAnswer reads at most 32 bytes of an answer: a UID is a short number.
func limitAnswer(conn net.Conn) io.Reader { return io.LimitReader(conn, 32) }

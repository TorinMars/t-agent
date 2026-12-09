//go:build darwin

package protect

import "golang.org/x/sys/unix"

// probeState reads the TCP state of `fd` (TCP_CONNECTION_INFO). Only the tests run here (the core is built for linux); it lets them follow real sockets.
func probeState(fd int) sockState {
	info, err := unix.GetsockoptTCPConnectionInfo(fd, unix.IPPROTO_TCP, unix.TCP_CONNECTION_INFO)
	if err != nil {
		return stateUnknown
	}
	switch info.State {
	case 0: // TCPS_CLOSED
		return stateIdle
	case 1: // TCPS_LISTEN
		return stateUnknown
	case 2, 3: // TCPS_SYN_SENT, TCPS_SYN_RECEIVED
		return stateWaiting
	default:
		return stateConnected
	}
}

// socketMark: there is no socket mark here.
func socketMark(fd int) (int, bool) { return 0, false }

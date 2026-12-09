//go:build linux

package protect

import "golang.org/x/sys/unix"

// probeState reads the kernel's TCP state of `fd` (TCP_INFO): SYN_SENT and SYN_RECV wait, CLOSE is idle, every later state means the handshake completed.
func probeState(fd int) sockState {
	info, err := unix.GetsockoptTCPInfo(fd, unix.IPPROTO_TCP, unix.TCP_INFO)
	if err != nil {
		return stateUnknown
	}
	switch info.State {
	case 7: // TCP_CLOSE
		return stateIdle
	case 2, 3: // TCP_SYN_SENT, TCP_SYN_RECV
		return stateWaiting
	case 10: // TCP_LISTEN
		return stateUnknown
	default: // ESTABLISHED, FIN_WAIT1/2, TIME_WAIT, CLOSE_WAIT, LAST_ACK, CLOSING
		return stateConnected
	}
}

// socketMark is the socket's SO_MARK (on Android, netd's Fwmark: the network, the protection from the VPN, the permission bits).
func socketMark(fd int) (int, bool) {
	mark, err := unix.GetsockoptInt(fd, unix.SOL_SOCKET, unix.SO_MARK)
	return mark, err == nil
}

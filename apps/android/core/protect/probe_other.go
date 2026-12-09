//go:build !linux && !darwin

package protect

// probeState: the state is not read on this system, so connections are not followed.
func probeState(fd int) sockState { return stateUnknown }

// socketMark: there is no socket mark here.
func socketMark(fd int) (int, bool) { return 0, false }

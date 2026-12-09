package capture

import (
	"fmt"
	"sort"
	"strings"
	"time"
)

// Diagnostics contain bounded connection metadata, never headers or bodies.
// Generation/epoch checks prevent a closed connection repopulating cleared data.
func (m *Manager) note(gen, epoch uint64, reason string, uid, port int, host string, detail ...string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if !m.config.Enabled || gen != m.generation || epoch != m.epoch {
		return
	}
	m.countLocked(reason)
	line := fmt.Sprintf("%s · UID %d · :%d · %s", time.Now().Format("15:04:05.000"), uid, port, reason)
	if host != "" {
		line += " · " + clip(host, 253)
	}
	if len(detail) > 0 {
		line += " · " + clip(strings.Join(detail, " · "), 512)
	}
	if len(m.diagnosticEvents) == 200 {
		copy(m.diagnosticEvents, m.diagnosticEvents[1:])
		m.diagnosticEvents = m.diagnosticEvents[:199]
	}
	m.diagnosticEvents = append(m.diagnosticEvents, line)
}

func (m *Manager) countLocked(reason string) {
	if m.diagnosticCounts == nil {
		m.diagnosticCounts = make(map[string]uint64)
	}
	m.diagnosticCounts[reason]++
}

// UDP still passes through untouched. UID lookup is sampled at most once per
// second, avoiding a JNI lookup per packet. Packet totals include all apps.
func (m *Manager) ObserveUDP(port int, queryUID func() int) {
	m.mu.Lock()
	if !m.config.Enabled {
		m.mu.Unlock()
		return
	}
	m.countLocked("UDP packets (all apps)")
	if port == 443 {
		m.countLocked("UDP 443 packets (possibly QUIC)")
	}
	now := time.Now()
	if now.Sub(m.lastUDPSample) < time.Second {
		m.mu.Unlock()
		return
	}
	m.lastUDPSample = now
	gen, epoch := m.generation, m.epoch
	m.mu.Unlock()
	m.note(gen, epoch, "UDP sample: not decrypted, passed through", queryUID(), port, "")
}

func (m *Manager) resetDiagnosticsLocked() {
	m.diagnosticCounts = nil
	m.diagnosticEvents = nil
	m.lastUDPSample = time.Time{}
}

func (m *Manager) diagnosticsLocked(limit int) string {
	var b strings.Builder
	if m.routing.Mode != "" {
		fmt.Fprintf(&b, "Capture widened the tunnel: original per-app routing %s, original UIDs %v; the added apps connect directly, and a connection whose UID is unknown is refused.\n", m.routing.Mode, m.routing.UIDs)
	}
	fmt.Fprintf(&b, "App allowlist UIDs: %v (empty means all, -1 means unknown)\nDomain rules: %d · Path rules: %d\n", m.config.UIDs, len(m.config.Domains), len(m.config.Paths))
	if len(m.diagnosticCounts) == 0 {
		b.WriteString("No new tunnel TCP connection or UDP packet was seen yet. Restart the app you test and try again.\n")
	}
	keys := make([]string, 0, len(m.diagnosticCounts))
	for key := range m.diagnosticCounts {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		fmt.Fprintf(&b, "%s: %d\n", key, m.diagnosticCounts[key])
	}
	shown := limit
	if shown > len(m.diagnosticEvents) {
		shown = len(m.diagnosticEvents)
	}
	fmt.Fprintf(&b, "Recent events (%d shown of %d kept; the UDP UID is sampled once a second and does not stand for all UDP traffic):\n", shown, len(m.diagnosticEvents))
	for i := len(m.diagnosticEvents) - 1; i >= 0 && i >= len(m.diagnosticEvents)-limit; i-- {
		b.WriteString(m.diagnosticEvents[i] + "\n")
	}
	return b.String()
}

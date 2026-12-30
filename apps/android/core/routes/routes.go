// Package routes keeps what the core's connections did, for the phone's "Recent connections" ("Recent connections" in docs/design/vpn-log.md): app (UID),
// host or address, port, TCP or UDP, the rule, the route and how it opened. Never a path, a header or content; a dial error is one of a few words, because
// the text of the error can name a node's server. It is fed by mihomo's own log events (every event reaches a subscriber whatever the log level, so nothing
// is written to the log for it) and by the UID of a connection's source, which the tun hook knows. It is held in memory only and taken by the app.
package routes

import (
	"net"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	// Window within which repeats of the same app, host and route are one entry with a count.
	Window = 60 * time.Second
	// MaxEntries held between two takes; the oldest are dropped.
	MaxEntries = 2000
	// A failed dial waits this long for a success of a retry (mihomo retries within its 5 s dial timeout) before it is kept.
	retryWait = 6 * time.Second
	maxSource = 4096
)

// Entry is one line of the list. Times are Unix milliseconds; UID is -1 when unknown.
type Entry struct {
	T     int64  `json:"t"`
	Last  int64  `json:"last"`
	UID   int    `json:"uid"`
	Host  string `json:"host"`
	Port  int    `json:"port"`
	Net   string `json:"net"`
	Rule  string `json:"rule,omitempty"`
	Route string `json:"route"`
	Group string `json:"group,omitempty"`
	Node  string `json:"node,omitempty"`
	OK    bool   `json:"ok"`
	Error string `json:"error,omitempty"`
	N     int    `json:"n"`
}

type pending struct {
	entry Entry
	at    time.Time
}

// Recorder holds the entries. Leaf gives the node a group is on now (a failed dial names only the group); nil: the group.
type Recorder struct {
	Leaf func(name string) string
	Now  func() time.Time

	on      atomic.Bool
	mu      sync.Mutex
	entries []*Entry
	index   map[string]*Entry
	source  map[string]int
	failed  map[string]*pending
}

// New makes a recorder that records.
func New() *Recorder {
	r := &Recorder{Now: time.Now, index: map[string]*Entry{}, source: map[string]int{}, failed: map[string]*pending{}}
	r.on.Store(true)
	return r
}

// Recording says whether connections are recorded.
func (r *Recorder) Recording() bool { return r != nil && r.on.Load() }

// Record switches recording; off forgets what was held.
func (r *Recorder) Record(on bool) {
	r.on.Store(on)
	if on {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	r.entries, r.index, r.source, r.failed = nil, map[string]*Entry{}, map[string]int{}, map[string]*pending{}
}

// Seen reports whether the source of a connection already has a UID (a UDP flow asks once).
func (r *Recorder) Seen(source string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	_, ok := r.source[source]
	return ok
}

// Source keeps the UID of the app that opened the connection from `source` ("ip:port").
func (r *Recorder) Source(source string, uid int) {
	if !r.Recording() {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.source) >= maxSource {
		r.source = map[string]int{}
	}
	r.source[source] = uid
}

const sourceDetail = `(\S+?)(?:\([^)]*\))?`

var (
	opened = regexp.MustCompile(`^\[(TCP|UDP)\] ` + sourceDetail + ` --> (\S+) (?:match (.*?) using (.*)|doesn't match any rule using (.*)|using (.*))$`)
	failed = regexp.MustCompile(`^\[(TCP|UDP)\] dial (.+?) (?:\(match ([A-Za-z0-9]+)/(.*?)\) )?` + sourceDetail + ` --> (\S+) error: (.*)$`)
)

// Line takes one message of mihomo's log; other messages are ignored.
func (r *Recorder) Line(message string) {
	if !r.Recording() || !strings.HasPrefix(message, "[") {
		return
	}
	if m := opened.FindStringSubmatch(message); m != nil {
		chain := m[5] + m[6] + m[7]
		group, node := splitChain(chain)
		r.add(m[1], m[2], m[3], m[4], group, node, true, "")
		return
	}
	if m := failed.FindStringSubmatch(message); m != nil {
		rule := m[3]
		if m[4] != "" {
			rule += "(" + m[4] + ")"
		}
		group, node := "", m[2]
		if leaf := r.leaf(m[2]); leaf != m[2] {
			group, node = m[2], leaf
		}
		r.add(m[1], m[5], m[6], rule, group, node, false, Kind(m[7]))
	}
}

func (r *Recorder) leaf(name string) string {
	if r.Leaf == nil {
		return name
	}
	if leaf := r.Leaf(name); leaf != "" {
		return leaf
	}
	return name
}

// "Group[Node]" or a single name.
func splitChain(chain string) (string, string) {
	if strings.HasSuffix(chain, "]") {
		if at := strings.Index(chain, "["); at > 0 {
			return chain[:at], chain[at+1 : len(chain)-1]
		}
	}
	return "", chain
}

func routeOf(node string) string {
	switch {
	case node == "DIRECT":
		return "direct"
	case strings.HasPrefix(node, "REJECT"):
		return "reject"
	default:
		return "proxy"
	}
}

// Kind is a dial error as one of a few words.
func Kind(text string) string {
	lower := strings.ToLower(text)
	for _, kind := range []struct{ word, name string }{
		{"dns", "dns"}, {"no such host", "dns"}, {"resolve", "dns"}, {"x509", "tls"}, {"certificate", "tls"}, {"tls", "tls"},
		{"timeout", "timeout"}, {"deadline", "timeout"}, {"refused", "refused"}, {"reset", "reset"}, {"unreachable", "unreachable"}, {"no route", "unreachable"},
		{"eof", "closed"}, {"closed", "closed"},
	} {
		if strings.Contains(lower, kind.word) {
			return kind.name
		}
	}
	return "other"
}

func (r *Recorder) add(network, source, target, rule, group, node string, ok bool, errorKind string) {
	host, portText, err := net.SplitHostPort(target)
	if err != nil || host == "" || host == "<nil>" {
		return
	}
	port, err := strconv.Atoi(portText)
	if err != nil {
		return
	}
	now := r.Now()
	r.mu.Lock()
	defer r.mu.Unlock()
	uid, found := r.source[source]
	if !found {
		uid = -1
	}
	entry := Entry{T: now.UnixMilli(), Last: now.UnixMilli(), UID: uid, Host: strings.ToLower(host), Port: port, Net: strings.ToLower(network), Rule: rule,
		Route: routeOf(node), Group: group, Node: node, OK: ok, Error: errorKind, N: 1}
	attempt := network + " " + source + " " + target
	r.flush(now)
	if ok {
		delete(r.failed, attempt) // a retry got through: the earlier failure is not a failed connection
		r.keep(entry)
	} else if _, waiting := r.failed[attempt]; !waiting {
		r.failed[attempt] = &pending{entry: entry, at: now}
	}
}

// Keeps the failures that no retry has turned into a success. Called with the lock held.
func (r *Recorder) flush(now time.Time) {
	for key, waiting := range r.failed {
		if now.Sub(waiting.at) >= retryWait {
			delete(r.failed, key)
			r.keep(waiting.entry)
		}
	}
}

func (r *Recorder) keep(entry Entry) {
	key := strings.Join([]string{strconv.Itoa(entry.UID), entry.Host, strconv.Itoa(entry.Port), entry.Net, entry.Rule, entry.Group, entry.Node, strconv.FormatBool(entry.OK), entry.Error}, "\x00")
	if old := r.index[key]; old != nil && entry.T-old.Last <= Window.Milliseconds() {
		old.Last = entry.Last
		old.N++
		return
	}
	copied := entry
	r.entries = append(r.entries, &copied)
	r.index[key] = &copied
	if len(r.entries) > MaxEntries {
		r.entries = r.entries[len(r.entries)-MaxEntries:]
	}
}

// Take gives the entries held, oldest first, and forgets them. With `all` the failures that still wait for a retry are given too (the core is ending).
func (r *Recorder) Take(all bool) []Entry {
	r.mu.Lock()
	defer r.mu.Unlock()
	now := r.Now()
	if all {
		now = now.Add(retryWait)
	}
	r.flush(now)
	out := make([]Entry, 0, len(r.entries))
	for _, entry := range r.entries {
		out = append(out, *entry)
	}
	r.entries, r.index = nil, map[string]*Entry{}
	return out
}

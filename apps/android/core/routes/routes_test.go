package routes

import (
	"testing"
	"time"
)

func newAt(at *time.Time) *Recorder {
	r := New()
	r.Now = func() time.Time { return *at }
	return r
}

func TestOpenedLines(t *testing.T) {
	at := time.Unix(1000, 0)
	r := newAt(&at)
	r.Source("172.19.0.1:1000", 10123)
	r.Line("[TCP] 172.19.0.1:1000 --> Api.Example.com:443 match DomainSuffix(example.com) using PROXY[HK 1]")
	r.Line("[UDP] 172.19.0.1:2000(app) --> 203.0.113.9:53 match Match using DIRECT")
	r.Line("[TCP] 172.19.0.1:3000 --> a.test:80 using GLOBAL[n]")
	r.Line("[TCP] 172.19.0.1:4000 --> [2001:db8::1]:443 doesn't match any rule using REJECT")
	r.Line("[DNS] resolve x error: y")
	got := r.Take(false)
	if len(got) != 4 {
		t.Fatalf("%d entries: %+v", len(got), got)
	}
	want := Entry{T: 1_000_000, Last: 1_000_000, UID: 10123, Host: "api.example.com", Port: 443, Net: "tcp", Rule: "DomainSuffix(example.com)", Route: "proxy", Group: "PROXY", Node: "HK 1", OK: true, N: 1}
	if got[0] != want {
		t.Fatalf("got %+v", got[0])
	}
	if got[1].Route != "direct" || got[1].Rule != "Match" || got[1].UID != -1 || got[2].Group != "GLOBAL" || got[3].Route != "reject" || got[3].Host != "2001:db8::1" {
		t.Fatalf("got %+v", got)
	}
	if len(r.Take(false)) != 0 {
		t.Fatal("taken entries are gone")
	}
}

func TestFailuresAndMerging(t *testing.T) {
	at := time.Unix(1000, 0)
	r := newAt(&at)
	r.Leaf = func(name string) string { return map[string]string{"PROXY": "HK 1"}[name] }
	fail := "[TCP] dial PROXY (match GeoIP/cn) 172.19.0.1:1000 --> a.test:443 error: dial tcp 198.51.100.7:8388: i/o timeout"
	r.Line(fail)
	r.Line(fail) // a retry
	if len(r.Take(false)) != 0 {
		t.Fatal("a failure waits for the retries")
	}
	at = at.Add(7 * time.Second)
	got := r.Take(false)
	if len(got) != 1 || got[0].OK || got[0].Error != "timeout" || got[0].Group != "PROXY" || got[0].Node != "HK 1" || got[0].N != 1 || got[0].Rule != "GeoIP(cn)" {
		t.Fatalf("got %+v", got)
	}
	// a success of a retry takes the failure away
	r.Line("[TCP] dial DIRECT 172.19.0.1:2000 --> b.test:443 error: connection refused")
	r.Line("[TCP] 172.19.0.1:2000 --> b.test:443 match Match using DIRECT")
	at = at.Add(10 * time.Second)
	got = r.Take(false)
	if len(got) != 1 || !got[0].OK {
		t.Fatalf("got %+v", got)
	}
	// repeats of one app, host and route within the window are one entry
	for i := 0; i < 3; i++ {
		r.Line("[TCP] 172.19.0.1:" + string(rune('5'+i)) + "000 --> c.test:443 match Match using DIRECT")
		at = at.Add(20 * time.Second)
	}
	at = at.Add(2 * Window)
	r.Line("[TCP] 172.19.0.1:9000 --> c.test:443 match Match using DIRECT")
	got = r.Take(false)
	if len(got) != 2 || got[0].N != 3 || got[1].N != 1 || got[0].Last-got[0].T != 40_000 {
		t.Fatalf("got %+v", got)
	}
	r.Line("[TCP] dial DIRECT 172.19.0.1:1 --> d.test:443 error: dns resolve failed: context deadline exceeded")
	got = r.Take(true)
	if len(got) != 1 || got[0].Error != "dns" || got[0].Route != "direct" {
		t.Fatalf("got %+v", got)
	}
}

func TestOffForgets(t *testing.T) {
	r := New()
	r.Line("[TCP] 172.19.0.1:1 --> a.test:443 match Match using DIRECT")
	r.Record(false)
	r.Line("[TCP] 172.19.0.1:2 --> a.test:443 match Match using DIRECT")
	r.Source("x", 1)
	if r.Seen("x") || len(r.Take(true)) != 0 {
		t.Fatal("off holds nothing")
	}
}

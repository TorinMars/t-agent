package mesh

import (
	"net/netip"
	"testing"
	"time"

	"golang.org/x/net/icmp"
	"golang.org/x/net/ipv4"
)

// A reply that is already there when the read starts must be picked up: a busy machine can delay the
// reader past the arrival of the reply.
func TestPingReadsReplyThatCameBeforeTheRead(t *testing.T) {
	_, client := pair(t, nil, nil)
	target := netip.MustParseAddr("10.8.8.10")
	pingUntilAnswered(t, client, target) // the WireGuard handshake is done after this
	client.beforePingRead = func() { time.Sleep(500 * time.Millisecond) }
	// The limit is generous: under the race detector on a loaded machine a reply can take seconds.
	rtts, err := client.Ping(target, 3, stepLimit)
	if err != nil || len(rtts) != 3 {
		t.Fatalf("ping: %v %v", rtts, err)
	}
	for i, rtt := range rtts {
		if rtt == 0 {
			t.Errorf("echo %d reported lost: %v", i+1, rtts)
		}
	}
}

func TestPingCountsOnlyTheReplyOfItsOwnEcho(t *testing.T) {
	reply := func(typ ipv4.ICMPType, id, seq int) []byte {
		b, err := (&icmp.Message{Type: typ, Body: &icmp.Echo{ID: id, Seq: seq, Data: pingData}}).Marshal(nil)
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	if !isEchoReply(reply(ipv4.ICMPTypeEchoReply, 7, 2), 7, 2) {
		t.Error("the echo's own reply was not taken")
	}
	for name, packet := range map[string][]byte{
		"an earlier echo":    reply(ipv4.ICMPTypeEchoReply, 7, 1),
		"another identifier": reply(ipv4.ICMPTypeEchoReply, 8, 2),
		"not a reply":        reply(ipv4.ICMPTypeEcho, 7, 2),
	} {
		if isEchoReply(packet, 7, 2) {
			t.Errorf("counted the reply of %s", name)
		}
	}
}

func TestPingUnreachableAddressIsLostAfterTheTimeout(t *testing.T) {
	_, client := pair(t, nil, nil)
	const timeout = 500 * time.Millisecond
	start := time.Now()
	rtts, err := client.Ping(netip.MustParseAddr("10.8.8.99"), 2, timeout)
	took := time.Since(start)
	if err != nil || len(rtts) != 2 || rtts[0] != 0 || rtts[1] != 0 {
		t.Fatalf("ping: %v %v", rtts, err)
	}
	if took < 2*timeout || took > stepLimit {
		t.Fatalf("took %v", took)
	}
}

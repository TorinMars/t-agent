package mesh

import (
	"fmt"
	"reflect"
	"sync"
	"unsafe"

	"golang.zx2c4.com/wireguard/tun"
	"gvisor.dev/gvisor/pkg/tcpip/link/channel"
)

// gatedTun keeps the netstack device's Close apart from its own send of outbound packets.
//
// The fault it fixes, in golang.zx2c4.com/wireguard/tun/netstack: the stack calls netTun.WriteNotify
// on whatever goroutine sends a packet, and WriteNotify sends it into an unbuffered channel. Close
// removes the notification and then closes that channel, but it does not wait for calls that are
// already running (nor does the queue of gVisor, which notifies from a copy of its list). A send on the
// closed channel is a panic. So the gate takes the device's place as the notification target, and
// Close waits for the running calls before it closes the device.
//
// The order of Close:
//  1. closed is set under the write lock. Getting the lock waits until no WriteNotify is inside the
//     device; whoever reads the device (WireGuard, or the split device) keeps reading until the
//     device is closed, so a blocked send always finishes.
//  2. Every later WriteNotify returns at once. Its packet stays in the endpoint's queue, which never
//     blocks the sender and is drained by Close.
//  3. The device is closed. Nothing sends on its channel any more. What the stack would still send
//     while it closes is not delivered: the member is going away.
type gatedTun struct {
	tun.Device
	notify channel.Notification // the netstack device itself

	mu     sync.RWMutex
	closed bool
}

// gateNetTun puts the gate between the stack of a netstack device and the device. It must run before
// the first packet is sent. Like stackOf it reads private fields, pinned by go.sum and by TestGateNetTun.
func gateNetTun(dev tun.Device) (*gatedTun, error) {
	notify, ok := dev.(channel.Notification)
	v := reflect.ValueOf(dev)
	if !ok || v.Kind() != reflect.Pointer || v.Elem().Kind() != reflect.Struct {
		return nil, fmt.Errorf("netstack device has an unexpected type (wireguard module changed)")
	}
	ep, epOK := privateField(v.Elem(), "ep").(*channel.Endpoint)
	handle, handleOK := privateField(v.Elem(), "notifyHandle").(*channel.NotificationHandle)
	if !epOK || ep == nil || !handleOK || handle == nil {
		return nil, fmt.Errorf("netstack device has no endpoint or notification handle (wireguard module changed)")
	}
	g := &gatedTun{Device: dev, notify: notify}
	ep.RemoveNotify(handle)
	ep.AddNotify(g)
	return g, nil
}

// privateField returns the value of an unexported field of an addressable struct, nil when there is none.
func privateField(s reflect.Value, name string) any {
	f := s.FieldByName(name)
	if !f.IsValid() {
		return nil
	}
	return reflect.NewAt(f.Type(), unsafe.Pointer(f.UnsafeAddr())).Elem().Interface()
}

// WriteNotify implements channel.Notification.
func (g *gatedTun) WriteNotify() {
	g.mu.RLock()
	defer g.mu.RUnlock()
	if !g.closed {
		g.notify.WriteNotify()
	}
}

// Close closes the device once, after the last running WriteNotify.
func (g *gatedTun) Close() error {
	g.mu.Lock()
	closed := g.closed
	g.closed = true
	g.mu.Unlock()
	if closed {
		return nil
	}
	return g.Device.Close()
}

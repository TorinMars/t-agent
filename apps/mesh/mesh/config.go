// Package mesh is the member side of T-Agent's private network: a userspace WireGuard
// member with its own network stack (no root, no tun device, no system routes).
// "The helper" in docs/design/private-network.md.
package mesh

import (
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"net/netip"
)

// Config is written by the engine as JSON. The private key is a secret: it is never logged.
type Config struct {
	PrivateKey    string   `json:"privateKey"` // base64, 32 bytes
	Address       string   `json:"address"`    // this member's mesh address, e.g. 10.8.8.10
	MTU           int      `json:"mtu"`        // default 1280
	Hub           Hub      `json:"hub"`
	AllowedIPs    []string `json:"allowedIPs"`    // what may be sent to the hub, e.g. ["10.8.8.0/24"]
	Keepalive     int      `json:"keepalive"`     // seconds, 0 = off
	GatewayRoutes []string `json:"gatewayRoutes"` // networks this member dials on behalf of other members
	ProxyPort     int      `json:"proxyPort"`     // 127.0.0.1 mixed SOCKS5 / HTTP CONNECT proxy, 0 = off
	ControlSocket string   `json:"controlSocket"` // unix socket path, "" = none
	DenyPorts     []int    `json:"denyPorts"`     // inbound ports never forwarded to 127.0.0.1
	ListenPort    int      `json:"listenPort"`    // WireGuard UDP port; 0 = any (a member behind NAT needs none)

	// The member of a phone beside its VPN core ("Together with the T-Agent VPN" in docs/design/private-network.md).
	NoInbound     bool   `json:"noInbound"`     // no connection from another member is forwarded to this device; packets of use are counted (lastTraffic)
	Protect       string `json:"protect"`       // unix socket of the app that takes the WireGuard socket out of the phone's VPN, "" = none
	ProxyUser     string `json:"proxyUser"`     // the proxy asks for this name and password (SOCKS5 only), "" = none
	ProxyPassword string `json:"proxyPassword"` // a secret: never logged
}

type Hub struct {
	Endpoint  string `json:"endpoint"`  // ip:port (UDP); empty = the hub finds us first (tests)
	PublicKey string `json:"publicKey"` // base64
}

func b64key(s string) ([]byte, error) {
	b, err := base64.StdEncoding.DecodeString(s)
	if err != nil || len(b) != 32 {
		return nil, errors.New("not a 32 byte base64 key")
	}
	return b, nil
}

func (c *Config) Normalize() error {
	if c.MTU == 0 {
		c.MTU = 1280
	}
	if c.MTU < 576 || c.MTU > 1420 {
		return fmt.Errorf("mtu %d out of range", c.MTU)
	}
	if _, err := b64key(c.PrivateKey); err != nil {
		return fmt.Errorf("privateKey: %w", err)
	}
	if _, err := b64key(c.Hub.PublicKey); err != nil {
		return fmt.Errorf("hub.publicKey: %w", err)
	}
	if a, err := netip.ParseAddr(c.Address); err != nil || !a.Is4() {
		return fmt.Errorf("address %q is not an IPv4 address", c.Address)
	}
	if c.Hub.Endpoint != "" {
		if _, err := netip.ParseAddrPort(c.Hub.Endpoint); err != nil {
			return fmt.Errorf("hub.endpoint: %w", err)
		}
	}
	if len(c.AllowedIPs) == 0 {
		return errors.New("allowedIPs is empty")
	}
	for _, p := range c.AllowedIPs {
		if _, err := netip.ParsePrefix(p); err != nil {
			return fmt.Errorf("allowedIPs %q: %w", p, err)
		}
	}
	for _, p := range c.GatewayRoutes {
		pf, err := netip.ParsePrefix(p)
		if err != nil || !pf.Addr().Is4() {
			return fmt.Errorf("gatewayRoutes %q is not an IPv4 network", p)
		}
		if pf.Addr().IsLoopback() || pf.Addr().IsUnspecified() || pf.Addr().IsMulticast() || pf.Bits() < 8 {
			return fmt.Errorf("gatewayRoutes %q is not allowed", p)
		}
	}
	if c.Keepalive < 0 || c.Keepalive > 65535 {
		return errors.New("keepalive out of range")
	}
	if c.ProxyPort < 0 || c.ProxyPort > 65535 {
		return errors.New("proxyPort out of range")
	}
	if (c.ProxyUser == "") != (c.ProxyPassword == "") || len(c.ProxyUser) > 255 || len(c.ProxyPassword) > 255 {
		return errors.New("proxyUser and proxyPassword go together, at most 255 bytes each")
	}
	if c.NoInbound && len(c.GatewayRoutes) > 0 {
		return errors.New("a member without inbound connections cannot be a gateway")
	}
	return nil
}

func hexKey(b64 string) string {
	b, _ := b64key(b64)
	return hex.EncodeToString(b)
}

// ipc renders the WireGuard userspace configuration (key=value lines). It holds the private key: never log it.
func (c *Config) ipc() string {
	s := "private_key=" + hexKey(c.PrivateKey) + "\n"
	if c.ListenPort > 0 {
		s += fmt.Sprintf("listen_port=%d\n", c.ListenPort)
	}
	s += "replace_peers=true\n"
	s += "public_key=" + hexKey(c.Hub.PublicKey) + "\n"
	if c.Hub.Endpoint != "" {
		s += "endpoint=" + c.Hub.Endpoint + "\n"
	}
	s += "replace_allowed_ips=true\n"
	for _, p := range c.AllowedIPs {
		s += "allowed_ip=" + p + "\n"
	}
	s += fmt.Sprintf("persistent_keepalive_interval=%d\n", c.Keepalive)
	return s
}

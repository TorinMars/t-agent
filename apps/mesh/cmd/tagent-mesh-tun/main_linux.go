//go:build linux

// tagent-mesh-tun: the member of T-Agent's private network on the Android phone ("The phone as a member" and "Together with the T-Agent VPN" in
// docs/design/private-network.md). One program with two ways, both started as a process of its own by the app's fd launcher (docs/design/android-vpn.md):
//   - `-config <file> -tunfd <fd>`: on the tun device of the private network's own VPN; it moves packets between that device and WireGuard;
//   - `-config <file>`: beside the T-Agent VPN, without a tun device: its own network stack and a local SOCKS5 proxy (the member of a computer), to which
//     the VPN core sends the private network's addresses. The config names the app's protect socket; without it this way does not start.
//
// It answers questions on a unix socket and stops on SIGTERM or `stop`. The config holds the private key and the proxy's password: the app deletes the
// file once the control socket answers, and nothing here prints them.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"syscall"

	"golang.zx2c4.com/wireguard/tun"

	"tagent-mesh/mesh"
)

// member is what both ways give: what the control socket reports on, and how it ends.
type member interface {
	mesh.Source
	Close()
}

func start(cfg mesh.Config, tunFd int) (member, error) {
	if tunFd < 0 {
		if cfg.Protect == "" || !cfg.NoInbound || cfg.ProxyUser == "" || cfg.ProxyPort == 0 {
			return nil, fmt.Errorf("a member without a tun device needs protect, noInbound, proxyPort and proxyUser")
		}
		n, err := mesh.New(cfg)
		if err != nil {
			return nil, err
		}
		return n, nil
	}
	dev, _, err := tun.CreateUnmonitoredTUNFromFD(tunFd)
	if err != nil {
		return nil, fmt.Errorf("tun: %w", err)
	}
	n, err := mesh.NewOnTun(cfg, dev)
	if err != nil {
		return nil, err
	}
	return n, nil
}

func main() {
	cfgPath := flag.String("config", "", "config file (JSON, the same as tagent-mesh)")
	tunFd := flag.Int("tunfd", -1, "the tun file descriptor of the VpnService; without it the member runs beside the phone's VPN")
	flag.Parse()
	if *cfgPath == "" || (*tunFd >= 0 && *tunFd < 3) {
		fmt.Fprintln(os.Stderr, "usage: tagent-mesh-tun -config <file> [-tunfd <fd>]")
		os.Exit(2)
	}
	raw, err := os.ReadFile(*cfgPath)
	if err != nil {
		fmt.Fprintln(os.Stderr, "config:", err)
		os.Exit(2)
	}
	var cfg mesh.Config
	if err := json.Unmarshal(raw, &cfg); err != nil {
		fmt.Fprintln(os.Stderr, "config:", err)
		os.Exit(2)
	}
	n, err := start(cfg, *tunFd)
	if err != nil {
		fmt.Fprintln(os.Stderr, "start:", err)
		os.Exit(1)
	}
	defer n.Close()
	var stop <-chan struct{}
	if cfg.ControlSocket != "" {
		ctl, err := mesh.ListenControl(cfg.ControlSocket, n)
		if err != nil {
			fmt.Fprintln(os.Stderr, "control:", err)
			os.Exit(1)
		}
		defer func() { ctl.Close(); os.Remove(cfg.ControlSocket) }()
		stop = ctl.Stop
	}
	fmt.Println(`{"event":"up"}`)
	sig := make(chan os.Signal, 1)
	signal.Notify(sig, syscall.SIGINT, syscall.SIGTERM)
	select {
	case <-sig:
	case <-stop:
	}
}

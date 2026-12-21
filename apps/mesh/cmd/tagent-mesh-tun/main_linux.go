//go:build linux

// tagent-mesh-tun: the member of T-Agent's private network on the Android phone ("The phone as a member" in docs/design/private-network.md). The app's VpnService
// starts it as a process of its own with the tun file descriptor left open (the fd launcher of docs/design/android-vpn.md) and the configuration in a file; it moves
// packets between that tun device and WireGuard, answers status questions on a unix socket and stops on SIGTERM or `stop`. The config holds the private key: the
// app deletes the file once the control socket answers, and nothing here prints it.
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

func main() {
	cfgPath := flag.String("config", "", "config file (JSON, the same as tagent-mesh)")
	tunFd := flag.Int("tunfd", -1, "the tun file descriptor of the VpnService")
	flag.Parse()
	if *cfgPath == "" || *tunFd < 3 {
		fmt.Fprintln(os.Stderr, "usage: tagent-mesh-tun -config <file> -tunfd <fd>")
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
	dev, _, err := tun.CreateUnmonitoredTUNFromFD(*tunFd)
	if err != nil {
		fmt.Fprintln(os.Stderr, "tun:", err)
		os.Exit(1)
	}
	n, err := mesh.NewOnTun(cfg, dev)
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

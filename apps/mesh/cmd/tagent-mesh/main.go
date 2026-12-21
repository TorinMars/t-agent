// tagent-mesh: the member helper of T-Agent's private network. Reads its JSON config (a file
// argument, or stdin), runs without root, prints one JSON event per line on stdout and logs
// to stderr. The config holds the private key: it is never printed.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"syscall"
	"time"

	"tagent-mesh/mesh"
)

func main() {
	cfgPath := flag.String("config", "-", "config file, - for stdin")
	flag.Parse()
	var r io.Reader = os.Stdin
	if *cfgPath != "-" {
		f, err := os.Open(*cfgPath)
		if err != nil {
			fmt.Fprintln(os.Stderr, "config:", err)
			os.Exit(2)
		}
		defer f.Close()
		r = f
	}
	var cfg mesh.Config
	if err := json.NewDecoder(r).Decode(&cfg); err != nil {
		fmt.Fprintln(os.Stderr, "config:", err)
		os.Exit(2)
	}
	n, err := mesh.New(cfg)
	if err != nil {
		fmt.Fprintln(os.Stderr, "start:", err)
		os.Exit(1)
	}
	defer n.Close()
	var ctl *mesh.Control
	if cfg.ControlSocket != "" {
		if ctl, err = mesh.ListenControl(cfg.ControlSocket, n); err != nil {
			fmt.Fprintln(os.Stderr, "control:", err)
			os.Exit(1)
		}
		defer func() { ctl.Close(); os.Remove(cfg.ControlSocket) }()
	}
	enc := json.NewEncoder(os.Stdout)
	enc.Encode(map[string]any{"event": "up", "address": n.Self().String(), "proxy": n.ProxyAddr()})
	sig := make(chan os.Signal, 1)
	signal.Notify(sig, syscall.SIGINT, syscall.SIGTERM)
	var stop <-chan struct{}
	if ctl != nil {
		stop = ctl.Stop
	}
	t := time.NewTicker(10 * time.Second)
	defer t.Stop()
	for {
		select {
		case <-sig:
			return
		case <-stop:
			return
		case <-t.C:
			enc.Encode(map[string]any{"event": "status", "status": n.Status()})
		}
	}
}

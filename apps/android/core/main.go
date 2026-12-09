// tagent-core: the VPN core of the T-Agent Android app, with its HTTP/HTTPS capture ("The core" in docs/design/android-vpn.md).
//
// It is mihomo (github.com/metacubex/mihomo, GPL-3.0, used unmodified as a Go module at the pinned version of go.mod) plus the capture package ported from
// the owner's ClashMetaForAndroid fork (GPL-3.0). It runs as its own process like the official mihomo executable did, started by the app's launcher with the
// VpnService's tun descriptor; the app talks to it through mihomo's controller (127.0.0.1, a secret) and, for capture, through a unix socket.
//
//	tagent-core -d <home> -f <config.yaml> [-protect <socket>] [-control <socket>] [-uid <socket>] [-capture-dir <dir>] [-routing <json>]
//	tagent-core -v
//
// The tun of the config is opened here, not by mihomo, so that its connections go through the capture first (tunhook). Without -control the capture is
// never on and the core behaves like plain mihomo. With -protect every network socket the core opens is handed to the app to be taken out of the tunnel
// first (package protect), so the app itself can be one of the apps the VPN carries. Go's system roots are pointed at Android's CA store (package certs).
package main

import (
	"flag"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"syscall"

	"tagent-core/capture"
	"tagent-core/certs"
	"tagent-core/control"
	"tagent-core/protect"
	"tagent-core/tunhook"
	"tagent-core/uid"

	"github.com/metacubex/mihomo/config"
	C "github.com/metacubex/mihomo/constant"
	"github.com/metacubex/mihomo/hub"
	"github.com/metacubex/mihomo/hub/executor"
	"github.com/metacubex/mihomo/log"
)

// Version is set at build time (scripts/android-app/build-core.js).
var Version = "dev"

func main() {
	home := flag.String("d", "", "the core's folder (geo data, cache)")
	configFile := flag.String("f", "", "the config file")
	protectPath := flag.String("protect", "", "the unix socket of the app that takes the core's own sockets out of the tunnel (VpnService.protect)")
	controlPath := flag.String("control", "", "the unix socket of the capture commands")
	uidPath := flag.String("uid", "", "the unix socket of the app that tells the UID of a connection")
	captureDir := flag.String("capture-dir", "", "the folder of the capture CA and settings (app-private)")
	routing := flag.String("routing", "", `the routing of a tunnel widened for capture: {"mode":"AcceptSelected"|"DenySelected","uids":[...]}`)
	version := flag.Bool("v", false, "print the version")
	flag.Parse()
	if *version {
		fmt.Printf("tagent-core %s, mihomo %s, %s/%s, %s\n", Version, C.Version, runtime.GOOS, runtime.GOARCH, runtime.Version())
		return
	}
	if *home == "" || *configFile == "" {
		fmt.Fprintln(os.Stderr, "usage: tagent-core -d <home> -f <config.yaml> [-protect <socket>] [-control <socket>] [-uid <socket>] [-capture-dir <dir>] [-routing <json>]")
		os.Exit(2)
	}
	// Before anything uses TLS: Go reads the system roots once, and on Android they are only found through SSL_CERT_DIR ("The trust store" in
	// docs/design/android-vpn.md).
	certs.Install(log.Infoln, log.Warnln)
	// Before anything can open a socket: reading the config may already download the geo databases.
	protect.Install(*protectPath)
	if err := run(*home, *configFile, *controlPath, *uidPath, *captureDir, *routing); err != nil {
		log.Fatalln("%s", err.Error())
	}
}

func run(home, configFile, controlPath, uidPath, captureDir, routing string) error {
	home, _ = filepath.Abs(home)
	C.SetHomeDir(home)
	C.SetConfig(configFile)
	if err := config.Init(home); err != nil {
		return fmt.Errorf("initial configuration directory error: %w", err)
	}
	data, err := os.ReadFile(configFile)
	if err != nil {
		return fmt.Errorf("read config: %w", err)
	}
	cfg, err := executor.ParseWithBytes(data)
	if err != nil {
		return fmt.Errorf("parse config error: %w", err)
	}
	manager := capture.Default
	if captureDir != "" {
		if err := os.MkdirAll(captureDir, 0o700); err != nil {
			return err
		}
		manager.Init(captureDir)
	}
	if routing != "" {
		if answer := manager.Command("routing", routing); answer != `{"ok":true}` {
			return fmt.Errorf("routing: %s", answer)
		}
	}
	// The tun is opened below with the capturing tunnel, so mihomo itself does not open it.
	tun := cfg.General.Tun
	cfg.General.Tun.Enable = false
	hub.ApplyConfig(cfg)
	defer executor.Shutdown()

	if controlPath != "" {
		listener, err := control.Serve(controlPath, manager.Command)
		if err != nil {
			return fmt.Errorf("control socket: %w", err)
		}
		defer listener.Close()
	}
	if tun.Enable {
		closer, err := tunhook.Start(tun, manager, uid.New(uidPath))
		if err != nil {
			return fmt.Errorf("start TUN listening error: %w", err)
		}
		defer closer.Close()
		log.Infoln("[TUN] listening on fd %d with capture", tun.FileDescriptor)
	}

	signals := make(chan os.Signal, 1)
	signal.Notify(signals, syscall.SIGINT, syscall.SIGTERM)
	<-signals
	manager.Stop()
	return nil
}

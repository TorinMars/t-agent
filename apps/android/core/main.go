// tagent-core: the VPN core of the T-Agent Android app, with its HTTP/HTTPS capture ("The core" in docs/design/android-vpn.md).
//
// It is mihomo (github.com/metacubex/mihomo, GPL-3.0, used unmodified as a Go module at the pinned version of go.mod) plus the capture package ported from
// the owner's ClashMetaForAndroid fork (GPL-3.0). It runs as its own process like the official mihomo executable did, started by the app's launcher with the
// VpnService's tun descriptor; the app talks to it through mihomo's controller (127.0.0.1, a secret) and, for capture, through a unix socket.
//
//	tagent-core -d <home> -f <config.yaml> [-protect <socket> [-self-inside]] [-control <socket>] [-uid <socket>] [-capture-dir <dir>] [-routing <json>]
//	tagent-core -v
//
// The tun of the config is opened here, not by mihomo, so that its connections go through the capture first (tunhook). Without -control the capture is
// never on and the core behaves like plain mihomo. With -protect every network socket the core opens is handed to the app to be taken out of the tunnel
// first (package protect), so the app itself can be one of the apps the VPN carries; with -self-inside (the app is inside the tunnel) the core ends with
// protect.ExitCode when its protected connections get no answer, so that the app can start it again with itself outside. Go's system roots are pointed at
// Android's CA store (package certs).
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"syscall"
	"time"

	"tagent-core/capture"
	"tagent-core/certs"
	"tagent-core/control"
	"tagent-core/launch"
	"tagent-core/protect"
	"tagent-core/routes"
	"tagent-core/tunhook"
	"tagent-core/uid"

	"github.com/metacubex/mihomo/config"
	C "github.com/metacubex/mihomo/constant"
	"github.com/metacubex/mihomo/hub/executor"
	"github.com/metacubex/mihomo/log"
	"github.com/metacubex/mihomo/tunnel"
)

// Version is set at build time (scripts/android-app/build-core.js).
var Version = "dev"

func main() {
	home := flag.String("d", "", "the core's folder (geo data, cache)")
	configFile := flag.String("f", "", "the config file")
	protectPath := flag.String("protect", "", "the unix socket of the app that takes the core's own sockets out of the tunnel (VpnService.protect)")
	selfInside := flag.Bool("self-inside", false, "the app itself is inside the tunnel: end with protect's exit code when protected connections get no answer")
	controlPath := flag.String("control", "", "the unix socket of the capture commands")
	uidPath := flag.String("uid", "", "the unix socket of the app that tells the UID of a connection")
	captureDir := flag.String("capture-dir", "", "the folder of the capture CA and settings (app-private)")
	routing := flag.String("routing", "", `the routing of a tunnel widened for capture: {"mode":"AcceptSelected"|"DenySelected","uids":[...]}`)
	noRoutes := flag.Bool("no-routes", false, "do not record connections for the route log until the app asks")
	version := flag.Bool("v", false, "print the version")
	flag.Parse()
	if *version {
		fmt.Printf("tagent-core %s, mihomo %s, %s/%s, %s\n", Version, C.Version, runtime.GOOS, runtime.GOARCH, runtime.Version())
		return
	}
	if *home == "" || *configFile == "" {
		fmt.Fprintln(os.Stderr, "usage: tagent-core -d <home> -f <config.yaml> [-protect <socket> [-self-inside]] [-control <socket>] [-uid <socket>] [-capture-dir <dir>] [-routing <json>]")
		os.Exit(2)
	}
	// Before anything uses TLS: Go reads the system roots once, and on Android they are only found through SSL_CERT_DIR ("The trust store" in
	// docs/design/android-vpn.md).
	certs.Install(log.Infoln, log.Warnln)
	// Before anything can open a socket: reading the config may already download the geo databases. Its lines are written whatever the profile's log
	// level, because they are what the person sends when the VPN does not work ("The protect socket" in docs/design/android-vpn.md).
	protector := protect.Install(*protectPath, logLine("info"), logLine("warning"))
	if protector != nil && *selfInside {
		protector.OnFailing = func(reason string) {
			logLine("error")("%s", protector.Summary())
			os.Exit(protect.ExitCode)
		}
	}
	recorder := routes.New()
	if *noRoutes {
		recorder.Record(false)
	}
	err := run(*home, *configFile, *controlPath, *uidPath, *captureDir, *routing, recorder)
	if protector != nil {
		logLine("info")("%s", protector.Summary())
	}
	if err != nil {
		// A start that failed while protected connections got no answer (the geo download, typically) is the same case as above.
		if protector != nil && *selfInside && protector.Unanswered() {
			logLine("error")("%s", err.Error())
			logLine("error")("protect: the start failed while protected connections got no answer: T-Agent itself has to stay outside the tunnel on this phone")
			os.Exit(protect.ExitCode)
		}
		log.Fatalln("%s", err.Error())
	}
}

// logLine writes one line to the core's log in mihomo's format (logrus' text format), at any log level of the profile.
func logLine(level string) protect.Logger {
	return func(format string, args ...any) {
		fmt.Fprintf(os.Stdout, "time=\"%s\" level=%s msg=%s\n", time.Now().Format("2006-01-02T15:04:05.000000000Z07:00"), level, strconv.Quote(fmt.Sprintf(format, args...)))
	}
}

func run(home, configFile, controlPath, uidPath, captureDir, routing string, recorder *routes.Recorder) error {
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
	// The route log reads mihomo's log events; subscribed before the config is applied so that the first connections are not lost.
	recordRoutes(recorder)
	// mihomo's own hub.ApplyConfig, in an order without a data race on the log level (package launch).
	launch.Apply(cfg)
	defer executor.Shutdown()

	if controlPath != "" {
		listener, err := control.Serve(controlPath, routesCommand(recorder, manager.Command))
		if err != nil {
			return fmt.Errorf("control socket: %w", err)
		}
		defer listener.Close()
	}
	if tun.Enable {
		closer, err := tunhook.Start(tun, manager, uid.New(uidPath), recorder)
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

// recordRoutes feeds the recorder with mihomo's log events, and tells it the node a group is on.
func recordRoutes(recorder *routes.Recorder) {
	recorder.Leaf = func(name string) string {
		proxy, ok := tunnel.Proxies()[name]
		if !ok {
			return name
		}
		var adapter C.Proxy = proxy
		for i := 0; i < 8; i++ {
			next := adapter.Unwrap(&C.Metadata{}, false)
			if next == nil {
				break
			}
			adapter = next
		}
		return adapter.Name()
	}
	events := log.Subscribe()
	go func() {
		for event := range events {
			recorder.Line(event.Payload)
		}
	}()
}

// routesCommand answers the control socket's "routes": {"record":bool,"all":bool} in, {"ok":true,"entries":[...]} out (the entries are then forgotten).
// Every other command goes to the capture.
func routesCommand(recorder *routes.Recorder, next control.Handler) control.Handler {
	return func(command, payload string) string {
		if command != "routes" {
			return next(command, payload)
		}
		var ask struct {
			Record *bool `json:"record"`
			All    bool  `json:"all"`
		}
		if payload != "" && json.Unmarshal([]byte(payload), &ask) != nil {
			return `{"error":"bad payload"}`
		}
		if ask.Record != nil {
			recorder.Record(*ask.Record)
		}
		answer, err := json.Marshal(map[string]any{"ok": true, "entries": recorder.Take(ask.All)})
		if err != nil {
			return `{"error":"JSON encoding failed"}`
		}
		return string(answer)
	}
}

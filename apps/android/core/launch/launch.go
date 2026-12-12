// Package launch applies a parsed config at the start of the core the way mihomo's own `hub.ApplyConfig` does, in an order that has no data race ("Start order
// of the core" in docs/design/android-vpn.md).
//
// mihomo's `hub.ApplyConfig` starts the controller (`route.ReCreateServer`, one goroutine per listener) and then calls `executor.ApplyConfig`, whose first act is
// `log.SetLevel`. The goroutine of the controller logs ("RESTful API listening at") and so reads the log level, while the caller writes it: an unsynchronised
// access to one variable (found by `go test -race` on Linux amd64 in v2.261.0; the release build is not built with -race, but it is the same code).
// mihomo cannot be changed (it is used unmodified), and the controller must still start before the providers are loaded, because the app waits only a limited
// time for `GET /version` and a provider may be fetched while the config is applied.
//
// So `Apply` runs `executor.ApplyConfig` as mihomo does and starts the controller from a second goroutine only after the tunnel's status has left Suspend:
// `executor.ApplyConfig` stores Suspend right after `log.SetLevel` and Inner (`tunnel.OnInnerLoading`) before the providers are loaded, and an atomic store that
// is seen by a load is a happens-before edge, so the controller's goroutines start after the write. Nothing else of `hub.ApplyConfig` is left out: it is
// `applyRoute` (copied below from v1.19.34, with the same fields) and `executor.ApplyConfig(cfg, true)`.
package launch

import (
	"time"

	"github.com/metacubex/mihomo/config"
	"github.com/metacubex/mihomo/hub/executor"
	"github.com/metacubex/mihomo/hub/route"
	"github.com/metacubex/mihomo/log"
	"github.com/metacubex/mihomo/tunnel"
)

// Apply does what `hub.ApplyConfig(cfg)` does (the controller and everything `executor.ApplyConfig` sets up) and returns when both are done.
func Apply(cfg *config.Config) {
	// The status that `executor.ApplyConfig` changes after its `log.SetLevel`: Suspend first (set here too, so that a second call in one process starts from it), then Inner.
	tunnel.OnSuspend()
	controller := make(chan struct{})
	go func() {
		defer close(controller)
		for tunnel.Status() == tunnel.Suspend {
			time.Sleep(time.Millisecond)
		}
		applyRoute(cfg)
	}()
	executor.ApplyConfig(cfg, true)
	<-controller
}

// applyRoute is `hub.applyRoute` of mihomo v1.19.34 (unexported there): the controller on its listeners.
func applyRoute(cfg *config.Config) {
	if cfg.Controller.ExternalUI != "" {
		route.SetUIPath(cfg.Controller.ExternalUI)
	}
	route.ReCreateServer(&route.Config{
		Addr:           cfg.Controller.ExternalController,
		TLSAddr:        cfg.Controller.ExternalControllerTLS,
		UnixAddr:       cfg.Controller.ExternalControllerUnix,
		PipeAddr:       cfg.Controller.ExternalControllerPipe,
		RoutingMark:    cfg.Controller.ExternalControllerRoutingMark,
		Secret:         cfg.Controller.Secret,
		Certificate:    cfg.TLS.Certificate,
		PrivateKey:     cfg.TLS.PrivateKey,
		ClientAuthType: cfg.TLS.ClientAuthType,
		ClientAuthCert: cfg.TLS.ClientAuthCert,
		EchKey:         cfg.TLS.EchKey,
		DohServer:      cfg.Controller.ExternalDohServer,
		IsDebug:        cfg.General.LogLevel == log.DEBUG,
		Cors: route.Cors{
			AllowOrigins:        cfg.Controller.Cors.AllowOrigins,
			AllowPrivateNetwork: cfg.Controller.Cors.AllowPrivateNetwork,
		},
	})
}

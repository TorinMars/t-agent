// Package certs makes the core trust Android's own certificate store ("The trust store" in docs/design/android-vpn.md).
//
// The core is built for GOOS=linux, so Go looks for the system roots in /etc/ssl/... and /etc/pki/..., which do not exist on Android, and mihomo's
// embedded bundle (component/ca/ca-certificates.crt) is empty in the published module (mihomo's own CI fills it before its builds). Without this
// package the core trusts no certificate at all: the geo downloads, encrypted DNS, proxies that verify TLS, provider downloads and the capture's
// upstream check all fail with "x509: certificate signed by unknown authority".
//
// Go reads SSL_CERT_DIR (a colon-separated list of folders, every file of which is read as PEM) once, the first time anything needs the system
// roots (crypto/x509 loads them lazily behind a sync.Once). Install sets it at the start of main, before any connection is made.
package certs

import (
	"crypto/x509"
	"os"
	"strings"
)

// EnvDir is the variable Go's crypto/x509 reads on linux for the folders of trusted certificates.
const EnvDir = "SSL_CERT_DIR"

// AndroidDirs are the folders of Android's system CA store, in order: the updatable roots of the Conscrypt module (Android 14 and later) and the
// roots of the system image (every version). Their files are PEM followed by the `openssl x509 -text` output of the certificate; Go's PEM reader skips
// that text, and Go's own GOOS=android build reads the second folder the same way (crypto/x509/root_linux.go).
var AndroidDirs = []string{"/apex/com.android.conscrypt/cacerts", "/system/etc/security/cacerts"}

// Existing returns the folders of dirs that exist, in their order.
func Existing(dirs []string) []string {
	var out []string
	for _, dir := range dirs {
		if info, err := os.Stat(dir); err == nil && info.IsDir() {
			out = append(out, dir)
		}
	}
	return out
}

// Use sets SSL_CERT_DIR to the folders of dirs that exist, colon-separated, unless the environment already sets it (that value is kept).
// It returns the value in effect afterwards and whether this call set it.
func Use(dirs []string) (string, bool) {
	if value := os.Getenv(EnvDir); value != "" {
		return value, false
	}
	existing := Existing(dirs)
	if len(existing) == 0 {
		return "", false
	}
	value := strings.Join(existing, ":")
	if err := os.Setenv(EnvDir, value); err != nil {
		return "", false
	}
	return value, true
}

// Install points Go's system roots at Android's store (Use with AndroidDirs), loads them once, and tells through logf what the core trusts, or,
// when nothing was found, why TLS connections will fail. It must run before anything uses TLS: the roots are read only once per process.
func Install(info, warn func(format string, args ...any)) {
	value, _ := Use(AndroidDirs)
	pool, err := x509.SystemCertPool()
	report(value, pool, err, info, warn)
}

// report writes the one line of Install about the loaded system roots.
func report(value string, pool *x509.CertPool, err error, info, warn func(format string, args ...any)) {
	if err != nil || pool == nil || pool.Equal(x509.NewCertPool()) {
		reason := "the folders are empty or unreadable"
		if value == "" {
			reason = "none of " + strings.Join(AndroidDirs, ", ") + " exists"
		}
		if err != nil {
			reason = err.Error()
		}
		warn("certs: no system certificates found (%s=%q: %s); TLS connections that verify certificates will fail", EnvDir, value, reason)
		return
	}
	// Subjects is deprecated only for the platform verifiers of macOS and Windows; on linux it lists every loaded root.
	info("certs: trusting %d system certificates from %s=%q", len(pool.Subjects()), EnvDir, value) //nolint:staticcheck
}

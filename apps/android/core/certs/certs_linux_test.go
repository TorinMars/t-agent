//go:build linux

package certs

import (
	"crypto/x509"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The real path of the phone (the core is a GOOS=linux program): Go's own system pool, loaded through SSL_CERT_DIR, trusts the Android store's files.
// Go loads the system roots once per process, so this is the only test of the package that loads them.
func TestInstallMakesGoTrustTheFolders(t *testing.T) {
	dir := t.TempDir()
	c := newChain(t, "Store")
	if err := os.WriteFile(filepath.Join(dir, "1a2b3c4d.0"), androidFile(c, false), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv(EnvDir, dir)                                  // as Use sets it on the phone
	t.Setenv("SSL_CERT_FILE", filepath.Join(dir, "none")) // keep the host's /etc/ssl bundle out
	var infos, warns []string
	Install(func(f string, a ...any) { infos = append(infos, fmt.Sprintf(f, a...)) }, func(f string, a ...any) { warns = append(warns, fmt.Sprintf(f, a...)) })
	if len(warns) != 0 || len(infos) != 1 || !strings.Contains(infos[0], "trusting 1 system certificates") {
		t.Fatalf("infos %q warns %q", infos, warns)
	}
	pool, err := x509.SystemCertPool()
	if err != nil {
		t.Fatal(err)
	}
	if err := verify(pool, c.leaf); err != nil {
		t.Fatalf("system pool: %v", err)
	}
	// A nil Roots is what mihomo's zero-trust option and crypto/tls fall back to: the same system roots.
	if _, err := c.leaf.Verify(x509.VerifyOptions{DNSName: "example.test"}); err != nil {
		t.Fatalf("nil roots: %v", err)
	}
}

package certs

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"fmt"
	"math/big"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// chain is a CA and a server certificate it signed.
type chain struct {
	ca, leaf *x509.Certificate
	caPEM    []byte
}

func newChain(t *testing.T, name string) chain {
	t.Helper()
	caKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	caTmpl := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: name + " Root"}, NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour),
		IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign}
	caDER, err := x509.CreateCertificate(rand.Reader, caTmpl, caTmpl, &caKey.PublicKey, caKey)
	if err != nil {
		t.Fatal(err)
	}
	ca, _ := x509.ParseCertificate(caDER)
	leafKey, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	leafTmpl := &x509.Certificate{SerialNumber: big.NewInt(2), Subject: pkix.Name{CommonName: "example.test"}, DNSNames: []string{"example.test"},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour), KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
	leafDER, err := x509.CreateCertificate(rand.Reader, leafTmpl, ca, &leafKey.PublicKey, caKey)
	if err != nil {
		t.Fatal(err)
	}
	leaf, _ := x509.ParseCertificate(leafDER)
	return chain{ca: ca, leaf: leaf, caPEM: pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: caDER})}
}

// androidFile is a CA file as Android ships it in /system/etc/security/cacerts: the PEM block followed by the text of `openssl x509 -text
// -fingerprint` (textFirst puts the text before the block instead, as some older files have it).
func androidFile(c chain, textFirst bool) []byte {
	text := fmt.Sprintf("Certificate:\n    Data:\n        Version: 3 (0x2)\n        Serial Number: 1 (0x1)\n    Signature Algorithm: ecdsa-with-SHA256\n"+
		"        Issuer: CN=%s\n        Subject: CN=%s\n        Validity\n            Not Before: ...\n    X509v3 extensions:\n"+
		"        X509v3 Basic Constraints: critical\n            CA:TRUE\nSHA1 Fingerprint=AB:CD:EF:01:23\n", c.ca.Subject.CommonName, c.ca.Subject.CommonName)
	if textFirst {
		return append([]byte(text), c.caPEM...)
	}
	return append(append([]byte{}, c.caPEM...), text...)
}

// loadDirs reads folders the way Go's crypto/x509 reads SSL_CERT_DIR on linux (loadSystemRoots in root_unix.go): every file of every folder through
// AppendCertsFromPEM.
func loadDirs(t *testing.T, value string) *x509.CertPool {
	t.Helper()
	pool := x509.NewCertPool()
	for _, dir := range strings.Split(value, ":") {
		entries, err := os.ReadDir(dir)
		if err != nil {
			continue
		}
		for _, entry := range entries {
			if data, err := os.ReadFile(filepath.Join(dir, entry.Name())); err == nil {
				pool.AppendCertsFromPEM(data)
			}
		}
	}
	return pool
}

func verify(pool *x509.CertPool, leaf *x509.Certificate) error {
	_, err := leaf.Verify(x509.VerifyOptions{Roots: pool, DNSName: "example.test"})
	return err
}

func TestExistingKeepsOrderAndSkipsMissingAndFiles(t *testing.T) {
	base := t.TempDir()
	a, b := filepath.Join(base, "apex"), filepath.Join(base, "system")
	file := filepath.Join(base, "file")
	for _, dir := range []string{a, b} {
		if err := os.Mkdir(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(file, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	got := Existing([]string{a, filepath.Join(base, "missing"), file, b})
	if strings.Join(got, ":") != a+":"+b {
		t.Fatalf("Existing = %q", got)
	}
}

func TestUseSetsTheExistingFolders(t *testing.T) {
	t.Setenv(EnvDir, "")
	base := t.TempDir()
	a, b := filepath.Join(base, "apex"), filepath.Join(base, "system")
	os.Mkdir(a, 0o755)
	os.Mkdir(b, 0o755)
	value, set := Use([]string{a, filepath.Join(base, "missing"), b})
	if !set || value != a+":"+b || os.Getenv(EnvDir) != a+":"+b {
		t.Fatalf("Use = %q, %v; env %q", value, set, os.Getenv(EnvDir))
	}
}

func TestUseKeepsAValueTheEnvironmentSets(t *testing.T) {
	t.Setenv(EnvDir, "/from/the/environment")
	dir := t.TempDir()
	value, set := Use([]string{dir})
	if set || value != "/from/the/environment" || os.Getenv(EnvDir) != "/from/the/environment" {
		t.Fatalf("Use = %q, %v; env %q", value, set, os.Getenv(EnvDir))
	}
}

func TestUseSetsNothingWhenNoFolderExists(t *testing.T) {
	t.Setenv(EnvDir, "")
	base := t.TempDir()
	value, set := Use([]string{filepath.Join(base, "a"), filepath.Join(base, "b")})
	if set || value != "" || os.Getenv(EnvDir) != "" {
		t.Fatalf("Use = %q, %v; env %q", value, set, os.Getenv(EnvDir))
	}
}

func TestAndroidStoreFilesVerifyAChainTheyRoot(t *testing.T) {
	t.Setenv(EnvDir, "")
	base := t.TempDir()
	apex, system := filepath.Join(base, "apex"), filepath.Join(base, "system")
	os.Mkdir(apex, 0o755)
	os.Mkdir(system, 0o755)
	updated, image, other := newChain(t, "Updated"), newChain(t, "Image"), newChain(t, "Unknown")
	os.WriteFile(filepath.Join(apex, "1a2b3c4d.0"), androidFile(updated, false), 0o644)
	os.WriteFile(filepath.Join(system, "5e6f7a8b.0"), androidFile(image, true), 0o644)
	os.WriteFile(filepath.Join(system, "README"), []byte("not a certificate\n"), 0o644)

	value, set := Use([]string{apex, system})
	if !set {
		t.Fatal("not set")
	}
	pool := loadDirs(t, value)
	if err := verify(pool, updated.leaf); err != nil {
		t.Fatalf("a root of the first folder: %v", err)
	}
	if err := verify(pool, image.leaf); err != nil {
		t.Fatalf("a root of the second folder (text before the PEM block): %v", err)
	}
	if err := verify(pool, other.leaf); err == nil {
		t.Fatal("a chain of a root that is not in the store was trusted")
	}
}

func TestReportSaysWhyNothingIsTrusted(t *testing.T) {
	var infos, warns []string
	info := func(format string, args ...any) { infos = append(infos, fmt.Sprintf(format, args...)) }
	warn := func(format string, args ...any) { warns = append(warns, fmt.Sprintf(format, args...)) }

	report("", x509.NewCertPool(), nil, info, warn)
	if len(warns) != 1 || !strings.Contains(warns[0], "no system certificates found") || !strings.Contains(warns[0], "exists") {
		t.Fatalf("empty, no folder: %q", warns)
	}
	report("/a:/b", x509.NewCertPool(), nil, info, warn)
	if len(warns) != 2 || !strings.Contains(warns[1], "no system certificates found") || !strings.Contains(warns[1], `"/a:/b"`) {
		t.Fatalf("empty folders: %q", warns)
	}
	report("/a", nil, errors.New("permission denied"), info, warn)
	if len(warns) != 3 || !strings.Contains(warns[2], "permission denied") {
		t.Fatalf("error: %q", warns)
	}
	pool := x509.NewCertPool()
	pool.AddCert(newChain(t, "One").ca)
	report("/a", pool, nil, info, warn)
	if len(warns) != 3 || len(infos) != 1 || !strings.Contains(infos[0], "trusting 1 system certificates") {
		t.Fatalf("one root: infos %q warns %q", infos, warns)
	}
}

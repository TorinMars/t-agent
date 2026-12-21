//go:build !linux

// The tun member runs on the phone (Linux) only; this keeps `go vet ./...` and the macOS builds of the module working.
package main

import (
	"fmt"
	"os"
)

func main() {
	fmt.Fprintln(os.Stderr, "tagent-mesh-tun runs on Android (linux) only")
	os.Exit(2)
}

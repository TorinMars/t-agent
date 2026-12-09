// Package capture implements opt-in, local HTTP inspection for the Android VPN.
package capture

import (
	"errors"
	"fmt"
	"net"
	"regexp"
	"strings"
)

type Config struct {
	Enabled     bool     `json:"enabled"`
	HTTPS       bool     `json:"https"`
	TLS12Only   bool     `json:"tls12Only"`
	Domains     []string `json:"domains"`
	Paths       []string `json:"paths"`
	Packages    []string `json:"packages"`
	UIDs        []int    `json:"uids"`
	pathRegexps map[string]*regexp.Regexp
}

func (c *Config) Validate() error {
	if len(c.Domains) > 100 || len(c.Paths) > 100 || len(c.Packages) > 100 || len(c.UIDs) > 100 {
		return errors.New("Each allowlist takes at most 100 entries")
	}
	for i, s := range c.Domains {
		s = strings.ToLower(strings.TrimSuffix(strings.TrimSpace(s), "."))
		base := strings.TrimPrefix(s, "*.")
		if len(base) == 0 || len(base) > 253 || strings.ContainsAny(base, "/*:?#@ \\\r\n") {
			return fmt.Errorf("Invalid domain: %s", s)
		}
		for _, label := range strings.Split(base, ".") {
			if len(label) == 0 || len(label) > 63 || strings.HasPrefix(label, "-") || strings.HasSuffix(label, "-") {
				return fmt.Errorf("Invalid domain: %s", s)
			}
			for _, ch := range label {
				if !(ch >= 'a' && ch <= 'z' || ch >= '0' && ch <= '9' || ch == '-') {
					return errors.New("Write domains in ASCII (Punycode)")
				}
			}
		}
		c.Domains[i] = s
	}
	c.pathRegexps = make(map[string]*regexp.Regexp)
	for i, s := range c.Paths {
		s = strings.TrimSpace(s)
		if strings.HasPrefix(s, "re:") {
			pattern := strings.TrimPrefix(s, "re:")
			if pattern == "" || len(s) > 2048 || strings.ContainsAny(s, "\r\n") {
				return fmt.Errorf("Invalid path regular expression: %s", s)
			}
			re, err := regexp.Compile(pattern)
			if err != nil {
				return fmt.Errorf("Invalid path regular expression %s: %w", s, err)
			}
			c.pathRegexps[s] = re
			c.Paths[i] = s
			continue
		}
		if !strings.HasPrefix(s, "/") || len(s) > 2048 || strings.ContainsAny(s, "?#\r\n") || strings.Contains(strings.TrimSuffix(s, "*"), "*") {
			return fmt.Errorf("Invalid path (a path, a path ending in *, or re:<regular expression>): %s", s)
		}
		c.Paths[i] = s
	}
	for _, uid := range c.UIDs {
		if uid < 0 {
			return errors.New("Invalid app UID")
		}
	}
	if len(c.Packages) > 0 && len(c.UIDs) == 0 {
		return errors.New("The selected apps are not available. Choose them again")
	}
	return nil
}

func hostname(s string) string {
	if h, _, err := net.SplitHostPort(s); err == nil {
		s = h
	}
	return strings.ToLower(strings.TrimSuffix(s, "."))
}
func (c Config) MatchDomain(host string) bool {
	host = hostname(host)
	if host == "" {
		return false
	}
	if len(c.Domains) == 0 {
		return true
	}
	for _, d := range c.Domains {
		if host == d {
			return true
		}
		if strings.HasPrefix(d, "*.") && strings.HasSuffix(host, d[1:]) && host != d[2:] {
			return true
		}
	}
	return false
}
func (c Config) MatchPath(path string) bool {
	if len(c.Paths) == 0 {
		return true
	}
	for _, p := range c.Paths {
		if strings.HasPrefix(p, "re:") {
			if re := c.pathRegexps[p]; re != nil && re.MatchString(path) {
				return true
			}
			continue
		}
		if p == path || strings.HasSuffix(p, "*") && strings.HasPrefix(path, strings.TrimSuffix(p, "*")) {
			return true
		}
	}
	return false
}
func (c Config) MatchUID(uid int) bool {
	if len(c.Packages) == 0 && len(c.UIDs) == 0 {
		return true
	}
	for _, u := range c.UIDs {
		if uid == u {
			return true
		}
	}
	return false
}

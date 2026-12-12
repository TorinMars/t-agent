// Package reload holds the test that proves how the VPN core takes a changed profile while it runs ("Applying a change" in docs/design/android-vpn.md): the app
// sends the new config to mihomo's own controller (`PUT /configs`) and the core keeps its tunnel, its controller and the choice of each group. There is no code
// here besides the test: the reload is mihomo's, used unmodified.
//
// What the test runs is what main.go runs at start (parse, `launch.Apply`, which is mihomo's `hub.ApplyConfig`) and what the controller does for `PUT /configs` (parse, `executor.ApplyConfig`
// without force). The tun of the real core is opened by main.go (tunhook), not by mihomo, so the config of a reload says `tun.enable: false`, as main.go does
// before its own `launch.Apply`: mihomo then opens no second tun on the descriptor (ReCreateTun of a disabled tun closes nothing and opens nothing).
package reload

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"tagent-core/launch"

	"github.com/metacubex/mihomo/config"
	C "github.com/metacubex/mihomo/constant"
	"github.com/metacubex/mihomo/hub/executor"
)

const secret = "0123456789abcdef"

func freePort(t *testing.T) int {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	return listener.Addr().(*net.TCPAddr).Port
}

// profile is a config like the app makes: a controller on a port with a secret, DNS on, the choice of a group stored, no listener, the tun off.
func profile(port int, names []string, rule string) string {
	var out strings.Builder
	fmt.Fprintf(&out, "external-controller: 127.0.0.1:%d\nsecret: %s\nallow-lan: false\nmode: rule\nlog-level: silent\nfind-process-mode: \"off\"\n", port, secret)
	out.WriteString("profile:\n  store-selected: true\ntun:\n  enable: false\n")
	out.WriteString("dns:\n  enable: true\n  enhanced-mode: fake-ip\n  fake-ip-range: 198.18.0.1/16\n  default-nameserver: [127.0.0.1]\n  nameserver: [127.0.0.1]\n")
	out.WriteString("proxies:\n")
	for index, name := range names {
		fmt.Fprintf(&out, "  - { name: %q, type: socks5, server: 127.0.0.1, port: %d }\n", name, 1+index)
	}
	out.WriteString("proxy-groups:\n  - { name: Proxy, type: select, proxies: [")
	out.WriteString(strings.Join(quoted(names), ", "))
	out.WriteString("] }\n")
	fmt.Fprintf(&out, "rules:\n  - DOMAIN-SUFFIX,%s,DIRECT\n  - MATCH,Proxy\n", rule)
	return out.String()
}

func quoted(names []string) []string {
	out := make([]string, len(names))
	for index, name := range names {
		out[index] = fmt.Sprintf("%q", name)
	}
	return out
}

type controller struct {
	t    *testing.T
	port int
}

func (c controller) call(method, path string, body any) (int, []byte) {
	c.t.Helper()
	var reader io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			c.t.Fatal(err)
		}
		reader = bytes.NewReader(data)
	}
	request, err := http.NewRequest(method, fmt.Sprintf("http://127.0.0.1:%d%s", c.port, path), reader)
	if err != nil {
		c.t.Fatal(err)
	}
	request.Header.Set("Authorization", "Bearer "+secret)
	answer, err := (&http.Client{Timeout: 30 * time.Second}).Do(request)
	if err != nil {
		c.t.Fatal(err)
	}
	defer answer.Body.Close()
	data, _ := io.ReadAll(answer.Body)
	return answer.StatusCode, data
}

// group reads a group of GET /proxies: its `now` and its members.
func (c controller) group(name string) (string, []string) {
	c.t.Helper()
	status, data := c.call("GET", "/proxies", nil)
	if status != 200 {
		c.t.Fatalf("GET /proxies: %d %s", status, data)
	}
	var all struct {
		Proxies map[string]struct {
			Now string   `json:"now"`
			All []string `json:"all"`
		} `json:"proxies"`
	}
	if err := json.Unmarshal(data, &all); err != nil {
		c.t.Fatal(err)
	}
	found, ok := all.Proxies[name]
	if !ok {
		c.t.Fatalf("no group %s in %s", name, data)
	}
	return found.Now, found.All
}

func (c controller) rules() int {
	c.t.Helper()
	status, data := c.call("GET", "/rules", nil)
	if status != 200 {
		c.t.Fatalf("GET /rules: %d %s", status, data)
	}
	var answer struct {
		Rules []json.RawMessage `json:"rules"`
	}
	if err := json.Unmarshal(data, &answer); err != nil {
		c.t.Fatal(err)
	}
	return len(answer.Rules)
}

func (c controller) reload(text string) int {
	c.t.Helper()
	status, _ := c.call("PUT", "/configs?force=false", map[string]string{"payload": text})
	return status
}

func TestReloadKeepsTheControllerAndTheChoiceOfAGroup(t *testing.T) {
	home := t.TempDir()
	C.SetHomeDir(home)
	C.SetConfig(filepath.Join(home, "config.yaml"))
	if err := config.Init(home); err != nil {
		t.Fatal(err)
	}
	port := freePort(t)
	// Start as main.go does (launch.Apply: mihomo's hub.ApplyConfig without its data race on the log level).
	cfg, err := executor.ParseWithBytes([]byte(profile(port, []string{"A", "B", "C"}, "a.example")))
	if err != nil {
		t.Fatal(err)
	}
	launch.Apply(cfg)
	defer executor.Shutdown()
	api := controller{t, port}
	deadline := time.Now().Add(10 * time.Second)
	for {
		if status, _ := api.call("GET", "/version", nil); status == 200 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the controller does not answer")
		}
		time.Sleep(50 * time.Millisecond)
	}
	if now, members := api.group("Proxy"); now != "A" || strings.Join(members, ",") != "A,B,C" {
		t.Fatalf("start: %s %v", now, members)
	}
	if got := api.rules(); got != 2 {
		t.Fatalf("rules at start: %d", got)
	}
	// The person chooses C.
	if status, data := api.call("PUT", "/proxies/Proxy", map[string]string{"name": "C"}); status != 204 {
		t.Fatalf("select: %d %s", status, data)
	}

	// 1. Another set of proxies (A gone, D new), another rule list: reloaded in place. The same controller answers (same port, same secret) and C is still chosen.
	if status := api.reload(profile(port, []string{"B", "C", "D"}, "b.example")); status != 204 {
		t.Fatalf("reload: %d", status)
	}
	now, members := api.group("Proxy")
	if strings.Join(members, ",") != "B,C,D" {
		t.Fatalf("members after the reload: %v", members)
	}
	if now != "C" {
		t.Fatalf("the choice of the group did not survive the reload: %s", now)
	}
	if status, _ := api.call("GET", "/proxies/A", nil); status != 404 {
		t.Fatalf("the removed proxy is still known: %d", status)
	}
	if status, _ := api.call("GET", "/proxies/D", nil); status != 200 {
		t.Fatalf("the new proxy is not known: %d", status)
	}
	if status, data := api.call("GET", "/rules", nil); status != 200 || !strings.Contains(string(data), "b.example") || strings.Contains(string(data), "a.example") {
		t.Fatalf("rules after the reload: %d %s", status, data)
	}
	// The mode and the tun stay as the config says.
	status, data := api.call("GET", "/configs", nil)
	if status != 200 || !strings.Contains(string(data), `"mode":"rule"`) {
		t.Fatalf("configs: %d %s", status, data)
	}
	var general struct {
		Tun struct {
			Enable bool `json:"enable"`
		} `json:"tun"`
	}
	if err := json.Unmarshal(data, &general); err != nil || general.Tun.Enable {
		t.Fatalf("mihomo opened a tun of its own after the reload: %s", data)
	}

	// 2. The chosen proxy is removed: the group falls back to its first member and keeps working.
	if status := api.reload(profile(port, []string{"B", "D"}, "b.example")); status != 204 {
		t.Fatalf("second reload: %d", status)
	}
	if now, members := api.group("Proxy"); now != "B" || strings.Join(members, ",") != "B,D" {
		t.Fatalf("after the choice was removed: %s %v", now, members)
	}

	// 3. A config that does not parse is refused before anything is applied: the running one stays.
	broken := strings.Replace(profile(port, []string{"B", "D"}, "c.example"), `proxies: ["B", "D"]`, `proxies: ["B", "gone"]`, 1)
	if status := api.reload(broken); status != 400 {
		t.Fatalf("a broken profile: %d", status)
	}
	if status := api.reload("proxies: [unclosed"); status != 400 {
		t.Fatalf("a text that is not YAML: %d", status)
	}
	if now, members := api.group("Proxy"); now != "B" || strings.Join(members, ",") != "B,D" {
		t.Fatalf("the running config changed after a refused one: %s %v", now, members)
	}
	if status, data := api.call("GET", "/rules", nil); status != 200 || strings.Contains(string(data), "c.example") {
		t.Fatalf("rules after a refused config: %d %s", status, data)
	}
}

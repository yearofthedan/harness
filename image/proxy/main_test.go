package main

import (
	"context"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stripe/smokescreen/pkg/smokescreen"
)

func TestMain(m *testing.M) {
	os.Setenv("HTTPS_PROXY", "http://127.0.0.1:1")
	os.Exit(m.Run())
}

type names struct {
	address string
	port    int
}

func (n names) LookupPort(context.Context, string, string) (int, error) { return n.port, nil }
func (n names) LookupIP(context.Context, string, string) ([]net.IP, error) {
	return []net.IP{net.ParseIP(n.address)}, nil
}

type machine struct {
	t       *testing.T
	proxy   string
	log     string
	granted map[string][]string
	dialled chan struct{}
}

func listen(t *testing.T) net.Listener {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close() })
	return listener
}

func start(t *testing.T, worker, address string) machine {
	upstream := listen(t)
	dir, err := os.MkdirTemp("", "harness-proxy-")
	if err != nil {
		t.Fatal(err)
	}
	m := machine{t: t, log: dir, granted: map[string][]string{}, dialled: make(chan struct{}, 1000)}
	go func() {
		for {
			conn, err := upstream.Accept()
			if err != nil {
				return
			}
			m.dialled <- struct{}{}
			go func() { io.Copy(conn, conn); conn.Close() }()
		}
	}()
	listener := listen(t)
	m.proxy = listener.Addr().String()
	r := rules{[]string{"registry.npmjs.org"}, func(name string) []string { return m.granted[name] }, newJournal(m.log)}
	config := proxy(listener, r, func(string) string { return worker })
	config.Log.SetOutput(io.Discard)
	config.Resolver = names{address, upstream.Addr().(*net.TCPAddr).Port}
	if address == "127.0.0.1" {
		config.AllowSelfConnections = true
		_, loopback, _ := net.ParseCIDR("127.0.0.0/8")
		config.AllowRanges = []smokescreen.RuleRange{{Net: *loopback}}
	}
	go serve(config)
	return m
}

func (m machine) dial() net.Conn {
	conn, err := net.Dial("tcp", m.proxy)
	if err != nil {
		m.t.Fatal(err)
	}
	conn.SetDeadline(time.Now().Add(5 * time.Second))
	return conn
}

func (m machine) ask(request string) string {
	conn := m.dial()
	defer conn.Close()
	fmt.Fprint(conn, request)
	var answer strings.Builder
	buffer := make([]byte, 4096)
	for sent := false; ; {
		n, err := conn.Read(buffer)
		answer.Write(buffer[:n])
		if err != nil || strings.HasSuffix(answer.String(), "ping") || strings.Contains(answer.String(), " 403 ") {
			return answer.String()
		}
		if !sent && strings.Contains(answer.String(), "\r\n\r\n") {
			fmt.Fprint(conn, "ping")
			sent = true
		}
	}
}

func (m machine) tunnel(target string, headers ...string) string {
	return m.ask("CONNECT " + target + " HTTP/1.1\r\nHost: " + target + "\r\n" + strings.Join(append(headers, ""), "\r\n") + "\r\n")
}

func (m machine) opens(target string) {
	m.t.Helper()
	if answer := m.tunnel(target); !strings.Contains(answer, " 200 ") || !strings.HasSuffix(answer, "ping") {
		m.t.Errorf("%s did not open: %q", target, answer)
	}
}

func (m machine) refuses(what, answer string) {
	m.t.Helper()
	if !strings.HasPrefix(answer, "HTTP/1.1 403 ") || len(m.dialled) > 0 {
		m.t.Errorf("%s: %d dialled, %q", what, len(m.dialled), answer)
	}
}

func (m machine) logged(file string) string {
	text, _ := os.ReadFile(filepath.Join(m.log, file))
	return string(text)
}

func TestAnyCallerReachesTheSharedHosts(t *testing.T) {
	start(t, "", "127.0.0.1").opens("registry.npmjs.org:443")
	start(t, "harness-warp-a", "127.0.0.1").opens("Registry.NPMJS.org.:443")
}

func TestAWorkerReachesItsOwnHostsUntilTheyAreTakenBack(t *testing.T) {
	m := start(t, "harness-warp-a", "127.0.0.1")
	m.refuses("before", m.tunnel("api.example.com:443"))
	m.granted["harness-warp-a"] = []string{"api.example.com"}
	m.opens("api.example.com:443")
	<-m.dialled
	delete(m.granted, "harness-warp-a")
	m.refuses("after", m.tunnel("api.example.com:443"))
}

func TestAnotherCallerIsRefusedThem(t *testing.T) {
	for _, worker := range []string{"harness-warp-b", ""} {
		m := start(t, worker, "127.0.0.1")
		m.granted["harness-warp-a"] = []string{"api.example.com"}
		m.refuses(worker, m.tunnel("api.example.com:443"))
	}
}

func TestOnlyHTTPSToTheExactNamePasses(t *testing.T) {
	m := start(t, "harness-warp-a", "127.0.0.1")
	for _, target := range []string{"registry.npmjs.org:80", "registry.npmjs.org:22", "x.registry.npmjs.org:443", "npmjs.org:443", "127.0.0.1:443", "[::1]:443"} {
		m.refuses(target, m.tunnel(target))
	}
	m.refuses("plain HTTP", m.ask("GET http://registry.npmjs.org/ HTTP/1.1\r\nHost: registry.npmjs.org\r\n\r\n"))
}

func TestAWorkerCannotNameAnotherProxy(t *testing.T) {
	m := start(t, "harness-warp-a", "127.0.0.1")
	for _, header := range []string{"X-Upstream-Https-Proxy: http://evil.example.com:3128", "x-upstream-https-proxy: %zz"} {
		m.refuses(header, m.tunnel("registry.npmjs.org:443", header))
	}
}

func TestAnAllowedNameAtAnAddressThatIsNotPublicIsRefused(t *testing.T) {
	for _, address := range []string{"10.1.2.3", "127.0.0.2", "169.254.169.254", "172.17.0.1", "192.168.5.2", "100.100.1.1", "0.0.0.0",
		"::1", "fd00::1", "fe80::1", "::ffff:192.168.5.2", "64:ff9b::a00:1"} {
		m := start(t, "harness-warp-a", address)
		m.refuses(address, m.tunnel("registry.npmjs.org:443"))
	}
}

func TestAWorkersFilesSayWhatItAskedForAndHowMuchPassed(t *testing.T) {
	m := start(t, "harness-warp-a", "127.0.0.1")
	for range 3 {
		m.tunnel("api.example.com:443")
	}
	m.opens("registry.npmjs.org:443")
	if refused := m.logged("harness-warp-a.refused.jsonl"); strings.Count(refused, "\n") != 1 || !strings.Contains(refused, `"host":"api.example.com"}`) {
		t.Errorf("refused: %q", refused)
	}
	if opened := m.logged("harness-warp-a.opened.jsonl"); !strings.Contains(opened, `"host":"registry.npmjs.org"}`) {
		t.Errorf("opened: %q", opened)
	}
	for range 100 {
		if strings.Contains(m.logged("harness-warp-a.closed.jsonl"), `"host":"registry.npmjs.org","sent":4,"received":4}`) {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Errorf("closed: %q", m.logged("harness-warp-a.closed.jsonl"))
}

func TestOneAddressHoldsAtMost128Connections(t *testing.T) {
	m := start(t, "harness-warp-a", "127.0.0.1")
	var held []net.Conn
	for range connectionsEach {
		held = append(held, m.dial())
	}
	if answer := m.tunnel("registry.npmjs.org:443"); answer != "" {
		t.Errorf("one more was answered: %q", answer)
	}
	for _, conn := range held {
		conn.Close()
	}
	time.Sleep(200 * time.Millisecond)
	for range connectionsEach + 10 {
		m.opens("registry.npmjs.org:443")
	}
}

func TestAJournalRecordsAHostAgainAfterAMinuteAndStartsANewFileWhenFull(t *testing.T) {
	j := newJournal(t.TempDir())
	now := time.UnixMilli(1_000_000)
	j.now, j.most = func() time.Time { return now }, 60
	for range 4 {
		j.asked("a", "refused", "one.com")
		j.asked("a", "refused", "one.com")
		now = now.Add(time.Minute)
	}
	read := func(name string) string { text, _ := os.ReadFile(filepath.Join(j.dir, name)); return string(text) }
	want := `{"at":1120000,"host":"one.com"}` + "\n" + `{"at":1180000,"host":"one.com"}` + "\n"
	if got := read("a.refused.jsonl"); got != want || strings.Count(read("a.refused.jsonl.1"), "\n") != 2 {
		t.Errorf("%q, then %q", read("a.refused.jsonl.1"), got)
	}
}

func TestAWorkerIsKnownByDockersNameForItsAddress(t *testing.T) {
	for name, want := range map[string]string{"harness-warp-a.harness.": "harness-warp-a", "harness-my.repo-a.harness": "harness-my.repo-a",
		"harness-proxy-a.other.": "", "a.harness.": "", "harness-../x.harness.": "", "harness-a.harness.evil.com.": ""} {
		if got := workerNamed([]string{name}); got != want {
			t.Errorf("%s: %q", name, got)
		}
	}
}

func TestACommentInTheAllowFileAllowsNothing(t *testing.T) {
	file := filepath.Join(t.TempDir(), "allow")
	os.WriteFile(file, []byte("# off for now: api.github.com\n\n  registry.npmjs.org \n"), 0o644)
	if got := lines(file); len(got) != 1 || got[0] != "registry.npmjs.org" {
		t.Errorf("%q", got)
	}
}

func TestOversizedNamesAndHeadersAreRefusedAndNotRemembered(t *testing.T) {
	m := start(t, "harness-warp-a", "127.0.0.1")
	m.refuses("a name of 254", m.tunnel(strings.Repeat("a.", 126)+"aa:443"))
	if answer := m.tunnel("registry.npmjs.org:443", "X-Long: "+strings.Repeat("a", 30_000)); strings.Contains(answer, " 200 ") || len(m.dialled) > 0 {
		t.Errorf("a long header: %q", answer)
	}
	if refused := m.logged("harness-warp-a.refused.jsonl"); refused != "" {
		t.Errorf("logged %d bytes", len(refused))
	}
}

func TestATunnelCarriesFarMoreThanAHeaderMay(t *testing.T) {
	m := start(t, "harness-warp-a", "127.0.0.1")
	conn := m.dial()
	defer conn.Close()
	fmt.Fprint(conn, "CONNECT registry.npmjs.org:443 HTTP/1.1\r\nHost: registry.npmjs.org:443\r\n\r\n")
	conn.Read(make([]byte, 4096))
	const size = 5 << 20
	go conn.Write(make([]byte, size))
	if n, err := io.CopyN(io.Discard, conn, size); err != nil {
		t.Errorf("%d bytes, then %v", n, err)
	}
}

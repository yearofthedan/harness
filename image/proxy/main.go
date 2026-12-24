package main

import (
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"regexp"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/sirupsen/logrus"
	"github.com/stripe/smokescreen/pkg/smokescreen"
	acl "github.com/stripe/smokescreen/pkg/smokescreen/acl/v1"
	"github.com/stripe/smokescreen/pkg/smokescreen/conntrack"
)

const (
	connectionsEach = 128
	headerBytes     = 16 << 10
	longestName     = 253
)

var workerName = regexp.MustCompile(`^(harness-[A-Za-z0-9_.-]+)\.harness\.?$`)

func workerAt(address string) string {
	names, _ := net.LookupAddr(address)
	return workerNamed(names)
}

func workerNamed(names []string) string {
	for _, name := range names {
		if found := workerName.FindStringSubmatch(name); found != nil {
			return found[1]
		}
	}
	return ""
}

func lines(file string) []string {
	text, _ := os.ReadFile(file)
	var found []string
	for line := range strings.Lines(string(text)) {
		if line = strings.TrimSpace(line); line != "" && !strings.HasPrefix(line, "#") {
			found = append(found, line)
		}
	}
	return found
}

func filesIn(dir string) []string {
	entries, _ := os.ReadDir(dir)
	var found []string
	for _, entry := range entries {
		found = append(found, entry.Name())
	}
	return found
}

type rules struct {
	allowed []string
	hostsOf func(worker string) []string
	journal *journal
}

func (r rules) Decide(args acl.DecideArgs) (acl.Decision, error) {
	deny := func(reason string) (acl.Decision, error) { return acl.Decision{Result: acl.Deny, Reason: reason}, nil }
	if _, port, _ := net.SplitHostPort(args.Req.Host); args.Req.Method != http.MethodConnect || port != "443" {
		return deny("only HTTPS goes through this proxy")
	}
	// workaround: Smokescreen v1.0.1 sends a request through any proxy this header names; remove when it can be told to ignore it
	if args.ConnectProxyHost != "" || args.Req.Header.Get("X-Upstream-Https-Proxy") != "" {
		return deny("a worker can't choose another proxy")
	}
	host := strings.TrimSuffix(args.Host, ".")
	if len(host) > longestName {
		return deny("the host name is too long")
	}
	if slices.Contains(r.allowed, host) || args.Service != "" && slices.Contains(r.hostsOf(args.Service), host) {
		r.journal.asked(args.Service, "opened", host)
		return acl.Decision{Result: acl.Allow, Reason: "allowed"}, nil
	}
	r.journal.asked(args.Service, "refused", host)
	return deny("not allowed for this harness worker")
}

type closes struct{ journal *journal }

func (closes) Levels() []logrus.Level { return []logrus.Level{logrus.InfoLevel} }

func (c closes) Fire(entry *logrus.Entry) error {
	if entry.Message != conntrack.CanonicalProxyConnClose {
		return nil
	}
	worker, _ := entry.Data[smokescreen.LogFieldRole].(string)
	target, _ := entry.Data[smokescreen.LogFieldRequestedHost].(string)
	sent, _ := entry.Data[conntrack.LogFieldBytesOut].(uint64)
	received, _ := entry.Data[conntrack.LogFieldBytesIn].(uint64)
	host, _, _ := net.SplitHostPort(target)
	c.journal.closed(worker, strings.ToLower(strings.TrimSuffix(host, ".")), sent, received)
	return nil
}

func proxy(listener net.Listener, r rules, worker func(address string) string) *smokescreen.Config {
	// workaround: Smokescreen v1.0.1 goes through a proxy its environment names, past its own address checks; remove when it can be told not to
	for _, name := range []string{"HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"} {
		os.Unsetenv(name)
	}
	config := smokescreen.NewConfig()
	config.Listener = &capped{Listener: listener, each: connectionsEach, held: map[string]int{}}
	config.IdleTimeout = 10 * time.Minute
	config.EgressACL = r
	config.AllowMissingRole = true
	config.RoleFromRequest = func(request *http.Request) (string, error) {
		address, _, _ := net.SplitHostPort(request.RemoteAddr)
		if name := worker(address); name != "" {
			return name, nil
		}
		return "", smokescreen.MissingRoleError("not a worker")
	}
	// workaround: Smokescreen v1.0.1 answers a refusal with 407, which clients take for a request to log in; remove when it answers 403
	config.RejectResponseHandlerWithCtx = func(_ *smokescreen.SmokescreenContext, response *http.Response) {
		if response.StatusCode == http.StatusProxyAuthRequired {
			response.StatusCode = http.StatusForbidden
			response.Status = "Refused by the harness proxy"
		}
	}
	config.Log.AddHook(closes{r.journal})
	return config
}

// workaround: Smokescreen v1.0.1 starts its own server without a limit on header size; remove when it has a setting for one
func serve(config *smokescreen.Config) error {
	if err := config.Validate(); err != nil {
		return err
	}
	if err := config.InitializeSelfConnectionDetection(); err != nil {
		return err
	}
	config.ShuttingDown.Store(false)
	handler := smokescreen.BuildProxy(config)
	config.ConnTracker = conntrack.NewTracker(config.IdleTimeout, config.MetricsClient, config.Log, config.ShuttingDown, nil)
	server := http.Server{Handler: handler, MaxHeaderBytes: headerBytes, ReadHeaderTimeout: 15 * time.Second, IdleTimeout: config.IdleTimeout}
	return server.Serve(config.Listener)
}

func main() {
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGTERM, syscall.SIGINT)
	go func() {
		<-stop
		os.Exit(0)
	}()

	listener, err := net.Listen("tcp", ":8888")
	if err != nil {
		log.Fatal(err)
	}
	hostsOf := func(worker string) []string { return filesIn("/reach/" + worker) }
	log.Fatal(serve(proxy(listener, rules{lines("/proxy/allow"), hostsOf, newJournal("/log")}, workerAt)))
}

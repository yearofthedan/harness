// The workers' only way out. Smokescreen tunnels HTTPS and dials public addresses only; the code here tells it which worker is
// asking and which hosts that worker may reach: those in /proxy/allow, which every worker may, and those in /reach/<container>.
// For each worker, /log/<container>.opened.jsonl has the allowed hosts it asked for, .refused.jsonl those it was refused, which the
// dashboard reads, and .closed.jsonl how much each finished connection carried.
package main

import (
	"log"
	"net"
	"net/http"
	"os"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/sirupsen/logrus"
	"github.com/stripe/smokescreen/pkg/smokescreen"
	acl "github.com/stripe/smokescreen/pkg/smokescreen/acl/v1"
	"github.com/stripe/smokescreen/pkg/smokescreen/conntrack"
)

const connectionsEach = 128

// Docker names a container's address after the container and its network, so a worker can't pass for another.
var workerName = regexp.MustCompile(`^(harness-[A-Za-z0-9_.-]+)\.harness\.?$`)

func workerAt(address string) string {
	names, _ := net.LookupAddr(address)
	for _, name := range names {
		if found := workerName.FindStringSubmatch(name); found != nil {
			return found[1]
		}
	}
	return ""
}

func lines(file string) []string {
	text, _ := os.ReadFile(file)
	return strings.Fields(string(text))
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
	// Smokescreen sends a request on through any proxy that this header names.
	if args.ConnectProxyHost != "" || args.Req.Header.Get("X-Upstream-Https-Proxy") != "" {
		return deny("a worker can't choose another proxy")
	}
	host := strings.TrimSuffix(args.Host, ".")
	if slices.Contains(r.allowed, host) || args.Service != "" && slices.Contains(r.hostsOf(args.Service), host) {
		r.journal.asked(args.Service, "opened", host)
		return acl.Decision{Result: acl.Allow, Reason: "allowed"}, nil
	}
	r.journal.asked(args.Service, "refused", host)
	return deny("not allowed for this harness worker")
}

// Smokescreen's log is where it says how much a connection carried.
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
	c.journal.closed(worker, host, sent, received)
	return nil
}

func proxy(listener net.Listener, r rules, worker func(address string) string) *smokescreen.Config {
	config := smokescreen.NewConfig()
	config.Listener = &capped{Listener: listener, each: connectionsEach, held: map[string]int{}}
	config.ReadHeaderTimeout = 15 * time.Second
	config.IdleTimeout = 10 * time.Minute
	config.ExitTimeout = 5 * time.Second
	config.EgressACL = r
	config.AllowMissingRole = true
	config.RoleFromRequest = func(request *http.Request) (string, error) {
		address, _, _ := net.SplitHostPort(request.RemoteAddr)
		if name := worker(address); name != "" {
			return name, nil
		}
		return "", smokescreen.MissingRoleError("not a worker")
	}
	// Smokescreen answers a refusal with 407, which clients take for a request to log in.
	config.RejectResponseHandlerWithCtx = func(_ *smokescreen.SmokescreenContext, response *http.Response) {
		if response.StatusCode == http.StatusProxyAuthRequired {
			response.StatusCode = http.StatusForbidden
			response.Status = "Host not allowed for this harness worker"
		}
	}
	config.Log.AddHook(closes{r.journal})
	return config
}

func main() {
	listener, err := net.Listen("tcp", ":8888")
	if err != nil {
		log.Fatal(err)
	}
	hostsOf := func(worker string) []string { return lines("/reach/" + worker) }
	smokescreen.StartWithConfig(proxy(listener, rules{lines("/proxy/allow"), hostsOf, newJournal("/log")}, workerAt), nil)
}

// tailnet-node gives one local app its own private HTTPS name on the person's
// tailnet (PANT-4789, docs/local-names.md section 9, ADR 0005).
//
// It is Tailscale's own library (tsnet) and nothing else: one device, one
// listener on port 443, every request passed to the front door's private Unix
// socket together with who is asking. It has no switch for Funnel, opens no
// port on this computer, and answers no other port of the tailnet address. (A
// userspace `tailscaled` does: it passes every port on to 127.0.0.1.)
//
// It reads one JSON line from stdin (config) and writes one JSON line per
// change of state to stdout. It ends when stdin closes, so it never outlives
// the front door that started it.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"strings"
	"time"

	"tailscale.com/client/local"
	"tailscale.com/tsnet"
)

type config struct {
	Name     string `json:"name"`     // the app's local name, asked for as the device name
	Dir      string `json:"dir"`      // private folder that keeps this device's identity
	Socket   string `json:"socket"`   // the front door's Unix socket
	AuthKey  string `json:"auth_key"` // optional; used only when the device is not signed in yet
	Control  string `json:"control"`  // another coordination server (tests)
	Insecure bool   `json:"insecure"` // plain HTTP on port 80 (tests: no certificates there)
}

type state struct {
	State   string `json:"state"` // starting | signed_out | needs_approval | needs_https | ready | error
	AuthURL string `json:"auth_url,omitempty"`
	Host    string `json:"host,omitempty"`
	Owner   string `json:"owner,omitempty"` // empty for a tagged device: it has no person
	Message string `json:"message,omitempty"`
}

var out = json.NewEncoder(os.Stdout)

func fail(message string, err error) {
	if err != nil {
		message += ": " + err.Error()
	}
	_ = out.Encode(state{State: "error", Message: message})
	os.Exit(1)
}

func main() {
	// The library reads keys and settings from TS_* variables. Only the config
	// line counts, so a stray variable never signs this device in somewhere.
	for _, kv := range os.Environ() {
		k, _, _ := strings.Cut(kv, "=")
		if strings.HasPrefix(k, "TS_") {
			os.Unsetenv(k)
		}
	}
	os.Setenv("TS_NO_LOGS_NO_SUPPORT", "true")

	in := bufio.NewReader(os.Stdin)
	line, err := in.ReadBytes('\n')
	if err != nil {
		fail("no config", err)
	}
	var c config
	if err := json.Unmarshal(line, &c); err != nil || c.Name == "" || c.Dir == "" || c.Socket == "" {
		fail("bad config", err)
	}
	ctx, stop := context.WithCancel(context.Background())
	go func() {
		_, _ = io.Copy(io.Discard, in)
		stop()
		time.AfterFunc(3*time.Second, func() { os.Exit(0) })
	}()

	s := &tsnet.Server{
		Dir: c.Dir, Hostname: c.Name, AuthKey: c.AuthKey, ControlURL: c.Control,
		Logf: func(string, ...any) {}, UserLogf: func(string, ...any) {},
	}
	defer s.Close()
	if err := s.Start(); err != nil {
		fail("could not start", err)
	}
	lc, err := s.LocalClient()
	if err != nil {
		fail("could not start", err)
	}
	ready, ok := waitReady(ctx, lc, c.Insecure)
	if !ok {
		return
	}
	var ln net.Listener
	scheme := "https"
	if c.Insecure {
		scheme = "http"
		ln, err = s.Listen("tcp", ":80")
	} else {
		ln, err = s.ListenTLS("tcp", ":443")
	}
	if err != nil {
		fail("could not listen", err)
	}
	srv := &http.Server{
		Handler:           handler(c.Name, scheme, c.Socket, whoIs(lc)),
		ReadHeaderTimeout: 20 * time.Second,
		ErrorLog:          log.New(io.Discard, "", 0),
	}
	_ = out.Encode(ready)
	go watch(ctx, lc, ready, c.Insecure, stop)
	go func() { <-ctx.Done(); srv.Close() }()
	if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) && ctx.Err() == nil {
		fail("stopped", err)
	}
}

// waitReady reports each change of state until the device is on the tailnet.
func waitReady(ctx context.Context, lc *local.Client, insecure bool) (state, bool) {
	var last state
	for {
		now := read(ctx, lc, insecure)
		if now.State == "ready" {
			return now, true
		}
		if now != last {
			_ = out.Encode(now)
			last = now
		}
		select {
		case <-ctx.Done():
			return state{}, false
		case <-time.After(500 * time.Millisecond):
		}
	}
}

func read(ctx context.Context, lc *local.Client, insecure bool) state {
	st, err := lc.Status(ctx)
	if err != nil {
		return state{State: "starting"}
	}
	switch st.BackendState {
	case "NeedsLogin":
		if st.AuthURL == "" {
			return state{State: "starting"}
		}
		return state{State: "signed_out", AuthURL: st.AuthURL}
	case "NeedsMachineAuth":
		return state{State: "needs_approval"}
	case "Running":
	default:
		return state{State: "starting"}
	}
	if st.Self == nil || st.Self.DNSName == "" {
		return state{State: "starting"}
	}
	if !insecure && len(st.CertDomains) == 0 {
		return state{State: "needs_https"}
	}
	r := state{State: "ready", Host: strings.ToLower(strings.TrimSuffix(st.Self.DNSName, "."))}
	if st.Self.Tags == nil || st.Self.Tags.Len() == 0 {
		r.Owner = strings.ToLower(st.User[st.Self.UserID].LoginName)
	}
	return r
}

// watch ends the process when the device is signed out, renamed or given to
// somebody else, so the front door starts over with the new facts.
func watch(ctx context.Context, lc *local.Client, was state, insecure bool, stop func()) {
	for {
		select {
		case <-ctx.Done():
			return
		case <-time.After(10 * time.Second):
		}
		now := read(ctx, lc, insecure)
		if now.State != "starting" && now != was {
			stop()
			return
		}
	}
}

type person struct{ login, name string }

// whoIs asks the tailnet who owns the device behind an address. A tagged
// device has no person, so it is nobody here.
func whoIs(lc *local.Client) func(context.Context, string) (person, bool) {
	return func(ctx context.Context, addr string) (person, bool) {
		w, err := lc.WhoIs(ctx, addr)
		if err != nil || w.Node == nil || w.UserProfile == nil || w.Node.IsTagged() || w.UserProfile.LoginName == "" {
			return person{}, false
		}
		return person{w.UserProfile.LoginName, w.UserProfile.DisplayName}, true
	}
}

// ours matches headers only we may set. Some servers read `_` as `-`.
func ours(header string) bool {
	h := strings.ReplaceAll(strings.ToLower(header), "_", "-")
	return strings.HasPrefix(h, "tailscale-") || strings.HasPrefix(h, "x-local-names-") ||
		strings.HasPrefix(h, "x-forwarded-") || h == "forwarded" || h == "x-real-ip"
}

func printable(s string) string {
	return strings.Map(func(r rune) rune {
		if r < 0x20 || r > 0x7e {
			return '?'
		}
		return r
	}, s)
}

func handler(name, scheme, socket string, who func(context.Context, string) (person, bool)) http.Handler {
	proxy := &httputil.ReverseProxy{
		FlushInterval: -1,
		ErrorLog:      log.New(io.Discard, "", 0),
		Transport: &http.Transport{
			DisableCompression: true,
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				var d net.Dialer
				return d.DialContext(ctx, "unix", socket)
			},
		},
		Rewrite: func(r *httputil.ProxyRequest) {
			r.SetURL(&url.URL{Scheme: "http", Host: "front-door"})
			r.Out.Host = r.In.Host
			for h := range r.Out.Header {
				if ours(h) {
					delete(r.Out.Header, h)
				}
			}
			p := r.In.Context().Value(personKey{}).(person)
			client, _, _ := net.SplitHostPort(r.In.RemoteAddr)
			r.Out.Header.Set("X-Local-Names-Node", name)
			r.Out.Header.Set("Tailscale-User-Login", printable(p.login))
			r.Out.Header.Set("Tailscale-User-Name", printable(p.name))
			r.Out.Header.Set("X-Forwarded-For", client)
			r.Out.Header.Set("X-Forwarded-Host", r.In.Host)
			r.Out.Header.Set("X-Forwarded-Proto", scheme)
		},
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		for h := range r.Header {
			if strings.HasPrefix(strings.ReplaceAll(strings.ToLower(h), "_", "-"), "tailscale-funnel") {
				http.Error(w, "This app is never open to the internet.", http.StatusForbidden)
				return
			}
		}
		p, ok := who(r.Context(), r.RemoteAddr)
		if !ok {
			http.Error(w, "This app only answers people signed in to its tailnet.", http.StatusForbidden)
			return
		}
		proxy.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), personKey{}, p)))
	})
}

type personKey struct{}

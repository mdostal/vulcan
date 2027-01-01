package main

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

// What the front door gets when `who` asks with `headers`.
func ask(t *testing.T, who person, known bool, headers http.Header) (int, http.Header, string) {
	t.Helper()
	dir, err := os.MkdirTemp("", "tn") // short: a socket's path has a limit
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	socket := filepath.Join(dir, "s")
	ln, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	var got http.Header
	var host string
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got, host = r.Header, r.Host
	})}
	go srv.Serve(ln)
	defer srv.Close()
	h := handler("widget", "https", socket, func(context.Context, string) (person, bool) { return who, known })
	r := httptest.NewRequest("GET", "https://widget.example.test/", nil)
	for k, v := range headers {
		r.Header[k] = v
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	_, _ = io.Copy(io.Discard, w.Result().Body)
	return w.Code, got, host
}

func TestTheVisitorCannotSayWhoTheyAre(t *testing.T) {
	code, got, host := ask(t, person{"alice@example.com", "Al\r\nX: é"}, true, http.Header{
		"Tailscale-User-Login": {"boss@example.com"},
		"Tailscale_user_login": {"boss@example.com"},
		"X-Local-Names-Proof":  {"made-up"},
		"X-Local-Names-Node":   {"other"},
		"X-Forwarded-For":      {"127.0.0.1"},
		"X-Kept":               {"yes"},
	})
	if code != 200 || host != "widget.example.test" {
		t.Fatalf("code %d, host %q", code, host)
	}
	for h, want := range map[string]string{
		"Tailscale-User-Login": "alice@example.com", "Tailscale-User-Name": "Al??X: ?",
		"X-Local-Names-Node": "widget", "X-Local-Names-Proof": "", "X-Forwarded-For": "192.0.2.1",
		"X-Forwarded-Proto": "https", "X-Kept": "yes",
	} {
		if got.Get(h) != want || len(got.Values(h)) > 1 {
			t.Errorf("%s = %q, want %q", h, got.Values(h), want)
		}
	}
	if _, there := got["Tailscale_user_login"]; there {
		t.Error("a login written with _ got through")
	}
}

func TestNobodyAndFunnelNeverReachTheFrontDoor(t *testing.T) {
	if code, got, _ := ask(t, person{}, false, nil); code != 403 || got != nil {
		t.Errorf("nobody: %d, reached the front door: %v", code, got != nil)
	}
	for _, h := range []string{"Tailscale-Funnel-Request", "Tailscale_funnel_request"} {
		if code, got, _ := ask(t, person{"alice@example.com", ""}, true, http.Header{h: {"?1"}}); code != 403 || got != nil {
			t.Errorf("%s: %d, reached the front door: %v", h, code, got != nil)
		}
	}
}

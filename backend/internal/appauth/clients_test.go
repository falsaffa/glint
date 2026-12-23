package appauth

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"sync/atomic"
	"testing"

	"github.com/falsaffa/glint/backend/internal/database"
	"github.com/falsaffa/glint/backend/internal/testdb"
	"github.com/falsaffa/glint/backend/migrations"
)

func TestTheAllowlist(t *testing.T) {
	apps := []string{"https://claude.ai/oauth/*", "https://ai.example/client.json"}
	for id, want := range map[string]bool{
		"https://claude.ai/oauth/claude-code.json": true,
		"https://ai.example/client.json":           true,
		"https://claude.ai/oauth/":                 false,
		"https://claude.ai/other.json":             false,
		"https://claude.ai.evil.example/oauth/x":   false,
		"https://ai.example/client.json/more":      false,
	} {
		if got := allowed(apps, id); got != want {
			t.Errorf("%s: got %v", id, got)
		}
	}
	for _, id := range []string{
		"http://ai.example/client.json", "https://ai.example", "https://ai.example/", "https://ai.example/a?b=c",
		"https://ai.example/a#b", "https://me@ai.example/a", "https://ai.example/oauth/../a", "glint-mcp",
	} {
		if _, err := documentAddress(id); err == nil {
			t.Errorf("%s could be fetched", id)
		}
	}
}

func TestOnlyPublicAddresses(t *testing.T) {
	for address, want := range map[string]bool{
		"8.8.8.8": true, "2606:4700::1111": true,
		"127.0.0.1": false, "10.0.0.1": false, "192.168.1.1": false, "172.16.0.1": false, "169.254.169.254": false,
		"100.64.0.1": false, "0.0.0.0": false, "::1": false, "fd00::1": false, "fe80::1": false, "::ffff:127.0.0.1": false,
	} {
		if got := public(netip.MustParseAddr(address)); got != want {
			t.Errorf("%s: got %v", address, got)
		}
	}
}

func TestMetadataDocuments(t *testing.T) {
	pool, err := database.Open(t.Context(), testdb.New(t), "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if _, err := database.Migrate(t.Context(), pool, migrations.FS); err != nil {
		t.Fatal(err)
	}
	var fetches atomic.Int32
	var srv *httptest.Server
	srv = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fetches.Add(1)
		id := srv.URL + r.URL.Path
		switch r.URL.Path {
		case "/elsewhere.json":
			http.Redirect(w, r, "/client.json", http.StatusFound)
			return
		case "/someone-else.json":
			id = srv.URL + "/client.json"
		}
		json.NewEncoder(w).Encode(map[string]any{
			"client_id": id, "client_name": "Assistant", "redirect_uris": []string{"https://ai.example/callback"},
		})
	}))
	t.Cleanup(srv.Close)
	s := New(pool, &url.URL{Scheme: "https", Host: "glint.example"}, &url.URL{Scheme: "https", Host: "mcp.glint.example"},
		[]string{srv.URL + "/*"}, nil)

	// The test server is on this computer, so Glint won't fetch from it.
	if _, err := s.client(t.Context(), srv.URL+"/client.json"); !errors.Is(err, errPrivate) {
		t.Fatalf("got %v", err)
	}
	if fetches.Load() != 0 {
		t.Fatal("it connected")
	}
	// Nor from anywhere that isn't on the allowlist.
	if _, err := s.client(t.Context(), "https://ai.example/client.json"); !errors.Is(err, errNotAllowed) {
		t.Fatalf("got %v", err)
	}

	// As if it were on the internet.
	s.documents = srv.Client()
	s.documents.CheckRedirect = documentClient().CheckRedirect
	c, err := s.client(t.Context(), srv.URL+"/client.json")
	if err != nil || c.name != "Assistant" || !c.redirects("https://ai.example/callback") || c.redirects("https://ai.example/other") ||
		c.address() != srv.Listener.Addr().String() {
		t.Fatalf("got %+v, %v", c, err)
	}
	// It's kept for a while.
	if _, err := s.client(t.Context(), srv.URL+"/client.json"); err != nil || fetches.Load() != 1 {
		t.Fatalf("fetched %d times: %v", fetches.Load(), err)
	}
	// A document for another app, or a redirect, doesn't count.
	for _, path := range []string{"/someone-else.json", "/elsewhere.json"} {
		if _, err := s.client(t.Context(), srv.URL+path); err == nil {
			t.Errorf("%s was accepted", path)
		}
	}
}

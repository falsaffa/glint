package server_test

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"strings"
	"testing"
	"testing/fstest"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/gen/glint/v1/glintv1connect"
	"github.com/falsaffa/glint/backend/internal/server"
)

func ok(context.Context) error     { return nil }
func broken(context.Context) error { return errors.New("broken") }

func serve(t *testing.T, handler http.Handler) string {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := server.New("", handler)
	go srv.Serve(listener)
	t.Cleanup(func() { srv.Close() })
	return "http://" + listener.Addr().String()
}

func get(t *testing.T, url string) (int, string) {
	t.Helper()
	res, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	body, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	return res.StatusCode, string(body)
}

func TestGetStatusOverConnectAndGRPC(t *testing.T) {
	url := serve(t, server.API(ok, broken))
	var protocols http.Protocols
	protocols.SetUnencryptedHTTP2(true)
	h2c := &http.Client{Transport: &http.Transport{Protocols: &protocols}}
	clients := map[string]glintv1connect.StatusServiceClient{
		"connect": glintv1connect.NewStatusServiceClient(http.DefaultClient, url),
		"grpc":    glintv1connect.NewStatusServiceClient(h2c, url, connect.WithGRPC()),
	}
	for name, client := range clients {
		t.Run(name, func(t *testing.T) {
			res, err := client.GetStatus(t.Context(), connect.NewRequest(&glintv1.GetStatusRequest{}))
			if err != nil {
				t.Fatal(err)
			}
			if !res.Msg.DatabaseOk || res.Msg.QueueOk {
				t.Fatalf("got database=%v queue=%v", res.Msg.DatabaseOk, res.Msg.QueueOk)
			}
		})
	}
}

func TestHealthz(t *testing.T) {
	if code, _ := get(t, serve(t, server.API(ok, ok))+"/healthz"); code != http.StatusOK {
		t.Fatalf("healthy: got %d", code)
	}
	if code, _ := get(t, serve(t, server.API(broken, ok))+"/healthz"); code != http.StatusServiceUnavailable {
		t.Fatalf("unhealthy: got %d", code)
	}
}

func TestWebsite(t *testing.T) {
	url := serve(t, server.WithWebsite(server.API(ok, ok), fstest.MapFS{
		"index.html":    {Data: []byte("index")},
		"assets/app.js": {Data: []byte("script")},
	}))
	for path, want := range map[string]struct {
		code int
		body string
	}{
		"/":                  {200, "index"},
		"/connections/1":     {200, "index"},
		"/assets/app.js":     {200, "script"},
		"/assets/missing.js": {404, ""},
		"/healthz":           {200, "ok"},
	} {
		code, body := get(t, url+path)
		if code != want.code || !strings.Contains(body, want.body) {
			t.Errorf("%s: got %d %q", path, code, body)
		}
	}
}

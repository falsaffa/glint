package pocketid_test

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/falsaffa/glint/backend/internal/pocketid"
)

const key = "the-api-key"

// fake answers as PocketID's admin API does, and records what was asked.
func fake(t *testing.T, handle func(w http.ResponseWriter, r *http.Request, body map[string]any)) *pocketid.Client {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-API-Key") != key {
			http.Error(w, `{"error":"Unauthorized"}`, http.StatusUnauthorized)
			return
		}
		var body map[string]any
		json.NewDecoder(r.Body).Decode(&body)
		w.Header().Set("Content-Type", "application/json")
		handle(w, r, body)
	}))
	t.Cleanup(srv.Close)
	client, err := pocketid.New(srv.URL, key)
	if err != nil {
		t.Fatal(err)
	}
	return client
}

func TestFindByEmailIgnoresCase(t *testing.T) {
	client := fake(t, func(w http.ResponseWriter, r *http.Request, _ map[string]any) {
		if r.URL.Path != "/api/admin/users" || r.URL.Query().Get("search") != "ada@example.com" {
			t.Errorf("got %s", r.URL)
		}
		// PocketID's search matches parts of emails and names too.
		w.Write([]byte(`{"data":[{"id":"1","email":"bada@example.com"},{"id":"2","email":"Ada@Example.com"}],"pagination":{}}`))
	})
	user, found, err := client.FindByEmail(t.Context(), "ada@example.com")
	if err != nil || !found || user.ID != "2" {
		t.Fatalf("got %v, %v, %v", user, found, err)
	}
}

func TestCreateRetriesATakenUsername(t *testing.T) {
	var usernames []string
	client := fake(t, func(w http.ResponseWriter, r *http.Request, body map[string]any) {
		if r.Method != http.MethodPost || r.URL.Path != "/api/admin/users" {
			t.Errorf("got %s %s", r.Method, r.URL)
		}
		usernames = append(usernames, body["username"].(string))
		if len(usernames) == 1 {
			http.Error(w, `{"error":"Username is already in use"}`, http.StatusConflict)
			return
		}
		if body["firstName"] != "Ada" || body["lastName"] != "King Lovelace" || body["email"] != "ada.k@example.com" {
			t.Errorf("got %v", body)
		}
		w.WriteHeader(http.StatusCreated)
		w.Write([]byte(`{"id":"new","email":"ada.k@example.com"}`))
	})
	user, err := client.Create(t.Context(), "Ada King Lovelace", "ada.k@example.com")
	if err != nil || user.ID != "new" {
		t.Fatalf("got %v, %v", user, err)
	}
	if len(usernames) != 2 || usernames[0] != "ada.k" || !strings.HasPrefix(usernames[1], "ada.k-") {
		t.Fatalf("got %v", usernames)
	}
}

func TestLoginCodesAndPasskeys(t *testing.T) {
	client := fake(t, func(w http.ResponseWriter, r *http.Request, body map[string]any) {
		switch r.Method + " " + r.URL.Path {
		case "POST /api/admin/users/u1/one-time-access-token":
			if body["ttl"] != "15m0s" {
				t.Errorf("got %v", body)
			}
			w.WriteHeader(http.StatusCreated)
			w.Write([]byte(`{"token":"secret-code"}`))
		case "GET /api/admin/users/u1/webauthn-credentials":
			w.Write([]byte(`[{"id":"k"}]`))
		case "DELETE /api/admin/users/u1":
			w.WriteHeader(http.StatusNoContent)
		default:
			t.Errorf("unexpected %s %s", r.Method, r.URL)
		}
	})
	if code, err := client.LoginCode(t.Context(), "u1"); err != nil || code != "secret-code" {
		t.Fatalf("got %q, %v", code, err)
	}
	if has, err := client.HasPasskey(t.Context(), "u1"); err != nil || !has {
		t.Fatalf("got %v, %v", has, err)
	}
	if err := client.Delete(t.Context(), "u1"); err != nil {
		t.Fatal(err)
	}
}

func TestErrorsLeaveOutTheKey(t *testing.T) {
	client := fake(t, func(w http.ResponseWriter, _ *http.Request, _ map[string]any) {
		http.Error(w, `{"error":"Forbidden"}`, http.StatusForbidden)
	})
	_, _, err := client.FindByEmail(t.Context(), "ada@example.com")
	var refused *pocketid.Error
	if !errors.As(err, &refused) || refused.Status != http.StatusForbidden || strings.Contains(err.Error(), key) {
		t.Fatalf("got %v", err)
	}
}

func TestUsername(t *testing.T) {
	for email, want := range map[string]string{
		"Ada.Lovelace@example.com":               "ada.lovelace",
		"-ada+glint-@example.com":                "ada-glint",
		"+++@example.com":                        "user",
		strings.Repeat("a", 80) + "@example.com": strings.Repeat("a", 50),
	} {
		if got := pocketid.Username(email, ""); got != want {
			t.Errorf("%s: got %q, want %q", email, got, want)
		}
	}
	if got := pocketid.Username(strings.Repeat("a", 80)+"@example.com", "x1y2z3"); len(got) != 50 || !strings.HasSuffix(got, "-x1y2z3") {
		t.Errorf("got %q", got)
	}
}

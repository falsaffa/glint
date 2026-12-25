package auth

import (
	"net/http"
	"net/url"
	"strings"
	"testing"
)

func TestCookiesBelongOnlyToGlintOverHTTPS(t *testing.T) {
	for _, test := range []struct {
		base, name string
		secure     bool
	}{
		{"https://glint.example.com", "__Host-glint_session", true},
		// Browsers refuse the prefix without HTTPS.
		{"http://localhost:1228", "glint_session", false},
	} {
		base, err := url.Parse(test.base)
		if err != nil {
			t.Fatal(err)
		}
		a := New(nil, base, nil)
		for _, name := range []string{sessionCookie, attemptCookie, passkeyCookie} {
			c := a.cookie(name, "value", 60)
			// What browsers need before they accept a __Host- cookie.
			if c.Secure != test.secure || c.Path != "/" || c.Domain != "" || !c.HttpOnly || c.SameSite != http.SameSiteLaxMode {
				t.Errorf("%s at %s: got %+v", name, test.base, c)
			}
			if strings.HasPrefix(c.Name, "__Host-") != test.secure {
				t.Errorf("%s at %s is named %s", name, test.base, c.Name)
			}
		}
		if got := a.cookie(sessionCookie, "value", 60).Name; got != test.name {
			t.Errorf("at %s the session cookie is %s, not %s", test.base, got, test.name)
		}
	}
}

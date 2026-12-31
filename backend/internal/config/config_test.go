package config

import (
	"fmt"
	"maps"
	"strings"
	"testing"
)

func env(values map[string]string) func(string) string {
	return func(key string) string { return values[key] }
}

var valid = map[string]string{
	"GLINT_DATABASE_URL":   "postgres://localhost/glint",
	"GLINT_ENCRYPTION_KEY": "0123456789abcdef0123456789abcdef",
}

func with(key, value string) map[string]string {
	values := maps.Clone(valid)
	values[key] = value
	return values
}

func TestLoadDefaults(t *testing.T) {
	cfg, err := Load(env(valid))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Host != "127.0.0.1" || cfg.ClientPort != "1228" || cfg.RPCPort != "1229" || cfg.BaseURL.String() != "http://localhost:1228" ||
		cfg.MCPPort != "1230" || cfg.MCPURL.String() != "http://localhost:1228" {
		t.Fatalf("unexpected defaults: %+v", cfg)
	}
}

func TestMCPURL(t *testing.T) {
	for name, tt := range map[string]struct{ base, mcp, want string }{
		"the website's":         {"https://glint.example", "", "https://glint.example"},
		"without its path":      {"https://glint.example/", "", "https://glint.example"},
		"one of its own":        {"https://glint.example", "https://mcp.glint.example", "https://mcp.glint.example"},
		"its own port, at home": {"", "http://localhost:1230", "http://localhost:1230"},
	} {
		t.Run(name, func(t *testing.T) {
			values := with("GLINT_BASE_URL", tt.base)
			values["GLINT_MCP_URL"] = tt.mcp
			cfg, err := Load(env(values))
			if err != nil {
				t.Fatal(err)
			}
			if got := cfg.MCPURL.String(); got != tt.want {
				t.Fatalf("got %q, want %q", got, tt.want)
			}
		})
	}
}

func TestLoadRejectsIncompleteSettings(t *testing.T) {
	tests := map[string]map[string]string{
		"no database":                    with("GLINT_DATABASE_URL", ""),
		"an old PocketID setting":        with("GLINT_POCKETID_URL", "http://localhost:1411"),
		"PocketID's API key":             with("GLINT_POCKETID_API_KEY", "key"),
		"an identity provider's setting": with("GLINT_OIDC_ISSUER", "https://id.example.com"),
		"no encryption key":              with("GLINT_ENCRYPTION_KEY", ""),
		"short key":                      with("GLINT_ENCRYPTION_KEY", "short"),
		"bad query timeout":              with("GLINT_QUERY_TIMEOUT", "30"),
		"bad row limit":                  with("GLINT_QUERY_MAX_ROWS", "0"),
		"bad cache limit":                with("GLINT_CACHE_MAX_BYTES", "-1"),
		"BigQuery elsewhere":             with("GLINT_BIGQUERY_TEST_URL", "http://example.com"),
		"bad base URL":                   with("GLINT_BASE_URL", "localhost:1228"),
		"plain HTTP elsewhere":           with("GLINT_BASE_URL", "http://glint.example"),
		"an IP address":                  with("GLINT_BASE_URL", "https://192.0.2.1"),
		"MCP URL with a path":            with("GLINT_MCP_URL", "https://glint.example/mcp"),
		"an app over HTTP":               with("GLINT_MCP_APPS", "http://ai.example/client.json"),
		"a proxy's name":                 with("GLINT_TRUSTED_PROXIES", "10.0.0.1, proxy.example"),
		"images some other way":          with("GLINT_IMAGES_THROUGH_GLINT", "yes"),
		"an app's wildcard":              with("GLINT_MCP_APPS", "https://*.example/client.json"),
	}
	for name, values := range tests {
		t.Run(name, func(t *testing.T) {
			if _, err := Load(env(values)); err == nil {
				t.Fatal("expected an error")
			}
		})
	}
}

func TestRetiredSettingsSayWhatReplacesThem(t *testing.T) {
	for _, name := range []string{"GLINT_POCKETID_CLIENT_ID", "GLINT_OIDC_CLIENT_SECRET"} {
		_, err := Load(env(with(name, "glint")))
		if err == nil || !strings.Contains(err.Error(), name+" is no longer used") || !strings.Contains(err.Error(), "Settings › Sign-in") {
			t.Fatalf("%s: got %v", name, err)
		}
	}
}

func TestEmailIsSetUpInSettings(t *testing.T) {
	for name, value := range map[string]string{
		"GLINT_EMAIL": "smtps://glint@mail.example.com", "GLINT_EMAIL_PASSWORD": "hush", "GLINT_EMAIL_FROM": "glint@example.com",
	} {
		_, err := Load(env(with(name, value)))
		if err == nil || !strings.Contains(err.Error(), name+" is no longer used") || !strings.Contains(err.Error(), "Settings › Email") || strings.Contains(err.Error(), value) {
			t.Fatalf("%s: got %v", name, err)
		}
	}
	for value, want := range map[string]bool{"": false, "log": true} {
		if cfg, err := Load(env(with("GLINT_EMAIL", value))); err != nil || cfg.LogEmail != want {
			t.Fatalf("%q: got %v, %v", value, cfg.LogEmail, err)
		}
	}
}

func TestMCPApps(t *testing.T) {
	cfg, err := Load(env(valid))
	if err != nil {
		t.Fatal(err)
	}
	if len(cfg.MCPApps) != 3 || cfg.MCPApps[0] != "https://claude.ai/oauth/*" {
		t.Fatalf("by default: %q", cfg.MCPApps)
	}
	cfg, err = Load(env(with("GLINT_MCP_APPS", "https://ai.example/client.json, https://other.example/oauth/*")))
	if err != nil || len(cfg.MCPApps) != 2 || cfg.MCPApps[1] != "https://other.example/oauth/*" {
		t.Fatalf("got %q, %v", cfg.MCPApps, err)
	}
}

func TestTrustedProxies(t *testing.T) {
	values := map[string]string{"GLINT_DATABASE_URL": "postgres://db", "GLINT_ENCRYPTION_KEY": "0123456789abcdef0123456789abcdef"}
	cfg, err := Load(env(values))
	if err != nil || cfg.TrustedProxies != nil {
		t.Fatalf("got %v, %v", cfg.TrustedProxies, err)
	}
	values["GLINT_TRUSTED_PROXIES"] = "10.1.2.3, 192.168.0.0/16 ::1"
	if cfg, err = Load(env(values)); err != nil {
		t.Fatal(err)
	}
	if got, want := fmt.Sprint(cfg.TrustedProxies), "[10.1.2.3/32 192.168.0.0/16 ::1/128]"; got != want {
		t.Errorf("got %s, want %s", got, want)
	}
}

func TestImagesThroughGlint(t *testing.T) {
	for value, want := range map[string]bool{"": false, "false": false, "true": true} {
		if cfg, err := Load(env(with("GLINT_IMAGES_THROUGH_GLINT", value))); err != nil || cfg.ImagesThroughGlint != want {
			t.Errorf("%q: got %v, %v", value, cfg.ImagesThroughGlint, err)
		}
	}
}

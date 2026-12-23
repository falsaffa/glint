package config

import (
	"maps"
	"strings"
	"testing"
)

func env(values map[string]string) func(string) string {
	return func(key string) string { return values[key] }
}

var valid = map[string]string{
	"GLINT_DATABASE_URL":       "postgres://localhost/glint",
	"GLINT_ENCRYPTION_KEY":     "0123456789abcdef0123456789abcdef",
	"GLINT_OIDC_ISSUER":        "https://id.example.com",
	"GLINT_OIDC_CLIENT_ID":     "glint",
	"GLINT_OIDC_CLIENT_SECRET": "secret",
	"GLINT_OIDC_NAME":          "Acme SSO",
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
		cfg.MCPPort != "1230" || cfg.MCPURL.String() != "http://localhost:1230" {
		t.Fatalf("unexpected defaults: %+v", cfg)
	}
}

func TestLoadRejectsIncompleteSettings(t *testing.T) {
	tests := map[string]map[string]string{
		"no database":                     with("GLINT_DATABASE_URL", ""),
		"no client secret":                with("GLINT_OIDC_CLIENT_SECRET", ""),
		"no issuer":                       with("GLINT_OIDC_ISSUER", ""),
		"an issuer that isn't an address": with("GLINT_OIDC_ISSUER", "id.example.com"),
		"a name and no provider":          {"GLINT_DATABASE_URL": "postgres://localhost/glint", "GLINT_ENCRYPTION_KEY": valid["GLINT_ENCRYPTION_KEY"], "GLINT_OIDC_NAME": "Acme SSO"},
		"an old PocketID setting":         with("GLINT_POCKETID_URL", "http://localhost:1411"),
		"PocketID's API key":              with("GLINT_POCKETID_API_KEY", "key"),
		"no encryption key":               with("GLINT_ENCRYPTION_KEY", ""),
		"short key":                       with("GLINT_ENCRYPTION_KEY", "short"),
		"bad query timeout":               with("GLINT_QUERY_TIMEOUT", "30"),
		"bad row limit":                   with("GLINT_QUERY_MAX_ROWS", "0"),
		"BigQuery elsewhere":              with("GLINT_BIGQUERY_TEST_URL", "http://example.com"),
		"bad base URL":                    with("GLINT_BASE_URL", "localhost:1228"),
		"plain HTTP elsewhere":            with("GLINT_BASE_URL", "http://glint.example"),
		"an IP address":                   with("GLINT_BASE_URL", "https://192.0.2.1"),
		"MCP URL with a path":             with("GLINT_MCP_URL", "https://glint.example/mcp"),
		"an app over HTTP":                with("GLINT_MCP_APPS", "http://ai.example/client.json"),
		"an app's wildcard":               with("GLINT_MCP_APPS", "https://*.example/client.json"),
	}
	for name, values := range tests {
		t.Run(name, func(t *testing.T) {
			if _, err := Load(env(values)); err == nil {
				t.Fatal("expected an error")
			}
		})
	}
}

func TestIdentityProvider(t *testing.T) {
	cfg, err := Load(env(valid))
	if err != nil {
		t.Fatal(err)
	}
	if *cfg.OIDC != (OIDCClient{IssuerURL: "https://id.example.com", ClientID: "glint", ClientSecret: "secret", Name: "Acme SSO"}) {
		t.Fatalf("got %+v", *cfg.OIDC)
	}
	// Without a name, its buttons give its address.
	cfg, err = Load(env(with("GLINT_OIDC_NAME", "")))
	if err != nil || cfg.OIDC.Name != "id.example.com" {
		t.Fatalf("got %+v, %v", cfg.OIDC, err)
	}
	// Without one, people sign in with passkeys.
	cfg, err = Load(env(map[string]string{"GLINT_DATABASE_URL": "postgres://localhost/glint", "GLINT_ENCRYPTION_KEY": valid["GLINT_ENCRYPTION_KEY"]}))
	if err != nil || cfg.OIDC != nil {
		t.Fatalf("got %+v, %v", cfg.OIDC, err)
	}
}

func TestOldPocketIDSettingsSayWhatReplacesThem(t *testing.T) {
	_, err := Load(env(with("GLINT_POCKETID_CLIENT_ID", "glint")))
	if err == nil || !strings.Contains(err.Error(), "GLINT_POCKETID_CLIENT_ID is no longer used") || !strings.Contains(err.Error(), "GLINT_OIDC_ISSUER") {
		t.Fatalf("got %v", err)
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

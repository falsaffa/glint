package config

import (
	"maps"
	"testing"
)

func env(values map[string]string) func(string) string {
	return func(key string) string { return values[key] }
}

var valid = map[string]string{
	"GLINT_DATABASE_URL":           "postgres://localhost/glint",
	"GLINT_ENCRYPTION_KEY":         "0123456789abcdef0123456789abcdef",
	"GLINT_POCKETID_URL":           "http://localhost:1411",
	"GLINT_POCKETID_CLIENT_ID":     "glint",
	"GLINT_POCKETID_CLIENT_SECRET": "secret",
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
		"no database":          with("GLINT_DATABASE_URL", ""),
		"no providers":         {"GLINT_DATABASE_URL": "postgres://localhost/glint", "GLINT_ENCRYPTION_KEY": valid["GLINT_ENCRYPTION_KEY"]},
		"incomplete PocketID":  with("GLINT_POCKETID_CLIENT_SECRET", ""),
		"no encryption key":    with("GLINT_ENCRYPTION_KEY", ""),
		"short key":            with("GLINT_ENCRYPTION_KEY", "short"),
		"bad query timeout":    with("GLINT_QUERY_TIMEOUT", "30"),
		"bad row limit":        with("GLINT_QUERY_MAX_ROWS", "0"),
		"bad base URL":         with("GLINT_BASE_URL", "localhost:1228"),
		"plain HTTP elsewhere": with("GLINT_BASE_URL", "http://glint.example"),
		"an IP address":        with("GLINT_BASE_URL", "https://192.0.2.1"),
		"MCP URL with a path":  with("GLINT_MCP_URL", "https://glint.example/mcp"),
	}
	for name, values := range tests {
		t.Run(name, func(t *testing.T) {
			if _, err := Load(env(values)); err == nil {
				t.Fatal("expected an error")
			}
		})
	}
}

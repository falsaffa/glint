package config

import "testing"

func env(values map[string]string) func(string) string {
	return func(key string) string { return values[key] }
}

func TestLoadRequiresDatabaseURL(t *testing.T) {
	if _, err := Load(env(nil)); err == nil {
		t.Fatal("expected an error without GLINT_DATABASE_URL")
	}
}

func TestLoadDefaults(t *testing.T) {
	cfg, err := Load(env(map[string]string{"GLINT_DATABASE_URL": "postgres://localhost/glint"}))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Host != "127.0.0.1" || cfg.ClientPort != "1228" || cfg.RPCPort != "1229" {
		t.Fatalf("unexpected defaults: host=%s client=%s rpc=%s", cfg.Host, cfg.ClientPort, cfg.RPCPort)
	}
}

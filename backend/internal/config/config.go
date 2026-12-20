// Package config reads Glint's settings from environment variables.
package config

import (
	"errors"
	"os"
)

type Config struct {
	// DatabaseURL points at the Glint database, not at a customer's.
	DatabaseURL string
	// DatabasePassword overrides any password in DatabaseURL, so the secret
	// can be supplied on its own.
	DatabasePassword string
	// Host is the interface to listen on.
	Host string
	// ClientPort serves the website, and the API on the same origin.
	ClientPort string
	// RPCPort serves only the API.
	RPCPort string
	// WebDir holds the built website. When empty, ClientPort is not opened.
	WebDir string
}

// Load reads the configuration using getenv, which is os.Getenv outside tests.
func Load(getenv func(string) string) (Config, error) {
	if getenv == nil {
		getenv = os.Getenv
	}
	or := func(key, fallback string) string {
		if v := getenv(key); v != "" {
			return v
		}
		return fallback
	}
	cfg := Config{
		DatabaseURL:      getenv("GLINT_DATABASE_URL"),
		DatabasePassword: getenv("GLINT_DATABASE_PASSWORD"),
		Host:             or("GLINT_HOST", "127.0.0.1"),
		ClientPort:       or("GLINT_CLIENT_PORT", "1228"),
		RPCPort:          or("GLINT_RPC_PORT", "1229"),
		WebDir:           getenv("GLINT_WEB_DIR"),
	}
	if cfg.DatabaseURL == "" {
		return Config{}, errors.New("GLINT_DATABASE_URL is required")
	}
	return cfg, nil
}

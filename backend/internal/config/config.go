// Package config reads Glint's settings from environment variables.
package config

import (
	"errors"
	"fmt"
	"net/url"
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
	// BaseURL is the address people open Glint at. Sign-in redirects back to it.
	BaseURL *url.URL
	// PocketID is nil when it isn't configured.
	PocketID *OIDCClient
}

// OIDCClient is how Glint is registered with an OpenID Connect provider.
type OIDCClient struct {
	IssuerURL    string
	ClientID     string
	ClientSecret string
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

	var err error
	cfg.BaseURL, err = url.Parse(or("GLINT_BASE_URL", "http://localhost:1228"))
	if err != nil || cfg.BaseURL.Host == "" || (cfg.BaseURL.Scheme != "http" && cfg.BaseURL.Scheme != "https") {
		return Config{}, errors.New("GLINT_BASE_URL must be a full http or https address")
	}

	pocketID := OIDCClient{
		IssuerURL:    getenv("GLINT_POCKETID_URL"),
		ClientID:     getenv("GLINT_POCKETID_CLIENT_ID"),
		ClientSecret: getenv("GLINT_POCKETID_CLIENT_SECRET"),
	}
	if pocketID == (OIDCClient{}) {
		return Config{}, errors.New("no sign-in provider is configured: set GLINT_POCKETID_URL, GLINT_POCKETID_CLIENT_ID, and GLINT_POCKETID_CLIENT_SECRET")
	}
	for name, value := range map[string]string{
		"GLINT_POCKETID_URL":           pocketID.IssuerURL,
		"GLINT_POCKETID_CLIENT_ID":     pocketID.ClientID,
		"GLINT_POCKETID_CLIENT_SECRET": pocketID.ClientSecret,
	} {
		if value == "" {
			return Config{}, fmt.Errorf("%s is required to use PocketID", name)
		}
	}
	cfg.PocketID = &pocketID
	return cfg, nil
}

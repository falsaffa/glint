// Package config reads Glint's settings from environment variables.
package config

import (
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/falsaffa/glint/backend/internal/email"
	"github.com/falsaffa/glint/backend/internal/secret"
	"github.com/falsaffa/glint/backend/internal/source"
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
	// MCPPort serves AI apps.
	MCPPort string
	// WebDir holds the built website. When empty, ClientPort is not opened.
	WebDir string
	// BaseURL is the address people open Glint at. Sign-in redirects back to it.
	BaseURL *url.URL
	// MCPURL is the address AI apps reach MCPPort at, without a path.
	MCPURL *url.URL
	// EncryptionKey protects stored connection passwords.
	EncryptionKey string
	// QueryLimits apply to every query on a customer's database.
	QueryLimits source.Limits
	// PocketID is nil when it isn't configured.
	PocketID *OIDCClient
	// PocketIDAPIKey lets Glint set up the PocketID accounts of people it
	// invites. Without it, Glint can't invite anyone.
	PocketIDAPIKey string
	// Email is nil when Glint sends no email.
	Email email.Sender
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
		MCPPort:          or("GLINT_MCP_PORT", "1230"),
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
	// Browsers allow passkeys only over HTTPS, or on localhost, and never at
	// an IP address.
	if cfg.BaseURL.Scheme == "http" && cfg.BaseURL.Hostname() != "localhost" {
		return Config{}, errors.New("GLINT_BASE_URL must be an https address, or http://localhost, since browsers allow passkeys only there")
	}
	if net.ParseIP(cfg.BaseURL.Hostname()) != nil {
		return Config{}, errors.New("GLINT_BASE_URL must use a host name, not an IP address, since browsers don't allow passkeys at an IP address")
	}

	cfg.MCPURL, err = url.Parse(or("GLINT_MCP_URL", "http://localhost:1230"))
	if err != nil || cfg.MCPURL.Host == "" || strings.Trim(cfg.MCPURL.Path, "/") != "" || cfg.MCPURL.RawQuery != "" ||
		(cfg.MCPURL.Scheme != "http" && cfg.MCPURL.Scheme != "https") {
		return Config{}, errors.New("GLINT_MCP_URL must be a full http or https address without a path")
	}

	cfg.EncryptionKey = getenv("GLINT_ENCRYPTION_KEY")
	if len(cfg.EncryptionKey) < secret.MinKeyLength {
		return Config{}, fmt.Errorf("GLINT_ENCRYPTION_KEY must be random text of at least %d characters", secret.MinKeyLength)
	}

	cfg.QueryLimits.Duration, err = time.ParseDuration(or("GLINT_QUERY_TIMEOUT", "30s"))
	if err != nil || cfg.QueryLimits.Duration < time.Second {
		return Config{}, errors.New("GLINT_QUERY_TIMEOUT must be a duration of at least 1s, such as 30s or 2m")
	}
	cfg.QueryLimits.Rows, err = strconv.Atoi(or("GLINT_QUERY_MAX_ROWS", "10000"))
	if err != nil || cfg.QueryLimits.Rows < 1 {
		return Config{}, errors.New("GLINT_QUERY_MAX_ROWS must be a positive number")
	}
	cfg.QueryLimits.Bytes, err = strconv.Atoi(or("GLINT_QUERY_MAX_BYTES", "10485760"))
	if err != nil || cfg.QueryLimits.Bytes < 1024 {
		return Config{}, errors.New("GLINT_QUERY_MAX_BYTES must be a number of at least 1024")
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
	cfg.PocketIDAPIKey = getenv("GLINT_POCKETID_API_KEY")

	cfg.Email, err = email.Parse(getenv("GLINT_EMAIL"), getenv("GLINT_EMAIL_PASSWORD"), getenv("GLINT_EMAIL_FROM"))
	if err != nil {
		return Config{}, err
	}
	return cfg, nil
}

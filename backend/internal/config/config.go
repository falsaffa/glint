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

// DefaultMCPApps are the AI apps that identify themselves with a metadata
// document and may ask for access, unless GLINT_MCP_APPS says otherwise.
const DefaultMCPApps = "https://claude.ai/oauth/*, https://chatgpt.com/oauth/*, https://vscode.dev/oauth/*"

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
	// MCPApps are the metadata documents of the AI apps that may ask for
	// access. Each is an https address, or one ending in * for any below it.
	MCPApps []string
	// EncryptionKey protects stored connection passwords.
	EncryptionKey string
	// QueryLimits apply to every query on a customer's database.
	QueryLimits source.Limits
	// OIDC is the identity provider people may sign in with, or nil when
	// they sign in only with passkeys.
	OIDC *OIDCClient
	// BigQueryTestURL stands in for Google in the browser tests. It must be on
	// this computer, since service account keys' tokens are asked for there.
	BigQueryTestURL string
	// Email is nil when Glint sends no email.
	Email email.Sender
}

// OIDCClient is how Glint is registered with an OpenID Connect provider.
type OIDCClient struct {
	IssuerURL    string
	ClientID     string
	ClientSecret string
	// Name is the provider's name on Glint's buttons, such as "Acme SSO".
	Name string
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

	cfg.MCPApps = strings.Fields(strings.ReplaceAll(or("GLINT_MCP_APPS", DefaultMCPApps), ",", " "))
	for _, app := range cfg.MCPApps {
		if u, err := url.Parse(strings.TrimSuffix(app, "*")); err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil ||
			strings.Contains(strings.TrimSuffix(app, "*"), "*") {
			return Config{}, fmt.Errorf("GLINT_MCP_APPS has %q, which isn't an https address, or one ending in *", app)
		}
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

	if cfg.BigQueryTestURL = getenv("GLINT_BIGQUERY_TEST_URL"); cfg.BigQueryTestURL != "" {
		u, err := url.Parse(cfg.BigQueryTestURL)
		if err != nil || u.Scheme != "http" || u.Hostname() != "localhost" {
			return Config{}, errors.New("GLINT_BIGQUERY_TEST_URL is only for tests, and must start with http://localhost")
		}
	}

	cfg.OIDC, err = loadOIDC(getenv)
	if err != nil {
		return Config{}, err
	}

	cfg.Email, err = email.Parse(getenv("GLINT_EMAIL"), getenv("GLINT_EMAIL_PASSWORD"), getenv("GLINT_EMAIL_FROM"))
	if err != nil {
		return Config{}, err
	}
	return cfg, nil
}

// retiredPocketID are the settings GLINT_OIDC_* replaced. Glint refuses to start
// while one is set, rather than quietly stop offering PocketID.
var retiredPocketID = []string{"GLINT_POCKETID_URL", "GLINT_POCKETID_CLIENT_ID", "GLINT_POCKETID_CLIENT_SECRET", "GLINT_POCKETID_API_KEY"}

// loadOIDC reads the identity provider: all of its issuer, client ID, and
// client secret, or none of them.
func loadOIDC(getenv func(string) string) (*OIDCClient, error) {
	for _, name := range retiredPocketID {
		if getenv(name) != "" {
			return nil, fmt.Errorf("%s is no longer used. To sign in with PocketID, or any OpenID Connect provider, set GLINT_OIDC_ISSUER, GLINT_OIDC_CLIENT_ID, GLINT_OIDC_CLIENT_SECRET, and GLINT_OIDC_NAME instead, with the callback /auth/oidc/callback, and remove the GLINT_POCKETID_ settings", name)
		}
	}
	c := OIDCClient{
		IssuerURL:    getenv("GLINT_OIDC_ISSUER"),
		ClientID:     getenv("GLINT_OIDC_CLIENT_ID"),
		ClientSecret: getenv("GLINT_OIDC_CLIENT_SECRET"),
		Name:         strings.TrimSpace(getenv("GLINT_OIDC_NAME")),
	}
	if c.IssuerURL == "" && c.ClientID == "" && c.ClientSecret == "" {
		if c.Name != "" {
			return nil, errors.New("GLINT_OIDC_NAME is set, but not GLINT_OIDC_ISSUER, GLINT_OIDC_CLIENT_ID, or GLINT_OIDC_CLIENT_SECRET")
		}
		return nil, nil
	}
	for _, setting := range []struct{ name, value string }{
		{"GLINT_OIDC_ISSUER", c.IssuerURL},
		{"GLINT_OIDC_CLIENT_ID", c.ClientID},
		{"GLINT_OIDC_CLIENT_SECRET", c.ClientSecret},
	} {
		if setting.value == "" {
			return nil, fmt.Errorf("%s is needed too, to sign in with an identity provider", setting.name)
		}
	}
	issuer, err := url.Parse(c.IssuerURL)
	if err != nil || (issuer.Scheme != "https" && issuer.Scheme != "http") || issuer.Host == "" || issuer.User != nil {
		return nil, errors.New("GLINT_OIDC_ISSUER must be the provider's address, such as https://id.example.com")
	}
	if c.Name == "" {
		c.Name = issuer.Hostname()
	}
	if len([]rune(c.Name)) > 40 {
		return nil, errors.New("GLINT_OIDC_NAME must be at most 40 characters")
	}
	return &c, nil
}

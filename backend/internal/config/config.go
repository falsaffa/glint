// Package config reads Glint's settings from environment variables.
package config

import (
	"errors"
	"fmt"
	"net"
	"net/netip"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/falsaffa/glint/backend/internal/images"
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
	// ClientPort serves the website, and the API and MCP on the same origin.
	ClientPort string
	// RPCPort serves only the API.
	RPCPort string
	// MCPPort serves only AI apps.
	MCPPort string
	// WebDir holds the built website. When empty, ClientPort is not opened.
	WebDir string
	// BaseURL is the address people open Glint at. Sign-in redirects back to it.
	BaseURL *url.URL
	// MCPURL is the address AI apps reach Glint at, without a path. It's
	// BaseURL's, unless they use MCPPort.
	MCPURL *url.URL
	// MCPApps are the metadata documents of the AI apps that may ask for
	// access. Each is an https address, or one ending in * for any below it.
	MCPApps []string
	// EncryptionKey protects stored connection passwords.
	EncryptionKey string
	// QueryLimits apply to every query on a customer's database.
	QueryLimits source.Limits
	// CacheBytes is the most memory that kept results take. Zero keeps none.
	CacheBytes int
	// BigQueryTestURL stands in for Google in the browser tests. It must be on
	// this computer, since service account keys' tokens are asked for there.
	BigQueryTestURL string
	// TrustedProxies are those in front of Glint, whose X-Forwarded-For says
	// who a request came from.
	TrustedProxies []netip.Prefix
	// LogEmail writes emails to the log until email is set up in Settings ›
	// Email, for development.
	LogEmail bool
	// Images is the image bucket, or nil without one, when documents have no images.
	Images *images.Config
	// ImagesThroughGlint has images always travel through Glint, for a bucket
	// that browsers can't reach. Without it, an Admin chooses.
	ImagesThroughGlint bool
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

	cfg.MCPURL, err = url.Parse(or("GLINT_MCP_URL", (&url.URL{Scheme: cfg.BaseURL.Scheme, Host: cfg.BaseURL.Host}).String()))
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

	cfg.CacheBytes, err = strconv.Atoi(or("GLINT_CACHE_MAX_BYTES", "268435456"))
	if err != nil || cfg.CacheBytes < 0 {
		return Config{}, errors.New("GLINT_CACHE_MAX_BYTES must be a number of bytes, or 0 to keep no results")
	}

	if cfg.BigQueryTestURL = getenv("GLINT_BIGQUERY_TEST_URL"); cfg.BigQueryTestURL != "" {
		u, err := url.Parse(cfg.BigQueryTestURL)
		if err != nil || u.Scheme != "http" || u.Hostname() != "localhost" {
			return Config{}, errors.New("GLINT_BIGQUERY_TEST_URL is only for tests, and must start with http://localhost")
		}
	}

	for _, proxy := range strings.Fields(strings.ReplaceAll(getenv("GLINT_TRUSTED_PROXIES"), ",", " ")) {
		prefix, err := netip.ParsePrefix(proxy)
		if addr, notRange := netip.ParseAddr(proxy); notRange == nil {
			prefix, err = addr.Prefix(addr.BitLen())
		}
		if err != nil {
			return Config{}, fmt.Errorf("GLINT_TRUSTED_PROXIES has %q, which isn't an IP address, or a range such as 10.0.0.0/8", proxy)
		}
		cfg.TrustedProxies = append(cfg.TrustedProxies, prefix.Masked())
	}

	for _, name := range retired {
		if getenv(name) != "" {
			return Config{}, fmt.Errorf("%s is no longer used. Admins add identity providers in Settings › Sign-in, where Glint shows the callback to register. Remove the GLINT_POCKETID_ and GLINT_OIDC_ settings", name)
		}
	}

	for _, name := range []string{"GLINT_EMAIL", "GLINT_EMAIL_PASSWORD", "GLINT_EMAIL_FROM"} {
		value := getenv(name)
		if name == "GLINT_EMAIL" && value == "log" {
			cfg.LogEmail = true
		} else if value != "" {
			return Config{}, fmt.Errorf("%s is no longer used. Admins set up email in Settings › Email. Remove the GLINT_EMAIL settings, other than GLINT_EMAIL=log, which is for development", name)
		}
	}
	if cfg.Images, err = images.LoadConfig(getenv); err != nil {
		return Config{}, err
	}
	switch getenv("GLINT_IMAGES_THROUGH_GLINT") {
	case "", "false":
	case "true":
		cfg.ImagesThroughGlint = true
	default:
		return Config{}, errors.New("GLINT_IMAGES_THROUGH_GLINT must be true or false")
	}
	return cfg, nil
}

// retired are settings that identity providers in Settings › Sign-in replaced.
// Glint refuses to start while one is set, rather than quietly ignore it.
var retired = []string{
	"GLINT_POCKETID_URL", "GLINT_POCKETID_CLIENT_ID", "GLINT_POCKETID_CLIENT_SECRET", "GLINT_POCKETID_API_KEY",
	"GLINT_OIDC_ISSUER", "GLINT_OIDC_CLIENT_ID", "GLINT_OIDC_CLIENT_SECRET", "GLINT_OIDC_NAME",
}

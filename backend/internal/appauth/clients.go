package appauth

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5"
)

// LocalClientID is for AI apps on someone's own computer, which may not be
// able to identify themselves with a metadata document.
const LocalClientID = "glint-mcp"

// cursorRedirect is where Cursor gets its code back.
const cursorRedirect = "cursor://anysphere.cursor-mcp/oauth/callback"

// How long Glint trusts what a metadata document said before fetching it again.
const clientFreshness = 10 * time.Minute

// maxDocument is far more than any app's metadata document.
const maxDocument = 64 << 10

// Why Glint doesn't know an app.
var (
	errUnknownClient = errors.New("unknown client")
	errNotAllowed    = errors.New("client isn't on the allowlist")
	errPrivate       = errors.New("address is on a private network")
)

// client is an AI app, as Glint knows it.
type client struct {
	id   string
	name string
	// redirectURIs are where it may get its code. A local app has none, and
	// may use any port on this computer, or Cursor's.
	redirectURIs []string
	local        bool
}

// address is where the app is, for the approval page.
func (c client) address() string {
	if c.local {
		return "this computer"
	}
	u, _ := url.Parse(c.id)
	return u.Host
}

// redirects reports whether the app may get its code at uri.
func (c client) redirects(uri string) bool {
	if !c.local {
		return slices.Contains(c.redirectURIs, uri)
	}
	if uri == cursorRedirect {
		return true
	}
	u, err := url.Parse(uri)
	if err != nil || u.Scheme != "http" || u.User != nil || u.Fragment != "" {
		return false
	}
	// Apps on this computer listen on whatever port is free (RFC 8252).
	switch u.Hostname() {
	case "localhost", "127.0.0.1", "::1":
		return true
	}
	return false
}

// allowed reports whether a metadata document's address is on the allowlist.
// Each entry is an address, or one ending in * for any below it.
func allowed(apps []string, id string) bool {
	for _, app := range apps {
		if prefix, ok := strings.CutSuffix(app, "*"); ok {
			if strings.HasPrefix(id, prefix) && len(id) > len(prefix) {
				return true
			}
		} else if id == app {
			return true
		}
	}
	return false
}

// documentAddress checks that a client ID is an address Glint could fetch a
// metadata document from, and that nothing in it changes where it points.
func documentAddress(id string) (*url.URL, error) {
	u, err := url.Parse(id)
	if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || u.Fragment != "" || u.RawQuery != "" ||
		u.Path == "" || u.Path == "/" || u.String() != id {
		return nil, errUnknownClient
	}
	for segment := range strings.SplitSeq(u.Path, "/") {
		if segment == "." || segment == ".." {
			return nil, errUnknownClient
		}
	}
	return u, nil
}

// client finds the app with this client ID, fetching its metadata document if
// Glint hasn't lately.
func (s *Server) client(ctx context.Context, id string) (client, error) {
	if id == LocalClientID {
		return client{id: id, name: "Local AI app", local: true}, nil
	}
	if _, err := documentAddress(id); err != nil {
		return client{}, err
	}
	if !allowed(s.apps, id) {
		return client{}, errNotAllowed
	}
	c := client{id: id}
	err := s.pool.QueryRow(ctx, `
		SELECT name, redirect_uris FROM app_clients WHERE client_id = $1 AND fetched_at > $2`,
		id, time.Now().Add(-clientFreshness)).Scan(&c.name, &c.redirectURIs)
	if err == nil {
		return c, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return client{}, fmt.Errorf("look up app: %w", err)
	}
	c, err = s.fetchClient(ctx, id)
	if err != nil {
		return client{}, err
	}
	_, err = s.pool.Exec(ctx, `
		INSERT INTO app_clients (client_id, name, redirect_uris) VALUES ($1, $2, $3)
		ON CONFLICT (client_id) DO UPDATE SET name = excluded.name, redirect_uris = excluded.redirect_uris, fetched_at = now()`,
		c.id, c.name, c.redirectURIs)
	if err != nil {
		return client{}, fmt.Errorf("save app: %w", err)
	}
	return c, nil
}

// fetchClient reads an app's metadata document, which says its name and where
// it gets its codes.
func (s *Server) fetchClient(ctx context.Context, id string) (client, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, id, nil)
	if err != nil {
		return client{}, errUnknownClient
	}
	req.Header.Set("Accept", "application/json")
	res, err := s.documents.Do(req)
	if err != nil {
		if errors.Is(err, errPrivate) {
			return client{}, errPrivate
		}
		return client{}, fmt.Errorf("fetch the app's metadata document: %w", err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return client{}, fmt.Errorf("fetch the app's metadata document: status %d", res.StatusCode)
	}
	var doc struct {
		ClientID     string   `json:"client_id"`
		ClientName   string   `json:"client_name"`
		RedirectURIs []string `json:"redirect_uris"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, maxDocument)).Decode(&doc); err != nil {
		return client{}, fmt.Errorf("read the app's metadata document: %w", err)
	}
	// A document says who it's for, so one can't stand in for another.
	if doc.ClientID != id || len(doc.RedirectURIs) == 0 {
		return client{}, fmt.Errorf("the app's metadata document is for %q, with %d destinations", doc.ClientID, len(doc.RedirectURIs))
	}
	name := strings.TrimSpace(doc.ClientName)
	if name == "" {
		name = req.URL.Host
	}
	if len([]rune(name)) > 100 {
		name = string([]rune(name)[:100])
	}
	return client{id: id, name: name, redirectURIs: doc.RedirectURIs}, nil
}

// documentClient fetches metadata documents only from public addresses, and
// doesn't follow redirects, so an app's address can't point Glint inside the
// network it runs in. The check is on the address it connects to, after DNS.
func documentClient() *http.Client {
	dialer := &net.Dialer{
		Timeout: 5 * time.Second,
		Control: func(_, address string, _ syscall.RawConn) error {
			host, _, err := net.SplitHostPort(address)
			if err != nil {
				return errPrivate
			}
			ip, err := netip.ParseAddr(host)
			if err != nil || !public(ip) {
				return errPrivate
			}
			return nil
		},
	}
	return &http.Client{
		Timeout: 10 * time.Second,
		Transport: &http.Transport{
			DialContext:         dialer.DialContext,
			TLSHandshakeTimeout: 5 * time.Second,
			// A proxy would connect in Glint's place, past the check.
			Proxy: nil,
		},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

// sharedAddresses is carrier-grade NAT, which IsPrivate leaves out.
var sharedAddresses = netip.MustParsePrefix("100.64.0.0/10")

// public reports whether an IP address is on the internet, rather than this
// computer or a private network.
func public(ip netip.Addr) bool {
	ip = ip.Unmap()
	return ip.IsGlobalUnicast() && !ip.IsPrivate() && !ip.IsLoopback() && !ip.IsLinkLocalUnicast() &&
		!sharedAddresses.Contains(ip)
}

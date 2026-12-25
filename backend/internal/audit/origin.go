package audit

import (
	"context"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"unicode/utf8"
)

// ActorKind is what kind of someone did something.
type ActorKind string

const (
	Person           ActorKind = "user"
	IdentityProvider ActorKind = "identity_provider"
	// Command is the glint command, on the server.
	Command ActorKind = "command"
	// Unknown is someone without an account, who tried to sign in.
	Unknown ActorKind = "unknown"
)

// Actor is who did something.
type Actor struct {
	Kind  ActorKind
	ID    string
	Name  string
	Email string
}

// Origin is who did something, and from where.
type Origin struct {
	Actor Actor
	// App is the AI app that did it for them, through MCP.
	App string
	IP  string
	// Browser is its own description of itself, or the AI app's.
	Browser string
}

type originKey struct{}

func originOf(ctx context.Context) Origin {
	o, _ := ctx.Value(originKey{}).(Origin)
	if o.Actor.Kind == "" {
		o.Actor.Kind = Unknown
	}
	return o
}

// OriginOf returns where a request came from, to pass on with WithOrigin.
func OriginOf(ctx context.Context) Origin { return originOf(ctx) }

// WithOrigin returns a context for a request from somewhere. Only what isn't a
// request itself needs it, such as an AI app's tool call.
func WithOrigin(ctx context.Context, o Origin) context.Context {
	return context.WithValue(ctx, originKey{}, o)
}

// WithActor returns a context in which someone does things, from where the
// context already says. auth.WithUser does this for each request.
func WithActor(ctx context.Context, actor Actor) context.Context {
	o := originOf(ctx)
	o.Actor = actor
	return WithOrigin(ctx, o)
}

// maxBrowser is longer than browsers' own descriptions, which anyone can send.
const maxBrowser = 500

// Requests notes where each request comes from: its address and browser.
// proxies are those whose X-Forwarded-For is believed. Anyone else could write
// whatever they liked there.
func Requests(next http.Handler, proxies []netip.Prefix) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		o := originOf(r.Context())
		o.IP, o.Browser = address(r, proxies), printable(r.UserAgent(), maxBrowser)
		next.ServeHTTP(w, r.WithContext(WithOrigin(r.Context(), o)))
	})
}

// address returns the address a request came from. Each proxy adds who it
// heard from at the end, so the last that isn't a trusted proxy is the person.
func address(r *http.Request, proxies []netip.Prefix) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return ""
	}
	from, err := netip.ParseAddr(host)
	if err != nil {
		return ""
	}
	from = from.Unmap().WithZone("")
	heard := strings.Split(strings.Join(r.Header.Values("X-Forwarded-For"), ","), ",")
	for i := len(heard) - 1; i >= 0 && trusted(from, proxies); i-- {
		next, err := netip.ParseAddr(strings.TrimSpace(heard[i]))
		if err != nil {
			break
		}
		from = next.Unmap().WithZone("")
	}
	return from.String()
}

func trusted(a netip.Addr, proxies []netip.Prefix) bool {
	for _, p := range proxies {
		if p.Contains(a) {
			return true
		}
	}
	return false
}

// printable keeps text the database can store, up to a length.
func printable(s string, most int) string {
	s = strings.ReplaceAll(strings.ToValidUTF8(s, "\uFFFD"), "\x00", "\uFFFD")
	if utf8.RuneCountInString(s) > most {
		s = string([]rune(s)[:most])
	}
	return s
}

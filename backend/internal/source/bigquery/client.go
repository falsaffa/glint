package bigquery

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sync"
	"time"

	"golang.org/x/oauth2"
	"golang.org/x/oauth2/jwt"

	"github.com/falsaffa/glint/backend/internal/source"
)

// Google's own addresses. Only tests use others.
const (
	apiURL   = "https://bigquery.googleapis.com"
	tokenURL = "https://oauth2.googleapis.com/token"
)

const (
	// readScope is for everything but cancelling. With it, Google refuses
	// writes even for an account that may do them.
	readScope = "https://www.googleapis.com/auth/bigquery.readonly"
	// cancelScope is only for cancelling, which readScope can't do. It must
	// never be used with anyone's SQL.
	cancelScope = "https://www.googleapis.com/auth/bigquery"
)

const (
	requestTimeout  = 30 * time.Second
	maxResponseSize = 64 << 20
)

// httpClient doesn't follow redirects, so a token is only ever sent to Google.
var httpClient = &http.Client{
	Timeout:       requestTimeout,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

// tokens keeps each key's tokens, which last an hour, so that queries don't
// each wait for a new one. They're only ever in memory.
var tokens = struct {
	sync.Mutex
	sources map[[sha256.Size]byte]oauth2.TokenSource
}{sources: map[[sha256.Size]byte]oauth2.TokenSource{}}

// maxTokenSources is far more than an instance has connections. Reaching it
// only means asking Google for new tokens.
const maxTokenSources = 1000

func (cfg Config) token(ctx context.Context, scope string) (string, error) {
	key, err := ParseKey(cfg.Key)
	if err != nil {
		return "", err
	}
	address := tokenURL
	if cfg.TestURL != "" {
		address = cfg.TestURL + "/token"
	}
	id := sha256.Sum256([]byte(scope + "\n" + address + "\n" + cfg.Key))
	tokens.Lock()
	src, ok := tokens.sources[id]
	if !ok {
		if len(tokens.sources) >= maxTokenSources {
			clear(tokens.sources)
		}
		config := jwt.Config{Email: key.Email, PrivateKey: key.private, PrivateKeyID: key.id, Scopes: []string{scope}, TokenURL: address}
		// The source outlives this request, so it can't use its context.
		src = config.TokenSource(context.WithValue(context.Background(), oauth2.HTTPClient, httpClient))
		tokens.sources[id] = src
	}
	tokens.Unlock()

	type answer struct {
		token *oauth2.Token
		err   error
	}
	answers := make(chan answer, 1)
	go func() {
		token, err := src.Token()
		answers <- answer{token, err}
	}()
	select {
	case <-ctx.Done():
		return "", ctx.Err()
	case a := <-answers:
		var refused *oauth2.RetrieveError
		switch {
		case a.err == nil:
			return a.token.AccessToken, nil
		case errors.As(a.err, &refused) && refused.Response.StatusCode < 500:
			// The cause can quote the signed request, so only its code is kept.
			return "", source.NewConnectError("Google refused this key. It may have been deleted, or its service account turned off.", fmt.Errorf("token refused: %s", refused.ErrorCode))
		}
		return "", source.NewConnectError(unreachable, errors.New("couldn't get a token from Google"))
	}
}

const unreachable = "Glint can't reach Google. Check that Glint's server can open bigquery.googleapis.com and oauth2.googleapis.com."

// apiError is a request that BigQuery refused.
type apiError struct {
	status  int
	reason  string
	message string
}

func (e *apiError) Error() string { return fmt.Sprintf("BigQuery: %d %s", e.status, e.reason) }

// call sends a request to the project's part of the API, and reads the answer
// into out, which can be nil. A refusal is an apiError.
func (cfg Config) call(ctx context.Context, scope, method, path string, query url.Values, body, out any) error {
	token, err := cfg.token(ctx, scope)
	if err != nil {
		return err
	}
	base := apiURL
	if cfg.TestURL != "" {
		base = cfg.TestURL
	}
	address := base + "/bigquery/v2/projects/" + url.PathEscape(cfg.Project) + path
	if len(query) > 0 {
		address += "?" + query.Encode()
	}
	var payload io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			return err
		}
		payload = bytes.NewReader(encoded)
	}
	req, err := http.NewRequestWithContext(ctx, method, address, payload)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "glint")
	res, err := httpClient.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return source.NewConnectError(unreachable, err)
	}
	defer res.Body.Close()
	answer, err := io.ReadAll(io.LimitReader(res.Body, maxResponseSize))
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return source.NewConnectError(unreachable, err)
	}
	if res.StatusCode >= 300 {
		var refusal struct {
			Error struct {
				Message string `json:"message"`
				Errors  []struct {
					Reason string `json:"reason"`
				} `json:"errors"`
			} `json:"error"`
		}
		// An answer that isn't JSON leaves only the status, which is enough.
		_ = json.Unmarshal(answer, &refusal)
		e := &apiError{status: res.StatusCode, message: refusal.Error.Message}
		if len(refusal.Error.Errors) > 0 {
			e.reason = refusal.Error.Errors[0].Reason
		}
		return e
	}
	if out == nil {
		return nil
	}
	return json.Unmarshal(answer, out)
}

// read is call for reading metadata. It tries again when BigQuery is busy.
func (cfg Config) read(ctx context.Context, path string, query url.Values, out any) error {
	for wait := 500 * time.Millisecond; ; wait *= 2 {
		err := cfg.call(ctx, readScope, http.MethodGet, path, query, nil, out)
		var refused *apiError
		busy := errors.As(err, &refused) && (refused.status == http.StatusTooManyRequests || refused.status >= 500 || refused.reason == "rateLimitExceeded")
		if !busy || wait > 4*time.Second {
			return err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(wait):
		}
	}
}

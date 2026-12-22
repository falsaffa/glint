// Package pocketid calls PocketID's admin API, to set up the accounts of people
// Glint invites. It's the only package that does. It never logs the API key or
// login codes.
package pocketid

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

// LoginCodeDuration is how long a login code from LoginCode works.
const LoginCodeDuration = 15 * time.Minute

// Client calls one PocketID.
type Client struct {
	baseURL *url.URL
	apiKey  string
	http    *http.Client
}

// New returns a client for the PocketID at baseURL. The key needs to read and
// create users, and make login codes.
func New(baseURL, apiKey string) (*Client, error) {
	u, err := url.Parse(baseURL)
	if err != nil || u.Host == "" {
		return nil, errors.New("PocketID's address isn't a full URL")
	}
	return &Client{baseURL: u, apiKey: apiKey, http: &http.Client{Timeout: 10 * time.Second}}, nil
}

// User is a PocketID user.
type User struct {
	ID    string `json:"id"`
	Email string `json:"email"`
}

// Error is PocketID refusing a request.
type Error struct {
	Status  int
	Message string
}

func (e *Error) Error() string {
	if e.Message == "" {
		return fmt.Sprintf("PocketID answered with status %d", e.Status)
	}
	return fmt.Sprintf("PocketID answered with status %d: %s", e.Status, e.Message)
}

// FindByEmail returns the user with this email, ignoring case, if there is one.
func (c *Client) FindByEmail(ctx context.Context, email string) (User, bool, error) {
	query := url.Values{"search": {email}, "pagination[limit]": {"100"}}
	var page struct {
		Data []User `json:"data"`
	}
	if err := c.call(ctx, http.MethodGet, "users?"+query.Encode(), nil, &page); err != nil {
		return User{}, false, err
	}
	for _, u := range page.Data {
		if strings.EqualFold(u.Email, email) {
			return u, true, nil
		}
	}
	return User{}, false, nil
}

// Create makes a user. Their username comes from their email, made unique if
// someone has it already.
func (c *Client) Create(ctx context.Context, name, email string) (User, error) {
	first, last, _ := strings.Cut(strings.TrimSpace(name), " ")
	body := map[string]any{
		"username":    Username(email, ""),
		"email":       email,
		"firstName":   truncate(first, 50),
		"lastName":    truncate(strings.TrimSpace(last), 50),
		"displayName": truncate(strings.TrimSpace(name), 100),
	}
	var created User
	err := c.call(ctx, http.MethodPost, "users", body, &created)
	var refused *Error
	if errors.As(err, &refused) && refused.Status < 500 {
		// Most likely the username is taken.
		body["username"] = Username(email, strings.ToLower(rand.Text()[:6]))
		err = c.call(ctx, http.MethodPost, "users", body, &created)
	}
	return created, err
}

// HasPasskey reports whether the user has added a passkey, which they do the
// first time they sign in.
func (c *Client) HasPasskey(ctx context.Context, userID string) (bool, error) {
	var passkeys []json.RawMessage
	if err := c.call(ctx, http.MethodGet, "users/"+url.PathEscape(userID)+"/webauthn-credentials", nil, &passkeys); err != nil {
		return false, err
	}
	return len(passkeys) > 0, nil
}

// LoginCode makes a code that signs the user in to PocketID once, within
// LoginCodeDuration.
func (c *Client) LoginCode(ctx context.Context, userID string) (string, error) {
	var created struct {
		Token string `json:"token"`
	}
	body := map[string]any{"ttl": LoginCodeDuration.String()}
	if err := c.call(ctx, http.MethodPost, "users/"+url.PathEscape(userID)+"/one-time-access-token", body, &created); err != nil {
		return "", err
	}
	if created.Token == "" {
		return "", errors.New("PocketID returned no login code")
	}
	return created.Token, nil
}

// Delete removes a user.
func (c *Client) Delete(ctx context.Context, userID string) error {
	return c.call(ctx, http.MethodDelete, "users/"+url.PathEscape(userID), nil, nil)
}

// call sends a request to the admin API and reads its JSON reply into out.
func (c *Client) call(ctx context.Context, method, path string, in, out any) error {
	var body io.Reader
	if in != nil {
		encoded, err := json.Marshal(in)
		if err != nil {
			return err
		}
		body = bytes.NewReader(encoded)
	}
	target := c.baseURL.JoinPath("api", "admin").String() + "/" + path
	req, err := http.NewRequestWithContext(ctx, method, target, body)
	if err != nil {
		return err
	}
	req.Header.Set("X-API-Key", c.apiKey)
	req.Header.Set("Accept", "application/json")
	if in != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := c.http.Do(req)
	if err != nil {
		// The error names the URL, which holds no secrets.
		return fmt.Errorf("call PocketID: %w", err)
	}
	defer res.Body.Close()
	reply, err := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if err != nil {
		return fmt.Errorf("read PocketID's reply: %w", err)
	}
	if res.StatusCode >= 300 {
		var problem struct {
			Error string `json:"error"`
		}
		json.Unmarshal(reply, &problem)
		return &Error{Status: res.StatusCode, Message: truncate(problem.Error, 200)}
	}
	if out == nil || len(reply) == 0 {
		return nil
	}
	if err := json.Unmarshal(reply, out); err != nil {
		return fmt.Errorf("read PocketID's reply: %w", err)
	}
	return nil
}

var notUsername = regexp.MustCompile(`[^a-z0-9_.@-]+`)

// Username makes a PocketID username from an email, with an optional suffix.
// PocketID's usernames start and end with a letter or digit, and hold at most
// 50 characters.
func Username(email, suffix string) string {
	local, _, _ := strings.Cut(strings.ToLower(email), "@")
	name := strings.Trim(notUsername.ReplaceAllString(local, "-"), "_.@-")
	if name == "" {
		name = "user"
	}
	limit := 50
	if suffix != "" {
		limit -= len(suffix) + 1
	}
	name = strings.Trim(truncate(name, limit), "_.@-")
	if suffix != "" {
		name += "-" + suffix
	}
	return name
}

func truncate(s string, limit int) string {
	if r := []rune(s); len(r) > limit {
		return string(r[:limit])
	}
	return s
}

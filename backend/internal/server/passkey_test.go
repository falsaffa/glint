package server_test

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"testing"

	"connectrpc.com/connect"
	"github.com/go-webauthn/webauthn/protocol/webauthncbor"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/gen/glint/v1/glintv1connect"
	"github.com/falsaffa/glint/backend/internal/auth"
)

// authenticator stands in for a device that keeps passkeys, as a browser
// would use it. It keeps one passkey.
type authenticator struct {
	// origin is the page's origin, which the browser reports.
	origin string
	// skipVerification answers without checking it's the person.
	skipVerification bool

	key        *ecdsa.PrivateKey
	id         []byte
	rpID       string
	userHandle []byte
	counter    uint32
}

func newAuthenticator(t *testing.T, origin string) *authenticator {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	id := make([]byte, 16)
	rand.Read(id)
	return &authenticator{origin: origin, key: key, id: id}
}

var b64 = base64.RawURLEncoding

func (k *authenticator) flags() byte {
	const userPresent, userVerified = 0x01, 0x04
	if k.skipVerification {
		return userPresent
	}
	return userPresent | userVerified
}

func (k *authenticator) clientData(kind, challenge string) []byte {
	data, _ := json.Marshal(map[string]any{"type": kind, "challenge": challenge, "origin": k.origin, "crossOrigin": false})
	return data
}

// create answers a registration's options with a new passkey.
func (k *authenticator) create(t *testing.T, options []byte) []byte {
	t.Helper()
	var o struct {
		PublicKey struct {
			Challenge string `json:"challenge"`
			RP        struct {
				ID string `json:"id"`
			} `json:"rp"`
			User struct {
				ID string `json:"id"`
			} `json:"user"`
		} `json:"publicKey"`
	}
	if err := json.Unmarshal(options, &o); err != nil {
		t.Fatalf("%v: %s", err, options)
	}
	k.rpID = o.PublicKey.RP.ID
	var err error
	if k.userHandle, err = b64.DecodeString(o.PublicKey.User.ID); err != nil {
		t.Fatal(err)
	}
	pub, err := k.key.PublicKey.Bytes()
	if err != nil {
		t.Fatal(err)
	}
	coseKey, err := webauthncbor.Marshal(map[int]any{1: 2, 3: -7, -1: 1, -2: pub[1:33], -3: pub[33:]})
	if err != nil {
		t.Fatal(err)
	}
	const attested = 0x40
	rpHash := sha256.Sum256([]byte(k.rpID))
	authData := append(rpHash[:], k.flags()|attested)
	authData = binary.BigEndian.AppendUint32(authData, k.counter)
	authData = append(authData, make([]byte, 16)...) // No AAGUID.
	authData = binary.BigEndian.AppendUint16(authData, uint16(len(k.id)))
	authData = append(authData, k.id...)
	authData = append(authData, coseKey...)
	attestation, err := webauthncbor.Marshal(map[string]any{"fmt": "none", "attStmt": map[string]any{}, "authData": authData})
	if err != nil {
		t.Fatal(err)
	}
	answer, _ := json.Marshal(map[string]any{
		"id": b64.EncodeToString(k.id), "rawId": b64.EncodeToString(k.id), "type": "public-key",
		"response": map[string]any{
			"clientDataJSON":    b64.EncodeToString(k.clientData("webauthn.create", o.PublicKey.Challenge)),
			"attestationObject": b64.EncodeToString(attestation),
			"transports":        []string{"internal"},
		},
		"clientExtensionResults": map[string]any{},
	})
	return answer
}

// get answers a sign-in's options with the passkey.
func (k *authenticator) get(t *testing.T, options []byte) []byte {
	t.Helper()
	var o struct {
		PublicKey struct {
			Challenge string `json:"challenge"`
		} `json:"publicKey"`
	}
	if err := json.Unmarshal(options, &o); err != nil {
		t.Fatalf("%v: %s", err, options)
	}
	k.counter++
	rpHash := sha256.Sum256([]byte(k.rpID))
	authData := binary.BigEndian.AppendUint32(append(rpHash[:], k.flags()), k.counter)
	clientData := k.clientData("webauthn.get", o.PublicKey.Challenge)
	clientHash := sha256.Sum256(clientData)
	digest := sha256.Sum256(append(append([]byte{}, authData...), clientHash[:]...))
	signature, err := ecdsa.SignASN1(rand.Reader, k.key, digest[:])
	if err != nil {
		t.Fatal(err)
	}
	answer, _ := json.Marshal(map[string]any{
		"id": b64.EncodeToString(k.id), "rawId": b64.EncodeToString(k.id), "type": "public-key",
		"response": map[string]any{
			"clientDataJSON":    b64.EncodeToString(clientData),
			"authenticatorData": b64.EncodeToString(authData),
			"signature":         b64.EncodeToString(signature),
			"userHandle":        b64.EncodeToString(k.userHandle),
		},
		"clientExtensionResults": map[string]any{},
	})
	return answer
}

// post sends JSON as the page would, and returns the reply's status and body.
func post(t *testing.T, client *http.Client, address string, body []byte) (int, []byte) {
	t.Helper()
	res, err := client.Post(address, "application/json", bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var out bytes.Buffer
	out.ReadFrom(res.Body)
	return res.StatusCode, out.Bytes()
}

// reason is the error a passkey endpoint gave, or "".
func reason(body []byte) string {
	var r struct {
		Error string `json:"error"`
	}
	json.Unmarshal(body, &r)
	return r.Error
}

// register makes a passkey on k through the page's two steps, for purpose
// with what else it needs, and returns the second step's reply.
func (a *app) register(t *testing.T, client *http.Client, k *authenticator, start map[string]string) (int, []byte) {
	t.Helper()
	body, _ := json.Marshal(start)
	status, options := post(t, client, a.url+"/auth/passkey/register/start", body)
	if status != http.StatusOK {
		return status, options
	}
	return post(t, client, a.url+"/auth/passkey/register/finish?purpose="+start["purpose"], k.create(t, options))
}

// passkeySignIn signs in with k, and returns the reply.
func (a *app) passkeySignIn(t *testing.T, client *http.Client, k *authenticator) (int, []byte) {
	t.Helper()
	status, options := post(t, client, a.url+"/auth/passkey/sign-in/start", nil)
	if status != http.StatusOK {
		t.Fatalf("starting: %d %s", status, options)
	}
	return post(t, client, a.url+"/auth/passkey/sign-in/finish", k.get(t, options))
}

// setUpWithPasskey makes the first Admin with a passkey on k.
func (a *app) setUpWithPasskey(t *testing.T, client *http.Client, k *authenticator) {
	t.Helper()
	token, err := a.auth.Store().CreateSetupLink(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if status, body := a.register(t, client, k, map[string]string{
		"purpose": "setup", "token": token, "name": "Ada Admin", "email": "ada@example.com",
	}); status != http.StatusOK {
		t.Fatalf("setting up: %d %s", status, body)
	}
}

func setUp(t *testing.T, a *app) bool {
	t.Helper()
	res, err := http.Get(a.url + "/auth/setup")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var state struct {
		SetUp bool `json:"setUp"`
	}
	json.NewDecoder(res.Body).Decode(&state)
	return state.SetUp
}

func TestANewGlintNeedsItsSetupLink(t *testing.T) {
	a := newApp(t)
	if setUp(t, a) {
		t.Fatal("a new Glint says it's set up")
	}
	// Whoever signs in first doesn't become its Admin.
	res, err := browser(t).Get(a.url + "/auth/oidc/acme/login")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if got := res.Request.URL.Query().Get("sign_in_error"); got != "not_set_up" {
		t.Fatalf("ended at %s", res.Request.URL)
	}
	k := newAuthenticator(t, a.url)
	if status, body := a.register(t, browser(t), k, map[string]string{
		"purpose": "setup", "token": "made-up", "name": "Eve", "email": "eve@example.com",
	}); status == http.StatusOK || reason(body) != "link_invalid" {
		t.Fatalf("a made-up link: %d %s", status, body)
	}

	// The setup link makes them its Admin, signed in.
	client := browser(t)
	a.setUpWithPasskey(t, client, k)
	user, err := a.currentUser(t, client)
	if err != nil || user.Role != glintv1.Role_ROLE_ADMIN || user.Name != "Ada Admin" || user.Email != "ada@example.com" {
		t.Fatalf("got %v, %v", user, err)
	}
	if !setUp(t, a) || a.count(t, "users") != 1 || a.count(t, "passkeys") != 1 {
		t.Fatal("setting up didn't make one user with one passkey")
	}
	// Once set up, there's no other setup link to make.
	if _, err := a.auth.Store().CreateSetupLink(t.Context()); !errors.Is(err, auth.ErrSetUp) {
		t.Fatalf("got %v", err)
	}
}

func TestASetupLinkWorksOnce(t *testing.T) {
	a := newApp(t)
	first, err := a.auth.Store().CreateSetupLink(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	// A new one replaces it.
	token, err := a.auth.Store().CreateSetupLink(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	start := map[string]string{"purpose": "setup", "token": first, "name": "Ada", "email": "ada@example.com"}
	if status, body := a.register(t, browser(t), newAuthenticator(t, a.url), start); status == http.StatusOK || reason(body) != "link_invalid" {
		t.Fatalf("a replaced link: %d %s", status, body)
	}
	start["token"] = token
	if status, body := a.register(t, browser(t), newAuthenticator(t, a.url), start); status != http.StatusOK {
		t.Fatalf("setting up: %d %s", status, body)
	}
	if status, body := a.register(t, browser(t), newAuthenticator(t, a.url), start); status == http.StatusOK || reason(body) != "link_used" {
		t.Fatalf("a used link: %d %s", status, body)
	}
	if a.count(t, "users") != 1 {
		t.Fatal("a second Admin was made")
	}
}

func TestSettingUpWithTheProvider(t *testing.T) {
	a := newApp(t)
	token, err := a.auth.Store().CreateSetupLink(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	client := browser(t)
	res, err := client.Get(a.url + "/auth/oidc/acme/login?setup=" + url.QueryEscape(token))
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if user, err := a.currentUser(t, client); err != nil || user.Role != glintv1.Role_ROLE_ADMIN || user.Email != "tess@example.com" {
		t.Fatalf("ended at %s: %v, %v", res.Request.URL, user, err)
	}
	// The link is used up.
	a.provider.subject = "subject-2"
	res, err = browser(t).Get(a.url + "/auth/oidc/acme/login?setup=" + url.QueryEscape(token))
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if got := res.Request.URL.Query().Get("sign_in_error"); got != "set_up" && got != "link_used" {
		t.Fatalf("ended at %s", res.Request.URL)
	}
}

func TestSigningInWithAPasskey(t *testing.T) {
	a := newApp(t)
	k := newAuthenticator(t, a.url)
	a.setUpWithPasskey(t, browser(t), k)

	client := browser(t)
	if status, body := a.passkeySignIn(t, client, k); status != http.StatusOK {
		t.Fatalf("signing in: %d %s", status, body)
	}
	if user, err := a.currentUser(t, client); err != nil || user.Email != "ada@example.com" {
		t.Fatalf("got %v, %v", user, err)
	}
	var counter int
	if err := a.pool.QueryRow(t.Context(), `
		SELECT (credential->'authenticator'->>'signCount')::int FROM passkeys WHERE last_used_at IS NOT NULL`).Scan(&counter); err != nil || counter != 1 {
		t.Fatalf("the passkey's use wasn't saved: %d, %v", counter, err)
	}
}

func TestPasskeyAnswersAreChecked(t *testing.T) {
	a := newApp(t)
	k := newAuthenticator(t, a.url)
	a.setUpWithPasskey(t, browser(t), k)
	sessions := a.count(t, "sessions")

	// An answer can't be used twice: its challenge is gone.
	client := browser(t)
	_, options := post(t, client, a.url+"/auth/passkey/sign-in/start", nil)
	answer := k.get(t, options)
	if status, _ := post(t, client, a.url+"/auth/passkey/sign-in/finish", answer); status != http.StatusOK {
		t.Fatal("the first answer should work")
	}
	if status, _ := post(t, client, a.url+"/auth/passkey/sign-in/finish", answer); status == http.StatusOK {
		t.Fatal("an answer was replayed")
	}
	// Nor answer a newer challenge.
	post(t, client, a.url+"/auth/passkey/sign-in/start", nil)
	if status, _ := post(t, client, a.url+"/auth/passkey/sign-in/finish", answer); status == http.StatusOK {
		t.Fatal("an old answer was accepted for a new challenge")
	}
	// Nor a challenge sent to another browser.
	_, options = post(t, browser(t), a.url+"/auth/passkey/sign-in/start", nil)
	if status, _ := post(t, browser(t), a.url+"/auth/passkey/sign-in/finish", k.get(t, options)); status == http.StatusOK {
		t.Fatal("another browser's challenge was accepted")
	}

	// A page on another site can't use it.
	k.origin = "https://evil.example"
	if status, _ := a.passkeySignIn(t, browser(t), k); status == http.StatusOK {
		t.Fatal("an answer from another origin was accepted")
	}
	k.origin = a.url

	// It must check that it's the person.
	k.skipVerification = true
	if status, _ := a.passkeySignIn(t, browser(t), k); status == http.StatusOK {
		t.Fatal("an answer without user verification was accepted")
	}
	k.skipVerification = false

	// A passkey Glint doesn't know.
	stranger := newAuthenticator(t, a.url)
	stranger.rpID, stranger.userHandle = k.rpID, k.userHandle
	if status, body := a.passkeySignIn(t, browser(t), stranger); status == http.StatusOK {
		t.Fatalf("an unknown passkey was accepted: %s", body)
	}

	// Someone deactivated.
	if _, err := a.pool.Exec(t.Context(), `UPDATE users SET deactivated_at = now()`); err != nil {
		t.Fatal(err)
	}
	if status, body := a.passkeySignIn(t, browser(t), k); status == http.StatusOK || reason(body) != "deactivated" {
		t.Fatalf("a deactivated person: %d %s", status, body)
	}
	if got := a.count(t, "sessions"); got != sessions+1 {
		t.Fatalf("%d sessions were made, want 1", got-sessions)
	}
}

func TestSignInLinksAddAWayIn(t *testing.T) {
	a := newApp(t)
	// Ada set up Glint with the provider, and has no passkey.
	a.signIn(t, browser(t))
	var userID string
	if err := a.pool.QueryRow(t.Context(), `SELECT id FROM users`).Scan(&userID); err != nil {
		t.Fatal(err)
	}
	token, err := a.auth.Store().CreateSignInLink(t.Context(), userID, "")
	if err != nil {
		t.Fatal(err)
	}
	res, err := http.Get(a.url + "/auth/links/" + token)
	if err != nil {
		t.Fatal(err)
	}
	var link map[string]string
	json.NewDecoder(res.Body).Decode(&link)
	res.Body.Close()
	if link["purpose"] != auth.LinkSignIn || link["email"] != "tess@example.com" {
		t.Fatalf("got %v", link)
	}

	k := newAuthenticator(t, a.url)
	client := browser(t)
	if status, body := a.register(t, client, k, map[string]string{"purpose": "link", "token": token}); status != http.StatusOK {
		t.Fatalf("using the link: %d %s", status, body)
	}
	if user, err := a.currentUser(t, client); err != nil || user.Id != userID {
		t.Fatalf("got %v, %v", user, err)
	}
	// It works once.
	if status, body := a.register(t, browser(t), newAuthenticator(t, a.url), map[string]string{"purpose": "link", "token": token}); status == http.StatusOK || reason(body) != "link_used" {
		t.Fatalf("a used link: %d %s", status, body)
	}
	// The new passkey signs them in, and so does the provider still.
	if status, body := a.passkeySignIn(t, browser(t), k); status != http.StatusOK {
		t.Fatalf("the new passkey: %d %s", status, body)
	}
	if _, err := a.currentUser(t, func() *http.Client { c := browser(t); a.signIn(t, c); return c }()); err != nil {
		t.Fatal(err)
	}

	// An expired link doesn't work.
	token, err = a.auth.Store().CreateSignInLink(t.Context(), userID, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.pool.Exec(t.Context(), `UPDATE sign_in_links SET expires_at = now() WHERE used_at IS NULL`); err != nil {
		t.Fatal(err)
	}
	if status, body := a.register(t, browser(t), newAuthenticator(t, a.url), map[string]string{"purpose": "link", "token": token}); status == http.StatusOK || reason(body) != "link_expired" {
		t.Fatalf("an expired link: %d %s", status, body)
	}
}

func TestJoiningWithAPasskey(t *testing.T) {
	a := newApp(t)
	a.signIn(t, browser(t))
	a.invite(t, "ben-link", "Ben", "ben@example.com", "editor")
	_, err := a.pool.Exec(t.Context(), `
		WITH g AS (INSERT INTO groups (name) VALUES ('Sales') RETURNING id)
		INSERT INTO invitation_groups (invitation_id, group_id) SELECT invitations.id, g.id FROM invitations, g`)
	if err != nil {
		t.Fatal(err)
	}

	k := newAuthenticator(t, a.url)
	client := browser(t)
	if status, body := a.register(t, client, k, map[string]string{"purpose": "invite", "token": "ben-link"}); status != http.StatusOK {
		t.Fatalf("joining: %d %s", status, body)
	}
	user, err := a.currentUser(t, client)
	if err != nil || user.Name != "Ben" || user.Email != "ben@example.com" || user.Role != glintv1.Role_ROLE_EDITOR {
		t.Fatalf("got %v, %v", user, err)
	}
	var groups int
	err = a.pool.QueryRow(t.Context(), `
		SELECT count(*) FROM group_members m JOIN groups g ON g.id = m.group_id WHERE g.name = 'Sales' AND m.user_id = $1`,
		user.Id).Scan(&groups)
	if err != nil || groups != 1 {
		t.Fatalf("in %d groups: %v", groups, err)
	}
	// The passkey signs them in from then on.
	if status, body := a.passkeySignIn(t, browser(t), k); status != http.StatusOK {
		t.Fatalf("signing in: %d %s", status, body)
	}

	// The link works once.
	if status, body := a.register(t, browser(t), newAuthenticator(t, a.url), map[string]string{"purpose": "invite", "token": "ben-link"}); status == http.StatusOK || reason(body) != "link_used" {
		t.Fatalf("a used link: %d %s", status, body)
	}
	// One revoked between starting and finishing doesn't work either.
	a.invite(t, "cy-link", "Cy", "cy@example.com", "viewer")
	cy := browser(t)
	status, options := post(t, cy, a.url+"/auth/passkey/register/start", []byte(`{"purpose":"invite","token":"cy-link"}`))
	if status != http.StatusOK {
		t.Fatalf("starting: %d %s", status, options)
	}
	if _, err := a.pool.Exec(t.Context(), `DELETE FROM invitations WHERE used_at IS NULL`); err != nil {
		t.Fatal(err)
	}
	answer := newAuthenticator(t, a.url).create(t, options)
	if status, body := post(t, cy, a.url+"/auth/passkey/register/finish?purpose=invite", answer); status == http.StatusOK || reason(body) != "link_invalid" {
		t.Fatalf("a revoked invitation: %d %s", status, body)
	}
	if a.count(t, "users") != 2 {
		t.Fatalf("%d users", a.count(t, "users"))
	}
}

func TestPeopleManageTheirWaysIn(t *testing.T) {
	a := newApp(t)
	k := newAuthenticator(t, a.url)
	client := browser(t)
	a.setUpWithPasskey(t, client, k)
	account := glintv1connect.NewAccountServiceClient(client, a.url)
	ways, err := account.ListWaysIn(t.Context(), connect.NewRequest(&glintv1.ListWaysInRequest{}))
	if err != nil || len(ways.Msg.Passkeys) != 1 || ways.Msg.Passkeys[0].Name != "Passkey 1" || len(ways.Msg.Identities) != 0 {
		t.Fatalf("got %v, %v", ways, err)
	}
	first := ways.Msg.Passkeys[0].Id

	// The last way in can't go.
	_, err = account.RemovePasskey(t.Context(), connect.NewRequest(&glintv1.RemovePasskeyRequest{Id: first}))
	wantCode(t, err, connect.CodeFailedPrecondition)

	renamed, err := account.RenamePasskey(t.Context(), connect.NewRequest(&glintv1.RenamePasskeyRequest{Id: first, Name: " iPhone "}))
	if err != nil || renamed.Msg.Passkey.Name != "iPhone" {
		t.Fatalf("got %v, %v", renamed, err)
	}

	// Adding a second one needs only the session.
	second := newAuthenticator(t, a.url)
	if status, body := a.register(t, client, second, map[string]string{"purpose": "add"}); status != http.StatusOK {
		t.Fatalf("adding: %d %s", status, body)
	}
	if status, body := a.register(t, browser(t), newAuthenticator(t, a.url), map[string]string{"purpose": "add"}); status != http.StatusUnauthorized || reason(body) != "signed_out" {
		t.Fatalf("adding without a session: %d %s", status, body)
	}
	if _, err := account.RemovePasskey(t.Context(), connect.NewRequest(&glintv1.RemovePasskeyRequest{Id: first})); err != nil {
		t.Fatal(err)
	}
	if status, _ := a.passkeySignIn(t, browser(t), k); status == http.StatusOK {
		t.Fatal("a removed passkey still signs in")
	}
	if status, body := a.passkeySignIn(t, browser(t), second); status != http.StatusOK {
		t.Fatalf("the second passkey: %d %s", status, body)
	}

	// Linking the provider adds it as a way in.
	res, err := client.Get(a.url + "/auth/oidc/acme/login?add")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.Request.URL.Path != "/account" || res.Request.URL.Query().Get("linked") != "1" {
		t.Fatalf("ended at %s", res.Request.URL)
	}
	ways, err = account.ListWaysIn(t.Context(), connect.NewRequest(&glintv1.ListWaysInRequest{}))
	if err != nil || len(ways.Msg.Passkeys) != 1 || len(ways.Msg.Identities) != 1 || ways.Msg.Identities[0].Email != "tess@example.com" {
		t.Fatalf("got %v, %v", ways, err)
	}
	// So the provider signs them in.
	other := browser(t)
	a.signIn(t, other)
	if user, err := a.currentUser(t, other); err != nil || user.Email != "tess@example.com" || a.count(t, "users") != 1 {
		t.Fatalf("got %v, %v", user, err)
	}

	// Someone else's passkey isn't theirs to rename or remove.
	_, err = account.RenamePasskey(t.Context(), connect.NewRequest(&glintv1.RenamePasskeyRequest{Id: "00000000-0000-0000-0000-000000000000", Name: "x"}))
	wantCode(t, err, connect.CodeNotFound)
	if _, err := account.UnlinkIdentity(t.Context(), connect.NewRequest(&glintv1.UnlinkIdentityRequest{Id: ways.Msg.Identities[0].Id})); err != nil {
		t.Fatal(err)
	}
}

func TestAnIdentityBelongsToOnePerson(t *testing.T) {
	a := newApp(t)
	// Tess set up Glint with the provider. Ben has only a passkey.
	a.signIn(t, browser(t))
	var benID string
	if err := a.pool.QueryRow(t.Context(), `
		INSERT INTO users (email, name, role) VALUES ('ben@example.com', 'Ben', 'editor') RETURNING id`).Scan(&benID); err != nil {
		t.Fatal(err)
	}
	token, err := a.auth.Store().CreateSignInLink(t.Context(), benID, "")
	if err != nil {
		t.Fatal(err)
	}
	// Ben can't take Tess's identity with his link.
	res, err := browser(t).Get(a.url + "/auth/oidc/acme/login?link=" + url.QueryEscape(token))
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if got := res.Request.URL.Query().Get("sign_in_error"); got != "identity_taken" {
		t.Fatalf("ended at %s", res.Request.URL)
	}
	// And the link still works, since nothing was saved.
	if _, err := a.auth.Store().Link(t.Context(), token); err != nil {
		t.Fatal(err)
	}
}

package settings_test

import (
	"context"
	"errors"
	"net/url"
	"reflect"
	"strings"
	"sync"
	"testing"

	"connectrpc.com/connect"
	"github.com/jackc/pgx/v5/pgxpool"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/gen/glint/v1/glintv1connect"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/database"
	"github.com/falsaffa/glint/backend/internal/email"
	"github.com/falsaffa/glint/backend/internal/pocketid"
	"github.com/falsaffa/glint/backend/internal/settings"
	"github.com/falsaffa/glint/backend/internal/testdb"
	"github.com/falsaffa/glint/backend/migrations"
)

// fakePocketID keeps users in memory, as PocketID's admin API would.
type fakePocketID struct {
	mu       sync.Mutex
	users    map[string]pocketid.User
	passkeys map[string]bool
	codes    int
	deleted  []string
}

func (p *fakePocketID) FindByEmail(_ context.Context, address string) (pocketid.User, bool, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, u := range p.users {
		if strings.EqualFold(u.Email, address) {
			return u, true, nil
		}
	}
	return pocketid.User{}, false, nil
}

func (p *fakePocketID) Create(_ context.Context, _, address string) (pocketid.User, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	u := pocketid.User{ID: "pid-" + strings.ToLower(address), Email: address}
	p.users[u.ID] = u
	return u, nil
}

func (p *fakePocketID) HasPasskey(_ context.Context, id string) (bool, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.passkeys[id], nil
}

func (p *fakePocketID) LoginCode(context.Context, string) (string, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.codes++
	return "code", nil
}

func (p *fakePocketID) Delete(_ context.Context, id string) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	delete(p.users, id)
	p.deleted = append(p.deleted, id)
	return nil
}

// outbox keeps the email that would be sent.
type outbox struct {
	mu   sync.Mutex
	sent []email.Message
	fail bool
}

func (o *outbox) Send(_ context.Context, m email.Message) error {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.fail {
		return errors.New("mail server is down")
	}
	o.sent = append(o.sent, m)
	return nil
}

// lastLink is the invitation link in the last email.
func (o *outbox) lastLink(t *testing.T) string {
	t.Helper()
	o.mu.Lock()
	defer o.mu.Unlock()
	if len(o.sent) == 0 {
		t.Fatal("no email was sent")
	}
	for _, field := range strings.Fields(o.sent[len(o.sent)-1].Text) {
		if strings.Contains(field, "/invite/") {
			return field
		}
	}
	t.Fatal("the email has no link")
	return ""
}

type fixture struct {
	*settings.Service
	pool     *pgxpool.Pool
	auth     *auth.Store
	pocketID *fakePocketID
	outbox   *outbox
	// admin is a context for requests by the first user, an Admin.
	admin context.Context
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	ctx := t.Context()
	pool, err := database.Open(ctx, testdb.New(t), "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if _, err := database.Migrate(ctx, pool, migrations.FS); err != nil {
		t.Fatal(err)
	}
	f := &fixture{
		pool:     pool,
		auth:     auth.NewStore(pool),
		pocketID: &fakePocketID{users: map[string]pocketid.User{}, passkeys: map[string]bool{}},
		outbox:   &outbox{},
	}
	f.Service = &settings.Service{
		Store: settings.NewStore(pool), PocketID: f.pocketID, Email: f.outbox,
		BaseURL: &url.URL{Scheme: "https", Host: "glint.example.com"}, SignInLinks: f.auth,
	}
	// A new Glint's first Admin comes from its setup link.
	f.admin = f.add(t, "admin", auth.RoleAdmin)
	return f
}

func identity(subject string) auth.Identity {
	return auth.Identity{Provider: settings.Provider, Subject: subject, Email: subject + "@example.com", Name: subject}
}

// signIn signs someone in, and returns a context for their requests.
func (f *fixture) signIn(t *testing.T, subject string) context.Context {
	t.Helper()
	return f.accept(t, subject, "")
}

// accept is signIn for someone who opened an invitation's link.
func (f *fixture) accept(t *testing.T, subject, link string) context.Context {
	t.Helper()
	token, err := f.auth.SignInInvited(t.Context(), identity(subject), token(link))
	if err != nil {
		t.Fatalf("sign in %s: %v", subject, err)
	}
	user, err := f.auth.UserByToken(t.Context(), token)
	if err != nil {
		t.Fatal(err)
	}
	return auth.WithUser(t.Context(), user)
}

// add makes an account with a role, without an invitation.
func (f *fixture) add(t *testing.T, subject string, role auth.Role) context.Context {
	t.Helper()
	if _, err := f.auth.AddUser(t.Context(), identity(subject), role); err != nil {
		t.Fatal(err)
	}
	return f.signIn(t, subject)
}

func (f *fixture) invite(t *testing.T, name, address string, role glintv1.Role) *glintv1.CreateInvitationResponse {
	t.Helper()
	res, err := f.CreateInvitation(f.admin, connect.NewRequest(&glintv1.CreateInvitationRequest{Name: name, Email: address, Role: role}))
	if err != nil {
		t.Fatal(err)
	}
	return res.Msg
}

func (f *fixture) users(t *testing.T) *glintv1.ListUsersResponse {
	t.Helper()
	res, err := f.ListUsers(f.admin, connect.NewRequest(&glintv1.ListUsersRequest{}))
	if err != nil {
		t.Fatal(err)
	}
	return res.Msg
}

func token(link string) string {
	return link[strings.LastIndex(link, "/")+1:]
}

func TestGlintIsInvitationOnly(t *testing.T) {
	f := newFixture(t)
	if _, err := f.auth.SignIn(t.Context(), identity("stranger")); !errors.Is(err, auth.ErrNotInvited) {
		t.Fatalf("got %v", err)
	}
	// Someone with an account signs in as before.
	f.signIn(t, "admin")
}

func TestInvitationGivesItsRole(t *testing.T) {
	f := newFixture(t)
	res := f.invite(t, "Ada Lovelace", "ada@example.com", glintv1.Role_ROLE_VIEWER)
	if !res.Emailed || res.Link != f.outbox.lastLink(t) || !strings.HasPrefix(res.Link, "https://glint.example.com/invite/") {
		t.Fatalf("got %+v", res)
	}
	subject := "pid-ada@example.com"
	if _, ok := f.pocketID.users[subject]; !ok {
		t.Fatal("no PocketID user was made")
	}
	if got := f.users(t).Invitations; len(got) != 1 || got[0].Email != "ada@example.com" || got[0].InvitedBy != "admin" {
		t.Fatalf("got %v", got)
	}

	// Someone new gets a login code to add a passkey with.
	code, err := f.Open(t.Context(), token(res.Link))
	if err != nil || code != "code" {
		t.Fatalf("got %q, %v", code, err)
	}
	// Having added one, they sign in as usual.
	f.pocketID.passkeys[subject] = true
	if code, err := f.Open(t.Context(), token(res.Link)); err != nil || code != "" {
		t.Fatalf("got %q, %v", code, err)
	}

	ada := f.accept(t, subject, res.Link)
	if user := auth.CurrentUser(ada); user.Role != auth.RoleViewer || user.Name != subject {
		t.Fatalf("got %+v", user)
	}
	if _, err := f.Open(t.Context(), token(res.Link)); !errors.Is(err, auth.ErrInviteUsed) {
		t.Fatalf("a used link: %v", err)
	}
	if got := f.users(t); len(got.Invitations) != 0 || len(got.Users) != 2 {
		t.Fatalf("got %v", got)
	}
}

func TestAnExistingPocketIDUserIsUsed(t *testing.T) {
	f := newFixture(t)
	f.pocketID.users["existing"] = pocketid.User{ID: "existing", Email: "Ben@Example.com"}
	res := f.invite(t, "Ben", "ben@example.com", glintv1.Role_ROLE_EDITOR)
	if len(f.pocketID.users) != 1 {
		t.Fatal("made a second PocketID user")
	}
	// They have a passkey already, so they go straight to signing in.
	if code, err := f.Open(t.Context(), token(res.Link)); err != nil || code != "" {
		t.Fatalf("got %q, %v", code, err)
	}
	if role := auth.CurrentUser(f.accept(t, "existing", res.Link)).Role; role != auth.RoleEditor {
		t.Fatalf("got %s", role)
	}

	// Revoking an invitation for a PocketID user Glint didn't make leaves them alone.
	f.pocketID.users["other"] = pocketid.User{ID: "other", Email: "cy@example.com"}
	cy := f.invite(t, "Cy", "cy@example.com", glintv1.Role_ROLE_EDITOR)
	if _, err := f.RevokeInvitation(f.admin, connect.NewRequest(&glintv1.RevokeInvitationRequest{Id: cy.Invitation.Id})); err != nil {
		t.Fatal(err)
	}
	if len(f.pocketID.deleted) != 0 {
		t.Fatalf("deleted %v", f.pocketID.deleted)
	}
}

// PocketID may let people change their own email, so having the one that was
// invited proves nothing.
func TestTakingAnInvitedEmailIsNotEnough(t *testing.T) {
	f := newFixture(t)
	f.pocketID.users["mallory"] = pocketid.User{ID: "mallory", Email: "boss@example.com"}
	first := f.invite(t, "Boss", "boss@example.com", glintv1.Role_ROLE_ADMIN)
	other := f.invite(t, "Ada", "ada@example.com", glintv1.Role_ROLE_ADMIN)
	if _, err := f.ResendInvitation(f.admin, connect.NewRequest(&glintv1.ResendInvitationRequest{Id: first.Invitation.Id})); err != nil {
		t.Fatal(err)
	}
	for name, link := range map[string]string{"no link": "", "a replaced link": first.Link, "someone else's link": other.Link} {
		if _, err := f.auth.SignInInvited(t.Context(), identity("mallory"), token(link)); !errors.Is(err, auth.ErrNeedsInviteLink) {
			t.Errorf("%s: got %v", name, err)
		}
	}
	if got := f.users(t); len(got.Users) != 1 || len(got.Invitations) != 2 {
		t.Fatalf("got %v", got)
	}
	// Someone who isn't invited can't use a link that was passed on.
	if _, err := f.auth.SignInInvited(t.Context(), identity("stranger"), token(other.Link)); !errors.Is(err, auth.ErrNotInvited) {
		t.Fatalf("got %v", err)
	}
}

func TestNewLinksReplaceOldOnes(t *testing.T) {
	f := newFixture(t)
	first := f.invite(t, "Ada", "ada@example.com", glintv1.Role_ROLE_EDITOR)
	id := first.Invitation.Id

	if _, err := f.ResendInvitation(f.admin, connect.NewRequest(&glintv1.ResendInvitationRequest{Id: id})); err != nil {
		t.Fatal(err)
	}
	resent := f.outbox.lastLink(t)
	copied, err := f.CreateInvitationLink(f.admin, connect.NewRequest(&glintv1.CreateInvitationLinkRequest{Id: id}))
	if err != nil {
		t.Fatal(err)
	}
	for _, old := range []string{first.Link, resent} {
		if _, err := f.Open(t.Context(), token(old)); !errors.Is(err, auth.ErrInviteUnknown) {
			t.Errorf("an old link: %v", err)
		}
	}
	if _, err := f.Open(t.Context(), token(copied.Msg.Link)); err != nil {
		t.Fatal(err)
	}
	if len(f.outbox.sent) != 2 {
		t.Fatalf("sent %d emails; copying a link sends none", len(f.outbox.sent))
	}
}

func TestRevokingDeletesTheUnusedPocketIDUser(t *testing.T) {
	f := newFixture(t)
	res := f.invite(t, "Ada", "ada@example.com", glintv1.Role_ROLE_EDITOR)
	if _, err := f.RevokeInvitation(f.admin, connect.NewRequest(&glintv1.RevokeInvitationRequest{Id: res.Invitation.Id})); err != nil {
		t.Fatal(err)
	}
	if len(f.pocketID.deleted) != 1 {
		t.Fatalf("deleted %v", f.pocketID.deleted)
	}
	if _, err := f.Open(t.Context(), token(res.Link)); !errors.Is(err, auth.ErrInviteUnknown) {
		t.Fatalf("a revoked link: %v", err)
	}
	if _, err := f.auth.SignIn(t.Context(), identity("pid-ada@example.com")); !errors.Is(err, auth.ErrNotInvited) {
		t.Fatalf("got %v", err)
	}

	// Once they've added a passkey, they may use PocketID for other apps.
	res = f.invite(t, "Ben", "ben@example.com", glintv1.Role_ROLE_EDITOR)
	f.pocketID.passkeys["pid-ben@example.com"] = true
	if _, err := f.RevokeInvitation(f.admin, connect.NewRequest(&glintv1.RevokeInvitationRequest{Id: res.Invitation.Id})); err != nil {
		t.Fatal(err)
	}
	if len(f.pocketID.deleted) != 1 {
		t.Fatalf("deleted %v", f.pocketID.deleted)
	}
}

func TestExpiredInvitationsDontWork(t *testing.T) {
	f := newFixture(t)
	res := f.invite(t, "Ada", "ada@example.com", glintv1.Role_ROLE_EDITOR)
	if _, err := f.pool.Exec(t.Context(), `UPDATE invitations SET expires_at = now() - interval '1 second'`); err != nil {
		t.Fatal(err)
	}
	if _, err := f.Open(t.Context(), token(res.Link)); !errors.Is(err, auth.ErrInviteExpired) {
		t.Fatalf("got %v", err)
	}
	if _, err := f.auth.SignIn(t.Context(), identity("pid-ada@example.com")); !errors.Is(err, auth.ErrNotInvited) {
		t.Fatalf("got %v", err)
	}
	// Resending makes it work again.
	if _, err := f.ResendInvitation(f.admin, connect.NewRequest(&glintv1.ResendInvitationRequest{Id: res.Invitation.Id})); err != nil {
		t.Fatal(err)
	}
	f.accept(t, "pid-ada@example.com", f.outbox.lastLink(t))
}

func TestOneInvitationPerPerson(t *testing.T) {
	f := newFixture(t)
	f.invite(t, "Ada", "ada@example.com", glintv1.Role_ROLE_EDITOR)
	f.add(t, "ben", auth.RoleEditor)
	for _, address := range []string{"ADA@example.com", "ben@example.com"} {
		_, err := f.CreateInvitation(f.admin, connect.NewRequest(&glintv1.CreateInvitationRequest{Name: "Again", Email: address, Role: glintv1.Role_ROLE_EDITOR}))
		if connect.CodeOf(err) != connect.CodeAlreadyExists {
			t.Errorf("%s: %v", address, err)
		}
	}
	// A PocketID user who already uses Glint under another email.
	f.pocketID.users["ben"] = pocketid.User{ID: "ben", Email: "benjamin@example.com"}
	_, err := f.CreateInvitation(f.admin, connect.NewRequest(&glintv1.CreateInvitationRequest{Name: "Ben", Email: "benjamin@example.com", Role: glintv1.Role_ROLE_EDITOR}))
	if connect.CodeOf(err) != connect.CodeAlreadyExists {
		t.Errorf("got %v", err)
	}
}

func TestInvitationsAreChecked(t *testing.T) {
	f := newFixture(t)
	for _, in := range []*glintv1.CreateInvitationRequest{
		{Name: "", Email: "ada@example.com", Role: glintv1.Role_ROLE_EDITOR},
		{Name: "Ada", Email: "not an email", Role: glintv1.Role_ROLE_EDITOR},
		{Name: "Ada", Email: "Ada <ada@example.com>", Role: glintv1.Role_ROLE_EDITOR},
		{Name: "Ada", Email: "ada@example.com"},
	} {
		if _, err := f.CreateInvitation(f.admin, connect.NewRequest(in)); connect.CodeOf(err) != connect.CodeInvalidArgument {
			t.Errorf("%v: %v", in, err)
		}
	}
	f.PocketID = nil
	_, err := f.CreateInvitation(f.admin, connect.NewRequest(&glintv1.CreateInvitationRequest{Name: "Ada", Email: "ada@example.com", Role: glintv1.Role_ROLE_EDITOR}))
	if connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Errorf("without an API key: %v", err)
	}
}

func TestWithoutEmailAdminsCopyTheLink(t *testing.T) {
	f := newFixture(t)
	f.Email = nil
	res := f.invite(t, "Ada", "ada@example.com", glintv1.Role_ROLE_EDITOR)
	if res.Emailed || res.Link == "" || f.users(t).EmailConfigured {
		t.Fatalf("got %+v", res)
	}
	if _, err := f.ResendInvitation(f.admin, connect.NewRequest(&glintv1.ResendInvitationRequest{Id: res.Invitation.Id})); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Fatalf("got %v", err)
	}

	// When sending fails, the invitation is still made.
	f.Email = f.outbox
	f.outbox.fail = true
	res = f.invite(t, "Ben", "ben@example.com", glintv1.Role_ROLE_EDITOR)
	if res.Emailed || res.EmailError == "" || res.Link == "" {
		t.Fatalf("got %+v", res)
	}
}

func TestEmailEscapesNames(t *testing.T) {
	f := newFixture(t)
	f.invite(t, `<b>Ada</b> & "Co"`, "ada@example.com", glintv1.Role_ROLE_EDITOR)
	sent := f.outbox.sent[0]
	if strings.Contains(sent.HTML, "<b>Ada") || !strings.Contains(sent.HTML, "&lt;b&gt;Ada") {
		t.Fatalf("got %s", sent.HTML)
	}
	if sent.To.Address != "ada@example.com" || !strings.Contains(sent.Text, `<b>Ada</b> & "Co"`) {
		t.Fatalf("got %+v", sent)
	}
}

func TestGlintKeepsAnAdmin(t *testing.T) {
	f := newFixture(t)
	me := auth.CurrentUser(f.admin).ID
	if _, err := f.UpdateUser(f.admin, connect.NewRequest(&glintv1.UpdateUserRequest{Id: me, Role: glintv1.Role_ROLE_EDITOR})); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Fatalf("demoting the last Admin: %v", err)
	}
	if _, err := f.DeactivateUser(f.admin, connect.NewRequest(&glintv1.DeactivateUserRequest{Id: me})); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Fatalf("deactivating the last Admin: %v", err)
	}

	// With another Admin, either can step down.
	ben := auth.CurrentUser(f.add(t, "ben", auth.RoleEditor)).ID
	if _, err := f.UpdateUser(f.admin, connect.NewRequest(&glintv1.UpdateUserRequest{Id: ben, Role: glintv1.Role_ROLE_ADMIN})); err != nil {
		t.Fatal(err)
	}
	res, err := f.UpdateUser(f.admin, connect.NewRequest(&glintv1.UpdateUserRequest{Id: me, Role: glintv1.Role_ROLE_VIEWER}))
	if err != nil || res.Msg.User.Role != glintv1.Role_ROLE_VIEWER {
		t.Fatalf("got %v, %v", res, err)
	}
	// A role change applies to the next request, without signing out.
	if role := auth.CurrentUser(f.signIn(t, "admin")).Role; role != auth.RoleViewer {
		t.Fatalf("got %s", role)
	}
}

func TestDeactivatedUsersCantSignIn(t *testing.T) {
	f := newFixture(t)
	f.add(t, "ben", auth.RoleEditor)
	token, err := f.auth.SignIn(t.Context(), identity("ben"))
	if err != nil {
		t.Fatal(err)
	}
	ben, err := f.auth.UserByToken(t.Context(), token)
	if err != nil {
		t.Fatal(err)
	}
	res, err := f.DeactivateUser(f.admin, connect.NewRequest(&glintv1.DeactivateUserRequest{Id: ben.ID}))
	if err != nil || !res.Msg.User.Deactivated {
		t.Fatalf("got %v, %v", res, err)
	}
	if _, err := f.auth.UserByToken(t.Context(), token); !errors.Is(err, auth.ErrNoSession) {
		t.Fatalf("their session: %v", err)
	}
	if _, err := f.auth.SignIn(t.Context(), identity("ben")); !errors.Is(err, auth.ErrDeactivated) {
		t.Fatalf("signing in: %v", err)
	}
	var folders int
	if err := f.pool.QueryRow(t.Context(), `SELECT count(*) FROM folders WHERE owner_id = $1`, ben.ID).Scan(&folders); err != nil || folders != 1 {
		t.Fatalf("their My Folder: %d, %v", folders, err)
	}

	if _, err := f.ReactivateUser(f.admin, connect.NewRequest(&glintv1.ReactivateUserRequest{Id: ben.ID})); err != nil {
		t.Fatal(err)
	}
	f.signIn(t, "ben")
}

func TestGeneralSettings(t *testing.T) {
	f := newFixture(t)
	res, err := f.GetGeneral(f.admin, connect.NewRequest(&glintv1.GetGeneralRequest{}))
	if err != nil || res.Msg.General.TopLevelFolders != glintv1.TopLevelFolders_TOP_LEVEL_FOLDERS_EDITORS {
		t.Fatalf("got %v, %v", res, err)
	}
	admins := &glintv1.General{TopLevelFolders: glintv1.TopLevelFolders_TOP_LEVEL_FOLDERS_ADMINS}
	if _, err := f.UpdateGeneral(f.admin, connect.NewRequest(&glintv1.UpdateGeneralRequest{General: admins})); err != nil {
		t.Fatal(err)
	}
	res, err = f.GetGeneral(f.admin, connect.NewRequest(&glintv1.GetGeneralRequest{}))
	if err != nil || res.Msg.General.TopLevelFolders != admins.TopLevelFolders {
		t.Fatalf("got %v, %v", res, err)
	}
	if _, err := f.UpdateGeneral(f.admin, connect.NewRequest(&glintv1.UpdateGeneralRequest{})); connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Fatalf("got %v", err)
	}
}

// Every method of SettingsService refuses anyone but an Admin.
func TestSettingsAreForAdmins(t *testing.T) {
	f := newFixture(t)
	handler := reflect.TypeFor[glintv1connect.SettingsServiceHandler]()
	service := reflect.ValueOf(f.Service)
	for _, role := range []auth.Role{auth.RoleEditor, auth.RoleViewer} {
		ctx := f.add(t, "someone-"+string(role), role)
		for i := range handler.NumMethod() {
			method := handler.Method(i)
			request := reflect.New(method.Type.In(1).Elem())
			// Each request is empty, which no check should look at before the role.
			request.Elem().FieldByName("Msg").Set(reflect.New(method.Type.In(1).Elem().Field(0).Type.Elem()))
			out := service.MethodByName(method.Name).Call([]reflect.Value{reflect.ValueOf(ctx), request})
			err, _ := out[1].Interface().(error)
			if connect.CodeOf(err) != connect.CodePermissionDenied {
				t.Errorf("%s as %s: %v", method.Name, role, err)
			}
		}
	}
}

func TestAdminsMakeSignInLinks(t *testing.T) {
	f := newFixture(t)
	ben := f.add(t, "ben", auth.RoleEditor)
	benID := auth.CurrentUser(ben).ID
	if _, err := f.CreateSignInLink(ben, connect.NewRequest(&glintv1.CreateSignInLinkRequest{UserId: benID})); connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Fatalf("an editor got %v", err)
	}
	res, err := f.CreateSignInLink(f.admin, connect.NewRequest(&glintv1.CreateSignInLinkRequest{UserId: benID}))
	if err != nil {
		t.Fatal(err)
	}
	if !res.Msg.Emailed || !strings.HasPrefix(res.Msg.Link, "https://glint.example.com/sign-in-link/") {
		t.Fatalf("got %v", res.Msg)
	}
	// The email has the link, and says who made it, so a link Ben didn't ask for doesn't go unseen.
	sent := f.outbox.sent[len(f.outbox.sent)-1]
	if sent.To.Address != "ben@example.com" || !strings.Contains(sent.Text, res.Msg.Link) || !strings.Contains(sent.Text, auth.CurrentUser(f.admin).Name+" made") {
		t.Fatalf("sent %+v", sent)
	}
	token := res.Msg.Link[strings.LastIndex(res.Msg.Link, "/")+1:]
	if link, err := f.auth.Link(t.Context(), token); err != nil || link.UserID != benID {
		t.Fatalf("got %v, %v", link, err)
	}
	// A new one replaces it.
	if _, err := f.CreateSignInLink(f.admin, connect.NewRequest(&glintv1.CreateSignInLinkRequest{UserId: benID})); err != nil {
		t.Fatal(err)
	}
	if _, err := f.auth.Link(t.Context(), token); !errors.Is(err, auth.ErrLinkUnknown) {
		t.Fatalf("the old link: %v", err)
	}
	// Someone deactivated can't sign in, so gets no link.
	if _, err := f.DeactivateUser(f.admin, connect.NewRequest(&glintv1.DeactivateUserRequest{Id: benID})); err != nil {
		t.Fatal(err)
	}
	if _, err := f.CreateSignInLink(f.admin, connect.NewRequest(&glintv1.CreateSignInLinkRequest{UserId: benID})); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Fatalf("a deactivated person got %v", err)
	}
}

func TestUsersShowTheirWaysIn(t *testing.T) {
	f := newFixture(t)
	res, err := f.ListUsers(f.admin, connect.NewRequest(&glintv1.ListUsersRequest{}))
	if err != nil {
		t.Fatal(err)
	}
	if u := res.Msg.Users[0]; u.Passkeys != 0 || u.Identities != 1 {
		t.Fatalf("got %v", u)
	}
}

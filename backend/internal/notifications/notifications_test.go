package notifications_test

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"

	"connectrpc.com/connect"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/database"
	"github.com/falsaffa/glint/backend/internal/notifications"
	"github.com/falsaffa/glint/backend/internal/notify"
	"github.com/falsaffa/glint/backend/internal/settings"
	"github.com/falsaffa/glint/backend/internal/testdb"
	"github.com/falsaffa/glint/backend/migrations"
)

type fixture struct {
	*notifications.Service
	settings *settings.Service
	auth     *auth.Store
	pool     *pgxpool.Pool
	// ada and bob are Admins.
	ada, bob context.Context
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	pool, err := database.Open(t.Context(), testdb.New(t), "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if _, err := database.Migrate(t.Context(), pool, migrations.FS); err != nil {
		t.Fatal(err)
	}
	f := &fixture{
		Service:  &notifications.Service{Store: notifications.NewStore(pool)},
		settings: &settings.Service{Store: settings.NewStore(pool)},
		auth:     auth.NewStore(pool), pool: pool,
	}
	f.ada, f.bob = f.add(t, "Ada", auth.RoleAdmin), f.add(t, "Bob", auth.RoleAdmin)
	return f
}

func identity(name string) auth.Identity {
	return auth.Identity{Issuer: "test", Subject: name, Email: strings.ToLower(name) + "@example.com", Name: name}
}

// add makes an account, and returns a context for their requests.
func (f *fixture) add(t *testing.T, name string, role auth.Role) context.Context {
	t.Helper()
	id, err := f.auth.AddUser(t.Context(), identity(name), role)
	if err != nil {
		t.Fatal(err)
	}
	return auth.WithUser(t.Context(), auth.User{ID: id, Name: name, Role: role})
}

func id(ctx context.Context) string { return auth.CurrentUser(ctx).ID }

func (f *fixture) list(t *testing.T, ctx context.Context, before string) *glintv1.ListNotificationsResponse {
	t.Helper()
	res, err := f.ListNotifications(ctx, connect.NewRequest(&glintv1.ListNotificationsRequest{Before: before}))
	if err != nil {
		t.Fatal(err)
	}
	return res.Msg
}

// told is what someone's notifications say, newest first.
func (f *fixture) told(t *testing.T, ctx context.Context) []string {
	t.Helper()
	out := []string{}
	for _, n := range f.list(t, ctx, "").Notifications {
		out = append(out, n.Title+" | "+n.Detail)
	}
	return out
}

func (f *fixture) unread(t *testing.T, ctx context.Context) uint32 {
	t.Helper()
	res, err := f.CountUnreadNotifications(ctx, connect.NewRequest(&glintv1.CountUnreadNotificationsRequest{}))
	if err != nil {
		t.Fatal(err)
	}
	return res.Msg.Unread
}

func (f *fixture) setRole(t *testing.T, by context.Context, userID string, role glintv1.Role) {
	t.Helper()
	if _, err := f.settings.UpdateUser(by, connect.NewRequest(&glintv1.UpdateUserRequest{Id: userID, Role: role})); err != nil {
		t.Fatal(err)
	}
}

func (f *fixture) group(t *testing.T, name string) string {
	t.Helper()
	res, err := f.settings.CreateGroup(f.ada, connect.NewRequest(&glintv1.CreateGroupRequest{Name: name}))
	if err != nil {
		t.Fatal(err)
	}
	return res.Msg.Group.Id
}

// tell saves n notifications for the admins, by nobody in particular.
func (f *fixture) tell(t *testing.T, n int) {
	t.Helper()
	err := pgx.BeginFunc(t.Context(), f.pool, func(tx pgx.Tx) error {
		for i := range n {
			if err := notify.Admins(t.Context(), tx, notify.Actor{Name: "Glint"}, notify.Event{
				Title: fmt.Sprintf("Number %d", i+1), Target: notify.Target{Kind: notify.Group},
			}); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func same(t *testing.T, what string, got, want []string) {
	t.Helper()
	if !slices.Equal(got, want) {
		t.Errorf("%s:\n got %q\nwant %q", what, got, want)
	}
}

func TestAdminsHearWhoJoined(t *testing.T) {
	f := newFixture(t)
	// The link's token is hashed as sign-in does it.
	if _, err := f.pool.Exec(t.Context(), `
		INSERT INTO invitations (name, email, role, token_hash, expires_at, invited_by)
		VALUES ('Cy', 'cy@example.com', 'editor', sha256('cys-link'), now() + interval '1 day', $1)`, id(f.ada)); err != nil {
		t.Fatal(err)
	}
	token, err := f.auth.JoinWithIdentity(t.Context(), identity("Cy"), "cys-link")
	if err != nil {
		t.Fatal(err)
	}
	cy, err := f.auth.UserByToken(t.Context(), token)
	if err != nil {
		t.Fatal(err)
	}

	// Ada too: she invited Cy, but didn't know when he'd join.
	for name, admin := range map[string]context.Context{"Ada": f.ada, "Bob": f.bob} {
		same(t, name, f.told(t, admin), []string{"Cy joined Glint | As an Editor, invited by Ada"})
	}
	n := f.list(t, f.ada, "").Notifications[0]
	if n.Target.Kind != glintv1.NotificationTargetKind_NOTIFICATION_TARGET_KIND_USER || n.Target.Id != cy.ID || n.Read {
		t.Errorf("it leads to %v, read %v", n.Target, n.Read)
	}
	same(t, "Cy", f.told(t, auth.WithUser(t.Context(), cy)), []string{})

	// Signing in again isn't joining.
	if _, err := f.auth.SignIn(t.Context(), identity("Cy")); err != nil {
		t.Fatal(err)
	}
	if n := f.unread(t, f.ada); n != 1 {
		t.Errorf("after signing in again, Ada has %d", n)
	}
}

func TestAdminsHearWhoseAccessChanged(t *testing.T) {
	f := newFixture(t)
	cy := id(f.add(t, "Cy", auth.RoleViewer))
	dee := id(f.add(t, "Dee", auth.RoleViewer))
	finance, sales := f.group(t, "Finance"), f.group(t, "Sales")
	do := func(_ any, err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	setGroups := func(groups ...string) {
		t.Helper()
		do(f.settings.SetUserGroups(f.ada, connect.NewRequest(&glintv1.SetUserGroupsRequest{UserId: cy, GroupIds: groups})))
	}
	addMembers := func(users ...string) {
		t.Helper()
		do(f.settings.AddGroupMembers(f.ada, connect.NewRequest(&glintv1.AddGroupMembersRequest{GroupId: sales, UserIds: users})))
	}

	// Everything twice: the second time changes nothing, so it says nothing.
	for range 2 {
		f.setRole(t, f.ada, cy, glintv1.Role_ROLE_EDITOR)
	}
	for range 2 {
		setGroups(finance)
	}
	setGroups(sales)
	for range 2 {
		addMembers(cy, dee)
	}
	for range 2 {
		do(f.settings.RemoveGroupMember(f.ada, connect.NewRequest(&glintv1.RemoveGroupMemberRequest{GroupId: sales, UserId: cy})))
	}
	addMembers(cy, dee, id(f.ada), id(f.bob))
	do(f.settings.DeleteGroup(f.ada, connect.NewRequest(&glintv1.DeleteGroupRequest{Id: sales})))
	// Nobody was in it.
	do(f.settings.DeleteGroup(f.ada, connect.NewRequest(&glintv1.DeleteGroupRequest{Id: finance})))
	for range 2 {
		do(f.settings.DeactivateUser(f.ada, connect.NewRequest(&glintv1.DeactivateUserRequest{Id: cy})))
	}
	for range 2 {
		do(f.settings.ReactivateUser(f.ada, connect.NewRequest(&glintv1.ReactivateUserRequest{Id: cy})))
	}

	same(t, "Bob", f.told(t, f.bob), []string{
		"Ada reactivated Cy | Can sign in again, as an Editor",
		"Ada deactivated Cy | Signed out everywhere, and can't sign in",
		"Ada deleted the group Sales | It had Ada, Bob, Cy, and Dee in it",
		"Ada added 3 people to Sales | Ada, Bob, and Cy",
		"Ada changed Cy's groups | Removed from Sales",
		"Ada changed Dee's groups | Added to Sales",
		"Ada changed Cy's groups | Added to Sales. Removed from Finance",
		"Ada changed Cy's groups | Added to Finance",
		"Ada made Cy an Editor | Was a Viewer",
	})
	// She did it all, so she knows.
	same(t, "Ada", f.told(t, f.ada), []string{})
	// A deleted group has no page.
	if target := f.list(t, f.bob, "").Notifications[2].Target; target.Kind != glintv1.NotificationTargetKind_NOTIFICATION_TARGET_KIND_GROUP || target.Id != "" {
		t.Errorf("the deleted group leads to %v", target)
	}
}

func TestAdminsHearAboutThemselves(t *testing.T) {
	f := newFixture(t)
	cy := f.add(t, "Cy", auth.RoleEditor)
	f.setRole(t, f.ada, id(cy), glintv1.Role_ROLE_ADMIN)
	f.setRole(t, f.bob, id(f.bob), glintv1.Role_ROLE_EDITOR)
	cy = auth.WithUser(t.Context(), auth.User{ID: id(cy), Name: "Cy", Role: auth.RoleAdmin})
	same(t, "Cy", f.told(t, cy), []string{"Bob made themselves an Editor | Was an Admin", "Ada made you an Admin | Was an Editor"})
	same(t, "Ada", f.told(t, f.ada), []string{"Bob made themselves an Editor | Was an Admin"})
}

func TestOnlyAdminsSeeWhatIsForAdmins(t *testing.T) {
	f := newFixture(t)
	f.tell(t, 2)
	if n := f.unread(t, f.bob); n != 2 {
		t.Fatalf("Bob has %d", n)
	}
	// Bob is an Editor now.
	f.setRole(t, f.ada, id(f.bob), glintv1.Role_ROLE_EDITOR)
	bob := auth.WithUser(t.Context(), auth.User{ID: id(f.bob), Name: "Bob", Role: auth.RoleEditor})
	if list := f.list(t, bob, ""); len(list.Notifications) != 0 || list.Unread != 0 || f.unread(t, bob) != 0 {
		t.Errorf("an Editor sees %v", list)
	}
	if _, err := f.MarkAllNotificationsRead(bob, connect.NewRequest(&glintv1.MarkAllNotificationsReadRequest{})); err != nil {
		t.Fatal(err)
	}
	// Nothing changed out of sight, and what happened meanwhile wasn't kept for him.
	f.tell(t, 1)
	f.setRole(t, f.ada, id(f.bob), glintv1.Role_ROLE_ADMIN)
	same(t, "Bob, an Admin again", f.told(t, f.bob), []string{"Ada made you an Admin | Was an Editor", "Number 2 | ", "Number 1 | "})
	if n := f.unread(t, f.bob); n != 3 {
		t.Errorf("Bob has %d unread", n)
	}
}

func TestReading(t *testing.T) {
	f := newFixture(t)
	const total = notifications.PageSize*2 + 5
	f.tell(t, total)

	// Every page, down to the oldest.
	var all []*glintv1.Notification
	before := ""
	for page := 1; ; page++ {
		list := f.list(t, f.ada, before)
		if list.Unread != total {
			t.Fatalf("page %d says %d are unread", page, list.Unread)
		}
		all = append(all, list.Notifications...)
		if !list.More {
			break
		}
		before = list.Notifications[len(list.Notifications)-1].Id
	}
	if len(all) != total || all[0].Title != fmt.Sprintf("Number %d", total) || all[total-1].Title != "Number 1" {
		t.Fatalf("got %d, from %v to %v", len(all), all[0], all[len(all)-1])
	}

	mark := func(ctx context.Context, ids ...string) uint32 {
		t.Helper()
		res, err := f.MarkNotificationsRead(ctx, connect.NewRequest(&glintv1.MarkNotificationsReadRequest{Ids: ids}))
		if err != nil {
			t.Fatal(err)
		}
		return res.Msg.Unread
	}
	if left := mark(f.ada, all[0].Id, all[1].Id); left != total-2 {
		t.Errorf("%d are left", left)
	}
	if left := mark(f.ada, all[0].Id); left != total-2 {
		t.Errorf("marking one twice left %d", left)
	}
	if list := f.list(t, f.ada, ""); !list.Notifications[0].Read || !list.Notifications[1].Read || list.Notifications[2].Read {
		t.Errorf("the wrong ones are read: %v", list.Notifications[:3])
	}
	// Bob has his own, and can't touch Ada's.
	if left := mark(f.bob, all[2].Id); left != total {
		t.Errorf("Bob has %d left", left)
	}
	if f.list(t, f.ada, "").Notifications[2].Read {
		t.Error("Bob read one of Ada's")
	}

	res, err := f.MarkAllNotificationsRead(f.ada, connect.NewRequest(&glintv1.MarkAllNotificationsReadRequest{}))
	if err != nil || res.Msg.Unread != 0 {
		t.Fatalf("marking all: %v %v", res, err)
	}
	if f.unread(t, f.ada) != 0 || f.unread(t, f.bob) != total {
		t.Error("marking all of Ada's changed the wrong ones")
	}
	// Read ones are still there to look back on.
	if list := f.list(t, f.ada, ""); len(list.Notifications) != notifications.PageSize || !list.More {
		t.Errorf("after reading all, got %d", len(list.Notifications))
	}

	for _, bad := range []string{"x", "-1", "0"} {
		if _, err := f.ListNotifications(f.ada, connect.NewRequest(&glintv1.ListNotificationsRequest{Before: bad})); connect.CodeOf(err) != connect.CodeInvalidArgument {
			t.Errorf("before %q: %v", bad, err)
		}
	}
}

// Changing roles and groups at once must not have each wait for the other.
func TestChangesAtOnce(t *testing.T) {
	f := newFixture(t)
	cy := id(f.add(t, "Cy", auth.RoleViewer))
	finance := f.group(t, "Finance")
	var wg sync.WaitGroup
	for i := range 30 {
		wg.Go(func() {
			role := []glintv1.Role{glintv1.Role_ROLE_EDITOR, glintv1.Role_ROLE_VIEWER, glintv1.Role_ROLE_ADMIN}[i%3]
			if _, err := f.settings.UpdateUser(f.ada, connect.NewRequest(&glintv1.UpdateUserRequest{Id: cy, Role: role})); err != nil {
				t.Errorf("changing the role: %v", err)
			}
		})
		wg.Go(func() {
			var groups []string
			if i%2 == 0 {
				groups = []string{finance}
			}
			if _, err := f.settings.SetUserGroups(f.bob, connect.NewRequest(&glintv1.SetUserGroupsRequest{UserId: cy, GroupIds: groups})); err != nil {
				t.Errorf("changing the groups: %v", err)
			}
		})
	}
	wg.Wait()
}

func TestListNames(t *testing.T) {
	for want, names := range map[string][]string{
		"Ada":                        {"Ada"},
		"Ada and Bob":                {"Ada", "Bob"},
		"Ada, Bob, Cy, and Dee":      {"Ada", "Bob", "Cy", "Dee"},
		"Ada, Bob, Cy, and 2 others": {"Ada", "Bob", "Cy", "Dee", "Eve"},
	} {
		if got := notify.List(names); got != want {
			t.Errorf("got %q, want %q", got, want)
		}
	}
}

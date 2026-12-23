package settings_test

import (
	"slices"
	"testing"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
)

func (f *fixture) group(t *testing.T, name string) *glintv1.Group {
	t.Helper()
	res, err := f.CreateGroup(f.admin, connect.NewRequest(&glintv1.CreateGroupRequest{Name: name}))
	if err != nil {
		t.Fatal(err)
	}
	return res.Msg.Group
}

func (f *fixture) groups(t *testing.T) []*glintv1.Group {
	t.Helper()
	res, err := f.ListGroups(f.admin, connect.NewRequest(&glintv1.ListGroupsRequest{}))
	if err != nil {
		t.Fatal(err)
	}
	return res.Msg.Groups
}

func (f *fixture) members(t *testing.T, groupID string) []string {
	t.Helper()
	res, err := f.GetGroup(f.admin, connect.NewRequest(&glintv1.GetGroupRequest{Id: groupID}))
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, m := range res.Msg.Members {
		names = append(names, m.Name)
	}
	return names
}

func groupNames(groups []*glintv1.GroupRef) []string {
	var names []string
	for _, g := range groups {
		names = append(names, g.Name)
	}
	return names
}

func TestEveryoneIsBuiltIn(t *testing.T) {
	f := newFixture(t)
	f.add(t, "ben", auth.RoleViewer)
	groups := f.groups(t)
	if len(groups) != 1 || !groups[0].Everyone || groups[0].Name != "Everyone" || groups[0].MemberCount != 2 {
		t.Fatalf("got %v", groups)
	}
	everyone := groups[0].Id
	// A new user is in it at once.
	f.add(t, "cy", auth.RoleEditor)
	if got := f.members(t, everyone); !slices.Equal(got, []string{"admin", "ben", "cy"}) {
		t.Fatalf("got %v", got)
	}
	ben := auth.CurrentUser(f.signIn(t, "ben")).ID
	changes := map[string]error{}
	_, changes["rename"] = f.RenameGroup(f.admin, connect.NewRequest(&glintv1.RenameGroupRequest{Id: everyone, Name: "All"}))
	_, changes["delete"] = f.DeleteGroup(f.admin, connect.NewRequest(&glintv1.DeleteGroupRequest{Id: everyone}))
	_, changes["add"] = f.AddGroupMembers(f.admin, connect.NewRequest(&glintv1.AddGroupMembersRequest{GroupId: everyone, UserIds: []string{ben}}))
	_, changes["remove"] = f.RemoveGroupMember(f.admin, connect.NewRequest(&glintv1.RemoveGroupMemberRequest{GroupId: everyone, UserId: ben}))
	_, changes["set"] = f.SetUserGroups(f.admin, connect.NewRequest(&glintv1.SetUserGroupsRequest{UserId: ben, GroupIds: []string{everyone}}))
	for name, err := range changes {
		want := connect.CodeFailedPrecondition
		if name == "set" {
			// Everyone isn't a group anyone is put in.
			want = connect.CodeNotFound
		}
		if connect.CodeOf(err) != want {
			t.Errorf("%s: %v", name, err)
		}
	}
	// A group can't take its name.
	if _, err := f.CreateGroup(f.admin, connect.NewRequest(&glintv1.CreateGroupRequest{Name: "everyone"})); connect.CodeOf(err) != connect.CodeAlreadyExists {
		t.Errorf("got %v", err)
	}
}

func TestGroupsAndTheirMembers(t *testing.T) {
	f := newFixture(t)
	ben := auth.CurrentUser(f.add(t, "ben", auth.RoleEditor)).ID
	cy := auth.CurrentUser(f.add(t, "cy", auth.RoleEditor)).ID
	finance := f.group(t, " Finance ")
	if finance.Name != "Finance" {
		t.Fatalf("got %q", finance.Name)
	}
	f.group(t, "Analysts")
	if _, err := f.CreateGroup(f.admin, connect.NewRequest(&glintv1.CreateGroupRequest{Name: "FINANCE"})); connect.CodeOf(err) != connect.CodeAlreadyExists {
		t.Fatalf("got %v", err)
	}
	if _, err := f.CreateGroup(f.admin, connect.NewRequest(&glintv1.CreateGroupRequest{Name: "  "})); connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Fatalf("got %v", err)
	}

	res, err := f.AddGroupMembers(f.admin, connect.NewRequest(&glintv1.AddGroupMembersRequest{GroupId: finance.Id, UserIds: []string{ben, cy, ben}}))
	if err != nil || res.Msg.Group.MemberCount != 2 {
		t.Fatalf("got %v, %v", res, err)
	}
	if got := f.members(t, finance.Id); !slices.Equal(got, []string{"ben", "cy"}) {
		t.Fatalf("got %v", got)
	}
	if _, err := f.RemoveGroupMember(f.admin, connect.NewRequest(&glintv1.RemoveGroupMemberRequest{GroupId: finance.Id, UserId: cy})); err != nil {
		t.Fatal(err)
	}
	if _, err := f.AddGroupMembers(f.admin, connect.NewRequest(&glintv1.AddGroupMembersRequest{GroupId: finance.Id, UserIds: []string{"00000000-0000-0000-0000-000000000009"}})); connect.CodeOf(err) != connect.CodeNotFound {
		t.Fatalf("an unknown user: %v", err)
	}

	// Groups are listed Everyone first, then by name, and on each user.
	var names []string
	for _, g := range f.groups(t) {
		names = append(names, g.Name)
	}
	if !slices.Equal(names, []string{"Everyone", "Analysts", "Finance"}) {
		t.Fatalf("got %v", names)
	}
	for _, u := range f.users(t).Users {
		if u.Name == "ben" && !slices.Equal(groupNames(u.Groups), []string{"Finance"}) {
			t.Fatalf("got %v", u.Groups)
		}
	}

	renamed, err := f.RenameGroup(f.admin, connect.NewRequest(&glintv1.RenameGroupRequest{Id: finance.Id, Name: "Money"}))
	if err != nil || renamed.Msg.Group.Name != "Money" {
		t.Fatalf("got %v, %v", renamed, err)
	}
	if _, err := f.DeleteGroup(f.admin, connect.NewRequest(&glintv1.DeleteGroupRequest{Id: finance.Id})); err != nil {
		t.Fatal(err)
	}
	if len(f.groups(t)) != 2 {
		t.Fatal("the group is still there")
	}
}

func TestSettingAUsersGroups(t *testing.T) {
	f := newFixture(t)
	ben := auth.CurrentUser(f.add(t, "ben", auth.RoleEditor)).ID
	a, b := f.group(t, "A"), f.group(t, "B")
	res, err := f.SetUserGroups(f.admin, connect.NewRequest(&glintv1.SetUserGroupsRequest{UserId: ben, GroupIds: []string{b.Id, a.Id}}))
	if err != nil || !slices.Equal(groupNames(res.Msg.User.Groups), []string{"A", "B"}) {
		t.Fatalf("got %v, %v", res, err)
	}
	res, err = f.SetUserGroups(f.admin, connect.NewRequest(&glintv1.SetUserGroupsRequest{UserId: ben, GroupIds: []string{b.Id}}))
	if err != nil || !slices.Equal(groupNames(res.Msg.User.Groups), []string{"B"}) {
		t.Fatalf("got %v, %v", res, err)
	}
	if got := f.members(t, a.Id); len(got) != 0 {
		t.Fatalf("got %v", got)
	}
}

func TestInvitationsAddPeopleToGroups(t *testing.T) {
	f := newFixture(t)
	finance, sales := f.group(t, "Finance"), f.group(t, "Sales")
	res, err := f.CreateInvitation(f.admin, connect.NewRequest(&glintv1.CreateInvitationRequest{
		Name: "Ada", Email: "ada@example.com", Role: glintv1.Role_ROLE_EDITOR, GroupIds: []string{finance.Id},
	}))
	if err != nil || !slices.Equal(groupNames(res.Msg.Invitation.Groups), []string{"Finance"}) {
		t.Fatalf("got %v, %v", res, err)
	}
	// Changing an invitation sets both its role and its groups.
	updated, err := f.UpdateInvitation(f.admin, connect.NewRequest(&glintv1.UpdateInvitationRequest{
		Id: res.Msg.Invitation.Id, Role: glintv1.Role_ROLE_VIEWER, GroupIds: []string{finance.Id, sales.Id},
	}))
	if err != nil || updated.Msg.Invitation.Role != glintv1.Role_ROLE_VIEWER || len(updated.Msg.Invitation.Groups) != 2 {
		t.Fatalf("got %v, %v", updated, err)
	}
	f.accept(t, "pid-ada@example.com", f.outbox.lastLink(t))
	if got := f.members(t, sales.Id); !slices.Equal(got, []string{"pid-ada@example.com"}) {
		t.Fatalf("got %v", got)
	}

	// An unknown group refuses the invitation.
	_, err = f.CreateInvitation(f.admin, connect.NewRequest(&glintv1.CreateInvitationRequest{
		Name: "Ben", Email: "ben@example.com", Role: glintv1.Role_ROLE_EDITOR, GroupIds: []string{"00000000-0000-0000-0000-000000000009"},
	}))
	if connect.CodeOf(err) != connect.CodeNotFound {
		t.Fatalf("got %v", err)
	}
}

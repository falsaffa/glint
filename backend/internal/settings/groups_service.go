package settings

import (
	"context"
	"strings"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
)

func groupName(value string) (string, error) {
	name := strings.TrimSpace(value)
	if name == "" || len([]rune(name)) > 100 {
		return "", invalid("Enter a group name of up to 100 characters.")
	}
	return name, nil
}

func (s *Service) SetUserGroups(ctx context.Context, req *connect.Request[glintv1.SetUserGroupsRequest]) (*connect.Response[glintv1.SetUserGroupsResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	userID, err := id(req.Msg.GetUserId())
	if err != nil {
		return nil, fail("set groups", err)
	}
	groupIDs, err := ids(req.Msg.GetGroupIds())
	if err != nil {
		return nil, fail("set groups", err)
	}
	a, err := s.Store.SetUserGroups(ctx, actor(ctx), userID, groupIDs)
	if err != nil {
		return nil, fail("set groups", err)
	}
	return connect.NewResponse(&glintv1.SetUserGroupsResponse{User: accountToProto(a)}), nil
}

func (s *Service) ListGroups(ctx context.Context, _ *connect.Request[glintv1.ListGroupsRequest]) (*connect.Response[glintv1.ListGroupsResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	groups, err := s.Store.Groups(ctx)
	if err != nil {
		return nil, fail("list groups", err)
	}
	res := &glintv1.ListGroupsResponse{}
	for _, g := range groups {
		res.Groups = append(res.Groups, groupToProto(g))
	}
	return connect.NewResponse(res), nil
}

func (s *Service) GetGroup(ctx context.Context, req *connect.Request[glintv1.GetGroupRequest]) (*connect.Response[glintv1.GetGroupResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	groupID, err := id(req.Msg.GetId())
	if err != nil {
		return nil, fail("get group", err)
	}
	g, err := s.Store.Group(ctx, groupID)
	if err != nil {
		return nil, fail("get group", err)
	}
	members, err := s.Store.Members(ctx, g)
	if err != nil {
		return nil, fail("get group", err)
	}
	res := &glintv1.GetGroupResponse{Group: groupToProto(g)}
	for _, m := range members {
		res.Members = append(res.Members, accountToProto(m))
	}
	return connect.NewResponse(res), nil
}

func (s *Service) CreateGroup(ctx context.Context, req *connect.Request[glintv1.CreateGroupRequest]) (*connect.Response[glintv1.CreateGroupResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	name, err := groupName(req.Msg.GetName())
	if err != nil {
		return nil, err
	}
	g, err := s.Store.CreateGroup(ctx, name)
	if err != nil {
		return nil, fail("create group", err)
	}
	return connect.NewResponse(&glintv1.CreateGroupResponse{Group: groupToProto(g)}), nil
}

func (s *Service) RenameGroup(ctx context.Context, req *connect.Request[glintv1.RenameGroupRequest]) (*connect.Response[glintv1.RenameGroupResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	name, err := groupName(req.Msg.GetName())
	if err != nil {
		return nil, err
	}
	groupID, err := id(req.Msg.GetId())
	if err != nil {
		return nil, fail("rename group", err)
	}
	g, err := s.Store.RenameGroup(ctx, groupID, name)
	if err != nil {
		return nil, fail("rename group", err)
	}
	return connect.NewResponse(&glintv1.RenameGroupResponse{Group: groupToProto(g)}), nil
}

func (s *Service) DeleteGroup(ctx context.Context, req *connect.Request[glintv1.DeleteGroupRequest]) (*connect.Response[glintv1.DeleteGroupResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	groupID, err := id(req.Msg.GetId())
	if err != nil {
		return nil, fail("delete group", err)
	}
	if err := s.Store.DeleteGroup(ctx, actor(ctx), groupID); err != nil {
		return nil, fail("delete group", err)
	}
	return connect.NewResponse(&glintv1.DeleteGroupResponse{}), nil
}

func (s *Service) AddGroupMembers(ctx context.Context, req *connect.Request[glintv1.AddGroupMembersRequest]) (*connect.Response[glintv1.AddGroupMembersResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	groupID, err := id(req.Msg.GetGroupId())
	if err != nil {
		return nil, fail("add members", err)
	}
	userIDs, err := ids(req.Msg.GetUserIds())
	if err != nil {
		return nil, fail("add members", err)
	}
	g, err := s.Store.AddMembers(ctx, actor(ctx), groupID, userIDs)
	if err != nil {
		return nil, fail("add members", err)
	}
	return connect.NewResponse(&glintv1.AddGroupMembersResponse{Group: groupToProto(g)}), nil
}

func (s *Service) RemoveGroupMember(ctx context.Context, req *connect.Request[glintv1.RemoveGroupMemberRequest]) (*connect.Response[glintv1.RemoveGroupMemberResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	groupID, err := id(req.Msg.GetGroupId())
	if err != nil {
		return nil, fail("remove member", err)
	}
	userID, err := id(req.Msg.GetUserId())
	if err != nil {
		return nil, fail("remove member", err)
	}
	g, err := s.Store.RemoveMember(ctx, actor(ctx), groupID, userID)
	if err != nil {
		return nil, fail("remove member", err)
	}
	return connect.NewResponse(&glintv1.RemoveGroupMemberResponse{Group: groupToProto(g)}), nil
}

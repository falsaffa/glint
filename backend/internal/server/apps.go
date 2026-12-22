package server

import (
	"context"
	"net/url"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
)

// localAppClientID is what scripts/register-mcp.sh registers with PocketID.
const localAppClientID = "glint-mcp"

type appService struct {
	// address is where AI apps reach Glint, without a path.
	address *url.URL
}

func (s *appService) GetAppSetup(context.Context, *connect.Request[glintv1.GetAppSetupRequest]) (*connect.Response[glintv1.GetAppSetupResponse], error) {
	return connect.NewResponse(&glintv1.GetAppSetupResponse{
		McpUrl:   s.address.JoinPath("mcp").String(),
		ClientId: localAppClientID,
	}), nil
}

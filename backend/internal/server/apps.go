package server

import (
	"context"
	"log/slog"
	"net/url"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/settings"
)

// localAppClientID is what scripts/register-mcp.sh registers with PocketID.
const localAppClientID = "glint-mcp"

type appService struct {
	settings *settings.Service
	// address is where AI apps reach Glint, without a path.
	address *url.URL
}

func (s *appService) GetAppSetup(ctx context.Context, _ *connect.Request[glintv1.GetAppSetupRequest]) (*connect.Response[glintv1.GetAppSetupResponse], error) {
	on, err := s.settings.Store.MCPEnabled(ctx)
	if err != nil {
		slog.Error("couldn't get the setup for AI apps", "error", err)
		return nil, auth.Tell(connect.CodeInternal, "Something went wrong in Glint. Try again.")
	}
	return connect.NewResponse(&glintv1.GetAppSetupResponse{
		McpUrl:   s.address.JoinPath("mcp").String(),
		ClientId: localAppClientID,
		Enabled:  on,
	}), nil
}

package server

import (
	"context"
	"log/slog"
	"time"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/images"
)

// Check reports whether a dependency is working.
type Check func(context.Context) error

type statusService struct {
	database Check
	queue    Check
	// images is nil in tests that don't use them.
	images *images.Images
}

func (s *statusService) GetStatus(ctx context.Context, _ *connect.Request[glintv1.GetStatusRequest]) (*connect.Response[glintv1.GetStatusResponse], error) {
	// Status is in Settings, which is for admins.
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	out := &glintv1.GetStatusResponse{
		DatabaseOk:     passes(ctx, "database", s.database),
		QueueOk:        passes(ctx, "queue", s.queue),
		ImageBucketSet: s.images.Available(),
	}
	if out.ImageBucketSet {
		out.ImageBucketOk = passes(ctx, "image bucket", s.images.Bucket.Ping)
	}
	return connect.NewResponse(out), nil
}

func passes(ctx context.Context, name string, check Check) bool {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	if err := check(ctx); err != nil {
		slog.Error("status check failed", "dependency", name, "error", err)
		return false
	}
	return true
}

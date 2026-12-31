package settings

import (
	"context"
	"fmt"
	"log/slog"

	"connectrpc.com/connect"
	"github.com/jackc/pgx/v5"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/auth"
)

// ImagesThroughGlint says whether images travel through Glint, rather than
// straight between browsers and the bucket. It's read on every upload and
// load, so changing it works at once.
func (s *Store) ImagesThroughGlint(ctx context.Context) (bool, error) {
	var on bool
	if err := s.pool.QueryRow(ctx, `SELECT images_through_glint FROM settings`).Scan(&on); err != nil {
		return false, fmt.Errorf("read image settings: %w", err)
	}
	return on, nil
}

// How the audit log writes the choice.
var imagesTravel = map[bool]string{false: "Directly from the bucket", true: "Through Glint"}

func (s *Store) SetImagesThroughGlint(ctx context.Context, on bool) error {
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var before bool
		if err := tx.QueryRow(ctx, `SELECT images_through_glint FROM settings FOR UPDATE`).Scan(&before); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE settings SET images_through_glint = $1`, on); err != nil {
			return err
		}
		return settingsChanged(ctx, tx, "Content", audit.Change{What: "Images travel", Before: imagesTravel[before], After: imagesTravel[on]})
	})
	if err != nil {
		return fmt.Errorf("save image settings: %w", err)
	}
	return nil
}

func (s *Service) imageSettings(ctx context.Context) (*glintv1.ImageSettings, error) {
	out := &glintv1.ImageSettings{Available: s.Images.Available()}
	if !out.Available {
		return out, nil
	}
	var err error
	if out.ThroughGlintAlways = s.Images.AlwaysThroughGlint; out.ThroughGlintAlways {
		out.ThroughGlint = true
	} else if out.ThroughGlint, err = s.Store.ImagesThroughGlint(ctx); err != nil {
		return nil, err
	}
	if out.Count, out.Bytes, err = s.Images.Usage(ctx); err != nil {
		return nil, err
	}
	out.BucketOrigin = s.Images.Bucket.Origin()
	if s.BaseURL != nil {
		out.GlintOrigin = s.BaseURL.Scheme + "://" + s.BaseURL.Host
	}
	return out, nil
}

func (s *Service) GetImageSettings(ctx context.Context, _ *connect.Request[glintv1.GetImageSettingsRequest]) (*connect.Response[glintv1.GetImageSettingsResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	out, err := s.imageSettings(ctx)
	if err != nil {
		return nil, fail("get image settings", err)
	}
	return connect.NewResponse(&glintv1.GetImageSettingsResponse{Settings: out}), nil
}

func (s *Service) UpdateImageSettings(ctx context.Context, req *connect.Request[glintv1.UpdateImageSettingsRequest]) (*connect.Response[glintv1.UpdateImageSettingsResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	if !s.Images.Available() {
		return nil, auth.Tell(connect.CodeFailedPrecondition, "Glint has no image bucket. Set one in its environment first.")
	}
	if s.Images.AlwaysThroughGlint {
		return nil, auth.Tell(connect.CodeFailedPrecondition, "Images always travel through Glint here, since GLINT_IMAGES_THROUGH_GLINT is set in its environment.")
	}
	on := req.Msg.ThroughGlint
	if err := s.Store.SetImagesThroughGlint(ctx, on); err != nil {
		return nil, fail("save image settings", err)
	}
	slog.Info("how images travel changed", "through_glint", on, "by", auth.CurrentUser(ctx).ID)
	out, err := s.imageSettings(ctx)
	if err != nil {
		return nil, fail("get image settings", err)
	}
	return connect.NewResponse(&glintv1.UpdateImageSettingsResponse{Settings: out}), nil
}

func (s *Service) StartImageCheck(ctx context.Context, _ *connect.Request[glintv1.StartImageCheckRequest]) (*connect.Response[glintv1.StartImageCheckResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	if !s.Images.Available() {
		return nil, auth.Tell(connect.CodeFailedPrecondition, "Glint has no image bucket. Set one in its environment first.")
	}
	c, err := s.Images.StartCheck(ctx)
	if err != nil {
		return nil, fail("start image check", err)
	}
	return connect.NewResponse(&glintv1.StartImageCheckResponse{
		CheckId: c.ID, UploadUrl: c.UploadURL, LoadUrl: c.LoadURL, CheckBytes: c.Bytes,
	}), nil
}

func (s *Service) FinishImageCheck(ctx context.Context, req *connect.Request[glintv1.FinishImageCheckRequest]) (*connect.Response[glintv1.FinishImageCheckResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	if !s.Images.Available() {
		return nil, auth.Tell(connect.CodeFailedPrecondition, "Glint has no image bucket. Set one in its environment first.")
	}
	arrived, err := s.Images.FinishCheck(ctx, req.Msg.CheckId)
	if err != nil {
		// The bucket answers Glint but not the browser, or not at all.
		slog.Warn("image check couldn't read the bucket", "error", err)
		return nil, auth.Tell(connect.CodeUnavailable, "Glint couldn't reach the image bucket to see what arrived.")
	}
	return connect.NewResponse(&glintv1.FinishImageCheckResponse{Arrived: arrived}), nil
}

// Package bigquery reads customers' data in Google BigQuery for package source.
// It uses BigQuery's REST API, signed in as a service account.
package bigquery

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/falsaffa/glint/backend/internal/source"
)

const testTimeout = 30 * time.Second

// Config says how to reach a project's BigQuery. It is a source.Database.
type Config struct {
	// Project is where queries run and are billed.
	Project string
	// Key is a service account's key file. It's a secret.
	Key string
	// MaxBytes is the most data one query may read. Zero means no limit.
	MaxBytes int64
	// TestURL stands in for Google in tests. It must never come from a user.
	TestURL string
}

// Test checks that the service account can run queries in the project, and
// looks for datasets it can see and tables it could change.
func (cfg Config) Test(ctx context.Context) (source.Report, error) {
	ctx, cancel := context.WithTimeout(ctx, testTimeout)
	defer cancel()
	// Both checks matter, and the first is the more basic one.
	var (
		wg          sync.WaitGroup
		queryErr    error
		datasets    []string
		datasetsErr error
	)
	wg.Go(func() { _, queryErr = cfg.dryRun(ctx, "SELECT 1", nil) })
	wg.Go(func() { datasets, datasetsErr = cfg.datasets(ctx) })
	wg.Wait()
	if err := errors.Join(queryErr, datasetsErr); err != nil {
		if queryErr != nil {
			err = queryErr
		}
		return source.Report{}, cfg.explain(err)
	}
	return source.Report{SeesNothing: len(datasets) == 0, CanWrite: cfg.canWrite(ctx, datasets)}, nil
}

// canWrite asks about one table in each of the first few datasets, since
// Google has no single question for it. A failure to ask is no reason to warn.
func (cfg Config) canWrite(ctx context.Context, datasets []string) bool {
	const most = 10
	var (
		wg    sync.WaitGroup
		found = make([]bool, min(len(datasets), most))
	)
	for i := range found {
		wg.Go(func() {
			tables, err := cfg.tables(ctx, datasets[i], 1)
			if err != nil || len(tables) == 0 {
				return
			}
			var answer struct {
				Permissions []string `json:"permissions"`
			}
			path := "/datasets/" + url.PathEscape(datasets[i]) + "/tables/" + url.PathEscape(tables[0].Reference.TableID) + ":testIamPermissions"
			ask := map[string]any{"permissions": []string{"bigquery.tables.updateData"}}
			err = cfg.call(ctx, readScope, http.MethodPost, path, nil, ask, &answer)
			found[i] = err == nil && len(answer.Permissions) > 0
		})
	}
	wg.Wait()
	for _, can := range found {
		if can {
			return true
		}
	}
	return false
}

// explain turns a failure to use the project into words for the user.
func (cfg Config) explain(err error) error {
	say := func(format string, args ...any) error {
		return source.NewConnectError(fmt.Sprintf(format, args...), err)
	}
	var (
		connectErr *source.ConnectError
		refused    *apiError
	)
	switch {
	case errors.As(err, &connectErr):
		return connectErr
	case errors.Is(err, context.DeadlineExceeded):
		return say("%s", unreachable)
	case !errors.As(err, &refused):
		return err
	}
	switch {
	case refused.reason == "accessNotConfigured", strings.Contains(refused.message, "has not enabled BigQuery"):
		return say("BigQuery is off in the project %q. Turn on the BigQuery API in Google Cloud, then try again.", cfg.Project)
	case refused.status == http.StatusNotFound, refused.reason == "invalid", refused.status == http.StatusBadRequest:
		return say("There is no project named %q that this service account can use. Check the project's ID.", cfg.Project)
	case refused.status == http.StatusForbidden && strings.Contains(refused.message, "bigquery.jobs.create"):
		return say("This service account can't run queries in the project %q. Give it the role BigQuery Job User there.", cfg.Project)
	case refused.status == http.StatusForbidden, refused.status == http.StatusUnauthorized:
		return say("Google refused this service account: %s", refused.message)
	}
	return say("BigQuery had a problem. Try again in a moment.")
}

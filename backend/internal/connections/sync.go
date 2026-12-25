package connections

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/nats-io/nats.go/jetstream"

	"github.com/falsaffa/glint/backend/internal/source"
)

const (
	syncSubject = "glint.schema-sync"
	syncTimeout = 2 * time.Minute
	retryDelay  = 5 * time.Second
)

// Syncer copies schemas from customers' databases in the background. Messages
// only say which connection to look at: the connections table holds the state,
// so a lost or repeated message does no harm.
type Syncer struct {
	store    *Store
	js       jetstream.JetStream
	consumer jetstream.Consumer
}

// NewSyncer sets up the queue and picks up syncs that a restart interrupted.
func NewSyncer(ctx context.Context, store *Store, js jetstream.JetStream) (*Syncer, error) {
	stream, err := js.CreateOrUpdateStream(ctx, jetstream.StreamConfig{
		Name:      "SCHEMA_SYNC",
		Subjects:  []string{syncSubject},
		Storage:   jetstream.MemoryStorage,
		Retention: jetstream.WorkQueuePolicy,
	})
	if err != nil {
		return nil, fmt.Errorf("create sync queue: %w", err)
	}
	consumer, err := stream.CreateOrUpdateConsumer(ctx, jetstream.ConsumerConfig{
		Durable:   "schema-sync",
		AckPolicy: jetstream.AckExplicitPolicy,
	})
	if err != nil {
		return nil, fmt.Errorf("create sync consumer: %w", err)
	}
	s := &Syncer{store: store, js: js, consumer: consumer}

	unfinished, err := store.UnfinishedSyncs(ctx)
	if err != nil {
		return nil, fmt.Errorf("find unfinished syncs: %w", err)
	}
	for _, id := range unfinished {
		if err := s.Enqueue(ctx, id); err != nil {
			return nil, err
		}
	}
	return s, nil
}

// Enqueue asks for a pending sync to run.
func (s *Syncer) Enqueue(ctx context.Context, connectionID string) error {
	if _, err := s.js.Publish(ctx, syncSubject, []byte(connectionID)); err != nil {
		return fmt.Errorf("queue sync: %w", err)
	}
	return nil
}

// Run handles syncs one at a time until ctx ends.
func (s *Syncer) Run(ctx context.Context) {
	for ctx.Err() == nil {
		msg, err := s.consumer.Next(jetstream.FetchContext(ctx))
		if err != nil {
			if ctx.Err() == nil && !errors.Is(err, context.DeadlineExceeded) && !errors.Is(err, jetstream.ErrNoMessages) {
				slog.Error("couldn't read the sync queue", "error", err)
				time.Sleep(time.Second)
			}
			continue
		}
		s.handle(ctx, msg)
	}
}

func (s *Syncer) handle(ctx context.Context, msg jetstream.Msg) {
	id := string(msg.Data())
	conn, err := s.store.ClaimSync(ctx, id)
	if err != nil && !errors.Is(err, ErrNotFound) {
		slog.Error("couldn't start a schema sync", "connection", id, "error", err)
		msg.NakWithDelay(retryDelay)
		return
	}
	msg.Ack()
	if err != nil {
		return // Already handled, or the connection was deleted.
	}

	start := time.Now()
	message, err := s.sync(ctx, conn)
	if ctx.Err() != nil {
		return // Shutting down. The next start picks it up again.
	}
	if err != nil {
		slog.Warn("schema sync failed", "connection", id, "error", err)
		if err := s.store.FailSync(ctx, id, message); err != nil {
			slog.Error("couldn't record a failed sync", "connection", id, "error", err)
		}
		return
	}
	slog.Info("synced schema", "connection", id, "duration", time.Since(start))
}

// sync returns a message for the user alongside any error.
func (s *Syncer) sync(ctx context.Context, conn Connection) (string, error) {
	schema, err := s.store.readSchema(ctx, conn, syncTimeout)
	if err != nil {
		var connectErr *source.ConnectError
		if errors.As(err, &connectErr) {
			return connectErr.Error(), err
		}
		return "Glint couldn't read this database's schema. Try again.", err
	}
	ctx, cancel := context.WithTimeout(ctx, syncTimeout)
	defer cancel()
	if err := s.store.SaveSchema(ctx, conn.ID, schema); err != nil {
		return "Glint couldn't save this database's schema. Try again.", err
	}
	return "", nil
}

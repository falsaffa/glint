// Package queue runs NATS JetStream inside the Glint process.
package queue

import (
	"errors"
	"fmt"
	"os"
	"time"

	"github.com/nats-io/nats-server/v2/server"
	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"
)

// Queue is an embedded NATS server and a connection to it. Nothing in it
// survives a restart: the Glint database is the source of truth for jobs.
type Queue struct {
	JetStream jetstream.JetStream

	server *server.Server
	conn   *nats.Conn
	dir    string
}

// Start runs NATS without opening a network port.
func Start() (*Queue, error) {
	dir, err := os.MkdirTemp("", "glint-nats-")
	if err != nil {
		return nil, fmt.Errorf("create NATS directory: %w", err)
	}
	q := &Queue{dir: dir}
	if err := q.start(); err != nil {
		q.Close()
		return nil, err
	}
	return q, nil
}

func (q *Queue) start() error {
	var err error
	q.server, err = server.NewServer(&server.Options{
		ServerName: "glint",
		DontListen: true,
		JetStream:  true,
		StoreDir:   q.dir,
		NoSigs:     true,
	})
	if err != nil {
		return fmt.Errorf("create NATS server: %w", err)
	}
	q.server.Start()
	if !q.server.ReadyForConnections(10 * time.Second) {
		return errors.New("NATS server did not become ready")
	}
	q.conn, err = nats.Connect("", nats.InProcessServer(q.server))
	if err != nil {
		return fmt.Errorf("connect to NATS: %w", err)
	}
	q.JetStream, err = jetstream.New(q.conn)
	if err != nil {
		return fmt.Errorf("open JetStream: %w", err)
	}
	return nil
}

// Close stops the server and removes its files.
func (q *Queue) Close() {
	if q.conn != nil {
		q.conn.Close()
	}
	if q.server != nil {
		q.server.Shutdown()
		q.server.WaitForShutdown()
	}
	os.RemoveAll(q.dir)
}

package queue_test

import (
	"testing"
	"time"

	"github.com/nats-io/nats.go/jetstream"

	"github.com/falsaffa/glint/backend/internal/queue"
)

func TestDeliversMessages(t *testing.T) {
	q, err := queue.Start()
	if err != nil {
		t.Fatal(err)
	}
	defer q.Close()

	ctx := t.Context()
	stream, err := q.JetStream.CreateStream(ctx, jetstream.StreamConfig{
		Name: "TEST", Subjects: []string{"test"}, Storage: jetstream.MemoryStorage,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := q.JetStream.Publish(ctx, "test", []byte("hello")); err != nil {
		t.Fatal(err)
	}
	consumer, err := stream.CreateConsumer(ctx, jetstream.ConsumerConfig{})
	if err != nil {
		t.Fatal(err)
	}
	msg, err := consumer.Next(jetstream.FetchMaxWait(5 * time.Second))
	if err != nil {
		t.Fatal(err)
	}
	if string(msg.Data()) != "hello" {
		t.Fatalf("got %q", msg.Data())
	}
}

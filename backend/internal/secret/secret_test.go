package secret_test

import (
	"bytes"
	"strings"
	"testing"

	"github.com/falsaffa/glint/backend/internal/secret"
)

func newBox(t *testing.T, key string) *secret.Box {
	t.Helper()
	box, err := secret.NewBox(key)
	if err != nil {
		t.Fatal(err)
	}
	return box
}

func TestSealAndOpen(t *testing.T) {
	box := newBox(t, strings.Repeat("a", 32))
	sealed := box.Seal("hunter2", "row-1")
	if bytes.Contains(sealed, []byte("hunter2")) {
		t.Fatal("sealed value contains the plaintext")
	}
	if got, err := box.Open(sealed, "row-1"); err != nil || got != "hunter2" {
		t.Fatalf("got %q, %v", got, err)
	}
	if _, err := box.Open(sealed, "row-2"); err == nil {
		t.Error("opened for the wrong owner")
	}
	if _, err := newBox(t, strings.Repeat("b", 32)).Open(sealed, "row-1"); err == nil {
		t.Error("opened with the wrong key")
	}
}

func TestShortKeyIsRejected(t *testing.T) {
	if _, err := secret.NewBox("short"); err == nil {
		t.Fatal("expected an error")
	}
}

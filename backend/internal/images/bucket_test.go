package images_test

import (
	"bytes"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"

	"github.com/falsaffa/glint/backend/internal/images"
	"github.com/falsaffa/glint/backend/internal/images/imagestest"
)

func TestTheBucketKeepsImagesExactly(t *testing.T) {
	ctx := t.Context()
	b := imagestest.Bucket(t)
	if err := b.Check(ctx); err != nil {
		t.Fatal(err)
	}
	if err := b.Ping(ctx); err != nil {
		t.Fatal(err)
	}
	if b.Origin() != "http://localhost:1243" {
		t.Errorf("origin is %q: browsers reach the bucket where its links point", b.Origin())
	}

	// Larger than a part, of unknown size, as an upload through Glint is.
	data := bytes.Repeat([]byte("0123456789abcdef"), 2<<20)
	if err := b.Put(ctx, "big", io.MultiReader(bytes.NewReader(data)), -1, "image/png"); err != nil {
		t.Fatal(err)
	}
	r, size, err := b.Open(ctx, "big")
	if err != nil {
		t.Fatal(err)
	}
	got, _ := io.ReadAll(r)
	r.Close()
	if size != int64(len(data)) || !bytes.Equal(got, data) {
		t.Fatalf("read back %d bytes of %d, not the same", len(got), len(data))
	}
	head, err := b.Head(ctx, "big", 10)
	if err != nil || string(head) != "0123456789" {
		t.Errorf("head %q, %v", head, err)
	}

	if err := b.Copy(ctx, "big", "copy"); err != nil {
		t.Fatal(err)
	}
	if n, err := b.Size(ctx, "copy"); err != nil || n != int64(len(data)) {
		t.Errorf("copy has %d bytes, %v", n, err)
	}
	if err := b.Remove(ctx, "big"); err != nil {
		t.Fatal(err)
	}
	if _, err := b.Size(ctx, "big"); !errors.Is(err, images.ErrNoObject) {
		t.Errorf("after removing, %v", err)
	}
	if err := b.Remove(ctx, "big"); err != nil {
		t.Errorf("removing what's gone is no error: %v", err)
	}
	if _, err := b.Head(ctx, "never", 10); !errors.Is(err, images.ErrNoObject) {
		t.Errorf("an object that was never there: %v", err)
	}
	if err := b.Copy(ctx, "never", "x"); !errors.Is(err, images.ErrNoObject) {
		t.Errorf("copying an object that was never there: %v", err)
	}
}

func TestSignedLinksNameOneImage(t *testing.T) {
	ctx := t.Context()
	b := imagestest.Bucket(t)
	upload, err := b.UploadURL(ctx, "one")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(upload, "/images/one?") || !strings.Contains(upload, "X-Amz-Expires=900") {
		t.Errorf("upload link %s: for one image, for 15 minutes", upload)
	}
	req, _ := http.NewRequestWithContext(ctx, http.MethodPut, upload, strings.NewReader("hello"))
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("upload got %d", res.StatusCode)
	}

	load, err := b.LoadURL(ctx, "one", "image/png")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(load, "X-Amz-Expires=600") {
		t.Errorf("load link %s: for 10 minutes", load)
	}
	res, err = http.Get(load)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if string(body) != "hello" || res.Header.Get("Content-Type") != "image/png" || res.Header.Get("Content-Disposition") != "inline" {
		t.Errorf("loaded %q as %q, %q", body, res.Header.Get("Content-Type"), res.Header.Get("Content-Disposition"))
	}

	// The link is for that image alone.
	other, _ := url.Parse(load)
	other.Path = strings.Replace(other.Path, "/images/one", "/images/two", 1)
	res, err = http.Get(other.String())
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusForbidden {
		t.Errorf("another image with the same signature got %d", res.StatusCode)
	}
}

func TestAWrongKeyFailsTheCheck(t *testing.T) {
	cfg := imagestest.Config(t)
	cfg.Secret = "wrong"
	b, err := images.Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	err = b.Check(t.Context())
	if err == nil {
		t.Fatal("a wrong secret passed the check")
	}
	if strings.Contains(err.Error(), "wrong") {
		t.Errorf("the error shows the secret: %v", err)
	}
}

func TestDescriptionsStartAsFileNames(t *testing.T) {
	for name, want := range map[string]string{
		"refunds.png":                   "refunds",
		"Screenshot 2026-12-14.jpeg":    "Screenshot 2026-12-14",
		`C:\Users\ada\chart.final.webp`: "chart.final",
		"/home/ada/  two   spaces.gif":  "two spaces",
		"":                              "",
		"no extension":                  "no extension",
	} {
		if got := images.Description(name); got != want {
			t.Errorf("Description(%q) = %q, want %q", name, got, want)
		}
	}
}

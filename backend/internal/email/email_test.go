package email

import (
	"bytes"
	"context"
	"io"
	"mime"
	"mime/multipart"
	"net/mail"
	"slices"
	"strings"
	"testing"
)

func TestParse(t *testing.T) {
	for _, value := range []string{"", "log"} {
		if _, err := Parse(value, "", ""); err != nil {
			t.Errorf("%q: %v", value, err)
		}
	}
	if s, _ := Parse("", "", ""); s != nil {
		t.Error("unset should send nothing")
	}
	s, err := Parse("smtps://glint@mail.example.com", "pw", "Glint <glint@example.com>")
	if err != nil {
		t.Fatal(err)
	}
	if got := s.(*SMTP); got.Port != "465" || !got.Implicit || got.Username != "glint" || got.Password != "pw" || got.From.Address != "glint@example.com" {
		t.Fatalf("got %+v", got)
	}
	if got, _ := Parse("smtp://mail.example.com", "", "glint@example.com"); got.(*SMTP).Port != "587" {
		t.Fatalf("got %+v", got)
	}
	for _, bad := range []struct{ value, from string }{
		{"http://mail.example.com", "glint@example.com"},
		{"smtp://glint:pw@mail.example.com", "glint@example.com"},
		{"smtp://mail.example.com", ""},
		{"smtp://", "glint@example.com"},
	} {
		if _, err := Parse(bad.value, "", bad.from); err == nil {
			t.Errorf("%v: no error", bad)
		}
	}
}

func TestLogWritesTheEmailAsItIs(t *testing.T) {
	var out bytes.Buffer
	text := "Open this link:\n\nhttps://glint.example.com/invite/abc\n\nIf you weren't expecting this, ignore it.\n"
	err := Log{Out: &out}.Send(context.Background(), Message{To: mail.Address{Address: "ada@example.com"}, Subject: "Hi", Text: text})
	if err != nil {
		t.Fatal(err)
	}
	// The link is on a line of its own, so a terminal can't run it on into the next.
	lines := strings.Split(out.String(), "\n")
	if !slices.Contains(lines, "https://glint.example.com/invite/abc") || !slices.Contains(lines, "To: <ada@example.com>") {
		t.Fatalf("got %q", out.String())
	}
}

func TestComposeHasBothParts(t *testing.T) {
	m := Message{To: mail.Address{Name: "Ada Lovelace", Address: "ada@example.com"}, Subject: "You're invited — welcome", Text: "plain", HTML: "<p>html</p>"}
	raw, err := compose(mail.Address{Name: "Glint", Address: "glint@example.com"}, m)
	if err != nil {
		t.Fatal(err)
	}
	msg, err := mail.ReadMessage(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	subject, _ := new(mime.WordDecoder).DecodeHeader(msg.Header.Get("Subject"))
	if subject != m.Subject || msg.Header.Get("To") != `"Ada Lovelace" <ada@example.com>` {
		t.Fatalf("got %v", msg.Header)
	}
	_, params, err := mime.ParseMediaType(msg.Header.Get("Content-Type"))
	if err != nil {
		t.Fatal(err)
	}
	parts := multipart.NewReader(msg.Body, params["boundary"])
	var got []string
	for {
		part, err := parts.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(part)
		got = append(got, part.Header.Get("Content-Type")+"="+string(body))
	}
	want := []string{"text/plain; charset=utf-8=plain", "text/html; charset=utf-8=<p>html</p>"}
	if strings.Join(got, "|") != strings.Join(want, "|") {
		t.Fatalf("got %v", got)
	}
}

func TestComposeRefusesLineBreaksInHeaders(t *testing.T) {
	m := Message{To: mail.Address{Address: "ada@example.com"}, Subject: "Hi\r\nBcc: eve@example.com"}
	raw, err := compose(mail.Address{Address: "glint@example.com"}, m)
	// The subject is encoded, so it can't add a header.
	if err == nil && bytes.Contains(raw, []byte("\r\nBcc:")) {
		t.Fatalf("got %s", raw)
	}
}

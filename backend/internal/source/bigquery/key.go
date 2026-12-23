package bigquery

import (
	"crypto/rsa"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"strings"

	"github.com/falsaffa/glint/backend/internal/source"
)

// MaxKeyLength is the longest key Glint reads. Google's are about 2,400 bytes.
const MaxKeyLength = 20_000

// Key is the part of a service account key file that Glint uses. A key file
// also names addresses to get tokens from. Glint ignores those and always asks
// Google, so a doctored file can't send Glint anywhere else.
type Key struct {
	Project string
	Email   string

	id      string
	private []byte
}

// ParseKey reads a service account key file. Its errors are written for the
// user, and never quote the key.
func ParseKey(text string) (Key, error) {
	if len(text) > MaxKeyLength {
		return Key{}, source.NewConnectError("This is too long to be a service account key.", nil)
	}
	var file struct {
		Type           string `json:"type"`
		ProjectID      string `json:"project_id"`
		PrivateKeyID   string `json:"private_key_id"`
		PrivateKey     string `json:"private_key"`
		ClientEmail    string `json:"client_email"`
		UniverseDomain string `json:"universe_domain"`
	}
	if err := json.Unmarshal([]byte(strings.TrimSpace(text)), &file); err != nil {
		return Key{}, source.NewConnectError("This isn't a service account key. It should be the whole JSON file that Google gave you.", nil)
	}
	// Other kinds can name addresses to fetch, and files to read.
	if file.Type != "service_account" {
		return Key{}, source.NewConnectError("This is a different kind of Google credential. Glint needs a service account's key, whose file says \"type\": \"service_account\".", nil)
	}
	if file.ProjectID == "" || file.ClientEmail == "" || file.PrivateKey == "" {
		return Key{}, source.NewConnectError("This key is missing its project, email, or private key. Use the whole file, as Google gave it to you.", nil)
	}
	if file.UniverseDomain != "" && file.UniverseDomain != "googleapis.com" {
		return Key{}, source.NewConnectError("This key is for a separate Google Cloud that Glint doesn't support.", nil)
	}
	block, _ := pem.Decode([]byte(file.PrivateKey))
	if block == nil || !validPrivateKey(block.Bytes) {
		return Key{}, source.NewConnectError("The private key inside this file can't be read. Use the whole file, as Google gave it to you.", nil)
	}
	return Key{Project: file.ProjectID, Email: file.ClientEmail, id: file.PrivateKeyID, private: []byte(file.PrivateKey)}, nil
}

func validPrivateKey(der []byte) bool {
	if key, err := x509.ParsePKCS8PrivateKey(der); err == nil {
		_, ok := key.(*rsa.PrivateKey)
		return ok
	}
	_, err := x509.ParsePKCS1PrivateKey(der)
	return err == nil
}

// Package secret encrypts values stored in the Glint database.
package secret

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/sha256"
	"errors"
	"fmt"
)

// MinKeyLength is the fewest characters a key may have.
const MinKeyLength = 32

// Box encrypts with AES-256-GCM.
type Box struct {
	aead cipher.AEAD
}

// NewBox derives the encryption key from key, which must be random text.
func NewBox(key string) (*Box, error) {
	if len(key) < MinKeyLength {
		return nil, fmt.Errorf("encryption key must have at least %d characters", MinKeyLength)
	}
	derived, err := hkdf.Key(sha256.New, []byte(key), nil, "glint connection passwords", 32)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(derived)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCMWithRandomNonce(block)
	if err != nil {
		return nil, err
	}
	return &Box{aead: aead}, nil
}

// Seal encrypts plaintext for owner, such as the ID of the row it's stored in.
// It can't be opened for any other owner.
func (b *Box) Seal(plaintext, owner string) []byte {
	return b.aead.Seal(nil, nil, []byte(plaintext), []byte(owner))
}

// Open reverses Seal.
func (b *Box) Open(sealed []byte, owner string) (string, error) {
	plaintext, err := b.aead.Open(nil, nil, sealed, []byte(owner))
	if err != nil {
		return "", errors.New("can't decrypt: the encryption key may have changed")
	}
	return string(plaintext), nil
}

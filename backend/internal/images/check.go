package images

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/color"
	"image/png"

	"github.com/google/uuid"
)

// checkPNG is what the check in Settings sends to the bucket from the
// Admin's browser and loads back: a small image, so that loading it shows one.
var checkPNG = func() []byte {
	img := image.NewNRGBA(image.Rect(0, 0, 2, 2))
	for x := range 2 {
		for y := range 2 {
			img.Set(x, y, color.NRGBA{R: 40, G: 110, B: 220, A: 255})
		}
	}
	var b bytes.Buffer
	if err := png.Encode(&b, img); err != nil {
		panic(err)
	}
	return b.Bytes()
}()

// Check is a try of sending a file from a browser straight to the bucket,
// and loading it back, as images directly from the bucket need.
type Check struct {
	ID        string
	UploadURL string
	LoadURL   string
	Bytes     []byte
}

// StartCheck gives links for a check, to a file apart from the images.
func (i *Images) StartCheck(ctx context.Context) (Check, error) {
	if !i.Available() {
		return Check{}, ErrNoBucket
	}
	c := Check{ID: uuid.NewString(), Bytes: checkPNG}
	var err error
	if c.UploadURL, err = i.Bucket.uploadURL(ctx, checkName(c.ID)); err != nil {
		return Check{}, err
	}
	if c.LoadURL, err = i.Bucket.loadURL(ctx, checkName(c.ID), "image/png"); err != nil {
		return Check{}, err
	}
	return c, nil
}

// FinishCheck says whether a check's file arrived as it was sent, and removes it.
func (i *Images) FinishCheck(ctx context.Context, id string) (bool, error) {
	if !i.Available() {
		return false, ErrNoBucket
	}
	if uuid.Validate(id) != nil {
		return false, nil
	}
	got, err := i.Bucket.read(ctx, checkName(id), -1)
	if errors.Is(err, ErrNoObject) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if err := i.Bucket.remove(ctx, checkName(id)); err != nil {
		return false, err
	}
	return bytes.Equal(got, checkPNG), nil
}

package images

import (
	"bytes"
	"encoding/binary"
	"errors"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"
	"testing"
)

func picture(w, h int) image.Image {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for x := range w {
		img.Set(x, 0, color.RGBA{R: 200, A: 255})
	}
	return img
}

func encodePNG(t *testing.T, w, h int) []byte {
	var b bytes.Buffer
	if err := png.Encode(&b, picture(w, h)); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func encodeJPEG(t *testing.T, w, h int) []byte {
	var b bytes.Buffer
	if err := jpeg.Encode(&b, picture(w, h), nil); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// exif is a little-endian TIFF with a GPS directory, holding a latitude when
// located is set and only its version otherwise.
func exif(located bool) []byte {
	le := binary.LittleEndian
	b := []byte("II*\x00")
	b = le.AppendUint32(b, 8)
	// IFD0: one entry, the GPS directory's offset.
	b = le.AppendUint16(b, 1)
	b = le.AppendUint16(b, 0x8825)
	b = le.AppendUint16(b, 4)
	b = le.AppendUint32(b, 1)
	b = le.AppendUint32(b, 26)
	b = le.AppendUint32(b, 0)
	// The GPS directory.
	tag := uint16(0x0000)
	if located {
		tag = 0x0002
	}
	b = le.AppendUint16(b, 1)
	b = le.AppendUint16(b, tag)
	b = le.AppendUint16(b, 5)
	b = le.AppendUint32(b, 3)
	b = le.AppendUint32(b, 0)
	b = le.AppendUint32(b, 0)
	return b
}

// jpegWith puts segments right after a JPEG's start.
func jpegWith(t *testing.T, segments ...[]byte) []byte {
	plain := encodeJPEG(t, 30, 20)
	out := append([]byte{}, plain[:2]...)
	for _, s := range segments {
		out = append(out, s...)
	}
	return append(out, plain[2:]...)
}

func segment(marker byte, data []byte) []byte {
	s := []byte{0xff, marker}
	s = binary.BigEndian.AppendUint16(s, uint16(len(data)+2))
	return append(s, data...)
}

// pngWith puts a chunk right after a PNG's IHDR. Glint doesn't check CRCs.
func pngWith(t *testing.T, kind string, data []byte) []byte {
	plain := encodePNG(t, 30, 20)
	chunk := binary.BigEndian.AppendUint32(nil, uint32(len(data)))
	chunk = append(chunk, kind...)
	chunk = append(chunk, data...)
	chunk = append(chunk, 0, 0, 0, 0)
	out := append([]byte{}, plain[:33]...)
	out = append(out, chunk...)
	return append(out, plain[33:]...)
}

func riff(chunks ...[]byte) []byte {
	var body []byte
	for _, c := range chunks {
		body = append(body, c...)
	}
	out := []byte("RIFF")
	out = binary.LittleEndian.AppendUint32(out, uint32(4+len(body)))
	out = append(out, "WEBP"...)
	return append(out, body...)
}

func webpChunk(kind string, data []byte) []byte {
	c := append([]byte(kind), binary.LittleEndian.AppendUint32(nil, uint32(len(data)))...)
	c = append(c, data...)
	if len(data)%2 == 1 {
		c = append(c, 0)
	}
	return c
}

func vp8l(w, h int) []byte {
	bits := uint32(w-1) | uint32(h-1)<<14
	return webpChunk("VP8L", append([]byte{0x2f}, binary.LittleEndian.AppendUint32(nil, bits)...))
}

func vp8x(w, h int, flags byte) []byte {
	data := []byte{flags, 0, 0, 0}
	data = append(data, byte(w-1), byte((w-1)>>8), byte((w-1)>>16))
	data = append(data, byte(h-1), byte((h-1)>>8), byte((h-1)>>16))
	return webpChunk("VP8X", data)
}

func TestSniffReadsTypeAndSize(t *testing.T) {
	var gifBytes bytes.Buffer
	if err := gif.Encode(&gifBytes, picture(40, 25), nil); err != nil {
		t.Fatal(err)
	}
	lossy := webpChunk("VP8 ", []byte{0x10, 0, 0, 0x9d, 0x01, 0x2a, 64, 0, 48, 0})
	cases := []struct {
		name string
		data []byte
		want Info
	}{
		{"png", encodePNG(t, 30, 20), Info{ContentType: "image/png", Width: 30, Height: 20}},
		{"jpeg", encodeJPEG(t, 31, 19), Info{ContentType: "image/jpeg", Width: 31, Height: 19}},
		{"gif", gifBytes.Bytes(), Info{ContentType: "image/gif", Width: 40, Height: 25}},
		{"lossy webp", riff(lossy), Info{ContentType: "image/webp", Width: 64, Height: 48}},
		{"lossless webp", riff(vp8l(300, 200)), Info{ContentType: "image/webp", Width: 300, Height: 200}},
		{"extended webp", riff(vp8x(5000, 3000, 0), vp8l(5000, 3000)), Info{ContentType: "image/webp", Width: 5000, Height: 3000}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got, err := Sniff(bytes.NewReader(c.data), int64(len(c.data)))
			if err != nil {
				t.Fatal(err)
			}
			if got != c.want {
				t.Errorf("got %+v, want %+v", got, c.want)
			}
		})
	}
}

func TestSniffFindsLocations(t *testing.T) {
	exifSegment := func(located bool) []byte { return segment(0xe1, append([]byte("Exif\x00\x00"), exif(located)...)) }
	// An ICC profile as big as a segment can be, before the EXIF and the frame.
	icc := segment(0xe2, bytes.Repeat([]byte{7}, 65000))
	pixels := webpChunk("VP8L", append([]byte{0x2f, 0, 0, 0, 0}, bytes.Repeat([]byte{1}, 200_000)...))
	cases := []struct {
		name    string
		data    []byte
		located bool
	}{
		{"jpeg with a location", jpegWith(t, exifSegment(true)), true},
		{"jpeg with GPS but no location", jpegWith(t, exifSegment(false)), false},
		{"jpeg with a location past the first 64 KB", jpegWith(t, icc, icc, exifSegment(true)), true},
		{"jpeg without EXIF", jpegWith(t), false},
		{"png with a location", pngWith(t, "eXIf", exif(true)), true},
		{"png with a location after an EXIF prefix", pngWith(t, "eXIf", append([]byte("Exif\x00\x00"), exif(true)...)), true},
		{"png without a location", pngWith(t, "tEXt", []byte("Comment\x00hello")), false},
		{"webp with a location after its pixels", riff(vp8x(10, 10, 0x08), pixels, webpChunk("EXIF", exif(true))), true},
		{"webp whose flags say there's no EXIF", riff(vp8x(10, 10, 0), pixels, webpChunk("EXIF", exif(true))), false},
		{"webp without a location", riff(vp8x(10, 10, 0x08), pixels, webpChunk("EXIF", exif(false))), false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got, err := Sniff(bytes.NewReader(c.data), int64(len(c.data)))
			if err != nil {
				t.Fatal(err)
			}
			if got.HasLocation != c.located {
				t.Errorf("HasLocation = %v, want %v", got.HasLocation, c.located)
			}
			if got.Width <= 0 || got.Height <= 0 {
				t.Errorf("no size: %+v", got)
			}
		})
	}
}

func TestSniffRefuses(t *testing.T) {
	heic := append([]byte{0, 0, 0, 24}, "ftypheic\x00\x00\x00\x00mif1heic"...)
	cases := []struct {
		name string
		data []byte
		want *Refused
	}{
		{"svg", []byte(`<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`), refusedSVG},
		{"svg in capitals, named as a png", []byte("\n  <SVG></SVG>"), refusedSVG},
		{"heic", heic, refusedHEIC},
		{"text", []byte("just some words"), refusedKind},
		{"html", []byte("<html><img src=x onerror=alert(1)></html>"), refusedKind},
		{"pdf", []byte("%PDF-1.7\n"), refusedKind},
		{"empty", nil, refusedEmpty},
		{"a png cut short", encodePNG(t, 30, 20)[:12], refusedDamaged},
		{"a jpeg with no frame", []byte{0xff, 0xd8, 0xff, 0xd9}, refusedDamaged},
		{"a gif of no size", []byte("GIF89a\x00\x00\x00\x00"), refusedDamaged},
		{"a webp with unknown pixels", riff(webpChunk("XXXX", []byte{1, 2})), refusedDamaged},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			_, err := Sniff(bytes.NewReader(c.data), int64(len(c.data)))
			var refused *Refused
			if !errors.As(err, &refused) || refused != c.want {
				t.Errorf("got %v, want %q", err, c.want.Message)
			}
		})
	}
}

// countingReader counts the bytes read, to show Sniff reads only the parts it needs.
type countingReader struct {
	r    *bytes.Reader
	read int
}

func (c *countingReader) ReadAt(p []byte, off int64) (int, error) {
	n, err := c.r.ReadAt(p, off)
	c.read += n
	return n, err
}

func TestSniffReadsOnlyWhatItNeeds(t *testing.T) {
	pixels := webpChunk("VP8L", append([]byte{0x2f, 0, 0, 0, 0}, bytes.Repeat([]byte{1}, 20<<20)...))
	data := riff(vp8x(10, 10, 0x08), pixels, webpChunk("EXIF", exif(true)))
	r := &countingReader{r: bytes.NewReader(data)}
	info, err := Sniff(r, int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	if !info.HasLocation {
		t.Error("didn't find the location")
	}
	if r.read > 2*blockSize {
		t.Errorf("read %d bytes of %d", r.read, len(data))
	}
}

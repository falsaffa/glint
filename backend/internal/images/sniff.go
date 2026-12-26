package images

import (
	"bytes"
	"encoding/binary"
	"errors"
	"io"
)

// Refused is why an upload isn't an image Glint keeps, in words for the
// person who added it.
type Refused struct{ Message string }

func (r *Refused) Error() string { return r.Message }

var (
	refusedKind = &Refused{"Glint takes PNG, JPEG, GIF, and WebP images, and this file isn't one of them."}
	refusedSVG  = &Refused{"SVG images aren't accepted, since they can hold scripts. Save it as a PNG, and add that."}
	refusedHEIC = &Refused{"HEIC photos aren't accepted, since most browsers can't show them. " +
		"Open it in Photos or Preview, choose File › Export, and pick JPEG. Dragging a photo out of Photos, or sharing it, converts it too."}
	refusedEmpty   = &Refused{"This file is empty."}
	refusedDamaged = &Refused{"This image looks damaged: Glint couldn't read its width and height."}
)

// Info is what Glint knows about an image, read from its own bytes.
type Info struct {
	ContentType string
	Width       int
	Height      int
	// HasLocation says the image holds where it was taken, as phones write in
	// a photo's EXIF.
	HasLocation bool
}

// KindLength is how many bytes Kind needs.
const KindLength = 1024

// Kind tells an image's type from its first bytes, whatever its name says,
// or why it isn't accepted.
func Kind(head []byte) (string, error) {
	switch {
	case bytes.HasPrefix(head, []byte("\x89PNG\r\n\x1a\n")):
		return "image/png", nil
	case bytes.HasPrefix(head, []byte("\xff\xd8\xff")):
		return "image/jpeg", nil
	case bytes.HasPrefix(head, []byte("GIF87a")), bytes.HasPrefix(head, []byte("GIF89a")):
		return "image/gif", nil
	case len(head) >= 12 && string(head[:4]) == "RIFF" && string(head[8:12]) == "WEBP":
		return "image/webp", nil
	case len(head) == 0:
		return "", refusedEmpty
	case len(head) >= 12 && string(head[4:8]) == "ftyp" && heifBrands[string(head[8:12])]:
		return "", refusedHEIC
	case bytes.Contains(bytes.ToLower(head[:min(len(head), KindLength)]), []byte("<svg")):
		return "", refusedSVG
	}
	return "", refusedKind
}

// The brands of HEIF files that iPhones and others write.
var heifBrands = map[string]bool{
	"heic": true, "heix": true, "heim": true, "heis": true,
	"hevc": true, "hevx": true, "hevm": true, "hevs": true,
	"mif1": true, "msf1": true,
}

// Sniff reads an image's type, width and height, and whether it holds a
// location. It reads only the parts of the file that say so: its start, and,
// for a JPEG or a WebP, where those parts are.
func Sniff(r io.ReaderAt, size int64) (Info, error) {
	b := &blocks{r: r, size: size, cache: map[int64][]byte{}}
	head, err := b.bytes(0, min(size, KindLength))
	if err != nil {
		return Info{}, err
	}
	kind, err := Kind(head)
	if err != nil {
		return Info{}, err
	}
	info := Info{ContentType: kind}
	switch kind {
	case "image/png":
		err = sniffPNG(b, &info)
	case "image/jpeg":
		err = sniffJPEG(b, &info)
	case "image/gif":
		err = sniffGIF(b, &info)
	case "image/webp":
		err = sniffWebP(b, &info)
	}
	if errors.Is(err, errShort) || errors.Is(err, errTooFar) || err == nil && (info.Width <= 0 || info.Height <= 0) {
		return Info{}, refusedDamaged
	}
	return info, err
}

// errShort means the file ends, or a part's length runs, past where it should.
var errShort = errors.New("short")

// blocks reads a file in blocks of 64 KB, each once, so that looking through
// it a few bytes at a time asks the bucket for each block only once.
type blocks struct {
	r     io.ReaderAt
	size  int64
	cache map[int64][]byte
}

const (
	blockSize = 64 << 10
	// At most this many blocks are read for one image: 8 MB, far more than
	// any image's header needs.
	maxBlocks = 128
)

var errTooFar = errors.New("an image's header runs too far into it")

// bytes returns n bytes at off, or errShort if the file ends first.
func (b *blocks) bytes(off, n int64) ([]byte, error) {
	if off < 0 || n < 0 || off+n > b.size {
		return nil, errShort
	}
	out := make([]byte, 0, n)
	for n > 0 {
		start := off / blockSize * blockSize
		block, ok := b.cache[start]
		if !ok {
			if len(b.cache) >= maxBlocks {
				return nil, errTooFar
			}
			block = make([]byte, min(blockSize, b.size-start))
			if _, err := b.r.ReadAt(block, start); err != nil && !(errors.Is(err, io.EOF) && len(block) > 0) {
				return nil, err
			}
			b.cache[start] = block
		}
		part := block[off-start : min(int64(len(block)), off-start+n)]
		out = append(out, part...)
		off += int64(len(part))
		n -= int64(len(part))
	}
	return out, nil
}

func sniffPNG(b *blocks, info *Info) error {
	// The first chunk is always IHDR, with the width and height.
	ihdr, err := b.bytes(8, 16)
	if err != nil {
		return err
	}
	if string(ihdr[4:8]) != "IHDR" {
		return errShort
	}
	info.Width = int(binary.BigEndian.Uint32(ihdr[8:12]))
	info.Height = int(binary.BigEndian.Uint32(ihdr[12:16]))
	// EXIF comes before the pixels.
	for off := int64(8); ; {
		head, err := b.bytes(off, 8)
		if err != nil {
			return nil
		}
		length := int64(binary.BigEndian.Uint32(head[:4]))
		switch string(head[4:8]) {
		case "IDAT", "IEND":
			return nil
		case "eXIf":
			data, err := b.bytes(off+8, length)
			if err != nil {
				return nil
			}
			info.HasLocation = exifHasLocation(data)
			return nil
		}
		off += 12 + length
	}
}

func sniffJPEG(b *blocks, info *Info) error {
	for off := int64(2); ; {
		head, err := b.bytes(off, 4)
		if err != nil {
			return err
		}
		if head[0] != 0xff {
			return errShort
		}
		marker := head[1]
		switch {
		case marker == 0xff:
			// Padding before a marker.
			off++
			continue
		case marker == 0x01 || marker >= 0xd0 && marker <= 0xd7:
			off += 2
			continue
		case marker == 0xd9 || marker == 0xda:
			// The end, or the pixels, before the width and height.
			return errShort
		}
		length := int64(binary.BigEndian.Uint16(head[2:4]))
		if length < 2 {
			return errShort
		}
		switch {
		case marker >= 0xc0 && marker <= 0xcf && marker != 0xc4 && marker != 0xc8 && marker != 0xcc:
			// A start of frame, which holds the height and width. EXIF comes before it.
			frame, err := b.bytes(off+4, 5)
			if err != nil {
				return err
			}
			info.Height = int(binary.BigEndian.Uint16(frame[1:3]))
			info.Width = int(binary.BigEndian.Uint16(frame[3:5]))
			return nil
		case marker == 0xe1 && !info.HasLocation:
			data, err := b.bytes(off+4, length-2)
			if err != nil {
				return err
			}
			if bytes.HasPrefix(data, []byte("Exif\x00\x00")) {
				info.HasLocation = exifHasLocation(data)
			}
		}
		off += 2 + length
	}
}

func sniffGIF(b *blocks, info *Info) error {
	screen, err := b.bytes(6, 4)
	if err != nil {
		return err
	}
	info.Width = int(binary.LittleEndian.Uint16(screen[0:2]))
	info.Height = int(binary.LittleEndian.Uint16(screen[2:4]))
	return nil
}

func sniffWebP(b *blocks, info *Info) error {
	end := min(b.size, 8+int64(binary.LittleEndian.Uint32(mustBytes(b, 4, 4))))
	head, err := b.bytes(12, 8)
	if err != nil {
		return err
	}
	data, err := b.bytes(20, min(int64(binary.LittleEndian.Uint32(head[4:8])), 10))
	if err != nil {
		return err
	}
	switch string(head[:4]) {
	case "VP8 ":
		// A lossy image: a key frame's start code, then 14 bits each of width and height.
		if len(data) < 10 || !bytes.Equal(data[3:6], []byte{0x9d, 0x01, 0x2a}) {
			return errShort
		}
		info.Width = int(binary.LittleEndian.Uint16(data[6:8]) & 0x3fff)
		info.Height = int(binary.LittleEndian.Uint16(data[8:10]) & 0x3fff)
	case "VP8L":
		// A lossless image: a signature, then 14 bits each of width and height, less one.
		if len(data) < 5 || data[0] != 0x2f {
			return errShort
		}
		bits := binary.LittleEndian.Uint32(data[1:5])
		info.Width = int(bits&0x3fff) + 1
		info.Height = int(bits>>14&0x3fff) + 1
	case "VP8X":
		// The extended format: flags, then the canvas's width and height, less one.
		if len(data) < 10 {
			return errShort
		}
		info.Width = int(uint24(data[4:7])) + 1
		info.Height = int(uint24(data[7:10])) + 1
		if data[0]&0x08 != 0 {
			info.HasLocation = webpHasLocation(b, end)
		}
	default:
		return errShort
	}
	return nil
}

// webpHasLocation looks through a WebP's chunks for its EXIF, which most
// often comes after the pixels.
func webpHasLocation(b *blocks, end int64) bool {
	for off := int64(12); off+8 <= end; {
		head, err := b.bytes(off, 8)
		if err != nil {
			return false
		}
		length := int64(binary.LittleEndian.Uint32(head[4:8]))
		if string(head[:4]) == "EXIF" {
			data, err := b.bytes(off+8, length)
			return err == nil && exifHasLocation(data)
		}
		off += 8 + length + length%2
	}
	return false
}

func mustBytes(b *blocks, off, n int64) []byte {
	data, err := b.bytes(off, n)
	if err != nil {
		return make([]byte, n)
	}
	return data
}

func uint24(b []byte) uint32 { return uint32(b[0]) | uint32(b[1])<<8 | uint32(b[2])<<16 }

// exifHasLocation says whether EXIF holds a latitude or longitude, in its
// GPS directory.
func exifHasLocation(data []byte) bool {
	t := bytes.TrimPrefix(data, []byte("Exif\x00\x00"))
	if len(t) < 8 {
		return false
	}
	var order binary.ByteOrder
	switch string(t[:4]) {
	case "II*\x00":
		order = binary.LittleEndian
	case "MM\x00*":
		order = binary.BigEndian
	default:
		return false
	}
	found := false
	gps := int64(-1)
	eachTag(t, order, int64(order.Uint32(t[4:8])), func(tag uint16, count, value uint32) {
		if tag == 0x8825 {
			gps = int64(value)
		}
	})
	if gps < 0 {
		return false
	}
	eachTag(t, order, gps, func(tag uint16, count, value uint32) {
		// GPSLatitude and GPSLongitude.
		if (tag == 0x0002 || tag == 0x0004) && count > 0 {
			found = true
		}
	})
	return found
}

// eachTag calls fn with each entry of the TIFF directory at off.
func eachTag(t []byte, order binary.ByteOrder, off int64, fn func(tag uint16, count, value uint32)) {
	if off < 0 || off+2 > int64(len(t)) {
		return
	}
	n := int64(order.Uint16(t[off:]))
	for i := int64(0); i < n; i++ {
		e := off + 2 + i*12
		if e+12 > int64(len(t)) {
			return
		}
		fn(order.Uint16(t[e:]), order.Uint32(t[e+4:]), order.Uint32(t[e+8:]))
	}
}

package images

import (
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strconv"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/encoding/protojson"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
)

// How long a browser may keep the redirect to an image's signed link. It's
// less than the link lasts, so a kept redirect never points to an expired one.
const redirectCacheSeconds = 300

// ToProto is what the API says about an image, without its caption, which
// its row keeps.
func (img Image) ToProto() *glintv1.DocumentImage {
	return &glintv1.DocumentImage{
		Id: img.ID, Description: img.Description, Width: int32(img.Width), Height: int32(img.Height), Size: img.Size,
		NamedByFile: img.Description == img.FileName,
	}
}

// Explain says what to tell someone about an error from this package, or
// ok false for one they're told nothing about.
func Explain(err error) (code connect.Code, message string, ok bool) {
	var refused *Refused
	switch {
	case errors.As(err, &refused):
		return connect.CodeInvalidArgument, refused.Message, true
	case errors.Is(err, ErrNoBucket):
		return connect.CodeFailedPrecondition, "Images need an image bucket, which an Admin sets up.", true
	case errors.Is(err, ErrNotFound):
		return connect.CodeNotFound, "This image isn't there any more. Add it again.", true
	case errors.Is(err, ErrDocumentNotFound):
		return connect.CodeNotFound, "This document doesn't exist any more.", true
	case errors.Is(err, ErrViewOnly):
		return connect.CodePermissionDenied, "You can only view this document. Ask whoever shared it with you for Editor access.", true
	}
	return 0, "", false
}

// Handler serves GET and HEAD /images/{id}, and takes uploads to
// POST /images?document={id}&name={file name} when images travel through
// Glint. Without a document, an image is for a context entry. It needs auth.Auth's WithSession around it.
func (i *Images) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /images/{id}", i.serve)
	mux.HandleFunc("POST /images", i.upload)
	return mux
}

// serve sends an image, or redirects to it in the bucket, for someone who can
// open its document or context entry. Anyone else, signed in or not, gets 404, as for an image
// that doesn't exist. HEAD says whether the bucket has it: 404 if it's
// missing, and 503 if the bucket can't be reached.
func (i *Images) serve(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if auth.CurrentUser(ctx).ID == "" {
		http.NotFound(w, r)
		return
	}
	img, err := i.Get(ctx, r.PathValue("id"))
	switch {
	case errors.Is(err, ErrNotFound):
		http.NotFound(w, r)
		return
	case err != nil:
		slog.Error("couldn't look up an image", "error", err)
		http.Error(w, "Couldn't look up the image.", http.StatusInternalServerError)
		return
	case !i.Available():
		http.Error(w, "Glint has no image bucket.", http.StatusServiceUnavailable)
		return
	}

	if r.Method == http.MethodHead {
		w.Header().Set("Cache-Control", "no-store")
		_, err := i.Bucket.Size(ctx, img.ID)
		switch {
		case errors.Is(err, ErrNoObject):
			w.WriteHeader(http.StatusNotFound)
		case err != nil:
			w.WriteHeader(http.StatusServiceUnavailable)
		default:
			w.WriteHeader(http.StatusOK)
		}
		return
	}

	through, err := i.ThroughGlint(ctx)
	if err != nil {
		slog.Error("couldn't read how images travel", "error", err)
		http.Error(w, "Couldn't look up the image.", http.StatusInternalServerError)
		return
	}
	if !through {
		link, err := i.Bucket.LoadURL(ctx, img.ID, img.ContentType)
		if err != nil {
			slog.Error("couldn't sign an image's link", "error", err)
			http.Error(w, "Couldn't load the image.", http.StatusInternalServerError)
			return
		}
		w.Header().Set("Cache-Control", "private, max-age="+strconv.Itoa(redirectCacheSeconds))
		http.Redirect(w, r, link, http.StatusFound)
		return
	}

	// An image never changes, so its id is its ETag. The browser asks each
	// time, and so access is checked each time, but the bytes are sent once.
	etag := `"` + img.ID + `"`
	w.Header().Set("Cache-Control", "private, no-cache")
	w.Header().Set("ETag", etag)
	if r.Header.Get("If-None-Match") == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	body, size, err := i.Bucket.Open(ctx, img.ID)
	switch {
	case errors.Is(err, ErrNoObject):
		http.NotFound(w, r)
		return
	case err != nil:
		slog.Error("couldn't read an image from the bucket", "error", err)
		http.Error(w, "The image bucket can't be reached.", http.StatusServiceUnavailable)
		return
	}
	defer body.Close()
	w.Header().Set("Content-Type", img.ContentType)
	w.Header().Set("Content-Length", strconv.FormatInt(size, 10))
	w.Header().Set("Content-Disposition", "inline")
	// A file that's secretly something else can't run on Glint's address.
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	if _, err := io.Copy(w, body); err != nil && ctx.Err() == nil {
		slog.Warn("sending an image stopped", "error", err)
	}
}

// upload takes an image's bytes for a document the user can edit, or for a
// context entry, and answers as FinishDocumentImage does, in JSON. An error is JSON with a
// message to show.
func (i *Images) upload(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	if auth.CurrentUser(ctx).ID == "" {
		writeError(w, http.StatusUnauthorized, "Sign in to continue.")
		return
	}
	query := r.URL.Query()
	img, err := i.Upload(ctx, query.Get("document"), query.Get("name"), r.Body, r.ContentLength)
	if err != nil {
		if code, message, ok := Explain(err); ok {
			writeError(w, statuses[code], message)
			return
		}
		if ctx.Err() == nil {
			slog.Error("image upload failed", "error", err)
		}
		writeError(w, http.StatusServiceUnavailable, "The image couldn't be sent to the image bucket. Try again.")
		return
	}
	data, err := protojson.Marshal(&glintv1.FinishDocumentImageResponse{Image: img.ToProto(), HasLocation: img.HasLocation})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "Something went wrong in Glint. Try again.")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.Write(data)
}

// statuses are the HTTP statuses of what Explain says.
var statuses = map[connect.Code]int{
	connect.CodeInvalidArgument:    http.StatusBadRequest,
	connect.CodeFailedPrecondition: http.StatusServiceUnavailable,
	connect.CodeNotFound:           http.StatusNotFound,
	connect.CodePermissionDenied:   http.StatusForbidden,
}

func writeError(w http.ResponseWriter, status int, message string) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(map[string]string{"message": message})
}

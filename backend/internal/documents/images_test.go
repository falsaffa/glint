package documents_test

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/images"
	"github.com/falsaffa/glint/backend/internal/images/imagestest"
)

// withImages gives the fixture a bucket of its own. Images travel through
// Glint while *through is set.
func (f *fixture) withImages(t *testing.T) (*images.Images, *bool) {
	t.Helper()
	through := new(bool)
	f.Images = images.New(f.pool, imagestest.Bucket(t), func(context.Context) (bool, error) { return *through, nil })
	return f.Images, through
}

func pngOf(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	img.Set(0, 0, color.NRGBA{R: 255, A: 255})
	var b bytes.Buffer
	if err := png.Encode(&b, img); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func (f *fixture) upload(t *testing.T, ctx context.Context, documentID, name string, data []byte) *glintv1.DocumentImage {
	t.Helper()
	res, err := f.UploadDocumentImage(ctx, connect.NewRequest(&glintv1.UploadDocumentImageRequest{DocumentId: documentID, FileName: name, Data: data}))
	if err != nil {
		t.Fatal(err)
	}
	return res.Msg.Image
}

func imageRow(list ...*glintv1.DocumentImage) *glintv1.DocumentBlock {
	r := &glintv1.FigureRow{Height: 360, Split: 6}
	for _, img := range list {
		r.Figures = append(r.Figures, &glintv1.Figure{Content: &glintv1.Figure_Image{Image: img}})
	}
	return &glintv1.DocumentBlock{Content: &glintv1.DocumentBlock_Row{Row: r}}
}

// load asks for an image as a user would, with ctx's user signed in, or
// nobody if ctx has none.
func load(ctx context.Context, i *images.Images, method, id string, header ...string) *httptest.ResponseRecorder {
	req := httptest.NewRequestWithContext(auth.WithUser(context.Background(), auth.CurrentUser(ctx)), method, "/images/"+id, nil)
	for j := 0; j+1 < len(header); j += 2 {
		req.Header.Set(header[j], header[j+1])
	}
	rec := httptest.NewRecorder()
	i.Handler().ServeHTTP(rec, req)
	return rec
}

func (f *fixture) objects(t *testing.T, i *images.Images, ids ...string) []bool {
	t.Helper()
	var out []bool
	for _, id := range ids {
		_, err := i.Bucket.Size(t.Context(), id)
		out = append(out, err == nil)
	}
	return out
}

func TestImagesAreUploadedSavedAndShown(t *testing.T) {
	f := newFixture(t)
	pictures, through := f.withImages(t)
	ada := f.as(t, "ada", auth.RoleAdmin)
	d := f.create(t, ada, f.myFolder(t, ada), &glintv1.DocumentInput{Name: "Why refunds rose"})

	data := pngOf(t, 120, 80)
	img := f.upload(t, ada, d.Id, "refunds by city.png", data)
	if img.Description != "refunds by city" || !img.NamedByFile || img.Width != 120 || img.Height != 80 || img.Size != int64(len(data)) {
		t.Fatalf("uploaded %+v", img)
	}

	img.Description = "Refunds by city: Leeds is highest"
	img.Caption = "From the **refunds** table."
	block := imageRow(img)
	block.GetRow().Wide = true
	saved, err := f.update(ada, d, &glintv1.DocumentInput{Name: d.Name, Blocks: []*glintv1.DocumentBlock{block}})
	if err != nil {
		t.Fatal(err)
	}
	got := saved.Blocks[0].GetRow()
	shown := got.Figures[0].GetImage()
	if !got.Wide || shown.Id != img.Id || shown.Caption != img.Caption || shown.NamedByFile || shown.Width != 120 {
		t.Fatalf("saved %+v", got)
	}

	// Directly from the bucket, Glint checks access and redirects to a link for it.
	rec := load(ada, pictures, http.MethodGet, img.Id)
	if rec.Code != http.StatusFound || !strings.HasPrefix(rec.Header().Get("Location"), "http://localhost:1243/") ||
		rec.Header().Get("Cache-Control") != "private, max-age=300" {
		t.Fatalf("got %d to %q, %q", rec.Code, rec.Header().Get("Location"), rec.Header().Get("Cache-Control"))
	}
	res, err := http.Get(rec.Header().Get("Location"))
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if !bytes.Equal(body, data) || res.Header.Get("Content-Type") != "image/png" {
		t.Errorf("the bucket sent %d bytes as %q", len(body), res.Header.Get("Content-Type"))
	}

	// Through Glint, it's sent byte for byte, and not again while the browser has it.
	*through = true
	rec = load(ada, pictures, http.MethodGet, img.Id)
	h := rec.Header()
	if rec.Code != http.StatusOK || !bytes.Equal(rec.Body.Bytes(), data) || h.Get("Content-Type") != "image/png" ||
		h.Get("Cache-Control") != "private, no-cache" || h.Get("ETag") != `"`+img.Id+`"` || h.Get("X-Content-Type-Options") != "nosniff" ||
		h.Get("Content-Security-Policy") != "default-src 'none'; sandbox" || h.Get("Content-Disposition") != "inline" {
		t.Fatalf("got %d, %d bytes, %v", rec.Code, rec.Body.Len(), h)
	}
	if rec := load(ada, pictures, http.MethodGet, img.Id, "If-None-Match", `"`+img.Id+`"`); rec.Code != http.StatusNotModified || rec.Body.Len() != 0 {
		t.Errorf("asking again got %d", rec.Code)
	}

	res2, err := f.GetDocument(ada, connect.NewRequest(&glintv1.GetDocumentRequest{Id: d.Id}))
	if err != nil {
		t.Fatal(err)
	}
	if u := res2.Msg.ImageUploads; !u.Available || !u.ThroughGlint {
		t.Errorf("uploads %+v", u)
	}

	found, err := f.search.Search(ada, connect.NewRequest(&glintv1.SearchRequest{Query: "Leeds"}))
	if err != nil {
		t.Fatal(err)
	}
	if len(found.Msg.Results) != 1 || found.Msg.Results[0].Id != d.Id {
		t.Errorf("searching an image's description found %v", found.Msg.Results)
	}
}

func TestOnlyImagesGlintKeepsAreAccepted(t *testing.T) {
	f := newFixture(t)
	pictures, _ := f.withImages(t)
	ada := f.as(t, "ada", auth.RoleAdmin)
	d := f.create(t, ada, f.myFolder(t, ada), &glintv1.DocumentInput{Name: "Notes"})
	for name, data := range map[string][]byte{
		"drawing.png": []byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`),
		"photo.jpg":   append([]byte{0, 0, 0, 24}, "ftypheic\x00\x00\x00\x00mif1heic"...),
		"notes.gif":   []byte("just words"),
	} {
		_, err := f.UploadDocumentImage(ada, connect.NewRequest(&glintv1.UploadDocumentImageRequest{DocumentId: d.Id, FileName: name, Data: data}))
		if code(err) != connect.CodeInvalidArgument {
			t.Errorf("%s gave %v", name, err)
		}
	}
	var left int
	if err := f.pool.QueryRow(t.Context(), `SELECT count(*) FROM document_images`).Scan(&left); err != nil || left != 0 {
		t.Errorf("%d refused images are left, %v", left, err)
	}

	// Straight to the bucket, what arrived is checked, and deleted if refused.
	start, err := f.StartDocumentImage(ada, connect.NewRequest(&glintv1.StartDocumentImageRequest{DocumentId: d.Id, FileName: "x.png"}))
	if err != nil {
		t.Fatal(err)
	}
	req, _ := http.NewRequest(http.MethodPut, start.Msg.UploadUrl, strings.NewReader("<svg></svg>"))
	if res, err := http.DefaultClient.Do(req); err != nil || res.StatusCode != http.StatusOK {
		t.Fatalf("upload: %v", err)
	}
	_, err = f.FinishDocumentImage(ada, connect.NewRequest(&glintv1.FinishDocumentImageRequest{DocumentId: d.Id, ImageId: start.Msg.ImageId}))
	if code(err) != connect.CodeInvalidArgument || !strings.Contains(err.Error(), "SVG") {
		t.Errorf("finishing an SVG gave %v", err)
	}
	if f.objects(t, pictures, start.Msg.ImageId)[0] {
		t.Error("the refused file is still in the bucket")
	}

	start, err = f.StartDocumentImage(ada, connect.NewRequest(&glintv1.StartDocumentImageRequest{DocumentId: d.Id, FileName: "chart.png"}))
	if err != nil {
		t.Fatal(err)
	}
	req, _ = http.NewRequest(http.MethodPut, start.Msg.UploadUrl, bytes.NewReader(pngOf(t, 10, 20)))
	if res, err := http.DefaultClient.Do(req); err != nil || res.StatusCode != http.StatusOK {
		t.Fatalf("upload: %v", err)
	}
	done, err := f.FinishDocumentImage(ada, connect.NewRequest(&glintv1.FinishDocumentImageRequest{DocumentId: d.Id, ImageId: start.Msg.ImageId}))
	if err != nil || done.Msg.Image.Height != 20 || done.Msg.Image.Description != "chart" || done.Msg.HasLocation {
		t.Errorf("finished %v, %v", done, err)
	}
}

func TestImagesAreForThoseWhoCanOpenTheirDocument(t *testing.T) {
	f := newFixture(t)
	pictures, _ := f.withImages(t)
	ada := f.as(t, "ada", auth.RoleAdmin)
	ben := f.as(t, "ben", auth.RoleEditor)
	vi := f.as(t, "vi", auth.RoleViewer)
	d := f.create(t, ada, f.myFolder(t, ada), &glintv1.DocumentInput{Name: "Why refunds rose"})
	img := f.upload(t, ada, d.Id, "a.png", pngOf(t, 4, 4))
	if _, err := f.update(ada, d, &glintv1.DocumentInput{Name: d.Name, Blocks: []*glintv1.DocumentBlock{imageRow(img)}}); err != nil {
		t.Fatal(err)
	}

	for who, ctx := range map[string]context.Context{"Ben": ben, "someone signed out": context.Background()} {
		if rec := load(ctx, pictures, http.MethodGet, img.Id); rec.Code != http.StatusNotFound {
			t.Errorf("%s got %d", who, rec.Code)
		}
	}
	if rec := load(ada, pictures, http.MethodGet, "6f1f3c1e-5f6b-4f7e-9a59-0d7b0a1d2c3e"); rec.Code != http.StatusNotFound {
		t.Errorf("an image that doesn't exist got %d", rec.Code)
	}
	if _, err := f.UploadDocumentImage(ben, connect.NewRequest(&glintv1.UploadDocumentImageRequest{DocumentId: d.Id, FileName: "b.png", Data: pngOf(t, 2, 2)})); code(err) != connect.CodeNotFound {
		t.Errorf("Ben adding to a document he can't see got %v", err)
	}

	_, err := f.SetDocumentGrants(ada, connect.NewRequest(&glintv1.SetDocumentGrantsRequest{DocumentId: d.Id, Grants: []*glintv1.FolderGrant{
		{Principal: &glintv1.Principal{Who: &glintv1.Principal_UserId{UserId: auth.CurrentUser(vi).ID}}, Level: glintv1.FolderAccess_FOLDER_ACCESS_VIEWER},
		{Principal: &glintv1.Principal{Who: &glintv1.Principal_UserId{UserId: auth.CurrentUser(ben).ID}}, Level: glintv1.FolderAccess_FOLDER_ACCESS_VIEWER},
	}}))
	if err != nil {
		t.Fatal(err)
	}
	if rec := load(vi, pictures, http.MethodGet, img.Id); rec.Code != http.StatusFound {
		t.Errorf("Vi, who can open the document, got %d", rec.Code)
	}
	if rec := load(vi, pictures, http.MethodHead, img.Id); rec.Code != http.StatusOK {
		t.Errorf("HEAD got %d", rec.Code)
	}
	if _, err := f.UploadDocumentImage(ben, connect.NewRequest(&glintv1.UploadDocumentImageRequest{DocumentId: d.Id, FileName: "b.png", Data: pngOf(t, 2, 2)})); code(err) != connect.CodePermissionDenied {
		t.Errorf("Ben, a viewer of it, adding an image got %v", err)
	}

	// An image of another document can't be put in Ben's own unless he can open it.
	other := f.create(t, ada, f.myFolder(t, ada), &glintv1.DocumentInput{Name: "Private"})
	secret := f.upload(t, ada, other.Id, "secret.png", pngOf(t, 3, 3))
	_, err = f.CreateDocument(ben, connect.NewRequest(&glintv1.CreateDocumentRequest{FolderId: f.myFolder(t, ben), Input: &glintv1.DocumentInput{
		Name: "Mine", Blocks: []*glintv1.DocumentBlock{imageRow(secret)},
	}}))
	if code(err) != connect.CodeNotFound {
		t.Errorf("copying an image Ben can't see gave %v", err)
	}

	// A missing file says so, and the rest of the document still reads.
	if err := pictures.Bucket.Remove(t.Context(), img.Id); err != nil {
		t.Fatal(err)
	}
	if rec := load(vi, pictures, http.MethodHead, img.Id); rec.Code != http.StatusNotFound {
		t.Errorf("HEAD of a missing file got %d", rec.Code)
	}
	if _, err := f.get(vi, d.Id); err != nil {
		t.Error(err)
	}
}

func TestImagesAreCopiedNeverShared(t *testing.T) {
	f := newFixture(t)
	pictures, _ := f.withImages(t)
	ada := f.as(t, "ada", auth.RoleAdmin)
	folder := f.myFolder(t, ada)
	d := f.create(t, ada, folder, &glintv1.DocumentInput{Name: "Original"})
	img := f.upload(t, ada, d.Id, "a.png", pngOf(t, 4, 4))
	img.Description = "Refunds"
	d, err := f.update(ada, d, &glintv1.DocumentInput{Name: d.Name, Blocks: []*glintv1.DocumentBlock{imageRow(img)}})
	if err != nil {
		t.Fatal(err)
	}

	// Duplicate sends the original's blocks.
	copied := f.create(t, ada, folder, &glintv1.DocumentInput{Name: "Copy", Blocks: d.Blocks})
	c := copied.Blocks[0].GetRow().Figures[0].GetImage()
	if c.Id == img.Id || c.Description != "Refunds" || c.Width != 4 {
		t.Fatalf("copied %+v", c)
	}
	if got := f.objects(t, pictures, img.Id, c.Id); !got[0] || !got[1] {
		t.Errorf("in the bucket: %v", got)
	}

	// Pasting into another saved document copies it too.
	other := f.create(t, ada, folder, &glintv1.DocumentInput{Name: "Other"})
	pasted, err := f.update(ada, other, &glintv1.DocumentInput{Name: other.Name, Blocks: d.Blocks})
	if err != nil {
		t.Fatal(err)
	}
	if p := pasted.Blocks[0].GetRow().Figures[0].GetImage(); p.Id == img.Id || p.Id == c.Id {
		t.Errorf("pasted %+v", p)
	}

	// Pasted twice into its own document, the second is a copy.
	again := proto.CloneOf(pasted.Blocks[0])
	again.Id = ""
	twice, err := f.update(ada, pasted, &glintv1.DocumentInput{Name: pasted.Name, Blocks: []*glintv1.DocumentBlock{pasted.Blocks[0], again}})
	if err != nil {
		t.Fatal(err)
	}
	first, second := twice.Blocks[0].GetRow().Figures[0].GetImage(), twice.Blocks[1].GetRow().Figures[0].GetImage()
	if first.Id != pasted.Blocks[0].GetRow().Figures[0].GetImage().Id || second.Id == first.Id {
		t.Errorf("pasted twice: %s and %s", first.Id, second.Id)
	}

	// Deleting the copy leaves the original alone.
	if _, err := f.DeleteDocument(ada, connect.NewRequest(&glintv1.DeleteDocumentRequest{Id: copied.Id})); err != nil {
		t.Fatal(err)
	}
	if n, err := pictures.DeleteMarked(t.Context()); err != nil || n != 1 {
		t.Errorf("deleted %d, %v", n, err)
	}
	if got := f.objects(t, pictures, img.Id, c.Id); !got[0] || got[1] {
		t.Errorf("in the bucket after deleting the copy: %v", got)
	}
	if rec := load(ada, pictures, http.MethodGet, c.Id); rec.Code != http.StatusNotFound {
		t.Errorf("the deleted copy got %d", rec.Code)
	}
}

func TestImagesAreDeletedWhenNotShown(t *testing.T) {
	f := newFixture(t)
	pictures, _ := f.withImages(t)
	ada := f.as(t, "ada", auth.RoleAdmin)
	d := f.create(t, ada, f.myFolder(t, ada), &glintv1.DocumentInput{Name: "Notes"})
	kept := f.upload(t, ada, d.Id, "kept.png", pngOf(t, 2, 2))
	removed := f.upload(t, ada, d.Id, "removed.png", pngOf(t, 2, 2))
	unsaved := f.upload(t, ada, d.Id, "unsaved.png", pngOf(t, 2, 2))
	d, err := f.update(ada, d, &glintv1.DocumentInput{Name: d.Name, Blocks: []*glintv1.DocumentBlock{imageRow(kept, removed)}})
	if err != nil {
		t.Fatal(err)
	}

	// Removing one deletes it from the bucket once the document is saved.
	d, err = f.update(ada, d, &glintv1.DocumentInput{Name: d.Name, Blocks: []*glintv1.DocumentBlock{imageRow(kept)}})
	if err != nil {
		t.Fatal(err)
	}
	if rec := load(ada, pictures, http.MethodGet, removed.Id); rec.Code != http.StatusNotFound {
		t.Errorf("a removed image got %d", rec.Code)
	}
	// It can't come back, as it's gone.
	if _, err := f.update(ada, d, &glintv1.DocumentInput{Name: d.Name, Blocks: []*glintv1.DocumentBlock{imageRow(kept, removed)}}); code(err) != connect.CodeNotFound {
		t.Errorf("saving a removed image again gave %v", err)
	}

	// While the bucket is down, deleting waits for the next round.
	cfg := imagestest.Config(t)
	cfg.Endpoint = &url.URL{Scheme: "http", Host: "127.0.0.1:1"}
	down, err := images.Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := images.New(f.pool, down, nil).DeleteMarked(t.Context()); err == nil {
		t.Error("deleting from a bucket that's down worked")
	}
	if n, err := pictures.DeleteMarked(t.Context()); err != nil || n != 1 {
		t.Errorf("deleted %d, %v", n, err)
	}
	if got := f.objects(t, pictures, kept.Id, removed.Id, unsaved.Id); !got[0] || got[1] || !got[2] {
		t.Errorf("in the bucket: %v", got)
	}

	// One never saved is deleted after 7 days.
	if n, err := pictures.MarkUnsaved(t.Context(), time.Now().Add(-images.UnsavedFor)); err != nil || n != 0 {
		t.Errorf("marked %d new uploads, %v", n, err)
	}
	if n, err := pictures.MarkUnsaved(t.Context(), time.Now().Add(time.Minute)); err != nil || n != 1 {
		t.Errorf("marked %d, %v", n, err)
	}
	if _, err := pictures.DeleteMarked(t.Context()); err != nil {
		t.Fatal(err)
	}
	if got := f.objects(t, pictures, kept.Id, unsaved.Id); !got[0] || got[1] {
		t.Errorf("in the bucket: %v", got)
	}

	// Deleting a document deletes its images.
	if _, err := f.DeleteDocument(ada, connect.NewRequest(&glintv1.DeleteDocumentRequest{Id: d.Id})); err != nil {
		t.Fatal(err)
	}
	if _, err := pictures.DeleteMarked(t.Context()); err != nil {
		t.Fatal(err)
	}
	if f.objects(t, pictures, kept.Id)[0] {
		t.Error("the deleted document's image is still in the bucket")
	}
	var left int
	if err := f.pool.QueryRow(t.Context(), `SELECT count(*) FROM document_images`).Scan(&left); err != nil || left != 0 {
		t.Errorf("%d rows are left, %v", left, err)
	}
}

func TestWithoutABucketDocumentsHaveNoImages(t *testing.T) {
	f := newFixture(t)
	f.Images = images.New(f.pool, nil, nil)
	ada := f.as(t, "ada", auth.RoleAdmin)
	d := f.create(t, ada, f.myFolder(t, ada), &glintv1.DocumentInput{Name: "Notes"})
	_, err := f.UploadDocumentImage(ada, connect.NewRequest(&glintv1.UploadDocumentImageRequest{DocumentId: d.Id, FileName: "a.png", Data: pngOf(t, 2, 2)}))
	if code(err) != connect.CodeFailedPrecondition || !strings.Contains(err.Error(), "image bucket") {
		t.Errorf("uploading gave %v", err)
	}
	res, err := f.GetDocument(ada, connect.NewRequest(&glintv1.GetDocumentRequest{Id: d.Id}))
	if err != nil || res.Msg.ImageUploads.Available {
		t.Errorf("got %v, %v", res, err)
	}
}

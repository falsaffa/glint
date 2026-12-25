package server

import (
	"crypto/sha256"
	"encoding/base64"
	"io/fs"
	"net/http"
	"regexp"
	"strings"
)

var inlineScript = regexp.MustCompile(`(?s)<script>(.*?)</script>`)

// contentSecurityPolicy lets a page load only what the website itself serves,
// so text that somehow became HTML couldn't run a script or send anything away.
// No page can be shown inside another site's.
//
// The scripts written in index.html are allowed by their hashes, which are
// worked out from the file, so changing one needs no change here.
func contentSecurityPolicy(web fs.FS) string {
	// The analysis of charts is WebAssembly. This allows only that: eval stays blocked.
	scripts := []string{"'self'", "'wasm-unsafe-eval'"}
	if index, err := fs.ReadFile(web, "index.html"); err == nil {
		for _, match := range inlineScript.FindAllSubmatch(index, -1) {
			sum := sha256.Sum256(match[1])
			scripts = append(scripts, "'sha256-"+base64.StdEncoding.EncodeToString(sum[:])+"'")
		}
	}
	return strings.Join([]string{
		"default-src 'none'",
		"script-src " + strings.Join(scripts, " "),
		// Mantine, CodeMirror, and ECharts all set styles as they run.
		"style-src 'self' 'unsafe-inline'",
		"img-src 'self'",
		"font-src 'self'",
		"connect-src 'self'",
		"form-action 'self'",
		"base-uri 'none'",
		"frame-ancestors 'none'",
	}, "; ")
}

// HTTPSOnly tells browsers to reach this address only over HTTPS for the next
// year, so nobody on the network can answer in Glint's place over plain HTTP.
// It's for a Glint whose address is HTTPS: browsers ignore it anywhere else.
// It doesn't speak for other subdomains, which aren't Glint's.
func HTTPSOnly(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Strict-Transport-Security", "max-age=31536000")
		next.ServeHTTP(w, r)
	})
}

// withSecurityHeaders protects everything the website's address serves.
func withSecurityHeaders(next http.Handler, web fs.FS) http.Handler {
	policy := contentSecurityPolicy(web)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", policy)
		// For browsers too old for frame-ancestors.
		h.Set("X-Frame-Options", "DENY")
		h.Set("X-Content-Type-Options", "nosniff")
		next.ServeHTTP(w, r)
	})
}

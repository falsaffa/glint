// Command serve runs the stand-in for BigQuery for the browser tests. Its
// service account's key is new each time, and is at /key.
package main

import (
	"fmt"
	"log"
	"net/http"
	"os"

	"github.com/falsaffa/glint/backend/internal/source/bigquery/bigquerytest"
)

func main() {
	shop := bigquerytest.Shop()
	mux := http.NewServeMux()
	mux.HandleFunc("GET /key", func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, shop.Key()) })
	mux.Handle("/", shop)
	log.Fatal(http.ListenAndServe("localhost:"+os.Args[1], mux))
}

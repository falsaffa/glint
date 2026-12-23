// Package bigquerytest stands in for Google in tests: it gives out tokens and
// answers the part of BigQuery's REST API that Glint uses, the way BigQuery was
// seen to. It can't run SQL, so tests say what each query answers.
package bigquerytest

import (
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	// Project is the only project there is.
	Project = "glint-test-shop"
	// Email is the service account's address.
	Email = "glint@glint-test-shop.iam.gserviceaccount.com"

	readScope  = "https://www.googleapis.com/auth/bigquery.readonly"
	writeScope = "https://www.googleapis.com/auth/bigquery"
)

// Field is a column, as BigQuery's API describes it.
type Field struct {
	Name        string  `json:"name"`
	Type        string  `json:"type"`
	Mode        string  `json:"mode,omitempty"`
	Description string  `json:"description,omitempty"`
	Fields      []Field `json:"fields,omitempty"`
}

// Table is a table, a view, and so on.
type Table struct {
	Dataset, Name string
	// Kind is TABLE unless it's set.
	Kind        string
	Description string
	Fields      []Field
	// Constraints is the API's own tableConstraints.
	Constraints any
}

// Request is a query that arrived.
type Request struct {
	SQL    string
	DryRun bool
	Scope  string
	// MaxBytes is the connection's data limit, or empty.
	MaxBytes string
	Params   map[string]Param
}

// Param is a value sent apart from the SQL.
type Param struct {
	// Type is such as DATE, or ARRAY<STRING>.
	Type string
	Text string
	List []string
}

// Answer is what a query gives.
type Answer struct {
	Fields []Field
	// Rows hold values as the API sends them: text, nil, or its own forms of
	// records and arrays.
	Rows [][]any
	// Statement is SELECT unless it's set.
	Statement string
	// Bytes is how much data the query reads.
	Bytes int64
	// Endless queries run until they're cancelled.
	Endless bool
	// Refusal, if set, is the whole answer.
	Refusal *Refusal
}

// Refusal is an error from BigQuery.
type Refusal struct {
	Status  int
	Reason  string
	Message string
}

// Server is an http.Handler. Set its fields before using it.
type Server struct {
	Tables []Table
	// Answer decides what each query gives.
	Answer func(Request) Answer
	// CanWrite is whether the service account may change data.
	CanWrite bool
	// PageSize is the most rows in one page. Zero means no limit.
	PageSize int
	// RefuseKey is whether the key no longer works.
	RefuseKey bool
	// Refuse, if set, is the answer to everything but tokens.
	Refuse *Refusal

	key *rsa.PrivateKey

	mu        sync.Mutex
	requests  []Request
	jobs      map[string]*job
	cancelled []string
}

type job struct {
	answer  Answer
	stopped chan struct{}
}

// New makes a server with a new key.
func New() *Server {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		panic(err)
	}
	return &Server{key: key, jobs: map[string]*job{}}
}

// Key is the service account's key file. Its token address is one that Glint
// must ignore.
func (s *Server) Key() string {
	der, err := x509.MarshalPKCS8PrivateKey(s.key)
	if err != nil {
		panic(err)
	}
	file, err := json.MarshalIndent(map[string]string{
		"type": "service_account", "project_id": Project, "private_key_id": "only-for-tests",
		"private_key":  string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})),
		"client_email": Email, "token_uri": "http://doctored.invalid/token",
	}, "", "  ")
	if err != nil {
		panic(err)
	}
	return string(file)
}

// Requests lists the queries that arrived, in order.
func (s *Server) Requests() []Request {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.requests)
}

// Cancelled lists the jobs that were cancelled.
func (s *Server) Cancelled() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.cancelled)
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/token" {
		s.token(w, r)
		return
	}
	scope, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer test-token ")
	if !ok {
		refuse(w, Refusal{401, "authError", "Request had invalid authentication credentials."})
		return
	}
	if s.Refuse != nil {
		refuse(w, *s.Refuse)
		return
	}
	path, ok := strings.CutPrefix(r.URL.Path, "/bigquery/v2/projects/")
	project, path, _ := strings.Cut(path, "/")
	if !ok || project != Project {
		refuse(w, Refusal{404, "notFound", "Not found: Project " + project})
		return
	}
	parts := strings.Split(path, "/")
	switch {
	case path == "datasets":
		s.datasets(w)
	case path == "queries" && r.Method == http.MethodPost:
		s.query(w, r, scope)
	case len(parts) == 2 && parts[0] == "queries":
		s.results(w, r, parts[1])
	case len(parts) == 3 && parts[0] == "jobs" && parts[2] == "cancel":
		s.cancel(w, parts[1], scope)
	case len(parts) == 3 && parts[0] == "datasets" && parts[2] == "tables":
		s.tables(w, parts[1])
	case len(parts) == 4 && parts[0] == "datasets" && strings.HasSuffix(parts[3], ":testIamPermissions"):
		answer := map[string]any{}
		if s.CanWrite {
			answer["permissions"] = []string{"bigquery.tables.updateData"}
		}
		send(w, answer)
	case len(parts) == 4 && parts[0] == "datasets":
		s.table(w, parts[1], parts[3])
	default:
		refuse(w, Refusal{404, "notFound", "Not found"})
	}
}

// token checks the signed request, as Google does.
func (s *Server) token(w http.ResponseWriter, r *http.Request) {
	bad := func() {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		fmt.Fprint(w, `{"error":"invalid_grant","error_description":"Invalid JWT Signature."}`)
	}
	parts := strings.Split(r.FormValue("assertion"), ".")
	if s.RefuseKey || len(parts) != 3 {
		bad()
		return
	}
	signature, err := base64.RawURLEncoding.DecodeString(parts[2])
	sum := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	if err != nil || rsa.VerifyPKCS1v15(&s.key.PublicKey, crypto.SHA256, sum[:], signature) != nil {
		bad()
		return
	}
	var claims struct {
		Issuer string `json:"iss"`
		Scope  string `json:"scope"`
	}
	body, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil || json.Unmarshal(body, &claims) != nil || claims.Issuer != Email {
		bad()
		return
	}
	send(w, map[string]any{"access_token": "test-token " + claims.Scope, "token_type": "Bearer", "expires_in": 3600})
}

func (s *Server) datasets(w http.ResponseWriter) {
	var names []string
	for _, t := range s.Tables {
		if !slices.Contains(names, t.Dataset) {
			names = append(names, t.Dataset)
		}
	}
	list := []any{}
	for _, name := range names {
		list = append(list, map[string]any{"datasetReference": map[string]string{"projectId": Project, "datasetId": name}})
	}
	send(w, map[string]any{"datasets": list})
}

func (t Table) kind() string {
	if t.Kind == "" {
		return "TABLE"
	}
	return t.Kind
}

func (t Table) reference() map[string]string {
	return map[string]string{"projectId": Project, "datasetId": t.Dataset, "tableId": t.Name}
}

func (s *Server) tables(w http.ResponseWriter, dataset string) {
	list := []any{}
	for _, t := range s.Tables {
		if t.Dataset == dataset {
			list = append(list, map[string]any{"tableReference": t.reference(), "type": t.kind()})
		}
	}
	send(w, map[string]any{"tables": list})
}

func (s *Server) table(w http.ResponseWriter, dataset, name string) {
	for _, t := range s.Tables {
		if t.Dataset == dataset && t.Name == name {
			send(w, map[string]any{
				"tableReference": t.reference(), "type": t.kind(), "description": t.Description,
				"schema": map[string]any{"fields": t.Fields}, "tableConstraints": t.Constraints,
			})
			return
		}
	}
	refuse(w, Refusal{404, "notFound", "Not found: Table " + dataset + "." + name})
}

func (s *Server) query(w http.ResponseWriter, r *http.Request, scope string) {
	var body struct {
		Query              string `json:"query"`
		UseLegacySQL       *bool  `json:"useLegacySql"`
		DryRun             bool   `json:"dryRun"`
		MaxResults         int    `json:"maxResults"`
		MaximumBytesBilled string `json:"maximumBytesBilled"`
		QueryParameters    []struct {
			Name          string `json:"name"`
			ParameterType struct {
				Type      string `json:"type"`
				ArrayType struct {
					Type string `json:"type"`
				} `json:"arrayType"`
			} `json:"parameterType"`
			ParameterValue struct {
				Value       string `json:"value"`
				ArrayValues []struct {
					Value string `json:"value"`
				} `json:"arrayValues"`
			} `json:"parameterValue"`
		} `json:"queryParameters"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.UseLegacySQL == nil || *body.UseLegacySQL {
		refuse(w, Refusal{400, "invalid", "The stand-in only takes GoogleSQL."})
		return
	}
	req := Request{SQL: body.Query, DryRun: body.DryRun, Scope: scope, MaxBytes: body.MaximumBytesBilled, Params: map[string]Param{}}
	for _, p := range body.QueryParameters {
		param := Param{Type: p.ParameterType.Type, Text: p.ParameterValue.Value}
		if param.Type == "ARRAY" {
			param.Type = "ARRAY<" + p.ParameterType.ArrayType.Type + ">"
			for _, v := range p.ParameterValue.ArrayValues {
				param.List = append(param.List, v.Value)
			}
		}
		req.Params[p.Name] = param
	}
	s.mu.Lock()
	s.requests = append(s.requests, req)
	id := "job_" + strconv.Itoa(len(s.requests))
	s.mu.Unlock()

	var answer Answer
	if s.Answer != nil {
		answer = s.Answer(req)
	}
	if answer.Statement == "" {
		answer.Statement = "SELECT"
	}
	if answer.Refusal != nil {
		refuse(w, *answer.Refusal)
		return
	}
	if req.DryRun {
		send(w, map[string]any{"jobComplete": true, "statementType": answer.Statement, "schema": map[string]any{"fields": answer.Fields}})
		return
	}
	if answer.Statement != "SELECT" {
		refuse(w, Refusal{403, "accessDenied", "Access Denied: BigQuery BigQuery: Missing required OAuth scope. Need BigQuery or Cloud Platform write scope."})
		return
	}
	if most, err := strconv.ParseInt(req.MaxBytes, 10, 64); err == nil && answer.Bytes > most {
		refuse(w, Refusal{400, "bytesBilledLimitExceeded", fmt.Sprintf("Query exceeded limit for bytes billed: %d. %d or higher required.", most, answer.Bytes)})
		return
	}
	j := &job{answer: answer, stopped: make(chan struct{})}
	s.mu.Lock()
	s.jobs[id] = j
	s.mu.Unlock()
	if answer.Endless {
		send(w, map[string]any{"jobReference": reference(id), "jobComplete": false})
		return
	}
	s.page(w, id, j, 0, body.MaxResults)
}

func reference(id string) map[string]string {
	return map[string]string{"projectId": Project, "jobId": id, "location": "EU"}
}

func (s *Server) results(w http.ResponseWriter, r *http.Request, id string) {
	s.mu.Lock()
	j := s.jobs[id]
	s.mu.Unlock()
	q := r.URL.Query()
	// Without its location, BigQuery finds jobs only in the US.
	if j == nil || q.Get("location") != "EU" {
		refuse(w, Refusal{404, "notFound", "Not found: Job " + id})
		return
	}
	if j.answer.Endless {
		wait, _ := strconv.Atoi(q.Get("timeoutMs"))
		select {
		case <-j.stopped:
			refuse(w, Refusal{499, "stopped", "Job execution was cancelled: User requested cancellation"})
		case <-time.After(time.Duration(wait) * time.Millisecond):
			send(w, map[string]any{"jobReference": reference(id), "jobComplete": false})
		case <-r.Context().Done():
		}
		return
	}
	from, _ := strconv.Atoi(q.Get("pageToken"))
	most, _ := strconv.Atoi(q.Get("maxResults"))
	s.page(w, id, j, from, most)
}

func (s *Server) page(w http.ResponseWriter, id string, j *job, from, most int) {
	if s.PageSize > 0 && (most == 0 || most > s.PageSize) {
		most = s.PageSize
	}
	rows := j.answer.Rows[min(from, len(j.answer.Rows)):]
	out := map[string]any{
		"jobReference": reference(id), "jobComplete": true, "statementType": "SELECT",
		"schema": map[string]any{"fields": j.answer.Fields},
	}
	if most > 0 && len(rows) > most {
		rows = rows[:most]
		out["pageToken"] = strconv.Itoa(from + most)
	}
	list := []any{}
	for _, row := range rows {
		list = append(list, Record(row...))
	}
	out["rows"] = list
	send(w, out)
}

// Record writes a record's values as the API does. A row is one too.
func Record(values ...any) map[string]any { return map[string]any{"f": List(values...)} }

// List writes an array's values as the API does.
func List(values ...any) []any {
	out := []any{}
	for _, v := range values {
		out = append(out, map[string]any{"v": v})
	}
	return out
}

func (s *Server) cancel(w http.ResponseWriter, id, scope string) {
	if scope != writeScope {
		refuse(w, Refusal{403, "insufficientPermissions", "Request had insufficient authentication scopes."})
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if j := s.jobs[id]; j != nil && !slices.Contains(s.cancelled, id) {
		s.cancelled = append(s.cancelled, id)
		close(j.stopped)
	}
	send(w, map[string]any{})
}

func send(w http.ResponseWriter, body any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(body)
}

func refuse(w http.ResponseWriter, r Refusal) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(r.Status)
	_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{
		"code": r.Status, "message": r.Message, "errors": []any{map[string]string{"reason": r.Reason, "message": r.Message}},
	}})
}

// ReadOnly reports whether a request came with a token that can only read.
func (r Request) ReadOnly() bool { return r.Scope == readScope }

package search

import (
	"context"
	"errors"
	"log/slog"
	"unicode/utf8"

	"connectrpc.com/connect"
	"github.com/google/uuid"
	"google.golang.org/protobuf/types/known/timestamppb"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
)

// maxQuery is how many characters can be searched for.
const maxQuery = 200

// maxTags and maxTag are as for documents: no document has more, or longer.
const maxTags, maxTag = 20, 40

// Service implements SearchService. What people search for and open is never
// logged.
type Service struct {
	Store *Store
}

func invalid(message string) error {
	return auth.Tell(connect.CodeInvalidArgument, message)
}

func fail(action string, err error) error {
	if errors.Is(err, ErrNotFound) {
		return auth.Tell(connect.CodeNotFound, "This doesn't exist any more, or you can't see it.")
	}
	slog.Error("search request failed", "action", action, "error", err)
	return auth.Tell(connect.CodeInternal, "Something went wrong in Glint. Try again.")
}

func toProto(results []Result) []*glintv1.SearchResult {
	out := make([]*glintv1.SearchResult, len(results))
	for i, r := range results {
		out[i] = &glintv1.SearchResult{
			Kind: r.Kind, Id: r.ID, Name: r.Name, ChartType: r.ChartType, FolderPath: r.Path,
			CreatedBy: r.Creator.Name, UpdatedAt: timestamppb.New(r.UpdatedAt),
			DescriptionMatch: r.match.description, ChartMatch: r.match.content,
			MoreChartMatches: int32(r.match.moreContents), MatchedText: r.match.pieces, TextMatch: r.match.text,
			TagMatch: r.match.tag,
		}
	}
	return out
}

func (s *Service) Search(ctx context.Context, req *connect.Request[glintv1.SearchRequest]) (*connect.Response[glintv1.SearchResponse], error) {
	if utf8.RuneCountInString(req.Msg.Query) > maxQuery {
		return nil, invalid("Search for something shorter.")
	}
	for _, kind := range req.Msg.Kinds {
		if _, ok := glintv1.SearchKind_name[int32(kind)]; !ok || kind == glintv1.SearchKind_SEARCH_KIND_UNSPECIFIED {
			return nil, invalid("Choose charts, dashboards, documents, folders, or context to search.")
		}
	}
	if len(req.Msg.Tags) > maxTags {
		return nil, invalid("Search for at most 20 tags.")
	}
	for _, tag := range req.Msg.Tags {
		if utf8.RuneCountInString(tag) > maxTag {
			return nil, invalid("A tag is at most 40 characters.")
		}
	}
	q := Query{Text: req.Msg.Query, Kinds: req.Msg.Kinds, Tags: req.Msg.Tags}
	if req.Msg.CreatedById != "" {
		id, err := uuid.Parse(req.Msg.CreatedById)
		if err != nil {
			return nil, invalid("Choose who created it from the list.")
		}
		q.CreatedBy = id.String()
	}
	results, total, err := s.Store.Search(ctx, q)
	if err != nil {
		return nil, fail("search", err)
	}
	return connect.NewResponse(&glintv1.SearchResponse{Results: toProto(results), Total: int32(total)}), nil
}

func (s *Service) ListCreators(ctx context.Context, _ *connect.Request[glintv1.ListCreatorsRequest]) (*connect.Response[glintv1.ListCreatorsResponse], error) {
	list, err := s.Store.Creators(ctx)
	if err != nil {
		return nil, fail("list creators", err)
	}
	out := &glintv1.ListCreatorsResponse{}
	for _, c := range list {
		out.Creators = append(out.Creators, &glintv1.Creator{UserId: c.ID, Name: c.Name, Email: c.Email})
	}
	return connect.NewResponse(out), nil
}

func (s *Service) ListTags(ctx context.Context, _ *connect.Request[glintv1.ListTagsRequest]) (*connect.Response[glintv1.ListTagsResponse], error) {
	list, err := s.Store.Tags(ctx)
	if err != nil {
		return nil, fail("list tags", err)
	}
	out := &glintv1.ListTagsResponse{}
	for _, t := range list {
		out.Tags = append(out.Tags, &glintv1.Tag{Name: t.Name, Documents: int32(t.Documents)})
	}
	return connect.NewResponse(out), nil
}

func (s *Service) ListRecentlyOpened(ctx context.Context, _ *connect.Request[glintv1.ListRecentlyOpenedRequest]) (*connect.Response[glintv1.ListRecentlyOpenedResponse], error) {
	results, err := s.Store.Recent(ctx)
	if err != nil {
		return nil, fail("list recently opened", err)
	}
	return connect.NewResponse(&glintv1.ListRecentlyOpenedResponse{Results: toProto(results)}), nil
}

func (s *Service) RecordOpened(ctx context.Context, req *connect.Request[glintv1.RecordOpenedRequest]) (*connect.Response[glintv1.RecordOpenedResponse], error) {
	if recentColumn(req.Msg.Kind) == "" {
		return nil, invalid("Only charts and dashboards are kept as recently opened.")
	}
	id, err := uuid.Parse(req.Msg.Id)
	if err != nil {
		return nil, fail("record opened", ErrNotFound)
	}
	if err := s.Store.RecordOpened(ctx, req.Msg.Kind, id.String()); err != nil {
		return nil, fail("record opened", err)
	}
	return connect.NewResponse(&glintv1.RecordOpenedResponse{}), nil
}

package search

import (
	"slices"
	"testing"
)

func TestGroupSame(t *testing.T) {
	phrases := []string{"churn", "Churns", "customer", "paying customer", "custmers", "order", "border", "?!", "?!"}
	if got, want := GroupSame(phrases), []int{0, 0, 2, 3, 2, 5, 6, 7, 8}; !slices.Equal(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
}

func TestClosest(t *testing.T) {
	list := []Named{
		{Names: []string{"Customer", "client", "account"}, Description: "A company that pays us now."},
		{Names: []string{"Customer lifetime value", "LTV"}, Description: "What a customer brings in."},
		{Names: []string{"ARR"}, Description: "Annual recurring revenue."},
		{Names: []string{"Border"}, Description: "Where a country ends."},
		{Names: []string{"Agency"}, Description: "A partner that sells for us."},
	}
	for _, tt := range []struct {
		phrase string
		want   []Found
	}{
		{"customer", []Found{{0, IsName}, {1, InName}}},
		{"Customers", []Found{{0, IsName}, {1, InName}}},
		{"custmer", []Found{{0, IsName}, {1, InName}}},
		{"clients", []Found{{0, IsName}}},
		{"paying customers", []Found{{0, HasName}}},
		{"arr", []Found{{2, IsName}}},
		{"ARRs", []Found{{2, IsName}}},
		{"MRR", nil},
		{"lifetime value", []Found{{1, InName}}},
		{"recurring revenue", []Found{{2, InDescription}}},
		{"order", nil},
		{"agencies", []Found{{4, IsName}}},
		{"churn", nil},
		{"?!", nil},
	} {
		if got := Closest(tt.phrase, list); !slices.Equal(got, tt.want) {
			t.Errorf("%q: got %v, want %v", tt.phrase, got, tt.want)
		}
	}
}

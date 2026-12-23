package settings

import (
	"context"
	"fmt"
	"slices"

	"github.com/jackc/pgx/v5"

	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/notify"
)

// What admins are told when someone's access changes. Each returns nil when
// nothing did, such as choosing the role someone already has.

// actor is the signed-in user, as whoever made a change.
func actor(ctx context.Context) notify.Actor {
	user := auth.CurrentUser(ctx)
	name := user.Name
	if name == "" {
		name = user.Email
	}
	return notify.Actor{ID: user.ID, Name: name}
}

// tell saves an event for the admins, if there is one.
func tell(ctx context.Context, tx pgx.Tx, by notify.Actor, e *notify.Event) error {
	if e == nil {
		return nil
	}
	return notify.Admins(ctx, tx, by, *e)
}

// person is someone a change is about.
type person struct {
	ID   string
	Name string
}

func personOf(a Account) person {
	if a.Name == "" {
		return person{a.ID, a.Email}
	}
	return person{a.ID, a.Name}
}

// personIn reads people from users, for a query that says which.
const (
	personIn = `SELECT users.id::text, coalesce(nullif(users.name, ''), users.email) FROM users `
	byName   = ` ORDER BY lower(users.name), lower(users.email), users.id`
)

func people(rows pgx.Rows, err error) ([]person, error) {
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[person])
}

// about makes an event about one person. title gets how to name them: their
// name, or "you" for themselves.
func about(p person, detail string, title func(who string) string) *notify.Event {
	return &notify.Event{
		Title: title(p.Name), ToThem: title("you"), Detail: detail,
		Target: notify.Target{Kind: notify.User, ID: p.ID},
	}
}

func roleChanged(by notify.Actor, before Account, role auth.Role) *notify.Event {
	if before.Role == role {
		return nil
	}
	return about(personOf(before), "Was "+before.Role.WithArticle(), func(who string) string {
		if by.ID == before.ID {
			return by.Name + " made themselves " + role.WithArticle()
		}
		return by.Name + " made " + who + " " + role.WithArticle()
	})
}

func deactivated(by notify.Actor, before Account) *notify.Event {
	if before.Deactivated {
		return nil
	}
	return about(personOf(before), "Signed out everywhere, and can't sign in", func(who string) string {
		if by.ID == before.ID {
			return by.Name + " deactivated their own account"
		}
		return by.Name + " deactivated " + who
	})
}

func reactivated(by notify.Actor, before Account) *notify.Event {
	if !before.Deactivated {
		return nil
	}
	return about(personOf(before), "Can sign in again, as "+before.Role.WithArticle(), func(who string) string {
		return by.Name + " reactivated " + who
	})
}

// groupsChanged is for one person joining and leaving groups.
func groupsChanged(by notify.Actor, p person, added, removed []string) *notify.Event {
	var detail string
	switch {
	case len(added) > 0 && len(removed) > 0:
		detail = "Added to " + notify.List(added) + ". Removed from " + notify.List(removed)
	case len(added) > 0:
		detail = "Added to " + notify.List(added)
	case len(removed) > 0:
		detail = "Removed from " + notify.List(removed)
	default:
		return nil
	}
	return about(p, detail, func(who string) string {
		switch {
		case by.ID == p.ID:
			return by.Name + " changed their own groups"
		case who == "you":
			return by.Name + " changed your groups"
		}
		return by.Name + " changed " + who + "'s groups"
	})
}

// membersAdded is for people joining one group. Several at once are one event,
// about the group, so that adding fifty people doesn't send fifty.
func membersAdded(by notify.Actor, group GroupRef, added []person) *notify.Event {
	switch len(added) {
	case 0:
		return nil
	case 1:
		return groupsChanged(by, added[0], []string{group.Name}, nil)
	}
	return &notify.Event{
		Title:  fmt.Sprintf("%s added %d people to %s", by.Name, len(added), group.Name),
		Detail: notify.List(names(added)),
		Target: notify.Target{Kind: notify.Group, ID: group.ID},
	}
}

// groupDeleted is for a group with people in it, who lose what it gave them.
func groupDeleted(by notify.Actor, group string, members []person) *notify.Event {
	if len(members) == 0 {
		return nil
	}
	return &notify.Event{
		Title:  by.Name + " deleted the group " + group,
		Detail: "It had " + notify.List(names(members)) + " in it",
		Target: notify.Target{Kind: notify.Group},
	}
}

func names(list []person) []string {
	out := make([]string, len(list))
	for i, p := range list {
		out[i] = p.Name
	}
	return out
}

// without names the groups in a that aren't in b.
func without(a, b []GroupRef) []string {
	var out []string
	for _, g := range a {
		if !slices.ContainsFunc(b, func(other GroupRef) bool { return other.ID == g.ID }) {
			out = append(out, g.Name)
		}
	}
	return out
}

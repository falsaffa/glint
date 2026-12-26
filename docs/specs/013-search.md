# 013: Search

Status: Built

## Goal

People know roughly what something is called, not which folder it's in. Search finds any folder, chart, dashboard, or entry in [Context](20261224090028-context.md) they can see from a few letters of its name, even misspelled, from anywhere in Glint.

Everything added to Glint later has to be searchable too, so forgetting to make it so fails a test.

## Terms

- **Item:** something search can find. Today that's a folder, a chart, a dashboard, or an entry in Context.
- **Kind:** which of those it is.

## Requirements

### Opening search

- The header's track gets a search box, after its pages: a magnifier, "Search", and the shortcut. It only looks like a text box: it's a button that opens the search dialog.

```
✦ Glint     ( Bookmarks   Browse   Settings   [⌕ Search      ⌘K] )     + New  (FA)
```

- **⌘K** on a Mac, and **Ctrl+K** elsewhere, opens it from any page, including while typing in a field or a code editor. Ctrl+K on a Mac still deletes to the end of the line in the SQL editor.
- In a narrow window the box shrinks to its magnifier.
- Everyone signed in has it, Viewers included.

### The dialog

It opens in the center, over the page, with the cursor in its text box.

```
┌──────────────────────────────────────────────────────────┐
│ ⌕  revnue                                                │
├──────────────────────────────────────────────────────────┤
│ (Charts) (Dashboards) (Folders)      Created by: Anyone ▾│
├──────────────────────────────────────────────────────────┤
│ ▥  Monthly revenue                          Ada Lovelace │
│    Finance › Reports                                     │
│ ▦  Company overview                           Ben Okafor │
│    Finance · Has the chart “Revenue by city”             │
│ 🗀  Revenue                                  Ada Lovelace │
│    Sales                                                 │
├──────────────────────────────────────────────────────────┤
│ 3 results                    ↑↓ Choose   ↵ Open   Esc    │
└──────────────────────────────────────────────────────────┘
```

- Results appear while typing. Until new ones arrive, the last ones stay, so the list doesn't flicker.
- Before anything is typed, it lists what the user opened most recently, under "Recently opened". See below.
- With a filter on and nothing typed, it lists everything the filter allows, under "Recently changed", with the latest change first. So choosing a person shows their latest work, opened before or not.
- Each result has its icon, its name, the folders it's in, and who created it. What matched in the name is marked. If the name doesn't show why it matched, the text under it does, with the description, or with the chart that matched on a dashboard: Has the chart “Revenue by city”, with the match marked. If several charts match, it names the best one and counts the rest: “and 2 more”.
- The best 50 are listed. If there are more, the dialog says how many: "The best 50 of 132. Type more to narrow them down."
- With no results, it says so and, if any filter is on, offers **Clear filters**.
- If the search fails, it says why and offers **Try again**.
- The arrow keys choose a result and Enter opens it. Results are real links, so ⌘-click or Ctrl-click opens one in a new tab. Opening one closes the dialog.
- Leaving a chart or dashboard with unsaved changes asks first, as any link does.
- It opens empty each time, without the last search or filters.

### Recently opened

- The last 10 charts and dashboards the user opened, latest first, each listed once.
- Opening one counts however they got there: from search, Browse, a bookmark, or a link. An AI app reading one for them doesn't count.
- Folders aren't listed, since going through Browse to reach a chart would fill the list with them.
- It's each user's own, and nobody else can see it, Admins included. It's kept on the server, so it's the same on every computer.
- It follows access, as bookmarks do: something the user can't see any more is hidden, and something deleted is gone.
- Someone who hasn't opened anything yet sees "Recently changed" instead, so the dialog doesn't start blank.

### Filters

- **Kind:** Charts, Dashboards, and Folders, each on or off. With none on, all are shown.
- **Created by:** anyone, or one person. It lists **Me** first, then the other people who created something the user can see. Two people with the same name are told apart by their emails.
- Filters combine: charts, created by Ada, matching "revenue".
- Later filters join the same row. The likely ones are when it last changed, the folder it's in, the connection, and only what's bookmarked.

### What matches

| Kind | Searched |
|---|---|
| Chart | Name, description |
| Dashboard | Name, description, and the titles of the charts on it |
| Folder | Name |

- Every word typed must match, in any order. A word can also match the name of the folder the item is directly in, so "finance revenue" finds Revenue in Finance. At least one word must match the item itself, so "finance" alone doesn't list everything in Finance.
- Capitals and accents don't matter: "cafe" finds "Café".
- A word matches part of another: "rev" finds "Revenue". A single letter matches only the start of a word.
- **Typos.** A word of 4 to 7 letters can be one letter off, and one of 8 or more, two. An extra letter, a missing one, a wrong one, and two swapped each count as one. The first letter has to be right. This works on words still being typed too: "revn" finds "Revenue". A word with a digit in it has to be exact, since 2025 isn't a misspelled 2026.
- **Order.** Matches without a typo come before any with one. Then a match in the name beats one in a chart's title or the description, and those beat one in the folder. Then a whole word beats the start of one, which beats the middle of one. Typing a name in full puts it first, and ties go to what changed last.
- A chart on a dashboard isn't a result of its own. It has no page to view it on, only its place in the dashboard, so it finds the dashboard, and the text under the dashboard's name says which chart matched.
- SQL isn't searched. Viewers can't see it, and a result could reveal what's in it.
- Nothing from a customer's database is searched.

### Access

- Search finds only what the user could open in Browse, for Admins too. Settings › Content remains the way to everything else.
- A folder shown in Browse only as the way to something isn't a result. Its name can appear in the path of what's inside it, as Browse already shows it.
- The number of results, and the people in **Created by**, count only what the user can see.

## Design

### Where the matching happens

Glint reads the items the user can see from its own database and matches them in Go. There's no search index, copy of the data, extension, or other service, so results are never out of date and access is always checked as it is now.

Both ways were tried before writing this, on the Postgres that Glint's tests use, with made-up names:

| | Postgres's `pg_trgm` | Matching in Go |
|---|---|---|
| Swapped letters, such as "slaes" for "Sales" | Missed, unless loosened so far that "cost" finds "Customers" to the same degree | Found |
| One word, or two for Go, misspelled in 20,000 items | About 80 ms, without an index | About 35 ms at worst, reading them included |
| The same in 2,000 items | Not measured | About 6 ms at worst |
| Needs | An extension in each customer's database | Nothing new |

Those times are from one computer, with a simpler version of the matching and no access checks or folder names. The real one, with everything, takes at most 45 ms for 5,000 items and 155 ms for 20,000 on the same computer. With [text on dashboards](20261223080649-dashboard-text.md), two sections of 600 characters on each, it's usually about 70 ms and 245 ms. `GLINT_TIME_SEARCH=1 go test ./internal/search -run Speed -v` measures it again.

- A small or medium business has hundreds or a few thousand items, so this has room to grow. If one ever passes about 50,000, Postgres can first narrow down the items without changing the API.
- Dedicated search engines were ruled out: they'd need a second container, a copy of every name, and their own access checks.

### Backend

`backend/internal/search`:

- `kinds.go`: the registry. Each kind has one SQL query that returns the same columns: ID, name, description, the folder that gives access, who created it, when it changed, the chart type for its icon, and any other text to search. The store adds the access check around it, so a kind can't forget it.
- `match.go`: splitting into words, folding capitals and accents, typos, and scoring. It knows nothing about kinds or the database.
- `store.go`: gets the user's folders from `access.Levels`, reads every kind's items in those folders, and builds paths with the names `folders.NameFor` gives, such as "Ada's Folder".
- `recent.go`: what each user opened. A migration adds its table, `recently_opened`, shaped like `bookmarks`: the user, a chart or a dashboard, and when it was last opened. Rows go with their user, chart, or dashboard. Opening something again updates its row, and only a user's latest 50 are kept, so some remain to list if others are hidden.
- Searching itself needs no new tables: charts, dashboards, and folders already keep who created them.

`proto/glint/v1/search.proto`:

```proto
service SearchService {
  // Search finds folders, charts, and dashboards the user can see, by name,
  // description, or folder, allowing for typos. The best matches come first.
  // Without a query, it returns what changed most recently.
  rpc Search(SearchRequest) returns (SearchResponse) {
    option (mcp) = {effect: MCP_EFFECT_READS};
  }
  // ListCreators returns the people who created something the user can see.
  rpc ListCreators(ListCreatorsRequest) returns (ListCreatorsResponse) {
    option (mcp) = {effect: MCP_EFFECT_READS};
  }
  // ListRecentlyOpened returns the charts and dashboards the user opened last,
  // latest first.
  rpc ListRecentlyOpened(ListRecentlyOpenedRequest) returns (ListRecentlyOpenedResponse) {
    option (mcp) = {effect: MCP_EFFECT_READS};
  }
  // RecordOpened notes that the user opened a chart or a dashboard they can see.
  rpc RecordOpened(RecordOpenedRequest) returns (RecordOpenedResponse) {
    option (mcp) = {hidden_because: "It's for what people open themselves."};
  }
}

message SearchRequest {
  // At most 200 characters.
  string query = 1;
  // Only these kinds. Empty means all.
  repeated SearchKind kinds = 2;
  // Only what this user created. Empty means anyone.
  string created_by_id = 3;
}

message SearchResponse {
  // The best 50.
  repeated SearchResult results = 1;
  // How many matched in all.
  int32 total = 2;
}
```

- A result has its kind, ID, name, chart type, folder path, creator, when it changed, and the text that explains the match if the name doesn't.
- AI apps get the first three methods as tools, acting as the person who connected them. That replaces going through folders one by one to find a chart.
- What people search for is never logged, and neither is what they open.

### Website

- `website/src/features/search/`, made from Mantine's `Modal`, `TextInput`, `Chip`, and `Select`. `@mantine/spotlight` was tried and left out: it doesn't let the page choose a result once an answer arrives, and Glint would replace its filtering, keys, and shortcut anyway.
- Mantine's `mod+K` shortcut takes Ctrl+K on a Mac as well as ⌘K, so Glint chooses the shortcut by platform.
- Pressing Enter before the results for what's typed have arrived opens the first of them once they do, never one left from before.
- The chart and dashboard pages call `RecordOpened` once what they show has loaded. If that fails, nothing is shown: it isn't worth interrupting anyone for.
- Typing waits 150 ms before searching, and an answer to an older search is ignored if it arrives late.
- `docs/design-system/navigation.md` changes with it: the track holds the pages and the way to find anything in them.

### Keeping new things searchable

The rule is written once, and three checks enforce it:

1. **Every table is accounted for.** A test reads the tables that Glint's migrations make. Each must be searched as a kind, searched as part of one (`dashboard_charts`), or listed as not searched with a reason ("sessions: not something people open"). Adding a table fails the test until someone decides.
2. **Every kind works.** One test runs for each `SearchKind`: it makes an item, finds it by name and with a typo, and checks that someone without access doesn't find it. A kind added to the API without a query, or without a way for the test to make one, fails.
3. **Every kind can be shown.** The website's icon, label, and address for each kind are in one record typed by `SearchKind`, so a missing one is a type error.

The rule goes in `CLAUDE.md`, which is read before any work starts, as part of step 1:

> - Everything people can make and open is searchable. A new table must be added to `backend/internal/search/kinds.go`, as a kind or as not searched with a reason; a test fails until it is. See `docs/specs/013-search.md`.

`docs/technical-requirements.md` has it as a requirement too.

Today everything takes its access from a folder. The first kind that doesn't will need its own access check in the registry.

## Build Order

Each step is its own branch.

1. **Finding things.** The registry, matching, what was recently opened, API, AI tools, the first two checks, and the rule in `CLAUDE.md`.
2. **The dialog.** The header's box, noting what's opened, the shortcut, results, filters, the third check, and the design system.

## Acceptance Criteria

- [x] Folders, charts, and dashboards are found by part of their name, in any order of words, whatever the capitals and accents.
- [x] "revnue", "slaes", and "cutsomers" find Revenue, Sales, and Customers, and an exact match always comes above a typo.
- [x] A dashboard is found by the title of a chart on it, and the text under its name says which.
- [x] Before typing, the dialog lists what the user opened last, on any computer, without what they can't see any more.
- [x] Nobody finds, counts, or sees the creator of something they can't open. Losing access removes it from the next search.
- [x] Filters by kind and creator work alone, together, and without a search.
- [x] More than 50 results says how many there are.
- [x] The box and the shortcut open the dialog from every page, including from the SQL editor, and it can be used with the keyboard alone.
- [x] Opening a result from a chart with unsaved changes asks first.
- [x] A search over 5,000 items takes under 100 ms on the server.
- [x] Adding a table without deciding on search fails a test.

## Later

- More filters, as listed above.
- More kinds as Glint grows, such as connections, or Settings pages for admins.
- Actions, such as "New chart", in the same dialog.
- Searching by meaning, so "income" finds "Revenue".

## Decisions

- Before typing, the dialog shows what the user recently opened.
- A chart on a dashboard finds its dashboard, with text under it saying which chart matched.
- The search box goes last in the track for now. Its place and look may change once it can be tried.

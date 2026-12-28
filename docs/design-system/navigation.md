# Navigation

**Status:** Trying. See it across the top of every page once signed in.

The header has three parts, each with its own job: Glint's name on the left, the pages in the middle, and the user's own things on the right, set apart from the pages.

## The three parts

| Part | Holds | Looks |
|---|---|---|
| Left | Glint's mark and name, which go home. | The [mark](brand.md), a four-pointed star on a violet tile, beside the name in semibold. It's plain text on the page until it's hovered, when it lifts as a pill, to show it's a link. |
| Middle | Where you can go: Home, Browse, Schema for those who can query a database, Context, and Settings for admins, then search, which finds anything in them. | A rounded track, centered on the page. The page you're on sits in it as a solid chip, as the chosen segment of a segmented control does. The others are muted text, and darken on hover. The whole track lifts on hover. |
| Right | What's yours or what you start: New, then your bookmarks, the bell, and your avatar and its menu. | New is a pill in Glint's color, the one filled button in the header. Bookmarks is a quiet icon, always outlined, since filled means that something is bookmarked. The bell is one too, with a count of what's unread: see [notifications](notifications.md). The avatar is last, at the far edge. |

## Why

- Each part answers one question: where am I (left), where can I go (middle), and what can I do or change about me (right). Grouping them makes each easy to find without reading the others.
- A track with one chosen chip shows every page and the one you're on at a glance, the way a segmented control does, which the app already uses elsewhere, such as Form and JSON in the chart editor.
- Centered pages stay in the same place however long the name or the right side gets.

## Rules

- **Pages go in the middle; actions don't.** A link to a page of Glint's belongs in the track. Something that makes or changes things, such as New, goes on the right, and so does what's the user's own, such as Bookmarks: everyone has the same pages, and nobody else has their bookmarks.
- **One chosen page, or none.** The page you're on marks its item, and nothing else in the track looks chosen.
- **A chart or dashboard isn't a page.** While one is open, nothing in the track is chosen, not even Browse. Its own page has the way back instead: an arrow to the left of its name, to the folder it's in, whose tooltip names the folder. A chart on a dashboard goes back to the dashboard, and a new chart, which isn't in a folder yet, has no arrow.
- **Search looks like a text box, and is a button.** It sits at the end of the track, set into it, with its shortcut. Clicking it opens a dialog in the center of the page, which has room for filters and results. In a narrow window only its magnifier is left.
- **The track lifts as one.** Hovering anywhere on it, or reaching it with the keyboard lifts the whole track. Its items only gain a faint tint: they're segments of one control. See [lift](lift.md), one lift at a time.
- **New knows the folder you're in.** In Browse, what it makes goes in the folder that's open. If nothing can be added to that folder, New is off and its tooltip says so. Anywhere else it's on, and suggests the folder of the dashboard or document that's open, or My Folder.
- **The header is pill-shaped,** an exception to [corners](corners.md)' rule against pills: the track is a pill, so New is one too, to match.
- **Home twice.** The mark goes home, as people expect of one, and Home is in the track too, since not everyone does, and so that it can be marked while you're there. In a narrow window only the mark is left, and in a narrower one it's without the name "Glint".
- **Its parts float, without a bar.** The header has no surface or line of its own. At the top of the page its parts sit on the page. Once it has scrolled, each part floats just over it, at the height of something [pressed](lift.md), and hovering raises it from there. The name, Bookmarks, and the bell, which are bare until then, get the track's surface so they're easy to read. The page shows between the parts, and can be clicked there. The home page's [backdrop](backdrop.md) and the Context page's [glow](glow.md) start at the top of the window.

## In the code

- `website/src/features/shell/Header.tsx` is the header, used by `App.tsx`.
- `website/src/design/nav.css` has `glint-header`, a three-column grid; `glint-nav`, the track; and `glint-nav-item`, an item in it; and `glint-brand`, the mark and name. An item with `aria-current="page"` is chosen. Its tokens are `--glint-nav-track`, `--glint-nav-track-edge`, `--glint-nav-chosen`, and `--glint-shadow-segment`.
- `website/src/components/BackLink.tsx` is the arrow: `BackToFolder` for a chart or dashboard, and `BackLink` for anywhere else.
- `website/src/features/search/SearchBox.tsx` is the search box, with the class `glint-nav-search`, and the dialog it opens. The dialog's own look is in `website/src/design/search.css`.
- A new page in the header is one more entry in `pages` in `Header.tsx`. A menu of the user's own goes on the right, as `BookmarksMenu` does.

## Still open

- **Narrow windows.** Below about 660 pixels, as on a phone, three parts don't fit in one row. The pages could move into a menu there.
- **The search box's place.** It's last for now, and may move or grow once it's been used for a while.
- **More pages.** The track suits a handful of pages. If Glint grows past five or six, they'd need grouping.

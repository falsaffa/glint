# 011: Bookmarks

Status: Experiment

## Goal

People come back to the same few charts, dashboards, and folders. Bookmarks keep those one click away, wherever they are in Glint.

## Requirements

- **Bookmarks** is an icon in the header, just left of the bell. It opens a list of everything the user bookmarked, each with its icon and the folder it's in.
- Charts, dashboards, and folders can be bookmarked. A bookmark icon is filled in for what's bookmarked, and clicking it again removes the bookmark. It's:
  - beside the name of an open folder or dashboard, and of a chart the user can only view
  - beside Save on a saved chart that's open in the editor
  - on each row in Browse, while pointing at the row. It stays on those bookmarked
  - also an item in each ⋯ menu in Browse
- New bookmarks go at the end. The list is rearranged by dragging, or with the arrow keys on a row's handle, and the order is saved. The cards on the [home page](20261223152919-home-page.md) can be dragged too.
- Bookmarks are each user's own, and are kept on the server, so they're the same on every computer. A user can have 200.
- Bookmarks follow access. Something the user can't see any more is hidden from the list, and returns to its place if they get access again. A bookmark is deleted with what it's for.
- Viewers can bookmark too.
- AI apps can list, add, remove, and arrange bookmarks for the person they act for, as with any API method.

## Acceptance Criteria

- [x] Bookmarks can be added and removed from every place above.
- [x] A new order is kept, and a refused one goes back and says why.
- [x] Nobody can bookmark something they can't see, and losing access hides a bookmark.
- [x] Dragging works with a mouse in a real browser.

## Later

- More kinds of things, such as connections, or one chart on a dashboard.
- Keeping a dashboard's filter values in its bookmark.
- Groups or folders of bookmarks, if lists get long.
- Rearranging by touch. Browsers' own dragging doesn't work with it.

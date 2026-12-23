# Notifications

**Status:** Trying. See it in the header, signed in as an admin.

A bell between New and the avatar says that something happened while you weren't looking. It opens a panel with all of it, newest first.

## How it looks

| | Looks |
|---|---|
| Nothing unread | The bell alone, a quiet [icon button](icon-buttons.md). |
| Something unread | A count in Glint's color on the bell's corner. Past 99, it's "99+". |
| An unread notification | A faint tint of Glint's color, a dot at the right, and a title in medium weight. |
| A read one | No tint and no dot, and a title that's a little fainter. |

Each has an icon for what it's about, a title that says what happened, a line with more, and how long ago it was.

## Why

- People see what's new without doing anything: looking at it is reading it.
- The tint, the dot, and the weight each say unread, so it doesn't rely on color alone.
- One list holds everything. Older notifications are further down, so there's no second place to look.

## Rules

- **Seen for a second is read.** Something scrolled past quickly stays unread, and so does what's below the edge of the panel. It fades over 600 ms rather than changing at once, so it's clear what happened. For people who ask for less motion, it just changes.
- **A title is a whole sentence** that starts with who did it, such as "Ada made Ben an Editor". It makes sense on its own.
- **Clicking one goes to what it's about,** never to a page that only repeats it. If that's gone, it goes to the list it would be in.
- **What you did yourself isn't news.** Nobody is notified of their own changes. A toast, at the bottom of the page, confirms those.
- **Several people at once is one notification,** about their group.

## In the code

- `website/src/features/notifications/` has the bell and its panel, `NotificationsMenu.tsx`. `useSeen.ts` decides what counts as seen, and `look.ts` has the icon and page for each kind.
- `website/src/design/notifications.css` draws the panel.

## Still open

- **Phones.** The header is already too wide for one, so the bell is off its edge with the avatar. See [navigation](navigation.md).
- **The bell for everyone.** Only admins have it, since only they're told anything so far.

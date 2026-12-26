# Callouts

**Status:** Trying. See it at `/playground/design`.

A callout is a box on the page with something to know. There are four kinds, and each always has the same color and the same icon.

## The four kinds

| Kind | Color | Icon | For | Such as |
|---|---|---|---|---|
| `error` | Red | An x in an octagon | Something went wrong. | A query failed, a link doesn't work, or a chart's database is gone. |
| `warning` | Yellow | An exclamation mark in a triangle | Something may be wrong, or could go wrong. | A result that was cut off, or a change that takes away someone's access. |
| `info` | Blue | An i in a circle | Something worth knowing, with nothing wrong. | "Use a read-only database user", or why something is read-only. |
| `success` | Green | A check in a circle | Something that was asked for worked, and there's more to say about it. | "Glint can connect". |

## Why

- One look for each kind means people know how much it matters before they read it.
- The icons differ in shape or in what's inside them, so nobody has to tell red from green.
- Before this, warnings were yellow in some places and orange in others, and notes were blue, gray, or violet, with no difference in meaning.

## Rules

- **Choose by what it means, never by color.** `Callout` takes a kind, and no color or icon.
- **An error has happened; a warning might.** If something went wrong, it's an `error`, however small it is or easy to fix. A `warning` is only for what may be wrong, or could go wrong next.
- **There's no fifth kind.** A gray note is `info`. If something doesn't need to stand out, it's plain dimmed text, not a callout.
- **The words say it too.** The icon is hidden from screen readers, so the title or text has to make sense without it.
- **Titles and icons read.** They're at least 4.5:1 against their background. Mantine's yellow and green are too light for that on a light page, so `Callout` darkens them there.
- **A title for what happened, and text for what to do about it.** One short sentence needs no title.
- **A small success is a toast,** at the bottom of the page, such as "Passkey added". A callout is for one that has more to read.

## In the code

- `website/src/components/Callout.tsx` is Mantine's `Alert` with its color and icon chosen by `kind`. It takes everything else `Alert` does, such as `title`, `withCloseButton`, and `p="xs"` for a small space.
- `make lint` refuses `Alert` from Mantine anywhere else.
- The icons are `ErrorIcon`, `WarningIcon`, `InfoIcon`, and `SuccessIcon`, in `website/src/components/icons.tsx`.
- Charts in AI apps use the same callouts.

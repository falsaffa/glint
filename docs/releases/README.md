# Release Notes

What's different in each version of Glint, for the people who use it and run it.

- `pending/` has a note for each change that's on `main` but not in a version yet.
- `0.1.0.md` and the like have everything in that version. Each is made from the pending notes.

## While working

Every branch adds a note, merged along with its work:

```sh
make release-note name=saved-views
```

```
---
kind: added
---

**Saved views** keep a dashboard's filters under a name, for everyone who can open it.
```

A change that needs something done first, such as removing a setting, says so at the end:

```
## Before you upgrade

Remove `GLINT_EXAMPLE_URL`. Glint won't start while it's set.
```

| Kind | For |
|---|---|
| `added` | Something new |
| `changed` | Something that works or looks different |
| `fixed` | Something that was wrong |
| `removed` | Something that's gone |
| `security` | Something that could have been misused |
| `internal` | What nobody who uses or runs Glint would notice, such as tests or a spec. It's left out of the release |

- **Say what's different for the reader,** not what changed in the code. One to three sentences are usually enough.
- **Describe what will be released.** If a branch changes something that's still pending, update its note rather than adding another. A bug that no version had isn't `fixed`, and a feature that's removed before its release takes its note with it.
- **Write for the public.** Leave out customers, people, internal addresses, and how to misuse a security problem.

A file for each change means that branches don't clash. `make lint` checks each note, and `make check` refuses a branch without one.

## Making a release

1. On a branch from an up-to-date `main`, such as `release-0.1.0`, with nothing uncommitted, run `make release version=0.1.0`. It writes `0.1.0.md` from the pending notes, puts anything to do before upgrading first, and removes them. It also lists the internal notes it left out, and any work that came without a note.
2. Read and edit `0.1.0.md`. For a large release, start it with a few sentences on what matters most.
3. Run `make check` and `make scan`, commit, and open a pull request. Once it's merged, its merge commit on `main` is the version. Work merged later goes in the next one.

A released file doesn't change. A fix goes in a new version, with a note of its own.

Versions have three numbers. Until 1.0.0:

- **The last goes up** for fixes only, such as 0.1.1.
- **The middle goes up** for anything else, such as 0.2.0, above all when there's something to do before upgrading.

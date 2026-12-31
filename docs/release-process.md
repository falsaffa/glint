# Release Process

How to release a version of Glint, such as 0.2.0. A release is a pull request that holds only the version's notes, and a tag on its merge commit. See [Pull requests and releases](specs/20261231092634-pull-requests-and-releases.md) for why.

## Choose the version

Versions have three numbers, such as 0.2.0.

Until 1.0.0:

- **The last goes up** for fixes only, such as 0.1.1.
- **The middle goes up** for anything else, such as 0.2.0, above all when there's something to do before upgrading.

From 1.0.0:

- **The last goes up** for fixes only, such as 1.0.1.
- **The middle goes up** for anything new that needs nothing done before upgrading, such as 1.1.0.
- **The first goes up** when there's something to do before upgrading, or something that worked stops working, such as 2.0.0.

Each version is higher than the last. `make release` refuses one that isn't.

## 1. Make the release branch

On an up-to-date `main`, with nothing uncommitted:

```sh
git switch main && git pull
git switch -c release-0.2.0
make release version=0.2.0
```

`make release` writes `docs/releases/0.2.0.md` from the pending notes, and removes them. Anything to do before upgrading goes first, then Security, Added, Changed, Fixed, and Removed. It says which internal notes it left out, and which work came without a note. To start again:

```sh
rm docs/releases/0.2.0.md && git restore docs/releases
```

## 2. Read and edit the notes

- **Add what's missing.** For each commit `make release` lists without a note, add a line if people would notice the change.
- **Start a large release with a few sentences** on what matters most.
- **Write for the public,** as for every note: no customers, people, or internal addresses. See [the release notes' README](releases/README.md).

Once released, the file never changes. A mistake found later goes in the next version.

## 3. Check it, and open a pull request

```sh
make check
make scan
git add -A
git commit -m "Release 0.2.0"
git push -u origin release-0.2.0
```

Then open a pull request from `release-0.2.0` into `main`. Its description says that both passed. `make scan` needs the internet, and finds vulnerable dependencies and committed secrets. If it finds a vulnerable dependency, update it on a branch of its own, merge that first, and make the release branch again.

Only the release's file and the removed notes belong in this pull request. Anything else goes in a pull request of its own.

## 4. Merge it

The owner reviews and merges it on GitHub, with a merge commit, once GitHub's `make check` passes. That merge commit is the version. Work merged after it goes in the next one.

## 5. Tag the merge commit

```sh
git switch main && git pull
git log --first-parent --format='%h %s' -5
```

Find the merge of `release-0.2.0`, and tag that commit, not whatever is newest:

```sh
git tag v0.2.0 <commit>
git push origin v0.2.0
```

A tag is `v` and the version. It's never moved or deleted: if the wrong commit was tagged, release the next version instead.

## 6. Publish it

The release workflow isn't built yet. It's step 3 of [Pull requests and releases](specs/20261231092634-pull-requests-and-releases.md). Once it is, pushing the tag:

- builds Glint's image for amd64 and arm64
- publishes it as `ghcr.io/falsaffa/glint`, tagged `0.2.0`, `0.2`, and `latest`
- makes a GitHub release named `Glint 0.2.0`, with the version's notes

Until then, make the GitHub release by hand:

1. On GitHub, open **Releases › Draft a new release**.
2. Choose the tag `v0.2.0`.
3. Name it `Glint 0.2.0`, and paste `docs/releases/0.2.0.md` as its description, without its first heading.
4. Publish it.

Anyone who hosts Glint builds the image themselves from the tag's code, as [Host Glint yourself](../self-host/README.md) says.

## A fix for a release

A fix is a new version, such as 0.2.1, made in the same way: its own pull request with a release note of kind `fixed`, then a release branch, a pull request, and a tag. A released version is never changed.

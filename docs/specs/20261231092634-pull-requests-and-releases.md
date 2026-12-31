# Pull requests and releases

Status: Approved. Steps 1 to 4 are built. Step 4 hasn't run on GitHub yet

## Goal

- **Every change reaches `main` through a pull request** on GitHub, never by a commit or merge on someone's computer.
- **GitHub runs `make check` on every pull request,** and one can't be merged until it passes.
- **A release is one deliberate act:** pushing a version's tag, such as `v0.2.0`, or making it on GitHub. That builds Glint's Docker image, publishes it to GitHub's container registry, and makes a GitHub release with the version's notes.
- **Nothing else releases anything.** Pushing a branch, opening a pull request, or merging one builds and publishes nothing.

## Today

- Branches are merged into `main` locally, and `main` is pushed.
- `make release version=0.1.0` writes `docs/releases/0.1.0.md`, and the commit with it is the version. Nothing marks that commit, and nothing is published.
- Whoever hosts Glint builds the image themselves, with about 5 GB of free memory. The [run without 1Password](20261228080621-run-without-1password.md) spec leaves publishing an image to be decided before open sourcing.
- There's no CI, and `make check` runs only on the computer of whoever made the branch. A branch merged without it passing looks the same as one that passed.

## Requirements

### Pull requests

- Each build step is a branch, pushed to GitHub, with a pull request. Its base is `main`, or the branch it builds on, which GitHub changes to `main` once that's merged.
- `make check` passes before the pull request is opened, and its description says so. It also says what changed and why, and lists any end-to-end test the branch changed or removed, and why, as `CLAUDE.md` asks.
- Only collaborators can open a pull request, and anyone can open an issue.
- A pull request needs the owner's approval before it's merged. Since nobody can approve their own, the owner merges the ones they open, Claude's included, without one.
- The owner reviews and merges it on GitHub, with a merge commit, so `main`'s history keeps a merge for each branch, as it has now. Claude opens pull requests, and never merges one.
- GitHub refuses pushes to `main`, and deleting it or rewriting its history. A merged branch is deleted on GitHub.

### Checks on pull requests

- Opening a pull request, or pushing to its branch, runs `make check`'s checks on GitHub: the release note, lint, the Go and website tests, the browser tests, and the screenshots. Those that its changes can't affect are skipped, and the rest run at the same time.
- A pull request can't be merged until it passes. A newer push to the same pull request stops the run before it.
- When it fails, the browser tests' report and the screenshots that differ can be downloaded from the run.
- It needs no secrets, so a pull request from someone else's copy of the repository runs it too, and can read nothing.
- `make check` still passes locally before a pull request is opened. CI confirms it, on a clean computer.

### Releases

- A release goes through a pull request too, from a branch such as `release-0.2.0` that holds only `make release`'s file and the notes it removed.
- Once that's merged, the owner tags the merge commit on `main` and pushes the tag:

  ```sh
  git switch main && git pull
  git tag v0.2.0
  git push origin v0.2.0
  ```

- A tag of three numbers after `v` starts the release, whether it's pushed or made on GitHub with a release. Only the owner can push one, and nobody can move or delete one, so a version always means the same code.
- The owner can also start the release by hand for a tag that already exists, such as one made before the workflow, or whose run failed. Nobody else can start it.
- The release stops, and publishes nothing, if the tag isn't on `main`, or `docs/releases/0.2.0.md` isn't in it.
- **The image** is `ghcr.io/falsaffa/glint`, for both `linux/amd64` and `linux/arm64`, tagged `0.2.0`, `0.2`, and `latest`. From 1.0.0, it's also tagged with the first number, such as `1`. `0.2`, `1`, and `latest` only ever move to a newer version, so releasing an older one again doesn't take them back. It's public: anyone can pull it, without signing in.
- **The GitHub release** is named `Glint 0.2.0`, and its text is `docs/releases/0.2.0.md`, without its first heading. It's made only once the image is published, so it never points to an image that isn't there. If the owner made the release by hand, with the tag, it gets that name and text instead of a second release.

## Design

### Pull requests

- **A ruleset on `main`** requires a pull request, approved by a code owner, and dismisses an approval when new commits are pushed. It also blocks force pushes and deletion, and requires the `make check` job to pass.
- **`.github/CODEOWNERS`** names the owner for every file, so only their approval counts, not any collaborator's.
- **The owner is on the ruleset's bypass list, for pull requests only.** They can merge their own pull requests, which they can't approve, and still can't push to `main`.
- **In Settings › General › Features,** pull requests are for collaborators only, and issues for everyone. The repository is public, so anyone can fork it.
- **The repository allows only merge commits,** and deletes branches once they're merged.
- **Claude opens pull requests through GitHub's API,** with the sign-in that `git push` already uses, from git's credential helper. It never prints the token. There's no `gh`.

### The check workflow

`.github/workflows/check.yml` runs on `pull_request`, for any base branch, so a pull request that builds on another is checked too. `make check` runs the same checks locally.

**Only what a branch needs.** `scripts/needed-checks.sh` chooses, from the files that differ from where the branch left `main`:

| Changed | Backend | Website | Browser | Screenshots |
|---|---|---|---|---|
| `backend/` | Yes | | Yes | |
| Only Go tests, or their `testdata` | Yes | | | |
| `website/` | | Yes | Yes | Yes |
| Only the website's tests | | Yes | | |
| `e2e/` | | | Yes | Yes |
| `compose.yaml` | Yes | | Yes | |
| Docs, `self-host/`, the `Dockerfile`, and the release workflow, which no check reads | | | | |
| A version's notes, such as `docs/releases/0.2.0.md` | Yes | Yes | Yes | Yes |
| Anything else, such as `proto/`, `schemas/`, the `Makefile`, or a new folder | Yes | Yes | Yes | Yes |

- **A few files count for more,** since another part's tests read them, such as the compiled analysis. They're in the script.
- **A file that the script doesn't know needs every check,** so forgetting one is only slow.
- **A release gets every check,** which catches anything that was wrongly left out on the way.
- **A stacked pull request is compared with `main` too,** not with its base, so it repeats its base's checks. That's slower, and never misses one.
- **The release note, the names of specs, the compiled analysis, and the list of changed browser tests** are always checked. They take seconds.

**At the same time.** Each of these is a job on a computer of its own:

| Job | Runs | Waits for |
|---|---|---|
| Plan | `needed-checks.sh` and `make check-repo` | |
| Lint backend | `make lint-backend` | Plan |
| Test backend, in 3 shares | `make test-backend shard=1/3` | Plan |
| Lint website, Test website | `make lint-website`, `make test-website` | Plan |
| Build | The server and the website, once for the jobs below | Plan |
| Browser tests, in 2 shares | `make e2e-run` | Build |
| Speed tests | `make e2e-run`, by itself, since other tests would slow down what it times | Build |
| Screenshots | `make screenshots-run` | Build |
| make check | Fails if any of the others did | All |

- **`make check` is the only job that the ruleset requires,** since which others run differs. A check that wasn't needed is skipped, and passes.
- **The backend's and website's test jobs check out only the files their tests may read.** A test that starts to read another folder fails there until that folder is in both the workflow and `needed-checks.sh`. Otherwise, a change to that folder could break the test without running it.
- **They run on `ubuntu-24.04-arm`.** The screenshots were made in Playwright's Docker image on arm64, and the same image on amd64 may draw text a pixel differently. GitHub's arm64 runners have 4 processors and 16 GB of memory, which holds the tests' databases, about 3 GB, beside the tests.
- **What Go compiled is kept between runs of the same pull request,** even after a failure. Go also skips a package's tests if they passed before with the same code and files. A pull request's first run starts with nothing, since GitHub shares caches between pull requests only from `main`, where nothing runs.
- **Its token can only read** the repository.

**Locally,** `make check` shares one computer, so it has three steps. First the website's tests, whose time limits a busy computer would break. Then the lint, the Go tests, and the screenshots at once. Then the browser tests by themselves, which end with the speed tests. If a check fails, those beside it finish first, so their problems show too. `make check-all` runs every check.

### The release workflow

`.github/workflows/release.yml` runs on `push` of tags matching `v[0-9]+.[0-9]+.[0-9]+`, and by hand with `workflow_dispatch`, given a tag that exists. It runs on nothing else. Its jobs:

| Job | Does |
|---|---|
| `check` | Reads the version from the tag. Fails unless the owner started it, and the tagged commit is on `main` and has `docs/releases/<version>.md`. Chooses the image's tags |
| `image` | Builds the `Dockerfile` for each platform on its own kind of runner, `ubuntu-24.04` and `ubuntu-24.04-arm`, and pushes each by digest |
| `publish` | Joins the two into one image with its tags, with `docker buildx imagetools create` |
| `release` | `gh release create v0.2.0 --title "Glint 0.2.0" --notes-file …`, or `gh release edit` for one made by hand |

- **Each platform builds on its own runner,** rather than arm64 under emulation, which is many times slower, and the BigQuery parser is already the slowest part of the build. GitHub's standard runners have 16 GB of memory, and the build needs about 5.
- **It needs no secrets.** The workflow's own token, with `contents: write` and `packages: write`, pushes the image and makes the release.
- **Actions are pinned to a commit,** not a tag that can move, since this workflow can publish.
- **The image is labelled** with `org.opencontainers.image.source`, which links the package to this repository on GitHub, and with its version and commit.
- **The workflow runs no tests.** `make check` and `make scan` pass on the release branch before its pull request is opened, as for any branch.
- **Each platform's image is pushed by its digest alone,** and `publish` gives both their tags at once, so a tag never has only one platform. Nothing else, such as provenance or a list of what's in it, is added to the image's list.
- **Run by hand,** it builds the tag's code, not the branch it was started from. The tag comes in as text, so it's checked against the pattern before anything uses it, and reaches scripts only through the environment.
- **A tag moves only to a newer version.** Of the tags that would be released, on `main` and with their notes, `0.2` goes to the newest `v0.2.*`, `1` to the newest `v1.*`, and `latest` to the newest of all. The GitHub release is marked latest in the same way.
- **The package starts out private.** The owner makes it public once, in its settings, after the first release. The workflow's token can't.
- **A ruleset on tags** matching `v*` restricts creating them to the owner, and lets nobody update or delete one. The owner adds it, as for `main`'s.

### After the first release

- `self-host/compose.yaml` names `ghcr.io/falsaffa/glint:latest`, and keeps `build: ..` for those who build it themselves.
- `self-host/README.md` pulls the image rather than building it, and loses its paragraph on memory. Upgrading becomes `docker compose pull`, then `up`.

## Not in This

- **Signing images,** or publishing a list of what's in them.
- **Releasing from a branch other than `main`,** such as a fix for an older version.

## Acceptance Criteria

Pull requests:

- [ ] A push to `main` is refused, and so is a force push.
- [ ] A branch merged through a pull request leaves a merge commit on `main`, and is deleted on GitHub.
- [ ] A collaborator's pull request can't be merged until the owner approves it, and an approval is dismissed by a newer push.
- [ ] Someone who isn't a collaborator can open an issue and fork the repository, but not open a pull request.
- [ ] `CLAUDE.md` says that branches reach `main` only through pull requests, which Claude opens and never merges.

Checks on pull requests:

- [ ] A pull request runs `make check`, and can't be merged while it fails or runs.
- [ ] A pull request that changes only docs runs no tests, and passes. One that changes only Go tests runs only the backend's checks.
- [ ] A pull request with a version's notes runs every check.
- [ ] A Go or website test that reads a folder it isn't listed as reading fails.
- [ ] A pull request without a release note fails, and so does one with a skipped browser test.
- [ ] A failed run has the browser tests' report, and any screenshots that differ.
- [ ] A push to a pull request's branch stops the run that was going.

Releases:

- [ ] Pushing a branch, opening a pull request, or merging one runs no workflow.
- [ ] Pushing a tag that isn't on `main`, or whose version has no notes, publishes nothing, and says why.
- [ ] Pushing `v0.1.0` publishes `ghcr.io/falsaffa/glint` as `0.1.0`, `0.1`, and `latest`. `docker run` of it works on an amd64 and an arm64 computer, without signing in.
- [ ] Running the release by hand for `v0.1.0`, which existed before the workflow, publishes the same as pushing it would.
- [ ] Making the tag on GitHub, with a release, starts the workflow, and that release gets the version's name and notes.
- [ ] Releasing an older version again doesn't move `latest`, or the tag of its first two numbers once a newer one has them.
- [ ] Someone other than the owner can't start the release by hand.
- [ ] The GitHub release has the version's notes, and is made after the image.
- [ ] Someone other than the owner can't push a `v` tag, and the owner can't move or delete one.
- [ ] Following `self-host/README.md` with the published image leads to a working Admin, without building anything.

## Build Order

1. **Pull requests,** on the branch `pull-requests-and-releases`, with an `internal` release note: this spec, the rule in `CLAUDE.md`, `.github/CODEOWNERS`, and releases made through a pull request in `docs/releases/README.md`. The owner adds the ruleset and the settings.
2. **Checks on pull requests,** on the branch `ci`, with an `internal` release note: the check workflow, and `CLAUDE.md` saying so. The owner then makes the ruleset require it.
3. **Faster checks,** on the branch `faster-checks`, with an `internal` release note: only the checks that are needed, at the same time.
4. **The release workflow,** on the branch `release-workflow`, with an `added` release note: the workflow, with a run by hand for a tag that exists, `make release` printing what to do next, and `docs/release-process.md`. The owner adds the tag ruleset.
5. **Self-hosting from the published image,** on the branch `self-host-image`, once 0.1.0 is released.

## Decisions

Made on December 31, 2026:

- **A tag starts a release,** rather than a commit with a particular message. A tag marks one commit for good, and a mistyped message can't publish anything by accident.
- **Branches reach `main` only through pull requests,** which need the owner's approval.
- **Only collaborators open pull requests.** Anyone can open an issue, or fork Glint.
- **GitHub runs `make check` on every pull request,** and it has to pass.
- **Only the checks that a branch's changes need run,** at the same time, on GitHub and locally.
- **The release can also be run by hand,** for a tag that exists, since `v0.1.0` was made before the workflow.

## Decisions to Confirm

1. **Merge commits only,** rather than squashing, so `main` keeps each branch's own commits, as it does now.
2. **Both amd64 and arm64,** for Apple Silicon and ARM servers.
3. **`latest` moves with every release,** before 1.0.0 too.

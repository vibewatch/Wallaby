# Releases

Work happens on `dev`. A release is a pull request from `dev` into `main`: its full CI is the one
check a release relies on, and merging it versions, tags, deploys, and publishes Wallaby with nothing
else to do by hand.

```mermaid
flowchart LR
  D[push to dev] --> C1[ci: what the change touches]
  P[pull request dev → main] --> C2[ci: everything + pr-title]
  C2 -- merge --> R[release: verify, version, tag]
  R --> DV[deploy-vm: the server]
  R --> AR[android-release: signed APK and AAB]
  R --> IR[ios-release: unsigned IPA]
  R --> CL[extensions and Obsidian plugin]
  AR --> GR[GitHub Release vX.Y.Z]
  IR --> GR
  CL --> GR
```

## Workflows

| Workflow | Runs | Does |
| --- | --- | --- |
| `ci.yml` | pushes to `dev`, pull requests, by hand | A push to `dev` runs only the jobs its changes touch, and `npm run verify` for the web, so it answers in minutes. A pull request into `main`, or a run by hand, runs everything: `npm run release` (end-to-end, audit, container, PostgreSQL), the extensions in Chromium and Firefox, Android with the voice tests on the minified release build and the live-server tests on an emulator, and iOS against a live server. |
| `pr-title.yml` | pull requests into `main` | Checks the title names the kind of change (below). Separate, so editing a title doesn't rerun CI. |
| `release.yml` | each merge into `main` | Verifies, versions, and tags the merge commit, then runs the four below and publishes the GitHub Release. |
| `deploy-vm.yml` | called by `release.yml`; by hand to redeploy | Builds the image of the tag and deploys it to the VM. |
| `android-release.yml` | called by `release.yml` | Signs the APK and AAB in the `android-release` environment, which only `main` can enter and the only place the signing key can be read. |
| `ios-release.yml` | called by `release.yml` | Archives the iOS app as an unsigned IPA, for re-signing with a sideloading tool ([apps/mobile/README.md](../../apps/mobile/README.md#ios-releases)). |
| `ios-screenshots.yml` | by hand | Retakes the documentation's iOS screenshots. |

CI always validates every workflow with checksum-pinned actionlint and tests its change-detection
logic. On `dev`, changes limited to Dependabot configuration or the independent release, deployment,
screenshot, and PR-title workflows do not run application jobs; their runtime behavior is checked
when those workflows run. Changes to `ci.yml`, unknown GitHub configuration, or shared dependencies
still run all platforms. Mixed changes retain the application checks they need. Pull requests into
`main` and manual CI runs always run the full suite, regardless of changed paths or author.

Dependabot groups its weekly GitHub Actions updates into one pull request into `dev`, so multiple
Action upgrades share one set of checks. An upgrade in `ci.yml` still runs all platforms, and merging
into `dev` still checks the resulting commit.

## Branches

- **`dev`** takes every change. Dependabot's pull requests go to `dev`. Force-pushing and deleting
  `dev` are refused.
- **`main`** changes only through pull requests, merged with a merge commit (not squashed or rebased),
  whose `ci` jobs and `pr-title` passed. Force-pushing and deleting `main` are refused, and release tags
  can't be moved or deleted.

## Nothing is tested twice

The merge commit is not tested again. `release.yml` (and `deploy-vm.yml`, through
`scripts/release/verify-tested.sh`) accepts it only when it has exactly the files of the pull
request's head whose full CI passed. That holds for every `dev` → `main` merge, because `main` only
ever receives such merges, so it adds nothing `dev` doesn't have. If it ever doesn't hold, the release
stops and says so: run `ci` by hand on `main` (`gh workflow run ci.yml --ref main`), whose full run is
accepted too, and rerun the release.

It finds that run by its name, `#NUMBER into main: title` (`run-name` in `ci.yml`): once a pull request
merges, GitHub no longer lists it on its runs.

## Versions

The title of the pull request into `main` names the kind of change, `type(scope)!: summary`, and that
decides the version:

| Title | Version |
| --- | --- |
| `feat: …` | minor: 0.4.2 → 0.5.0 |
| `fix: …`, `perf: …`, `refactor: …`, `docs: …`, `chore: …`, and the other types | patch: 0.4.2 → 0.4.3 |
| `feat!: …` (any type with `!`), or `BREAKING CHANGE:` in the description | major: 0.4.2 → 1.0.0 |

The types are `feat`, `fix`, `perf`, `refactor`, `docs`, `test`, `build`, `ci`, `chore`, `style`, and
`revert`. The first release keeps the version the repository has.

The tag is the only record of a version: `release.yml` tags the merge commit `vX.Y.Z` (an annotated
tag whose message is the release notes) and commits nothing, so `main` changes only through pull
requests. The notes are the pull request's title and the commits since the previous tag; the GitHub
Releases are the changelog. Each build writes the tag's version where it is needed: Android's
`versionName`, with `major * 10000 + minor * 100 + patch` as its version code, and the extensions' and
the Obsidian plugin's manifests (`version.mjs apply`). In the repository, the `package.json` files keep
the first release's version. After tagging, `dev` moves up to the merge commit unless it already has
newer commits; then it simply catches up with the next pull request.

`node scripts/release/version.mjs next --title "feat: …" --last v0.4.2` prints the version a title
would make.

## What a release publishes

The GitHub Release `vX.Y.Z` has the signed Android APK (Android 8 or later, 64-bit Arm) and AAB, the
unsigned iOS IPA, the Chrome and Firefox extensions, the Obsidian plugin, and `SHA256SUMS`. The
server is deployed from the same tag. The IPA has to be re-signed before it installs on an iPhone
([apps/mobile/README.md](../../apps/mobile/README.md#ios-releases)); there is no App Store or
TestFlight upload, which needs a paid Apple Developer Program membership.

## Redeploying

`gh workflow run deploy-vm.yml --ref main` deploys the head of `main` again, for example after an
outage. It still requires that commit to be code that passed the full CI.

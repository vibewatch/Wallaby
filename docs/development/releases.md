# Releases

Work happens on `dev`. A release is a pull request from `dev` into `main`: once it is merged and the
release gate passes on `main`, Wallaby is versioned, tagged, deployed, and published without anything
else to do by hand.

```mermaid
flowchart LR
  D[push to dev] --> G1[release-gate]
  P[pull request dev → main] --> G2[release-gate + pr-title]
  G2 -- merge --> G3[release-gate on main]
  G3 -- success --> V[publish: version and tag]
  V --> DV[deploy-vm: the server]
  V --> AR[android-release: signed APK and AAB]
  V --> C[extensions and Obsidian plugin]
  AR --> R[GitHub Release vX.Y.Z]
  C --> R
```

## Branches

- **`dev`** takes every change. Each push runs the release gate (`release.yml`), and pull requests into
  `dev` run it too. Dependabot's pull requests go to `dev`.
- **`main`** changes only through pull requests, merged with a merge commit (not squashed or rebased,
  so `dev` can move up to each release). A pull request into `main` needs the release gate's jobs and
  `pr-title` to pass. Force-pushing and deleting `main` are refused, and release tags can't be moved
  or deleted.

## Versions

The title of the pull request into `main` names the kind of change, `type(scope)!: summary`, and that
decides the version (`pr-title` checks it):

| Title | Version |
| --- | --- |
| `feat: …` | minor: 0.4.2 → 0.5.0 |
| `fix: …`, `perf: …`, `refactor: …`, `docs: …`, `chore: …`, and the other types | patch: 0.4.2 → 0.4.3 |
| `feat!: …` (any type with `!`), or `BREAKING CHANGE:` in the description | major: 0.4.2 → 1.0.0 |

The types are `feat`, `fix`, `perf`, `refactor`, `docs`, `test`, `build`, `ci`, `chore`, `style`, and
`revert`. The first release keeps the version the repository has.

The tag is the only record of a version: `publish` tags the merge commit that passed the gate
(`vX.Y.Z`, an annotated tag whose message is the release notes) and commits nothing, so `main`
changes only through pull requests. The notes are the pull request's title and the commits since the
previous tag. Each build writes the tag's version where it is needed: Android's `versionName`, with
`major * 10000 + minor * 100 + patch` as its version code, and the extensions' and the Obsidian
plugin's manifests (`version.mjs apply`). In the repository, the `package.json` files keep the first
release's version. After tagging, `dev` moves up to the merge commit unless it already has newer
commits; then it simply catches up with the next pull request.

`node scripts/release/version.mjs next --title "feat: …" --last v0.4.2` prints the version a title
would make.

## What a release does

1. **Deploys the server** from the tag (`deploy-vm.yml`), which points at a commit that passed the
   release gate.
2. **Builds the signed Android app** (`android-release.yml`) in the `android-release` environment,
   which **waits for an owner's approval** under the run's *Review deployments* button. Only there can
   the signing key be read.
3. **Builds** the Chrome and Firefox extensions and the Obsidian plugin.
4. **Publishes the GitHub Release** `vX.Y.Z` with all of them, `SHA256SUMS`, and the notes. The
   releases are the changelog.

The iOS app is built and tested by the gate but not published: there is no App Store or TestFlight
upload yet.

## Redeploying

`gh workflow run deploy-vm.yml --ref main` deploys the head of `main` again, for example after an
outage. It still requires that commit to have passed the release gate.

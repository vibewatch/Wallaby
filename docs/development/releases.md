# Releases

Work happens on `dev`. A release is a pull request from `dev` into `main`: once it is merged and the
release gate passes on `main`, Wallaby is versioned, tagged, deployed, and published without anything
else to do by hand.

```mermaid
flowchart LR
  D[push to dev] --> G1[release-gate]
  P[pull request dev → main] --> G2[release-gate + pr-title]
  G2 -- merge --> G3[release-gate on main]
  G3 -- success --> V[publish: version, tag, CHANGELOG]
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

The `publish` workflow then writes the version into every place that keeps it: the six `package.json`
files and `package-lock.json`, the extension's `manifest.ts`, the Obsidian `manifest.json`, and the iOS
`MARKETING_VERSION`, with `CURRENT_PROJECT_VERSION` set to the build number
(`major * 10000 + minor * 100 + patch`, which Android uses as its version code). It adds a section to
`CHANGELOG.md` with the pull request's title and the commits since the previous tag, commits it all as
`chore(release): vX.Y.Z`, tags that commit, and moves `dev` up to it. If `dev` already has newer
commits, it can't move; merge `main` into `dev` to pick the release up.

`node scripts/release/version.mjs next --title "feat: …"` prints the version a title would make.

## What a release does

1. **Deploys the server** from the tag (`deploy-vm.yml`). The release commit is accepted because it
   changes only versions and the changelog, and the commit it versions passed the release gate.
2. **Builds the signed Android app** (`android-release.yml`) in the `android-release` environment,
   which **waits for an owner's approval** under the run's *Review deployments* button. Only there can
   the signing key be read.
3. **Builds** the Chrome and Firefox extensions and the Obsidian plugin.
4. **Publishes the GitHub Release** `vX.Y.Z` with all of them and `SHA256SUMS`, its notes taken from
   the changelog.

The iOS app is built and tested by the gate but not published: there is no App Store or TestFlight
upload yet.

## Redeploying

`gh workflow run deploy-vm.yml --ref main` deploys the head of `main` again, for example after an
outage. It still requires that commit to have passed the release gate.

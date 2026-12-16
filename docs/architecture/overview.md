# Architecture overview

Wallaby is one self-hosted server and three kinds of client. The server owns
every account, every saved article, and every AI call. The clients are:
- a browser UI that the server renders;
- a browser companion;
- native Android and iOS apps.

This page is the map. Each subsystem has its own page, and the reasons behind
the main choices are in [Design decisions](../design/decisions.md).

```mermaid
flowchart LR
  subgraph Devices
    B[Browser<br/>Next.js UI, on-device voice]
    X[Browser companion<br/>Chrome, Firefox]
    A[Android app<br/>Compose + shared core]
    I[iOS app<br/>SwiftUI + shared core]
  end
  subgraph Instance["Your Wallaby instance"]
    W[web<br/>Next.js server]
    K[worker<br/>import:worker]
    D[(PostgreSQL<br/>SQLite in development)]
    S[/storage volume<br/>media, speech models/]
  end
  P[Public web pages,<br/>feeds, IMAP mailbox]
  L[AI provider<br/>Azure OpenAI, Anthropic,<br/>OpenAI-compatible]
  ST[Stripe]

  B -- session cookie --> W
  X -- API token --> W
  A -- API token --> W
  I -- API token --> W
  W --- D
  K --- D
  W --- S
  K --- S
  W -- SSRF-checked fetch --> P
  K -- SSRF-checked fetch --> P
  W -- Studio requests --> L
  K -- queued Studio work --> L
  W -- checkout, webhooks --> ST
```

## Subsystems

| Page | What it covers |
| --- | --- |
| [Server](server.md) | The Next.js app, its layers, authentication, data model, saving and reading flows, and the background worker |
| [Extraction](extraction.md) | `@wallaby/extractor`: fetching, site rules, Readability, PDFs, and the Internet Archive fallback |
| [Listening](listening.md) | The on-device voices, speech plans, the Chinese voice, and the listen queue |
| [Studio](studio.md) | The AI features: providers, prompts, citations, library retrieval, translation, and billing |
| [Mobile apps](mobile.md) | The shared Kotlin core, the Android and iOS apps, offline storage, and playback |
| [Security](security.md) | Accounts, tokens, outbound fetches, sanitizing, and the browser companion's permissions |
| [API](../reference/api.md) | The JSON API every client uses |

## Repository

An npm workspaces monorepo; run every command from the root. The phone apps
are a Gradle and Xcode build in `apps/mobile`, outside the npm workspaces.

| Path | What it is |
| --- | --- |
| `apps/web/` | The Next.js server (`@wallaby/web`): pages, server actions, the JSON API, the worker, and operator scripts |
| `apps/extension/` | The Chrome and Firefox companion (`@wallaby/extension`) |
| `apps/obsidian/` | The Obsidian plugin that syncs highlights into a vault (`@wallaby/obsidian`) |
| `apps/mobile/shared/` | The Kotlin Multiplatform core both phone apps use |
| `apps/mobile/android/` | The Android app: Jetpack Compose, Media3 |
| `apps/mobile/ios/` | The iOS app: SwiftUI, generated with XcodeGen |
| `packages/extractor/` | The extraction engine, usable on its own |
| `packages/extractor-site-config/` | The CC0 per-site extraction rules |
| `packages/shared/` | Code the server and the companion share, such as URL normalization |
| `deploy/` | The VM deployment script and Compose file |
| `docs/` | This documentation ([index](../README.md)) |

## Deployment and CI

```mermaid
flowchart LR
  G[push to dev,<br/>pull requests] --> RG[ci.yml<br/>verify, e2e, extensions,<br/>Android, iOS, image, PostgreSQL]
  RG -- passed, then merged into main --> PB[release.yml<br/>version and tag]
  PB --> DV[deploy-vm.yml<br/>Azure login, Run Command]
  PB --> AR[android-release.yml<br/>signed APK and AAB]
  PB --> IR[ios-release.yml<br/>unsigned IPA]
  PB --> GR[GitHub Release]
  DV --> VM[Webstack VM<br/>docker compose: web + worker]
  VM --- PG[(shared PostgreSQL)]
  VM --- CD[Caddy, TLS]
  M[manual run] --> IS[ios-screenshots.yml<br/>docs screenshots]
```

- **`ci.yml`** runs for pull requests, everything for one into `main`, and for pushes to `dev` the jobs
  their changes touch. The full run covers:
  - lint, types, unit and integration tests, and the build;
  - the Playwright suite and the extension builds;
  - the Android build and tests;
  - the iOS build, unit tests, and UI tests against a live seeded server;
  - the container image, checked against PostgreSQL.
- **`release.yml`** runs when a pull request merges into `main`: it checks the merge commit has the
  files whose full CI passed, versions the release from the pull request's title, tags it, and calls **`deploy-vm.yml`** (an immutable image, then `web` and `worker`
  on the VM), **`android-release.yml`**, and **`ios-release.yml`**, then publishes the GitHub Release. See
  [Releases](../development/releases.md).
- See [Production operations](../operations/production.md) and
  [VM deployment](../operations/vm-deployment.md) for the deployment, and
  [Testing](../development/testing.md) for every suite.

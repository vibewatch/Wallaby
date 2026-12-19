# Wallaby documentation

Documentation for everyone who uses, runs, or builds Wallaby, grouped by
audience. How the docs themselves are organized is in
[Documentation](development/documentation.md).

## User guide

For readers.

| Page | Covers |
| --- | --- |
| [Web](user-guide/web.md) | Signing in, the library, saving, reading, highlighting, listening, tags, import and export, settings, shortcuts |
| [Studio](user-guide/studio.md) | Summaries, questions, Ask my library, notebooks, translation, audio overviews, the daily briefing, plans and credits |
| [Mobile apps](user-guide/mobile-apps.md) | The Android and iOS apps: connecting, offline reading and listening, Studio, settings |
| [Browser extension](user-guide/browser-extension.md) | Saving pages and links from Chrome and Firefox |
| [Obsidian plugin](user-guide/obsidian.md) | Syncing highlights into an Obsidian vault, one note per article |
| [Accessibility](user-guide/accessibility.md) | Reading options, the keyboard, screen readers, and known limits |

## Architecture

For developers: how Wallaby is built.

| Page | Covers |
| --- | --- |
| [Overview](architecture/overview.md) | The system, the repository, and deployment and CI |
| [Server](architecture/server.md) | The Next.js app, authentication, the data model, saving and reading, the worker |
| [Extraction](architecture/extraction.md) | The extraction engine, site rules, PDFs, and the Internet Archive fallback |
| [Listening](architecture/listening.md) | The on-device voices, speech plans, and the Chinese voice |
| [Studio](architecture/studio.md) | AI providers, prompts, citations, library retrieval, translation, billing |
| [Mobile apps](architecture/mobile.md) | The shared Kotlin core, the Android and iOS apps, offline storage, playback |
| [Security](architecture/security.md) | Accounts, tokens, outbound fetches, content, the companion's permissions |

## Design

| Page | Covers |
| --- | --- |
| [Design decisions](design/decisions.md) | The main choices, why they were made, and what they cost |

## Operations

For whoever runs an instance.

| Page | Covers |
| --- | --- |
| [Production](operations/production.md) | The release gate, databases, configuration, TLS, backups, health, the worker |
| [VM deployment](operations/vm-deployment.md) | The GitHub Actions deployment to the Webstack VM |
| [AI and billing](operations/ai-and-billing.md) | AI providers, Entra ID, voice files, Stripe |
| [Operator commands](operations/commands.md) | Imports, exports, cleanup, maintenance, accounts |
| [Product metrics](operations/metrics.md) | What usage is recorded, for how long, and the administrator's report |

## Development

For contributors.

| Page | Covers |
| --- | --- |
| [Setup](development/setup.md) | Running Wallaby locally and checking a change |
| [Testing](development/testing.md) | Every test suite and how to run it |
| [Releases](development/releases.md) | The dev and main branches, versions, and what a release publishes |
| [Engineering practices](development/engineering-practices.md) | What building Wallaby taught us: battery, rendering, web performance, offline data, reliability, security, accessibility, testing, releases |
| [Documentation](development/documentation.md) | How these docs are organized, and how to retake the screenshots |

## Reference

| Page | Covers |
| --- | --- |
| [API](reference/api.md) | Every endpoint of the JSON API |

Building the web app is covered in [Setup](development/setup.md). The
[mobile apps](../apps/mobile/README.md), the
[browser extension](../apps/extension/README.md), and the
[Obsidian plugin](../apps/obsidian/README.md) each have a README for their
own builds.

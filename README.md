# Wallaby

Wallaby is a self-hosted read-it-later app. Save articles and PDFs, read them
in a calm reader, highlight what matters, listen to them in a natural voice
that runs on your own device, and keep your library portable. Optional Studio
features summarize, answer questions with citations, and translate, using only
what you saved.

![The Wallaby reader](docs/images/web/reader.png)

## What you get

- **Save from anywhere:** the web app, a bookmarklet, the share menu, the
  Android and iOS apps, and the Chrome and Firefox companion. Feeds and
  newsletters arrive on their own, and PDFs keep their structure.
- **Read and organize:** unread, starred, archive, tags, automatic tagging,
  ranked full-text search, highlights with notes, and Markdown export for
  Obsidian.
- **Listen:** a listen queue, a sleep timer, and resume on any device. The
  natural voice (English and Chinese) reads word by word on your device, and
  works offline in the phone apps.
- **Studio** (optional): summaries, questions answered with citations about an
  article or your whole library, parallel translations, notebooks, study
  material, and two-host audio overviews.
- **Yours:** accounts are created by your administrator, metrics stay on the
  instance, and fonts and voice models are served by the instance itself.
  Import from wallabag, Pocket, Instapaper, Omnivore, Pinboard, and more, and
  export in seven formats.

## Get started

```bash
cp apps/web/.env.example apps/web/.env
npm install
npm run db:setup
npm run dev
```

Open `http://localhost:3000` and claim the instance with the setup code from
the server output. [Development setup](docs/development/setup.md) has the
details; [Production operations](docs/operations/production.md) covers running
it for real.

## Documentation

| For | Start with |
| --- | --- |
| Readers | [Web](docs/user-guide/web.md), [Studio](docs/user-guide/studio.md), [mobile apps](docs/user-guide/mobile-apps.md), [browser extension](docs/user-guide/browser-extension.md), [Obsidian plugin](docs/user-guide/obsidian.md), [accessibility](docs/user-guide/accessibility.md) |
| Developers | [Architecture overview](docs/architecture/overview.md), [design decisions](docs/design/decisions.md), [API reference](docs/reference/api.md) |
| Operators | [Production](docs/operations/production.md), [AI and billing](docs/operations/ai-and-billing.md), [operator commands](docs/operations/commands.md) |
| Contributors | [Setup](docs/development/setup.md), [testing](docs/development/testing.md), [documentation](docs/development/documentation.md) |

The full index is [docs/README.md](docs/README.md).

## Repository

| Path | What it is |
| --- | --- |
| `apps/web/` | The Next.js server, the worker, and operator scripts |
| `apps/extension/` | The Chrome and Firefox companion |
| `apps/obsidian/` | The Obsidian plugin that syncs highlights into a vault |
| `apps/mobile/` | The Android and iOS apps on a shared Kotlin Multiplatform core |
| `packages/` | The extraction engine, its site rules, and shared code |
| `deploy/` | The VM deployment |
| `docs/` | The documentation |

## Licenses

The interface uses Mona Sans and JetBrains Mono (Chinese is set in the system's typeface); the reader
offers OpenDyslexic and Atkinson Hyperlegible; and PDF exports embed Unifont.
All are self-hosted through Fontsource under the SIL Open Font License; their
license texts ship in
[apps/web/public/font-licenses.txt](apps/web/public/font-licenses.txt). The site
rules are CC0, and the voice models are Apache-2.0
([Listening → Licenses](docs/architecture/listening.md#licenses)).

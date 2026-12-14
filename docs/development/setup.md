# Development setup

How to run Wallaby locally and check a change before pushing. Every change
goes to `main`, and a push runs the release gate before it deploys; see
[Architecture → Deployment and CI](../architecture/overview.md#deployment-and-ci).

## Requirements

- Node.js 22.12 or newer and npm 10 or newer (CI and the container use
  Node.js 24).
- Docker, for the container and PostgreSQL checks in `npm run release`.
- For the phone apps: JDK 17 and the Android SDK, and for iOS a Mac with
  Xcode 26 and XcodeGen; see [the mobile README](../../apps/mobile/README.md).

## Run the web app

```bash
cp apps/web/.env.example apps/web/.env
npm install
npm run db:setup
npm run dev
```

Open `http://localhost:3000`. A new instance has no accounts, so Wallaby opens
**First-run setup**:
1. Find the one-time setup code in the server output (look for
   `setup.code_issued`).
2. Enter it, then choose the administrator's username and a password of at
   least 16 characters.

The code expires after 24 hours, and restarting prints a new one. To create the
administrator from the command line instead, use `npm run users:bootstrap`
([Operator commands](../operations/commands.md#accounts)).

Run the worker beside it when you work on imports, feeds, Studio, or
listening:

```bash
npm run import:worker
```

SQLite is the local default. `apps/web/.env.example` lists every setting.
- To try Studio, set an AI provider
  ([AI and billing](../operations/ai-and-billing.md)).
- Production needs strong secrets and PostgreSQL
  ([Production operations](../operations/production.md)).

## Check a change

```bash
npm run verify    # lint, types, unit and integration tests, site configs, extension, production build
npm run test:e2e  # the Playwright suite (set WALLABY_E2E_PORT to run beside another server)
npm run release   # everything CI runs before deploying, including Docker and PostgreSQL
```

Run tests with AI provider variables unset (`ANTHROPIC_*`, `OPENAI_API_KEY`,
`AZURE_OPENAI_API_KEY`), so no test calls a real model. [Testing](testing.md)
lists every suite and what it covers.

## The other clients

- **Browser companion:** `npm run extension:build` writes `apps/extension/dist/`;
  see [its README](../../apps/extension/README.md).
- **Obsidian plugin:** `npm run obsidian:build` writes `apps/obsidian/dist/`;
  see [its README](../../apps/obsidian/README.md).
- **Android and iOS:** `npm run mobile:build`, or Gradle and Xcode in
  `apps/mobile`; see [its README](../../apps/mobile/README.md).

## Conventions

- Work on `main` and keep it releasable: the release gate deploys every push
  that passes.
- Wallaby is still in testing, so it keeps no compatibility code: change every
  caller and delete the old path
  ([why](../design/decisions.md#no-compatibility-while-in-testing)).
- `apps/web` uses a Next.js version whose APIs differ from older releases; read
  its guide in `node_modules/next/dist/docs/` before changing framework code.
- When you change behavior, update the page in `docs/` that describes it
  ([Documentation](documentation.md)).

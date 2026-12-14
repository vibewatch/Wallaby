# Documentation

How Wallaby's documentation is organized, and how to keep it and its
screenshots current.

## Layout

Each folder of `docs/` is for one audience, and every page in it covers one
subject:

| Folder | For | Answers |
| --- | --- | --- |
| `user-guide/` | Readers | How do I use it? |
| `architecture/` | Developers | How is it built, and how does data move? |
| `design/` | Developers and product | Why is it built this way? |
| `operations/` | Whoever runs an instance | How do I deploy, configure, and maintain it? |
| `development/` | Contributors | How do I build, test, and document a change? |
| `reference/` | Script and app authors | What exactly does the API accept and return? |
| `images/` | Shared | Screenshots, one folder per client: `web/`, `android/`, `ios/`, `extension/` |

`docs/README.md` is the index. Each app's own `README.md` covers only how to
build, install, and test that app, and links here for everything else.

## Conventions

- **File names** are lowercase words joined by hyphens (`vm-deployment.md`,
  `mobile-apps.md`). The only exceptions are the `README.md` files, which
  GitHub shows for each folder.
- **One subject per page.** Each fact lives on one page; other pages link to
  it rather than repeating it.
- **Name things as the interface does.** Write labels and settings exactly as
  they appear (**Settings → API access**), in bold.
- **Diagrams** are Mermaid, which GitHub renders.
- **Keep it current.** A change that alters behavior updates its page in the
  same commit. Design changes update [Design decisions](../design/decisions.md)
  in place.

## Screenshots

The images come from a throwaway instance filled with original sample articles
(`apps/web/scripts/docs/`). Never point these scripts at a real instance.

1. **Start the instance.** Start a production build of `apps/web` on a local
   SQLite database, with a worker. Set an AI provider if the Studio images
   should be refreshed.
2. **Seed it.** Run `npx tsx scripts/docs/seed.ts reader`, then
   `npx tsx scripts/docs/seed.ts content`. The second step makes a summary, an
   answer, a translation, and an audio overview, at a cost of a few cents.
3. **Web.** `npx tsx scripts/docs/screenshots.ts [name …]` takes the web shots
   into `docs/images/web/`. Pass names to retake only those.
4. **Browser companion.** Run `npm run extension:build`, then
   `npx tsx scripts/docs/extension-screenshots.ts`.
5. **iOS.** Run the `ios-screenshots` workflow
   (`gh workflow run ios-screenshots.yml`).
   - It seeds the same instance on a macOS runner, drives an iPhone simulator
     with the `DocsScreenshots` UI test, and uploads the images as an artifact.
   - It uses the production environment's AI settings, so each run is listed
     as a deployment there.
6. **Android.** Connect an emulator to the instance with the
   `wallaby://connect` link, at `10.0.2.2` from the emulator. Turn on demo mode
   for a clean status bar, and capture with `adb exec-out screencap -p`.
7. **Shrink the images** before committing: phone shots at half size, and every
   image reduced to 256 colours, for example with ImageMagick:
   `convert in.png -resize 50% -strip -colors 256 PNG8:out.png` (drop the
   `-resize` for web shots).

The seed scripts read their settings from `WALLABY_DOCS_URL`,
`WALLABY_DOCS_TOKEN`, and `WALLABY_DOCS_PASSWORD`. Use fresh random values each
time, and delete the instance afterwards.

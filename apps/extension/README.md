# Wallaby browser companion

Save pages and links to your own Wallaby instance from Chrome or Firefox. This is
a Wallaby-specific implementation referencing the MIT-licensed
[Wallabagger](https://github.com/wallabag/wallabagger) extension, not a build of
Wallabagger and not an extension for arbitrary wallabag servers. Reference source
and licenses are recorded in `THIRD-PARTY-NOTICES.txt`.

## Build and install

From the repository root, with the project's Node version and dependencies installed:

```sh
npm ci
npm run extension:build
```

| Browser | Unpacked directory | Package |
| --- | --- | --- |
| Chrome 116+ | `apps/extension/dist/chrome` | `apps/extension/dist/wallaby-chrome.zip` |
| Firefox 142+ | `apps/extension/dist/firefox` | `apps/extension/dist/wallaby-firefox.zip` |

**Chrome:** open `chrome://extensions`, enable **Developer mode**, choose **Load
unpacked**, and select the Chrome directory.

**Firefox development:** open `about:debugging#/runtime/this-firefox`, choose
**Load Temporary Add-on**, and select the Firefox directory's `manifest.json`.
Temporary add-ons are removed when Firefox restarts. Permanent installation in
normal Firefox requires Mozilla signing; submit the Firefox ZIP to AMO for
listed or unlisted signing. The ZIP is not a signed XPI. Chrome Web Store
publication also requires a publisher account and store review. Neither package
is published or signed by the build.

## Use

Connecting the companion, saving pages, and what it sends are covered in the
[user guide](../../docs/user-guide/browser-extension.md). Its permissions and
security boundaries are in
[Architecture → Security](../../docs/architecture/security.md#the-browser-companion).

- HTTP is accepted only for `localhost`, `127.0.0.1`, and `::1` development
  servers; use a valid HTTPS certificate in production.
- Requests reject redirects, so enter the instance's final address.
- Disconnect clears credentials and waiting saves without waiting for network
  retries, and ignores their late results. A save already sent may still
  complete on the instance.

## Layout

- `src/` — typed sources: the API client, background worker/event page, popup,
  settings page, and the page-capture script
- `static/` — the popup, settings, and privacy pages and their shared stylesheet
- `scripts/build.ts` — bundles both browser targets into `dist/`
- `tests/` — unit tests (Vitest) and browser acceptance suites (Playwright)

## Privacy

`static/privacy.html`, bundled with the extension, is the privacy statement
shown to users. Keep it in step with
[Architecture → Security](../../docs/architecture/security.md#the-browser-companion).

## Development and verification

```sh
npx vitest run --project extension
npm run extension:build
npm run extension:lint
WALLABY_E2E_PORT=3330 npm run test:extension
npx playwright install firefox
# Install Mozilla geckodriver on PATH, or set GECKODRIVER_PATH to its executable.
WALLABY_E2E_PORT=3330 npm run test:extension:firefox
```

The browser acceptance suite loads the Chrome extension into a persistent
Chromium context and exercises its UI against an isolated production Wallaby
server and database. It invokes the real browser action for the `activeTab`
grant, then displays the popup UI in a tab because native toolbar popup targets
are not exposed to Playwright. Only that UI's current-tab query is substituted.
Native host-permission dialogs are pregranted in disposable manifest copies.
The Firefox suite uses Mozilla geckodriver 0.37.1+ to temporarily install the
actual Firefox bundle, exercise its connection UI and event-page API, and verify
live page capture, metadata changes, deletion, and token revocation. Gecko's
system-access mode is used only to open the extension's own settings page.
Firefox packaging is also checked with Mozilla's `addons-linter`. Store signing,
review, and a final manual toolbar/permissions check remain necessary before
store distribution.
Both browser bundles use the same typed source and API client, with separate
Manifest V3 service-worker (Chrome) and event-page (Firefox) backgrounds.
Mozilla's validator reports two upstream Readability `innerHTML` warnings in
`capture.js`: those assignments operate on the detached document clone, never
the live page or extension UI. Saved HTML is sanitized again by the server.

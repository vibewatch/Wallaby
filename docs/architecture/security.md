# Security

How Wallaby protects accounts, credentials, and the instance itself. How to
deploy it safely (TLS, secrets, backups) is in
[Production operations](../operations/production.md).

## Accounts

- **No public sign-up.** An administrator creates accounts. A new instance is
  claimed with a one-time setup code that only the server log shows, and which
  expires after 24 hours.
- **Passwords** are hashed with bcrypt. Sign-in, two-factor, and reset attempts
  are throttled in the database (`AuthThrottle`).
- **Two-factor authentication** uses an authenticator app or email codes, with
  single-use recovery codes and revocable 15-day trusted devices.
- **Password reset by email** sends a single-use link that lasts 30 minutes,
  built only from `AUTH_URL`.
  - A reset signs out every device and revokes every API token, because
    recovery assumes the account may have been compromised.
  - A password changed with the current password keeps connected apps working.
  - The reset email is sent after the response, so its timing doesn't reveal
    whether an account exists.

## Tokens and stored secrets

- API tokens, reset links, and recovery codes are stored only as SHA-256
  hashes. A token is shown once, when it is created.
- The phone apps can sign in with a password for a token
  (`POST /api/tokens`). It goes through the same password check, sign-in rate
  limits, and two-step challenge as the web sign-in; a two-step challenge is
  used once. The app keeps only the token it gets back, never the password.
- Publication logins (site credentials) and newsletter mailbox passwords are
  encrypted with AES-256-GCM under `SITE_CREDENTIALS_KEY`.
- The phone apps encrypt their token with a hardware-backed key
  ([Mobile apps](mobile.md#connection-and-security)). The browser companion
  keeps its token in local extension storage, never in sync storage.

## Requests

- **CSRF.** The API takes JSON only, and refuses writes that use a cookie
  session from another site. Server actions use Next.js's origin checks.
- **Content security policy.** Every page gets a per-request nonce, so only
  Wallaby's own scripts run. `'wasm-unsafe-eval'` lets the voice compile
  WebAssembly; it does not allow `eval()`. HSTS, clickjacking, MIME-sniffing,
  referrer, and permissions headers are always sent.
- **Logs** are structured JSON without request headers, query strings, feed
  tokens, or article content.

## Outbound fetches

Every server-side fetch may reach only public addresses: articles, images,
feeds, Internet Archive lookups, and mailboxes. The address is checked again on
the open connection itself, so a DNS answer that changes between the lookup and
the connection can't reach internal services. The
[extraction security boundaries](extraction.md#security-boundaries) list the
details. `WALLABY_IMAP_ALLOW_PRIVATE_HOSTS=true` is the only exception, for a
mail server on a private network.

## Content

- Saved HTML is sanitized before it is stored, including content from imports
  and the browser companion. The reader renders only that sanitized copy.
- The phone apps render articles with JavaScript off, under a policy that loads
  only images and media.
- Studio output is rendered as text with citation links, never as HTML.
  Instructions inside an article are treated as part of the article, not as
  commands.

## The browser companion

- **Host access** is optional, and requested only for the connected instance's
  host. The browser grants all ports on that host, but requests go only to the
  configured origin.
- **No content scripts.** Nothing runs on visited pages. Capturing a page runs
  once, in the tab, when the reader chooses **Save content from this page**.
- **Requests** come only from the background worker, without browser cookies,
  and redirects are rejected.
- **Plain HTTP** is accepted only for `localhost`, `127.0.0.1`, and `::1`.
- **No analytics** and no remote code. Disconnecting removes the token and the
  host permission.

## Privacy

- Product metrics stay on the instance, without article content, and readers
  can opt out ([Product metrics](../operations/metrics.md)).
- The voices run on the reader's device, so article text goes nowhere else to
  be spoken.
- Studio sends only the sources the reader chose, and only when they use a
  feature.
- Fonts and voice models are served by the instance itself, so readers never
  contact a CDN.

# Security

How Wallaby protects accounts, credentials, and the instance itself. How to
deploy it safely (TLS, secrets, backups) is in
[Production operations](../operations/production.md).

## Accounts

- **No public sign-up.** An administrator creates accounts. A new instance is
  claimed with a one-time setup code that only the server log shows, and which
  expires after 24 hours.
- **Passwords** are hashed with bcrypt. Attempts are throttled in the database
  (`AuthThrottle`), per account and per client address. The address is the
  `X-Forwarded-For` entry added by the trusted reverse proxy
  (`WALLABY_TRUSTED_PROXY_HOPS` from the right), never the client-supplied
  left-most entry.
  - Wrong passwords count per account, whether the username or the email was
    typed (per typed name when it matches no account), and per client address:
    8 in 15 minutes from one address block that address from the account's
    password for 15 minutes. A stranger therefore can't lock the owner out from
    elsewhere. All addresses together have a ceiling of 100 failures in 15
    minutes, which blocks the account everywhere for 15 minutes.
  - The current password asked for in Settings (profile, password, two-step,
    account deletion) has 8 tries of its own and counts against the same
    ceiling.
  - A correct password clears its own address's counter. A password reset
    clears them all.
  - Password reset requests and first-run setup codes have per-address
    counters of their own. Setup also has an instance-wide ceiling (200 wrong
    codes in 15 minutes) set high enough that nobody can lock the operator out.
- **Two-factor authentication** uses an authenticator app or email codes, with
  single-use recovery codes and revocable 15-day trusted devices.
  - A challenge allows 5 codes, each attempt claimed before the code is
    checked, so codes sent at once each use one up.
  - Wrong codes also count per account across challenges: 10 in an hour block
    two-step sign-in for an hour. A correct password does not reset this, so
    signing in again gives no new guesses.
  - Starting challenges (each may email a code) is limited to 10 per 15 minutes
    per account, and emailed setup codes to 5.
- **Passwords** follow one rule everywhere (setup, change, reset, and
  accounts an administrator creates or resets): 12 to 72 bytes (bcrypt reads
  no further), and not a commonly used or repeated pattern.
- **Browser sessions** last a week and are renewed at most once a day while
  in use. **Sign out of all browsers** in Settings ends every one of them and
  cancels the account's signed image links; connected apps keep their tokens.
- **Password reset by email** sends a single-use link that lasts 30 minutes,
  built only from `AUTH_URL`, which production requires.
  - A reset signs out every device, revokes every API token, and cancels
    every signed image link, because recovery assumes the account may have
    been compromised.
  - A password changed with the current password keeps connected apps
    working. Settings lists them under **API access**, where each can be
    revoked.
  - Turning two-step sign-in on or off signs out every browser and revokes
    every API token, so apps sign in again under the new rule.
  - The reset email is sent after the response, so its timing doesn't reveal
    whether an account exists.

## Tokens and stored secrets

- API tokens are read and write, or read only (`GET` and `HEAD`), and may
  expire after 30, 90, or 365 days; both are chosen when the token is created.
  Tokens the phone apps get by signing in expire after 365 days.
- API tokens, private feed tokens, reset links, and recovery codes are stored
  only as SHA-256 hashes, and looked up by hash. A token (and a feed's
  address) is shown once, when it is created.
- The phone apps can sign in with a password for a token
  (`POST /api/tokens`). It goes through the same password check, sign-in rate
  limits, and two-step challenge as the web sign-in; a two-step challenge is
  used once. The app keeps only the token it gets back, never the password.
- Share links are an HMAC of the entry and a random nonce under a key derived
  from `AUTH_SECRET`; only the nonce and the link's SHA-256 are stored, and a
  shared page is looked up by that hash. Turning sharing off and on again
  makes a new link.
- Publication logins (site credentials) and newsletter mailbox passwords are
  encrypted with AES-256-GCM under `SITE_CREDENTIALS_KEY`.
- The phone apps encrypt their token with a hardware-backed key
  ([Mobile apps](mobile.md#connection-and-security)). The browser companion
  keeps its token in local extension storage, never in sync storage. The
  Obsidian plugin keeps its token in Obsidian's secret storage, out of the
  vault (the plugin needs Obsidian 1.11.4 or newer).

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
details. Cloud platform addresses that look public, such as Azure's WireServer
(`168.63.129.16`), are refused too; set `WALLABY_FETCH_DENY_CIDRS` to a
comma-separated list of CIDR ranges to refuse more, for example the server's
own public address. Mailboxes may use only the IMAP ports 993 and 143, and a
mail server's own error text is never shown to the reader.
`WALLABY_IMAP_ALLOW_PRIVATE_HOSTS=true` is the only exception, for a mail
server on a private network: it lets every reader on the instance reach any
private address and port over IMAP, so turn it on only where every account is
trusted.

## Content

- Saved HTML is sanitized before it is stored, including content from imports
  and the browser companion. The reader renders only that sanitized copy. A
  page's own `id`s and `name`s are prefixed with `user-content-` and its
  classes are limited to a short list, so it can't pose as the reader's own
  elements. Embedded videos come only from YouTube and Vimeo, in sandboxed
  frames without extra permissions. Reader CSS can't contain `\`, `@`, or
  braces, so it can't escape its rule or load anything.
- The phone apps render articles with JavaScript off, under a policy that loads
  only images and media.
- **Stored article images** (`/media/<id>`) are served only to their owner
  (signed in or with an API token, cached privately), to anyone while their
  entry is shared (cached publicly for at most an hour), or with a signed link.
  The API's entries and the private feed carry those links,
  `/media/<id>?access=<expiry>.<signature>`, because app web views and feed
  readers load images without credentials. A link is an HMAC under a key
  derived from `AUTH_SECRET` over the image, its owner, the owner's link
  version, and the expiry. API links stay the same for a week and work for one
  to two weeks; feed links last about six months. Rotating or revoking the
  feed address, a password reset, and **Sign out of all browsers** bump the
  version, which cancels every link issued before. Exports keep the plain
  paths. Anyone else gets `404`.
- Studio output is rendered as text with citation links, never as HTML.
  Instructions inside an article are treated as part of the article, not as
  commands.

## The phone apps

- **Connections** belong to an account: the apps ask `GET /api/me` whose a
  token is, so changes kept offline for one account never reach another on the
  same instance. Disconnecting or switching accounts clears the image and web
  caches.
- **App Lock** (Face ID, Touch ID, or the device credential) hides the app in
  the app switcher. While it is on, nothing is indexed in Spotlight, Shortcuts
  and Siri answer without article text, and the share sheet only confirms the
  save, without the title, tags, or the reader's tag list. The listening
  widget and Now Playing still name the article being read: the reader puts
  them there, as with any audio app.
- **Plain HTTP** works only in debug builds; release builds use HTTPS. Article
  images on private addresses load only from the instance's own host.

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

## The Obsidian plugin

- **Requests** go only to the instance in its settings, through Obsidian's
  `requestUrl`, and only read: the highlight changes and each article's
  Markdown export.
- **Plain HTTP** is accepted only for `localhost`, `127.0.0.1`, and `::1`, as
  for the companion.
- **The token** sits in Obsidian's secret storage, outside the vault. A
  read-only token is enough for everything the plugin does. `requestUrl`
  follows redirects with the same headers; Wallaby never redirects an API
  request to another origin, so this matters only if the configured address
  itself is untrusted.
- **Writes** stay inside the plugin's folder and the notes it made, and only
  between its markers and in the properties its template writes.

## Privacy

- Product metrics stay on the instance, without article content, and readers
  can opt out ([Product metrics](../operations/metrics.md)).
- The voices run on the reader's device, so article text goes nowhere else to
  be spoken.
- Studio sends only the sources the reader chose, and only when they use a
  feature.
- Fonts and voice models are served by the instance itself, so readers never
  contact a CDN.

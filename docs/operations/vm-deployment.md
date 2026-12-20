# GitHub Actions deployment to Webstack

Wallaby uses the same Azure VM, GHCR registry, GitHub OIDC authentication, and
Caddy HTTPS entry point as EduLoop. It runs at **https://wallaby.genisisiq.com**,
with a loopback-only upstream on port **10002**.

Like EduLoop, production uses the shared host's PostgreSQL 16 server, with a
dedicated `app_wallaby` database and restricted role. Wallaby also needs a
continuous import worker and persistent article media, so it owns an
app-specific rollout using the same Azure Run Command transport. It does not
change EduLoop's database. The global Caddy configuration has server timeouts,
set once by hand for every site on the host: request headers within 10 s, a
body within 10 min, idle connections closed after 2 min. SQLite remains
available for local development, but production images are built for PostgreSQL.

## Runtime and storage

`deploy/docker-compose.vm.yml` starts exactly one web container and one worker, using
the same image digest, PostgreSQL database and `/data/apps/wallaby/storage` media
bind mount, connected to the existing `webstack-apps` network. Each container
runs as UID/GID 1001 with a 1 GiB memory ceiling, dropped capabilities, bounded
logs, and automatic restart. Only the web service publishes a port, and only on
`127.0.0.1`.

| Resource | Requirement |
| --- | --- |
| Azure VM | Existing Webstack host with Docker Compose 2.30+ and Caddy |
| DNS | `wallaby.genisisiq.com` must resolve to that VM |
| Local persistence | Mounted `/data`; media uses `storage/`, PostgreSQL uses the host's persistent database storage |
| Blob Storage | **Not required for runtime** |
| PostgreSQL | Existing PostgreSQL 16 server, dedicated Wallaby database/role |
| Redis | Not required |
| SMTP | Optional; enables email two-factor authentication and self-service password reset |
| Chromium | Disabled in this profile; ordinary HTTP extraction works without it |

The application does not need a new Azure Storage account to serve articles or
images. The VM's `webstack-backup` job's nightly `pg_dumpall` covers the
PostgreSQL database. In addition, `wallaby-backup.timer` (installed by every
deployment) runs `deploy/wallaby-backup.py` at 03:30 Asia/Shanghai: it packs a
`pg_dump` of `app_wallaby`, the media, and `app.env` (whose keys decrypt site
credentials and two-factor secrets), encrypts the archive with GnuPG to
`deploy/backup-public-key.asc`, and uploads it with the VM's managed identity to
the `wallaby-backups` container of the Webstack backup storage account. That
container is private, reachable only through the account's private endpoint,
and has a 30-day time-based immutability policy: nothing in it can be replaced
or deleted for 30 days, not even with the VM's identity, so a compromised VM
can neither read old archives nor destroy them. Archives older than 35 days are
removed. The identity has Storage Blob Data Contributor on that container only.

The private key is **not** on the VM. Keep it offline (a password manager or a
hardware token); without it no archive can be restored. To restore, download
an archive from the Azure portal (or `az storage blob download` from inside the
private network), then:

```bash
gpg --import wallaby-backup-private.asc
gpg --decrypt wallaby-20261216T193000Z.tar.gpg | tar -x
pg_restore --clean --if-exists --no-owner --dbname app_wallaby app_wallaby.dump
```

Failures are logged as `BACKUP FAILED` under the `wallaby-backup` tag. The
policy is unlocked, so an Azure administrator can still shorten it; lock it
(`az storage container immutability-policy lock`) to make it permanent.

Rollouts take a consistent, root-only pre-upgrade archive under
`/data/backups/wallaby/` after stopping only Wallaby's two containers, plus a
custom-format PostgreSQL dump. A failed upgrade restores only Wallaby's database,
media, environment, Compose configuration, and image. Failed-upgrade storage is
retained for diagnosis rather than deleted.
These local archives are not disaster recovery: VM/disk loss can destroy both
the live data and local archives. Before relying on the service for irreplaceable
data, schedule consistent media/key backups alongside the PostgreSQL backup and test
restoration. Follow [the production backup procedure](production.md#storage-and-backups).
After a healthy deployment, only the ten newest archives and the ten newest
PostgreSQL dumps are kept; older ones are deleted. Failed-upgrade directories
(`failed-storage.*`) are never pruned. Only the running and previous Wallaby
images are kept.

## Database credentials

The dedicated role's connection URL is generated in root-only
`/data/apps/wallaby/postgres.env` and used in `app.env`. These files must be
backed up with application keys. An existing database without its managed
credential file blocks deployment instead of resetting its password.

## One-time GitHub and Azure configuration

Create a `production` GitHub environment restricted to `main`. Configure a
repository-specific Azure managed identity with GitHub federation for this
environment and the Webstack **VM deployment** custom role scoped to this VM.
The role needs only VM read, instance-view read, start, and Run Command actions;
do not grant subscription Contributor or access to another app's database.

GitHub uses immutable repository IDs in this repository's OIDC subject. Obtain
the actual prefix rather than constructing a lowercase `repo:owner/name` subject:

```bash
gh api repos/vibewatch/Wallaby/actions/oidc/customization/sub
```

The Azure federation subject is the returned `sub_claim_prefix` followed by
`:environment:production`, with issuer `https://token.actions.githubusercontent.com`
and audience `api://AzureADTokenExchange`.
Repository transfers change the owner name and owner ID in this prefix. Update
the existing managed identity's production federation to the new exact subject;
do not broaden it to other repositories or environments. The production image
is published under `ghcr.io/vibewatch/wallaby`.

Set these **production environment variables**:

| Variable | Purpose |
| --- | --- |
| `AZURE_CLIENT_ID` | Wallaby deployment managed identity client ID |
| `AZURE_TENANT_ID` | Azure tenant |
| `AZURE_SUBSCRIPTION_ID` | Webstack subscription |
| `AZURE_RESOURCE_GROUP` | Webstack resource group |
| `AZURE_VM_NAME` | Webstack VM |

### Studio's AI provider

Studio's AI text provider is optional and set in the same environment. The Azure OpenAI
resource is in another tenant than the VM, so the VM's managed identity cannot use it: a
service principal in the resource's tenant, with only **Cognitive Services OpenAI User** on that
resource, signs in with a client secret. The deploy passes these to the containers as
`WALLABY_AI_PROVIDER`, `AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_DEPLOYMENT`, `AZURE_TENANT_ID`,
`AZURE_CLIENT_ID`, and `AZURE_CLIENT_SECRET`; once set, a value stays in `app.env` until
replaced.

| Variable or secret | Purpose |
| --- | --- |
| `WALLABY_AI_PROVIDER` | `azure-openai` |
| `WALLABY_AI_ENDPOINT` | The resource's endpoint, such as `https://<resource>.services.ai.azure.com` |
| `WALLABY_AI_DEPLOYMENT` | The model deployment, such as `gpt-6-luna` |
| `WALLABY_AI_TENANT_ID` | The resource's tenant |
| `WALLABY_AI_CLIENT_ID` | The service principal's application ID |
| `WALLABY_AI_CLIENT_SECRET` (secret) | Its client secret; it expires, so rotate it before the date Entra ID shows |

Set repository variable `VM_DEPLOY_ENABLED=true` to enable automatic deployment.
Keep the identity and federation in Webstack's infrastructure inventory; when
adopting an identity initially created through Azure CLI into Terraform, import
it before applying the matching `github_repositories` entry.

No SSH private key, registry PAT, or storage-account key is required. Each run
uses a short-lived GitHub token to pull its private GHCR image and removes its
temporary Docker credentials.

## Application secrets and initial administrator

On first deployment, the VM generates independent random authentication and
encryption keys in root-only `/data/apps/wallaby/app.env`. Later deployments
preserve them. Back up this file with the database; losing the keys makes
encrypted credentials unreadable.

The optional `VM_APP_ENV` **production environment secret** accepts literal,
unquoted `KEY=value` lines for `AUTH_SECRET`, dedicated encryption keys,
`WALLABY_BOT_PROFILES`, `WALLABY_ARCHIVE_FALLBACK` (set `false` to never
contact the Internet Archive), and the `TWO_FACTOR_SMTP_*` /
`TWO_FACTOR_EMAIL_FROM` settings. Do not rotate existing keys inadvertently.
Instance email (sign-in codes, password reset) uses the vibewatch/sendmail send
API on the same VM when the `SENDMAIL_TOKEN` repository secret is set:
deployment adds `SENDMAIL_URL=http://172.30.0.1:10025` and the token to
`app.env`, and sendmail queues each message and sends it as
`Wallaby <noreply@genisisiq.com>` from the VM's SPF-authorized address. It
takes precedence over the SMTP settings. Managed database, origin,
media, browser-rendering, and release-version settings cannot be overridden.
There is no need to copy EduLoop's application secrets.

Deployment creates the initial `admin` account with a random password. Its
one-time credentials are in root-only
`/data/apps/wallaby/bootstrap.env` on the VM, not in Actions logs or the running
web container's environment. Retrieve them through the existing administrator
access within a day, sign in, and change the password: the first deployment
more than a day later deletes that file. Each deployment also deletes the
earlier Azure run-command scripts (they contain the application settings) from
`/var/lib/waagent/run-command/download`, keeping only its own. Repeated
bootstrap never resets an existing administrator or promotes another account.
**No setup command creates demo accounts or sample articles.** `db:seed` now
initializes only instance configuration and redirect-origin rules.

For an operator-supplied initial account, the image also exposes
`npm run users:bootstrap` with `BOOTSTRAP_ADMIN_USERNAME` and
`BOOTSTRAP_ADMIN_PASSWORD`. Passwords must be at least 16 characters and at most
72 UTF-8 bytes. Supply them transiently, not as image build arguments.

## Workflow behavior

`.github/workflows/deploy-vm.yml` runs for each release, called by `release.yml`
with the new tag ([Releases](../development/releases.md)), or through manual dispatch:

```bash
gh workflow run deploy-vm.yml --ref main
```

Both paths require that the commit passed the full CI, itself or as the head of
the pull request it merged (`scripts/release/verify-tested.sh`).
The workflow builds a linux/amd64 PostgreSQL image, tags it with that commit, then deploys
the immutable digest. The commit is embedded as `DEPLOYMENT_VERSION` at build
time and supplied at runtime. A rollout lock prevents overlapping Wallaby
deployments; upgrades intentionally have brief downtime rather than overlapping
writers or allowing writes during database/media snapshots.

After configuration validation and image pull, the VM snapshots existing data,
starts the web and worker, bootstraps an administrator if needed, and validates
only Wallaby's Caddy site. Actions then checks public HTTPS readiness, liveness,
and the sign-in page. Azure Run Command's HTTP success alone is not accepted as
deployment success: the remote script must emit a matching completion marker.

If GitHub reports that a job never started because of billing or a spending
limit, correct that account setting and rerun the failed jobs. Do not bypass the
gate or move secret-bearing deployments to pull-request jobs.

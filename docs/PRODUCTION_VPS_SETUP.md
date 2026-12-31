# Production VPS Setup (Ubuntu)

This guide covers a fresh Ubuntu 24.04 VPS, production deployment, host configuration, backups, notifications, and routine updates. It follows the repository's current scripts and Compose configuration. For local development, use [Local Development Setup](LOCAL_SETUP.md).

## Production VPS Setup From Scratch

This procedure targets a fresh Ubuntu 24.04 VPS and the current production layout. It recreates the application services, cron jobs, Telegram update service, and Let's Encrypt renewal schedule. It does not recreate database contents or secret credentials; provision those separately as described below.

### 1. Create and secure the VPS

Create an Ubuntu 24.04 (or Debian-based) instance (`x86_64` or `arm64` — all production Docker images are multi-arch) and allow inbound TCP ports 22, 80, and 443 in the cloud firewall/security list (on Oracle Cloud, open them in the VCN Security List). Do not expose PostgreSQL or the application ports 5432 and 3000. Point the domain's DNS A record (e.g. DuckDNS) to the VPS public IP before requesting a Let's Encrypt certificate.

Connect as your non-root sudo account (for example `ubuntu`), install Git, clone the repository, and run the host setup once:

```bash
sudo apt update
sudo apt install -y git
git clone <repo-url> ~/finance-manager
cd ~/finance-manager
sudo bash scripts/setup-vps.sh
```

`setup-vps.sh` sets the host timezone to UTC, installs Docker, Docker Compose, `rclone`, `cron`, `python3`, UFW (and disables unused `rpcbind` if installed), Fail2ban (`systemd` backend with incremental bans), security-only `unattended-upgrades` with a daily `05:00 UTC` (`02:00` São Paulo time) conditional reboot and post-boot Docker health verification (`scripts/install-os-security-updates.sh`), 2 GB of swap, and host performance/reliability tuning (`scripts/tune-vps-performance.sh`: Docker BuildKit GC & default log rotation in `/etc/docker/daemon.json`, TCP BBR + `fq` + `vm.swappiness=10`, `200M` journald cap, `zram` compressed RAM swap via `systemd-zram-generator`, and disabling unneeded background daemons like `ModemManager`, `fwupd`, `udisks2`, `rsyslog`, and idle `iscsid`/`multipathd`). When the target user already has an `authorized_keys` file, it also writes `/etc/ssh/sshd_config.d/00-finance-manager.conf` to disable root, password, keyboard-interactive, and X11 logins, tighten auth retries (`MaxAuthTries 3`) and grace time (`LoginGraceTime 30`), set keepalive timeouts, and restrict `AllowUsers` to the target account. Keep the current SSH session open while you reconnect and verify key-based access. Log out and back in so your account receives Docker group access. This is a first-boot script; do not rerun it as routine deployment. On an existing VPS, run `sudo bash scripts/install-os-security-updates.sh` and `sudo bash scripts/tune-vps-performance.sh --prune` independently to apply or refresh those host configurations.

### 2. Configure secrets and external services

Create the production environment file and restrict its permissions (or copy `.env` securely from an existing VPS):

```bash
cd ~/finance-manager
cp .env.production.example .env
chmod 600 .env
nano .env
```

Set the domain, PostgreSQL credentials, `ADMIN_USERNAME`, `ADMIN_PASSWORD`, and `AMANDA_PASSWORD`. Choose a strong, unique value for each password. Use `admin_finance` as `ADMIN_USERNAME` only if this account should receive the `ADMIN` permission. The seed script requires Amanda's password the first time it creates her account; later seeds preserve her existing password when that variable is absent.

For notifications and production commands, set `BACKUP_NOTIFY_EMAIL`, `BACKUP_FROM_EMAIL`, and `RESEND_API_KEY` from Resend, then set `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, and `TELEGRAM_ALLOWED_USER_ID`. The allowed user ID is the numeric Telegram account ID permitted to run deployment commands. Keep all secrets out of GitHub.

`setup-vps.sh` already installs `rclone`. Configure a remote named `r2` with the Cloudflare R2 credentials (or copy `~/.config/rclone/rclone.conf` from your secure backup). By default the backup and restore scripts use `R2_REMOTE=r2:general`, so confirm access before deployment:

```bash
rclone config
chmod 700 ~/.config/rclone && chmod 600 ~/.config/rclone/rclone.conf
rclone listremotes
rclone lsd r2:general
```

The rclone credentials live in `~/.config/rclone/rclone.conf` (keep permissions `600`, directory `700`), outside the repository. Keep that file private and restore it from a secure source when replacing a VPS.

### 3. Deploy, restore, enable HTTPS, and configure host automation

For the fastest guided path on a fresh or replacement VPS, run:

```bash
cd ~/finance-manager
bash scripts/bootstrap-vps.sh
```

`bootstrap-vps.sh` walks through verifying `.env` and `rclone`, deploying containers (`--fresh` seed or `--migrate` latest R2 restore), setting up SSL (Let's Encrypt, self-signed, or deferred), optionally installing cron schedules and the Telegram bot (`--skip-cutover` defers them until you stop an old VPS), and running `scripts/verify-prod.sh`.

If you prefer running each step manually:

#### 3a. Deploy the application

Build and start the production Compose services, apply database migrations, seed the admin and Amanda users plus treasury products, and install the app's cron schedules:

```bash
cd ~/finance-manager
bash scripts/deploy.sh
```

Useful flags: `--local-build` (compile locally instead of pulling prebuilt GHCR images), `--no-cache` (rebuild local Docker layers from scratch), `--skip-seed` (when immediately restoring an R2 backup), and `--skip-cron` (when staging a replacement VPS before cutover). `deploy.sh` forwards `AMANDA_PASSWORD` to `prisma/seed.ts` when set in `.env` without exposing it to the long-running `server` container.

#### 3b. Restore an existing database from R2 (optional)

When moving to a new VPS, restore your latest backup from Cloudflare R2:

```bash
bash scripts/restore-db.sh --list
bash scripts/restore-db.sh --latest
# Or restore a specific remote object or local .sql.gz file:
# bash scripts/restore-db.sh --file finance_YYYYMMDD_HHMMSS.sql.gz
```

`restore-db.sh` validates the gzip archive, stops `server`, resets the `public` schema, restores the dump with `ON_ERROR_STOP=1`, runs `npx prisma migrate deploy`, restarts `server`, and prints a row-count summary.

#### 4. Enable HTTPS

With DNS resolving to the VPS and ports 80 and 443 open, run:

```bash
bash scripts/setup-ssl.sh
```

The script reloads Nginx with a temporary ACME webroot config, requests a Let's Encrypt certificate, writes the HTTPS Nginx config, validates it, and reloads Nginx without stopping PostgreSQL (and restores the previous Nginx config automatically if Certbot fails). `setup-ssl.sh` uses `CERTBOT_EMAIL` from `.env`, or prompts if it is blank. For an IP-only deployment without a domain, set `DOMAIN` to the VPS IP and use `scripts/setup-ssl-selfsigned.sh` instead; browsers will show a certificate warning.

#### 5. Install production host configuration

Run this as your non-root user after deploy and SSL setup:

```bash
bash scripts/setup-prod-config.sh
```

It verifies that the configured `R2_REMOTE` (default `r2:general`) is accessible, installs or updates the project cron entries, and installs the restricted systemd Telegram update service. Optional flags `--skip-cron`, `--skip-telegram`, and `--skip-r2-check` allow staged cutovers. Telegram long polling must be available; the installer stops with an error if the bot has a webhook configured, so remove or migrate that webhook deliberately first.

On an existing VPS, pull this version of the repository and run the command once to refresh the project cron rows and certificate renewal. It keeps unrelated crontab entries. If certificate renewal has stopped, update Nginx from the current Compose configuration with `docker compose --env-file .env -f docker-compose.prod.yml up -d nginx`, then run `bash scripts/install-prod-test-schedule.sh` and `bash scripts/renew-ssl.sh`.

The current VPS runs Ubuntu cron in UTC and its cron package does not apply per-job `CRON_TZ` settings. The installer therefore uses UTC schedule times for jobs intended to run on `America/Sao_Paulo` time (UTC-3), and requires the host timezone to remain UTC. The managed entries are safe to reinstall:

| Job | Schedule |
|---|---|
| Database backup | Every 6 hours (host timezone, UTC) |
| Price target alerts | 14:00 UTC Monday and Thursday (11:00 São Paulo time) |
| IT Concursos search | 12:00 UTC Monday through Friday (09:00 São Paulo time) |
| Promotion price alerts | 12:15 UTC daily (09:15 São Paulo time) |
| Corporate events monitor | 12:30 UTC daily (09:30 São Paulo time) |
| Streaming catalog & IMDb watchlist sync | 12:45 UTC daily (09:45 São Paulo time) |
| Isolated production tests *(opt-in via `ENABLE_VPS_TEST_CRON=true`; offloaded to GitHub Actions CI by default)* | 06:15 UTC daily (03:15 São Paulo time) |
| Safe Docker base image refresh (`postgres:16-alpine`, `nginx:alpine`, `certbot`) | 04:00 UTC Sunday (01:00 São Paulo time) |
| Weekly Docker image & build-cache cleanup (`--keep-storage=3GB`) | 04:30 UTC Sunday (01:30 São Paulo time) |
| OS security updates & conditional reboot (root `/etc/cron.d/finance-manager-os-updates`) | 05:00 UTC daily (02:00 São Paulo time) |
| Let's Encrypt renewal and Nginx reload | 07:00 UTC daily (04:00 São Paulo time), only when a certificate renewal config exists |

The installer preserves unrelated crontab entries and writes job logs in the project directory. `deploy.sh` also reapplies the cron schedule entries unless `--skip-cron` is passed.

### Automated OS Security Updates, Reboots & Base Image Refreshes

- **OS security updates (`scripts/os-security-update.sh`)**: Installed via `sudo bash scripts/install-os-security-updates.sh` (also called by `scripts/setup-vps.sh`). Runs daily at `05:00 UTC` (`02:00` São Paulo time) as `root` via `/etc/cron.d/finance-manager-os-updates` (logging to `/var/log/finance-manager-os-updates.log`). It runs Ubuntu's `unattended-upgrade` using security-only origins (plus unused kernel/dependency cleanup), aborts and alerts Telegram (Resend fallback) on any APT/dpkg error or >= 90% disk usage, and reboots **only** when `/var/run/reboot-required` is present and no backup/deploy/image-update lock is active.
- **Post-boot Docker verification (`scripts/post-boot-check.sh`)**: Enabled as `finance-manager-post-boot-check.service` (`After=network-online.target docker.service`). Because `docker.service` is enabled on boot and all Compose services use `restart: unless-stopped`, containers start automatically after reboot. This service waits up to 180 s for `postgres`, `server`, `client`, `nginx`, and `/health` to become healthy, attempts one `docker compose up -d` recovery if needed, alerts Telegram (Resend fallback) on any failure, and sends a brief recovery confirmation after a scheduled security reboot.
- **Safe Docker base image refresh (`scripts/update-docker-images.sh`)**: Runs Sundays at `04:00 UTC` (`01:00` São Paulo time) via user crontab (logging to `docker-updates.log`). Pulls only `postgres:16-alpine` (verifying major version remains `16.x`), `nginx:alpine` (pre-validating live Nginx config with `nginx -t` inside the new image before swapping), and `certbot/certbot`. Skips and alerts Telegram if disk usage is >= 85%, skips restarts when image digests are unchanged, rolls back automatically if a container fails health checks, and alerts Telegram (Resend fallback) on any error.

### 6. Verify the installation

Run the automated verification script (use `--pre-ssl`, `--skip-r2`, `--skip-cron`, or `--skip-telegram` if staging before cutover):

```bash
bash scripts/verify-prod.sh
```

You can also inspect services and logs directly:

```bash
docker compose --env-file .env -f docker-compose.prod.yml ps
curl -fsS https://YOUR_DOMAIN/health
crontab -l
sudo systemctl status finance-manager-telegram-update-bot
sudo journalctl -u finance-manager-telegram-update-bot -n 50 --no-pager
```

### Migrating from an existing VPS (zero-conflict cutover)

Running two VPS instances simultaneously with the same `TELEGRAM_BOT_TOKEN` causes Telegram `409 Conflict` polling errors and duplicate cron alerts/backups. Use this cutover sequence when replacing a live VPS:

1. **Prepare the new VPS (VPS B)**: run `sudo bash scripts/setup-vps.sh`, log out and back in, copy `.env` and `~/.config/rclone/rclone.conf` securely (`chmod 600`), and stage the containers without activating cron or Telegram yet:
   ```bash
   bash scripts/bootstrap-vps.sh --migrate --ssl skip --skip-cutover
   ```
2. **Freeze the old VPS (VPS A)**: stop the Telegram update bot, pause cron jobs (`crontab -l > ~/crontab.bak && crontab -r`), and take one final guaranteed backup:
   ```bash
   sudo systemctl stop finance-manager-telegram-update-bot
   bash scripts/backup-db.sh --force
   ```
3. **Cut over to VPS B**: restore the final backup, point DNS (e.g. DuckDNS) to VPS B's IP, issue SSL, activate cron + Telegram, and verify:
   ```bash
   bash scripts/restore-db.sh --latest --yes
   bash scripts/setup-ssl.sh
   bash scripts/setup-prod-config.sh
   bash scripts/verify-prod.sh
   ```
4. **Verify live access** in the browser, then decommission VPS A.

### Production configuration inventory

The current VPS uses a user crontab for backups, price alerts, scheduled module jobs, weekly Docker base image updates/pruning, and daily isolated tests; a root cron at `/etc/cron.d/finance-manager-os-updates` for daily security-only OS updates and conditional `02:00` São Paulo reboots; systemd units `finance-manager-telegram-update-bot` and `finance-manager-post-boot-check`; Docker Compose services for PostgreSQL, the API, frontend, and Nginx; rclone remote `r2`; and Let's Encrypt files under `certbot/conf`. The setup scripts recreate the cron entries, systemd units, and HTTPS/Nginx configuration. Configure the `r2` remote from its external credentials; provision or restore the VPS firewall and provider-side network rules, environment secrets, certificates, and database contents separately.

## Automated Backup (Production)

The script `scripts/backup-db.sh` runs a PostgreSQL dump and uploads it to Cloudflare R2 only when data has changed since the last successful backup. It sends a success summary to Telegram; processing failures are reported by email and Telegram.

### How it works

- Queries the latest change across `investments`, `orders`, `comments`, `portfolio_comments`, `treasury_products`, `admin_users`, `budgets`, `budget_items`, `bills`, `bill_month_settlements`, `concursos`, `concurso_search_runs`, `concurso_search_source_logs`, `promotion_watches`, `promotion_price_checks`, `promotion_coupon_matches`, `corporate_events`, `corporate_event_check_runs`, `corporate_event_check_source_logs`, `streaming_titles`, `streaming_config`, `streaming_sync_runs`, and `streaming_sync_source_logs`
- Compares per-table fingerprints against the last successful backup marker, so inserts, updates, and deletions identify the affected tables
- If nothing changed, exits silently — no dump, no email
- On change: runs `pg_dump --exclude-table-data=admin_sessions | gzip` under `umask 077` inside `backups/` (`chmod 700`), optionally encrypts the dump with `age` when `BACKUP_AGE_RECIPIENT`/`BACKUP_AGE_RECIPIENT_FILE` is set, uploads via `rclone`, and sends a success summary to Telegram
- The success Telegram report lists changed tables and counts rows added or updated in the last 6 hours; it does not include row contents, and long reports are split into sequential messages
- On any failure (DB down, rclone error, etc): sends failure alert notifications instead
- If Telegram rejects the post-upload success report, the script also emails an error alert through Resend

### Dependencies on the server

```bash
# rclone (for R2 upload)
curl https://rclone.org/install.sh | sudo bash

# curl and python3 are pre-installed on Ubuntu/Oracle Linux
```

### rclone R2 configuration

Create `~/.config/rclone/rclone.conf` on the server and restrict its permissions (`chmod 700 ~/.config/rclone && chmod 600 ~/.config/rclone/rclone.conf`):

```ini
[r2]
type = s3
provider = Cloudflare
access_key_id = YOUR_ACCESS_KEY_ID
secret_access_key = YOUR_SECRET_ACCESS_KEY
endpoint = https://YOUR_ACCOUNT_ID.r2.cloudflarestorage.com
```

Get credentials from the Cloudflare dashboard → R2 → Manage R2 API tokens.

#### Encrypted offsite backups (recommended)

Choose one of two supported client-side encryption options before uploading to R2:

1. **`rclone crypt` (recommended, zero extra binaries)**: add a `crypt` remote wrapping `r2:general` in `~/.config/rclone/rclone.conf` (via `rclone config`, e.g. `[r2-crypt]` with `remote = r2:general`) and set `R2_REMOTE=r2-crypt:` in `.env`. Both `backup-db.sh` and `restore-db.sh` encrypt/decrypt transparently.
2. **`age` file encryption**: install `age` (`sudo apt-get install -y age`), generate a key pair (`age-keygen -o ~/.config/age/backup.key && chmod 600 ~/.config/age/backup.key`), store the private key safely offline, and set `BACKUP_AGE_RECIPIENT=age1...` (or `BACKUP_AGE_RECIPIENT_FILE=...`) in `.env`. `backup-db.sh` uploads `.sql.gz.age` files and `restore-db.sh` decrypts them using `BACKUP_AGE_IDENTITY_FILE`.

### Required env vars

Add these to the production `.env` (see `.env.production.example`):

```bash
R2_REMOTE=r2:general                      # optional; rclone remote:bucket (or rclone crypt remote, e.g. r2-crypt:)
BACKUP_AGE_RECIPIENT=                     # optional; age public key (age1...) to encrypt dumps as .sql.gz.age
BACKUP_AGE_RECIPIENT_FILE=                # optional; path to age public key file
BACKUP_AGE_IDENTITY_FILE=                 # optional; path to age private key file used by restore-db.sh
BACKUP_NOTIFY_EMAIL=you@gmail.com
BACKUP_FROM_EMAIL=backup@yourdomain.com   # verified sender in Resend
RESEND_API_KEY=re_xxxxxxxxxxxxxxxxxxxx    # send-only key from resend.com
TELEGRAM_BOT_TOKEN=                       # optional; create with @BotFather
TELEGRAM_CHAT_ID=                         # optional; both Telegram values are required together
TELEGRAM_ALLOWED_USER_ID=                 # numeric Telegram account ID allowed to run production updates
AUTO_DEPLOY_ENABLED=true                  # optional; polls origin/master in the Telegram bot service (default: true)
AUTO_DEPLOY_POLL_SECONDS=60               # optional; seconds between git fetches, minimum 10 (default: 60)
AUTO_DEPLOY_REQUIRE_CI=true               # optional; wait for GitHub Actions ci.yml to pass before auto-deploying (default: true)
AUTO_DEPLOY_RUN_TESTS=false               # optional; run test-runner on the VPS after pushes (default: false — runs in GitHub Actions CI)
ENABLE_VPS_TEST_CRON=false                # optional; install the daily 06:15 UTC VPS test cron (default: false — runs in GitHub Actions CI)
USE_PREBUILT_IMAGES=true                  # optional; pull multi-arch GHCR images built in GitHub Actions instead of building on the VPS (default: true)
IMAGE_REGISTRY=                           # optional; override ghcr.io/<owner>/<repo> derived from git origin
PREBUILT_IMAGE_WAIT_SECONDS=420           # optional; max seconds to wait for GitHub Actions to finish publishing images for a new push
PREBUILT_IMAGE_FALLBACK_LOCAL=true        # optional; fall back to local Docker build if GHCR is unavailable/unauthorized (default: true)
GEMINI_API_KEY=                           # optional; enables Gemini AI verification (concursos, coupons, corporate events)
GEMINI_MODEL=gemini-3.5-flash-lite        # primary Gemini model
GEMINI_FALLBACK_MODEL=gemini-3.1-flash-lite # fallback model used only when daily quota (PerDay) is reached
SERPAPI_API_KEY=                          # optional; Promotions external price fallback
SCRAPER_API_KEY=                          # optional; Promotions price/coupon fallback
PROMO_FETCH_MODE=direct-first             # optional; Promotions fetch strategy (default: direct-first)
```

### Cron job

Run `bash scripts/install-prod-test-schedule.sh` to install or refresh all managed production cron jobs. `bash scripts/setup-prod-config.sh` also reinstalls the schedule when it installs the Telegram update service.

### Price Target Alerts (Production)

The script `scripts/check-price-targets.sh` checks active investments using Yahoo Finance quotes for stocks and the saved current value for Treasury products. It sends a Telegram message whenever a sell target is met (`price now >= sell target`) or a buy target is met (`price now <= buy target`). If Telegram delivery fails, it sends the alert by email through Resend instead. Other job errors also trigger a failure email. A digest is sent only when at least one target is reached; it repeats on each scheduled run while a target remains reached.

The managed schedule runs the check at 11:00 Monday and Thursday in `America/Sao_Paulo` (14:00 UTC on the current VPS). The installer writes logs under the project directory, which is writable by the `ubuntu` crontab owner. The script defaults to the root `.env` file.

The job logs its start, quote lookup results, reached targets, Resend acceptance, and failures. To diagnose a missed run on the VPS, check:

If the job fails, including when Telegram rejects an alert, it sends a failure report email through Resend.

```bash
timedatectl
crontab -l
tail -n 100 /home/ubuntu/finance-manager/finance-target-alerts.log
sudo journalctl -u cron --since today
```

The schedule writes to `finance-target-alerts.log` in the project directory. A manual run can send an alert if a target is currently reached.

The selected environment file must contain the existing `BACKUP_NOTIFY_EMAIL`, `BACKUP_FROM_EMAIL`, and `RESEND_API_KEY` settings. For Telegram delivery, also set both `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`. To run a manual check, use `ENV_FILE=.env /bin/bash scripts/check-price-targets.sh` from the project root. The server image must be rebuilt and deployed so it includes `dist/jobs/target-price-alerts.js`.

### IT Concursos Search (Production)

The script `scripts/check-concursos.sh` runs `dist/jobs/concursos-search.js` inside the `server` container once per weekday at 09:00 `America/Sao_Paulo` (12:00 UTC, Monday–Friday), writing logs to `finance-concursos.log`. It scrapes Brazilian concurso portals, verifies candidates using `GEMINI_MODEL` (`gemini-3.5-flash-lite`) with per-minute backoff and daily-quota fallback to `GEMINI_FALLBACK_MODEL` (`gemini-3.1-flash-lite`), persists per-site logs, closes expired concursos, and notifies Telegram whenever new concursos appear, an upcoming concurso opens, or an error/limitation occurs (with Resend email fallback if Telegram fails). To run manually on the VPS, use `ENV_FILE=.env /bin/bash scripts/check-concursos.sh` (or pass `--stdout` to print active concursos without scraping).

### Email and Telegram notifications

- **Success Telegram message**: run time, backup file, size, R2 destination, and changed tables with recent added/updated row counts
- **Failure email**: sent if backup processing fails or Telegram rejects the success report
- **Failure Telegram message**: sent if backup processing fails

The `RESEND_API_KEY` is send-only scoped — it cannot read email or access your Google account. Safe to store in `.env`.

### CI, prebuilt GHCR images & production test runs (GitHub Actions + optional VPS runner)

- **Prebuilt multi-arch Docker images (`.github/workflows/docker-images.yml`)**: Triggered automatically via `workflow_run` **only after** `CI` (`.github/workflows/ci.yml`) succeeds on a push/merge to `master` (or via manual `workflow_dispatch`). When non-test files under `server/`, `client/`, or `.github/workflows/docker-images.yml` changed, it natively builds `linux/amd64` (`ubuntu-latest`) and `linux/arm64` (`ubuntu-24.04-arm`) images in parallel and publishes multi-arch manifests to GitHub Container Registry (`ghcr.io/<owner>/<repo>/server` and `client`, tagged `sha-<commit>` and `latest`). Because production client builds default to same-origin relative API URLs (`VITE_API_BASE_URL=""`), the prebuilt client image works for any domain behind Nginx.
- On the VPS, `scripts/update-prod.sh` and `scripts/deploy.sh` default to `USE_PREBUILT_IMAGES=true`: they derive the GHCR namespace from `git remote get-url origin`, wait briefly if GitHub Actions CI or image publishing is still finishing a newly pushed commit, pull the exact `sha-<commit>` image, tag it as `finance-manager-server` / `finance-manager-client`, and recreate only the updated container(s). If CI or Docker image build explicitly failed, the script refuses to fall back to a local build unless `--local-build` is passed explicitly. If uncommitted local edits exist in `server/` or `client/`, `--local-build` / `USE_PREBUILT_IMAGES=false` is used, or GHCR is unreachable/unauthorized (with `PREBUILT_IMAGE_FALLBACK_LOCAL=true`), the script falls back cleanly to building locally.
- **Recommended GitHub Branch Protection (`master`)**: Enable a Branch Protection rule or Ruleset on `master` requiring a Pull Request before merging and requiring the 5 `CI` status checks (`Server (lint, build, test)`, `Client (lint, build, test)`, `Ops scripts & QA checks (Python, Bash, Node)`, `Server DB integration tests`, `Playwright E2E & CSP tests`) to pass before merge. Merge PRs with **Squash and merge** or **Create a merge commit** (not multi-commit rebase merges) so single-parent diff checks in `docker-images.yml` see every changed file in the PR. That ensures `master` only receives green commits while the `docker-images.yml` + VPS CI gates provide defense-in-depth.
- **First-time GHCR visibility**: When GitHub Actions publishes a brand-new package to GHCR, GitHub may initialize the package as private even for a public repository. On first publish, set the `server` and `client` packages to **Public** under GitHub → Packages → Package settings (or run `docker login ghcr.io` on the VPS with a `read:packages` token).

By default, unit tests, lint, and builds run in **GitHub Actions CI** (`.github/workflows/ci.yml`) on every push/PR to `master` and on a daily `06:15 UTC` (`03:15` São Paulo time) schedule—avoiding heavy `test-runner` Docker builds and swap thrashing on 1 GB RAM VPS tiers. To receive Telegram notifications directly from GitHub Actions, add `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` under **Settings → Secrets and variables → Actions** in the GitHub repository: pushes to `master` and manual runs notify on both pass and fail, while daily scheduled runs stay silent on clean passes and alert only on failures.

The isolated Docker test runner (`scripts/test-prod.sh` / `/update test`) remains available on demand on the VPS at any time. To re-enable automatic on-VPS post-deploy tests or the daily VPS test cron (for example on a larger ARM instance), set `AUTO_DEPLOY_RUN_TESTS=true` and/or `ENABLE_VPS_TEST_CRON=true` in `.env`, restart `finance-manager-telegram-update-bot`, and re-run `bash scripts/install-prod-test-schedule.sh`.

### Host performance & container tuning

`scripts/tune-vps-performance.sh` (called automatically by `scripts/setup-vps.sh`, or runnable standalone as `sudo bash scripts/tune-vps-performance.sh --prune`) applies repeatable host-level performance and reliability settings:

- **Docker BuildKit GC & default logging** (`/etc/docker/daemon.json`): caps BuildKit cache at `3GB` keep / `5GB` max and sets `json-file` (`10m` × 3) defaults.
- **TCP BBR & memory** (`/etc/sysctl.d/99-finance-manager.conf`): enables `net.core.default_qdisc=fq`, `net.ipv4.tcp_congestion_control=bbr`, and `vm.swappiness=10`.
- **zram compressed RAM swap** (`/etc/systemd/zram-generator.conf`): activates a `zstd` zram device (`min(ram/2, 512)` MB, priority `100`) ahead of `/swapfile` so short spikes stay in compressed RAM instead of thrashing disk swap.
- **Journald cap & daemon trim**: caps `/var/log/journal` to `200M` and safely disables unused daemons (`ModemManager`, `fwupd`, `udisks2`, `rsyslog` when Fail2ban uses `systemd`, and `iscsid`/`multipathd` only when no active iSCSI sessions or multipath devices are present).
- **Container & Nginx tuning**: `docker-compose.prod.yml` configures PostgreSQL for a 512 MB SSD container (`shared_buffers=128MB`, `effective_cache_size=256MB`, `max_connections=40`, `random_page_cost=1.1`, `jit=off`, `log_min_duration_statement=500`) and caps Node V8 heap (`NODE_OPTIONS=--max-old-space-size=256`); `nginx/nginx.conf` sets `limit_req_status 429`, in-memory `proxy_buffers 16 16k`, and `gzip_proxied any`.

### Routine production updates

For routine updates on the VPS, run `bash scripts/update-prod.sh` with one of these modes. Pull and deployment modes require the `master` branch and pull `origin/master` with fast-forward only. Local uncommitted changes are allowed; the script continues only if the pull succeeds. Unstaged local SSL customizations in `nginx/conf.d/default.conf` are automatically preserved across `git pull --ff-only` so upstream changes to the pre-SSL default config do not block updates. Docker builds use the resulting working tree, including any remaining local changes. Restart and test modes skip Git; restart restarts all production Compose services, including Postgres, while test builds and runs the isolated test profile without changing live services:

```bash
bash scripts/update-prod.sh auto                # pull master and pull/migrate/reload only what changed
bash scripts/update-prod.sh pull                # pull master only; do not change containers
bash scripts/update-prod.sh restart             # restart all production Compose services
bash scripts/update-prod.sh test                # build and run isolated production tests
bash scripts/update-prod.sh frontend            # pull (or build) and start the client
bash scripts/update-prod.sh backend             # pull (or build) and start the server
bash scripts/update-prod.sh both                # pull (or build) and start server and client
bash scripts/update-prod.sh both-migrate        # pull (or build) both, migrate the database, then start both
bash scripts/update-prod.sh --local-build both  # bypass GHCR and build both images locally on the VPS
```

The `auto` mode pulls `origin/master` and inspects `git diff --name-only` from the last deployed commit (or pre-pull `HEAD` when run standalone). It rebuilds `client` and/or `server` only when their non-test source files changed, runs `npx prisma migrate deploy` only when `server/prisma/migrations/` changed, runs `docker compose up -d` when `docker-compose.prod.yml` changed, tests and reloads Nginx when `nginx/` changed, refreshes cron jobs when `scripts/install-prod-test-schedule.sh` changed, and flags the Telegram bot for restart when `scripts/telegram-update-bot.py` changed.

The migration mode applies Prisma migrations after building the new images and before replacing the running server and client. Use it when deploying database schema or data migrations manually. `scripts/deploy.sh` remains the full deployment setup script.

### Telegram production updates

The Telegram bot can run these update modes from the existing private notification chat. Set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` as for the existing notifications, then set `TELEGRAM_ALLOWED_USER_ID` to your numeric Telegram account ID. For a one-to-one private chat, it is normally the same number as `TELEGRAM_CHAT_ID`, but configure it explicitly. Keep the bot token secret. The bot requires both the private chat ID and sender ID to match and silently ignores other users.

Install it on the VPS while logged in as the project account that can run Docker:

```bash
bash scripts/install-telegram-update-bot.sh
sudo systemctl status finance-manager-telegram-update-bot
sudo journalctl -u finance-manager-telegram-update-bot -f
```

The installer checks that the bot has no webhook configured, then installs or updates a systemd service that uses long polling; it does not open an inbound port or remove an existing webhook. It also installs a restricted sudoers rule so the service account can restart and check the status of this bot service only, then restarts the service to load the installed code. On first startup, queued messages from before installation are discarded so an old command cannot start a deployment. If a webhook is configured, migrate or remove it deliberately before installing the poller.

Restart the service after changing Telegram credentials or the allowed user ID:

```bash
sudo systemctl restart finance-manager-telegram-update-bot
```

Send one of these commands in the private chat:

```text
/help
/show price
/show concursos
/show promos
/show events
/show streaming
/update auto
/update pull
/update restart
/update telegram
/update test
/update frontend
/update backend
/update both
/update both-migrate
```

### Automatic deployment on push (`origin/master`)

By default (`AUTO_DEPLOY_ENABLED=true`), the Telegram bot service also polls `origin/master` every `AUTO_DEPLOY_POLL_SECONDS` seconds (default `60`, minimum `10`) using `git fetch --quiet origin master`. When new commits appear:

- When `AUTO_DEPLOY_REQUIRE_CI=true` (the default), it checks GitHub Actions `ci.yml` status for the new commit before pulling: while CI is queued or running, it defers to the next poll cycle; if CI fails or is cancelled, it skips deployment, records the SHA as attempted, and alerts Telegram so production remains on the last passing commit. Manual `/update auto` remains available as an explicit override.
- Once CI passes (or when `AUTO_DEPLOY_REQUIRE_CI=false`), it starts `scripts/update-prod.sh auto` using the last successfully deployed commit SHA stored in `auto-deploy-state.json` under the service state directory (initialized to current `HEAD` on first boot so existing code is not rebuilt unexpectedly).
- It streams the detected commits, deployment plan, build/migration/start steps, and final status to the private Telegram chat.
- After deployment finishes, if `AUTO_DEPLOY_RUN_TESTS=true` is enabled in `.env` and application or test files changed, it runs the isolated production test suite (`scripts/test-prod.sh`) and reports pass/fail to Telegram without delaying the live rollout. By default (`AUTO_DEPLOY_RUN_TESTS=false`), tests run in GitHub Actions CI instead so low-RAM VPS tiers stay responsive.
- If you push again while a build or post-deploy test is running, the bot finishes the active run and immediately triggers another smart deploy for the new commits (skipping tests for an already-superseded commit so tests run on the latest code).
- If a deploy fails, the failed commit SHA is recorded as attempted so the poller will not loop on the same broken commit; pushing a new fix commit automatically retries using the diff from the last successfully deployed commit, or you can retry manually with `/update auto`.
- Set `AUTO_DEPLOY_ENABLED=false` in `.env` and restart the bot service to pause automatic polling while keeping `/update auto` available manually.

`/show price` checks the current prices against your saved buy and sell targets and replies with the same report the scheduled alert would send. `/show concursos` prints the currently active (open and upcoming) IT concursos and the latest search run status without triggering a new scrape. `/show promos` prints the current promotion watches and alerts. `/show events` prints currently pending corporate events and the latest monitor run status without triggering a new scrape. `/show streaming` prints the streaming catalog and IMDb watchlist status without running a sync. Unlike the scheduled alerts, `/show` commands send reports to this chat only; they do not email, and do not depend on the cron schedule. Like the other commands, they work only from the authorized private chat and are refused while another operation is running. `/update auto` runs the same smart change-detection deployment and post-deploy tests on demand. `/update pull` only pulls `origin/master` with fast-forward-only behavior; it does not build or restart containers. `/update restart` restarts all production Compose services, including Postgres, without pulling or building. `/update telegram` restarts the Telegram bot systemd service and reports its status after it comes back up. `/update test` builds and runs the isolated production test profile against the current checkout; it does not pull code or touch live service containers. The bot reports the test image build and test run, then sends a final result. A failure includes the failed step and a short output tail; complete command output remains in the systemd journal. Only one operation can run at a time. If another is active, the bot replies that it is busy.

To run the same tests manually on the VPS, use:

```bash
/bin/bash scripts/test-prod.sh
```

To inspect the schedule and its log, use `crontab -l` and `tail -n 100 prod-tests.log` from the project directory.

---

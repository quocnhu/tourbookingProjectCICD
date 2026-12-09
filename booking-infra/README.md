# booking-infra

Infrastructure stack for the booking project: PostgreSQL, Redis, nginx,
certbot (Let's Encrypt), db-init, and Jenkins.

The repository now has exactly two Compose files:

```text
booking project/
├── application/
│   ├── backend/             # NestJS (own .env.local / .env.production)
│   ├── frontend/            # Next.js (own .env.local / .env.production)
│   ├── compose.yaml         # backend + frontend
│   └── Jenkinsfile          # job: booking-app-ci
├── booking-infra/
│   ├── compose.yaml         # postgres, redis, nginx, certbot, db-init, jenkins
│   ├── Jenkinsfile          # job: booking-infra-ci
│   ├── certbot/
│   ├── db-init/
│   ├── jenkins/
│   ├── nginx/
│   ├── redis/
│   └── scripts/
```

There is **no `deployment/` folder and no `secrets/` folder in Git**. Runtime
secrets live **outside this repository** under `BOOKING_SECRETS_DIR` (for
example `/srv/booking/secrets`), are created by Jenkins credentials or manually,
and must be mode `700` for directories and `600` for files.

## Two Jenkins pipelines

| Jenkins job | Jenkinsfile | What it does |
|---|---|---|
| `booking-app-ci` | `application/Jenkinsfile` | tests, builds, pushes and deploys backend + frontend, runs migrations, smoke tests, image retention |
| `booking-infra-ci` | `booking-infra/Jenkinsfile` | validates, builds and updates PostgreSQL, Redis, nginx and certbot |

The app pipeline runs both services from `application/compose.yaml`. The infra
pipeline skips its work unless `booking-infra/` changed; use its `FORCE_BUILD`
parameter to run it manually. The infra pipeline does not recreate Jenkins
itself — run `deploy-infra.sh` on the host when the Jenkins image/config changes.

Both pipelines use the same GitHub webhook token.

## Server layout

Recommended server layout:

```text
/srv/booking/src/booking/
├── application/
│   ├── backend/
│   ├── frontend/
│   ├── compose.yaml
│   └── Jenkinsfile
├── booking-infra/
│   ├── compose.yaml
│   └── Jenkinsfile
└── secrets/                 # BOOKING_SECRETS_DIR (mode 700, gitignored)
    ├── booking-infra/
    └── backend/
```

Non-secret configuration is declared in the Compose files. `booking-infra/.env`
contains only deployment paths and the location of the runtime secrets.

## Prerequisites

- Docker Engine + Compose plugin on the host.
- DNS `A` records for `APP_DOMAIN` and `WWW_DOMAIN` pointing at the host.
- Ports `80` and `443` reachable from the internet for certbot HTTP-01.
- The central GitHub repository contains `application/`, `booking-infra/`, and
  the two Jenkinsfiles.
- Jenkins can read/write `BOOKING_SECRETS_DIR` and read `BOOKING_INFRA_DIR`.

If the host is not publicly reachable, certbot HTTP-01 will not work; nginx
keeps the self-signed certificate.

## First-time setup

```bash
cd /srv/booking/src/booking/booking-infra
cp .env.example .env
chmod 600 .env
# edit .env: domain, certbot email, repo URL, and these paths:
#   BOOKING_SECRETS_DIR=/srv/booking/secrets
#   BOOKING_INFRA_DIR=/srv/booking/src/booking/booking-infra
```

Create the runtime secrets directory. `deploy-infra.sh` can bootstrap the
infrastructure secret files from environment variables, or you can create them
directly:

```bash
export BOOKING_SECRETS_DIR=/srv/booking/secrets
umask 077
install -d -m 700 "$BOOKING_SECRETS_DIR" \
  "$BOOKING_SECRETS_DIR/booking-infra" "$BOOKING_SECRETS_DIR/backend"

# infrastructure secrets
printf '%s' '<postgres-password>' > "$BOOKING_SECRETS_DIR/booking-infra/postgres_password"
printf '%s' '<redis-password>' > "$BOOKING_SECRETS_DIR/booking-infra/redis_password"
printf '%s' '<jenkins-admin-password>' > "$BOOKING_SECRETS_DIR/booking-infra/jenkins_admin_password"
printf '%s' '<webhook-token>' > "$BOOKING_SECRETS_DIR/booking-infra/booking_webhook_token"
printf '%s' '<seed-admin-password>' > "$BOOKING_SECRETS_DIR/booking-infra/seed_admin_password"
printf '%seed-admin-password>' > "$BOOKING_SECRETS_DIR/booking-infra/seed_admin_password"
printf '%s' '<dockerhub-pat>' > "$BOOKING_SECRETS_DIR/booking-infra/dockerhub_token"

# application secrets (also uploaded as Jenkins credentials)
install -m 600 /path/to/app.env "$BOOKING_SECRETS_DIR/backend/app.env"
install -m 600 /path/to/google-service-account.json \
  "$BOOKING_SECRETS_DIR/backend/google-service-account.json"

chmod 600 "$BOOKING_SECRETS_DIR/booking-infra"/* "$BOOKING_SECRETS_DIR/backend"/*
```

Start the infrastructure:

```bash
cd /srv/booking/src/booking/booking-infra
./scripts/deploy-infra.sh
```

`deploy-infra.sh`:

- creates `BOOKING_SECRETS_DIR` and the required subdirectories,
- builds nginx and Jenkins,
- starts PostgreSQL, Redis, nginx, certbot, and Jenkins,
- waits for the stack to become healthy.

nginx initially serves a self-signed certificate; certbot obtains the real
certificate and nginx reloads automatically.

```bash
docker compose ps
docker compose logs -f nginx certbot
```

## Jenkins setup

### 1. Create Jenkins credentials

In Jenkins: **Manage Jenkins → Credentials → System → Global credentials**.

| ID | Type | Used by |
|---|---|---|
| `dockerhub-token` | Secret text | app + infra pipelines |
| `booking-backend-env` | Secret file | app pipeline (`app.env`) |
| `booking-google-service-account` | Secret file | app pipeline (Google JSON) |
| `booking-postgres-password` | Secret text | infra pipeline |
| `booking-redis-password` | Secret text | infra pipeline |
| `booking-jenkins-admin-password` | Secret text | infra pipeline |
| `booking-webhook-token` | Secret text | infra pipeline |
| `booking-seed-admin-password` | Secret text | infra pipeline |

The app pipeline writes `backend/app.env` and the Google JSON into
`$BOOKING_SECRETS_DIR/backend/` before migrating and deploying. The infra
pipeline writes the `booking-infra/*` secret files into
`$BOOKING_SECRETS_DIR/booking-infra/` before validating and deploying.
`deploy-infra.sh` can still bootstrap them manually for a first-time setup.

### 2. Create both jobs

```bash
cd /srv/booking/src/booking/booking-infra
./scripts/create-jenkins-job.sh
```

This creates/updates:

- `booking-app-ci` → `application/Jenkinsfile`
- `booking-infra-ci` → `booking-infra/Jenkinsfile`

Run them once to activate the webhook trigger:

```bash
./scripts/trigger-jenkins.sh
# or one job:
./scripts/trigger-jenkins.sh booking-app-ci
```

### 3. Create the GitHub webhook

```bash
./scripts/create-github-webhook.sh --dry-run
./scripts/create-github-webhook.sh
```

The GitHub token can come from `BOOKING_SECRETS_DIR/booking-infra/github_token`
or the `GITHUB_TOKEN` environment variable. The webhook URL is:

```text
https://<APP_DOMAIN>/generic-webhook-trigger/invoke?token=<booking_webhook_token>
```

## Daily deployment

Push to `main` on the central repository. Jenkins checks out the repo and:

**Application pipeline (`booking-app-ci`)**
1. runs backend Jest tests,
2. compiles the frontend (production build) as its test,
3. builds and pushes both images,
4. writes runtime secrets from Jenkins credentials,
5. runs `prisma migrate deploy`,
6. deploys backend + frontend from `application/compose.yaml`,
7. smoke tests both services and prunes old images.

**Infrastructure pipeline (`booking-infra-ci`)**
1. writes the infrastructure secret files from Jenkins credentials,
2. validates `booking-infra/compose.yaml` and the shell scripts,
3. builds the nginx and Jenkins images,
4. updates PostgreSQL, Redis, nginx and certbot,
5. runs infrastructure health checks.

It does not recreate Jenkins. Run `deploy-infra.sh` manually when the Jenkins
image or Jenkins service configuration changes. Neither pipeline recreates
PostgreSQL, Redis, nginx, certbot, or Jenkins from the app pipeline.

## Local development

Local development does not use the deployment stack:

```bash
cd application/backend
npm run start:dev

cd application/frontend
npm run dev
```

Each app keeps its own `.env.local` / `.env.production` under its own folder.
These are gitignored.

To run the app containers locally, the infra stack must already be up and the
runtime secrets must exist **outside the repository**:

```bash
export BOOKING_SECRETS_DIR=/path/outside/the/repository/secrets
cd application
docker compose -f compose.yaml config
docker compose -f compose.yaml pull backend frontend
docker compose -f compose.yaml up -d --wait backend frontend
```

Do not run `docker compose down -v`; it deletes PostgreSQL, Redis, uploads,
certificates, and Jenkins data.

## Images and retention

There is no root `Dockerfile`. The pipelines use:

```text
application/backend/Dockerfile
application/frontend/Dockerfile
```

The app pipeline builds `latest` and `build-<N>` but deploys `build-<N>`.
Retention keeps the newest `KEEP_IMAGE_VERSIONS` build tags locally and on
Docker Hub (default `3`), plus `latest`.

## Backups

```bash
cd booking-infra
./scripts/backup-db.sh
./scripts/restore-db.sh backups/booking_project-YYYYmmdd-HHMMSS.dump
```

Test a restore before trusting the backup. Uploaded files live in the
`booking_uploads` volume and need a separate backup.

## Updating infrastructure

```bash
cd /srv/booking/src/booking/booking-infra
git pull
./scripts/deploy-infra.sh
```

Do not run `docker compose down -v`: it deletes PostgreSQL, Redis, uploads,
certificates, and Jenkins data.

## Security

- Keep `booking-infra/.env` at mode `600`.
- Keep `BOOKING_SECRETS_DIR` and its subdirectories at mode `700`; files at
  mode `600`.
- Jenkins runs as UID `1000` inside its container. Make sure it can write
  `$BOOKING_SECRETS_DIR` (use `chown` or ACLs when the host user differs). It
  only needs to read `$BOOKING_INFRA_DIR`.
- Jenkins has the host Docker socket and is therefore root-equivalent; keep it
  LAN-only or behind a VPN.
- Docker Hub authentication comes from the Jenkins `dockerhub-token`
  credential, not from a mounted host Docker config.
- Keep `BOOKING_SECRETS_DIR` outside the repository. Never commit `.env` files
  or secrets.

## Migrating from the old layout

The old `booking-app/` and `deployment/` folders are gone. The application
Compose file is now `application/compose.yaml`. The old root `Jenkinsfile` and
single `booking-ci` job are replaced by `application/Jenkinsfile`
(`booking-app-ci`) and `booking-infra/Jenkinsfile` (`booking-infra-ci`).

On an existing server, move the runtime secrets **outside** the repository and
remove the old app containers:

```bash
# one-time: move secrets outside the repo
if [ -d /srv/booking/src/booking/secrets ]; then
  install -d -m 700 /srv/booking/secrets
  mv /srv/booking/src/booking/secrets/* /srv/booking/secrets/
  rmdir /srv/booking/src/booking/secrets
fi

# set BOOKING_SECRETS_DIR=/srv/booking/secrets in booking-infra/.env

cd /srv/booking/src/booking/booking-infra
./scripts/remove-legacy-app.sh
```

`remove-legacy-app.sh` removes only the old `booking-app` project containers.
It does not delete volumes or the database.

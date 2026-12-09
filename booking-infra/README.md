# booking-infra

Infrastructure stack for the booking project: PostgreSQL, Redis, nginx,
certbot (Let's Encrypt), db-init, and Jenkins.

Application code lives in `../application/` and the two application Compose
files live in `../deployment/`.

```text
booking project/
├── application/
│   ├── backend/             # NestJS (own .env.local / .env.production)
│   └── frontend/            # Next.js (own .env.local / .env.production)
├── booking-infra/           # this folder
│   ├── compose.yaml         # postgres, redis, nginx, certbot, db-init, jenkins
│   ├── certbot/
│   ├── db-init/
│   ├── jenkins/
│   ├── nginx/
│   ├── redis/
│   └── scripts/
├── deployment/
│   ├── compose.backend.yaml # backend only (Jenkins backend pipeline)
│   ├── compose.frontend.yaml# frontend only (Jenkins frontend pipeline)
│   └── .env.example
├── Jenkinsfile.backend
└── Jenkinsfile.frontend
```

There is **no `secrets/` folder in Git**. Secrets are runtime files under
`BOOKING_SECRETS_DIR` (default `/srv/booking/src/booking/secrets` on the
server), created by Jenkins credentials or manually. `BOOKING_SECRETS_DIR` is
gitignored and must be mode `700`; files must be mode `600`.

## Two deployment flows

| Jenkins job | Jenkinsfile | Compose file | Service |
|---|---|---|---|
| `booking-backend-ci` | `Jenkinsfile.backend` | `deployment/compose.backend.yaml` | backend |
| `booking-frontend-ci` | `Jenkinsfile.frontend` | `deployment/compose.frontend.yaml` | frontend |

Each flow builds and pushes only its own image, then deploys only its own
container with `docker compose ... up -d --no-deps <service>`. The infrastructure
stack is deployed once, separately, with `deploy-infra.sh`.

Both jobs receive the same GitHub webhook event. Each Jenkinsfile skips its
nested stages when no relevant file changed. Use the `FORCE_BUILD` parameter to
run a pipeline manually.

## Server layout

Recommended server layout:

```text
/srv/booking/src/booking/
├── application/
│   ├── backend/
│   └── frontend/
├── booking-infra/
├── deployment/              # BOOKING_DEPLOY_DIR (Jenkins-writable)
├── secrets/                 # BOOKING_SECRETS_DIR (mode 700, gitignored)
│   ├── booking-infra/
│   └── backend/
├── Jenkinsfile.backend
└── Jenkinsfile.frontend
```

Non-secret configuration is declared in the Compose files. `booking-infra/.env`
contains only deployment paths, domains, and paths for the runtime secrets.

## Prerequisites

- Docker Engine + Compose plugin on the host.
- DNS `A` records for `APP_DOMAIN` and `WWW_DOMAIN` pointing at the host.
- Ports `80` and `443` reachable from the internet for certbot HTTP-01.
- The central GitHub repository contains `application/`, `booking-infra/`,
  `deployment/`, and both Jenkinsfiles.
- Jenkins can read/write `BOOKING_DEPLOY_DIR` and `BOOKING_SECRETS_DIR`.

If the host is not publicly reachable, certbot HTTP-01 will not work; nginx
keeps the self-signed certificate.

## First-time setup

```bash
cd /srv/booking/src/booking/booking-infra
cp .env.example .env
chmod 600 .env
# edit .env: domain, certbot email, repo URL, and these paths:
#   BOOKING_SECRETS_DIR=/srv/booking/src/booking/secrets
#   BOOKING_APP_SOURCE_DIR=/srv/booking/src/booking/deployment
#   BOOKING_DEPLOY_DIR=/srv/booking/src/booking/deployment
```

Create the runtime secrets directory. `deploy-infra.sh` can bootstrap the
infra secret files from environment variables, or you can create them directly:

```bash
export BOOKING_SECRETS_DIR=/srv/booking/src/booking/secrets
umask 077
install -d -m 700 "$BOOKING_SECRETS_DIR" \
  "$BOOKING_SECRETS_DIR/booking-infra" "$BOOKING_SECRETS_DIR/backend"

# infrastructure secrets
printf '%s' '<postgres-password>' > "$BOOKING_SECRETS_DIR/booking-infra/postgres_password"
printf '%s' '<redis-password>' > "$BOOKING_SECRETS_DIR/booking-infra/redis_password"
printf '%s' '<jenkins-admin-password>' > "$BOOKING_SECRETS_DIR/booking-infra/jenkins_admin_password"
printf '%s' '<webhook-token>' > "$BOOKING_SECRETS_DIR/booking-infra/booking_webhook_token"
printf '%s' '<seed-admin-password>' > "$BOOKING_SECRETS_DIR/booking-infra/seed_admin_password"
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
- syncs `deployment/compose.backend.yaml`, `deployment/compose.frontend.yaml`,
  `.env.example`, and `README.md` into `BOOKING_DEPLOY_DIR` when different,
- builds nginx and Jenkins,
- starts postgres, redis, nginx, certbot, Jenkins, and waits for health.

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
| `dockerhub-token` | Secret text | both pipelines (push + retention) |
| `booking-backend-env` | Secret file | backend pipeline (`app.env`) |
| `booking-google-service-account` | Secret file | backend pipeline (Google JSON) |

The infrastructure secret files (`BOOKING_SECRETS_DIR/booking-infra/*`) are
bootstrap-only and created by `deploy-infra.sh` or manually.

The backend pipeline writes the two file credentials into
`$BOOKING_SECRETS_DIR/backend/` before migrating and deploying.

### 2. Create both jobs

```bash
cd /srv/booking/src/booking/booking-infra
./scripts/create-jenkins-job.sh
```

This creates/updates:

- `booking-backend-ci` → `Jenkinsfile.backend`
- `booking-frontend-ci` → `Jenkinsfile.frontend`

Run each once to activate the webhook trigger:

```bash
./scripts/trigger-jenkins.sh
# or one job:
./scripts/trigger-jenkins.sh booking-backend-ci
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

Both Jenkins jobs use the same token; each pipeline applies its own
`changeset` filter so only relevant work runs.

## Daily deployment

Push to `main` on the central repository. Jenkins checks out the repo and:

**Backend pipeline**
1. builds `application/backend`,
2. pushes the backend image,
3. writes runtime secrets from Jenkins credentials,
4. syncs the deployment Compose files,
5. runs `prisma migrate deploy`,
6. recreates only the backend container,
7. runs a backend smoke test and prunes old backend images.

**Frontend pipeline**
1. builds `application/frontend` with the public build args,
2. pushes the frontend image,
3. syncs the deployment Compose files,
4. recreates only the frontend container,
5. runs a frontend smoke test and prunes old frontend images.

Neither pipeline recreates PostgreSQL, Redis, nginx, certbot, or Jenkins.

## Local development

Local development does not use the Docker deployment stack:

```bash
cd application/backend
npm run start:dev

cd application/frontend
npm run dev
```

Each app keeps its own `.env.local` / `.env.production` under its own folder.
These are gitignored. The deployment Compose files only need the runtime
`BOOKING_SECRETS_DIR/backend/app.env` when running containers locally.

## Images and retention

There is no root `Dockerfile`. The pipelines use:

```text
application/backend/Dockerfile
application/frontend/Dockerfile
```

Each pipeline builds `latest` and `build-<N>` but deploys `build-<N>`.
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
  `$BOOKING_SECRETS_DIR` and read/write `$BOOKING_DEPLOY_DIR` (use `chown`
  or ACLs when the host user differs).
- Jenkins has the host Docker socket and is therefore root-equivalent; keep it
  LAN-only or behind a VPN.
- Docker Hub authentication comes from the Jenkins `dockerhub-token`
  credential, not from a mounted host Docker config.
- Never commit `.env` files, `BOOKING_SECRETS_DIR`, or `deployment/.env`.

## Migrating from the old layout

The old `booking-app/` folder is gone. Its two app stores are now:

- `deployment/compose.backend.yaml`
- `deployment/compose.frontend.yaml`

The old `booking-infra/compose.yaml` still owns the infrastructure. The old
root `Jenkinsfile` and single `booking-ci` job are replaced by
`Jenkinsfile.backend`, `Jenkinsfile.frontend`, `booking-backend-ci`, and
`booking-frontend-ci`.

On an existing server, before the first new app deploy, remove the containers
from the old combined app project:

```bash
cd /srv/booking/src/booking/booking-infra
./scripts/remove-legacy-app.sh
```

That removes only the old `booking-app` project containers. It does not delete
volumes or the database.

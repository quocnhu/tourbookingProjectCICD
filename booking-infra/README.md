# booking-infra

Long-lived infrastructure for the booking application:

- PostgreSQL
- Redis
- nginx (`80` / `443`)
- certbot (Let's Encrypt HTTP-01)
- Jenkins LTS

The application (`backend` + `frontend`) is a separate Compose project in
`../booking-app` and is deployed by Jenkins.

## Topology

```text
Internet :80/:443
   │
   ▼
nginx
   ├── /            → frontend:3000
   ├── /api/        → backend:4000
   ├── /socket.io/  → backend:4000
   ├── /uploads/    → booking_uploads volume
   ├── /.well-known/acme-challenge/ → certbot webroot
   └── /generic-webhook-trigger/    → jenkins:8080

booking-app
   ├── backend  → postgres:5432, redis:6379
   └── frontend
```

Only nginx publishes `80/443`. Jenkins publishes its UI on
`JENKINS_BIND_IP:JENKINS_PORT` (LAN-only by default). This scaffold uses
`8082` because `testenv` already uses `8081` on this host.

Do not run the `testenv` nginx and booking nginx on the same host at the same
time: both bind `80/443`. Stop the `testenv` stack first if you are replacing
it with this deployment.

## Repository layout

This project is intended to be one central Git repository:

```text
booking/
├── Jenkinsfile
├── backend/
├── frontend/
├── booking-infra/
├── booking-app/
└── secrets/          # gitignored, created on the server
```

`testenv/` must stay out of that repository. It is already listed in the root
`.gitignore`.

## Server layout

```text
/srv/booking/
├── src/
│   └── booking/             # clone of the central repository
│       ├── Jenkinsfile
│       ├── backend/
│       ├── frontend/
│       ├── booking-infra/
│       ├── booking-app/      # also the runtime app directory (Jenkins-writable)
│       └── secrets/          # monorepo-level secrets tree (gitignored)
```

Update these paths in `booking-infra/.env`:

```env
BOOKING_APP_SOURCE_DIR=/srv/booking/src/booking/booking-app
BOOKING_DEPLOY_DIR=/srv/booking/src/booking/booking-app
```

`BOOKING_DEPLOY_DIR` must stay next to `secrets/`, because `booking-app`
Compose uses `../secrets/backend`.

## Preparing the central repository

If `backend/` and `frontend/` still have their own `.git` directories, remove
them before committing the parent folder. Otherwise Git treats them as embedded
repositories and does not push their files.

```bash
cd "booking project"
rm -rf backend/.git frontend/.git

# testenv is a separate repo and must not be committed here
grep -qxF 'testenv/' .gitignore || echo 'testenv/' >> .gitignore

git init -b main
git add .
git commit -m "Initial booking deployment"
git remote add origin https://github.com/<owner>/<repo>.git
git push -u origin main
```

The existing backend/frontend histories remain on their old GitHub repositories.
This new repository is the deployment monorepo.

## Prerequisites

- Docker Engine + Compose plugin on the host.
- DNS `A` records for `APP_DOMAIN` and `WWW_DOMAIN` pointing at the host.
- Ports `80` and `443` reachable from the internet for certbot HTTP-01.
- The central repository (`GITHUB_REPO_URL`) containing `backend/`, `frontend/`,
  `booking-infra/`, `booking-app/`, and the monorepo-level `secrets/` tree.
- `secrets/backend/app.env` and
  `secrets/backend/google-service-account.json` created on the server
  inside the clone before the first app deploy.

If the host is not publicly reachable, certbot HTTP-01 will not work; the nginx
self-signed certificate remains in use.

## First deployment

```bash
cd /srv/booking/src/booking/booking-infra
cp .env.example .env
chmod 600 .env
# edit .env: domain, certbot email, repo URL, paths

umask 077
install -d -m 700 ../secrets ../secrets/booking-infra ../secrets/backend ../secrets/frontend
# create the required infra secret files (replace the placeholders):
printf '%s' '<postgres-password>' > ../secrets/booking-infra/postgres_password
printf '%s' '<redis-password>' > ../secrets/booking-infra/redis_password
printf '%s' '<jenkins-admin-password>' > ../secrets/booking-infra/jenkins_admin_password
printf '%s' '<webhook-token>' > ../secrets/booking-infra/booking_webhook_token
printf '%s' '<seed-admin-password>' > ../secrets/booking-infra/seed_admin_password
printf '%s' '<dockerhub-pat>' > ../secrets/booking-infra/dockerhub_token
chmod 600 ../secrets/booking-infra/*
# optional: GitHub token for create-github-webhook.sh
# printf '%s' '<github-token>' > ../secrets/booking-infra/github_token

cd ../booking-app
cp .env.example ../secrets/backend/app.env
chmod 600 ../secrets/backend/app.env
# fill the production app environment
install -m 600 /path/to/google-service-account.json ../secrets/backend/google-service-account.json

cd ../booking-infra
./scripts/deploy-infra.sh
```

`deploy-infra.sh`:

- creates `booking_net` and all volumes,
- syncs `booking-app/` into `BOOKING_DEPLOY_DIR` when it is a different path,
- builds nginx and Jenkins,
- starts the stack.

nginx initially serves a self-signed certificate; certbot obtains the real
certificate and nginx reloads automatically.

Check:

```bash
docker compose ps
docker compose logs -f nginx certbot
```

## Docker secrets

Secret files are the source of truth; `booking-infra/.env` contains only
non-secret configuration:

```text
secrets/
├── booking-infra/
│   ├── postgres_password
│   ├── redis_password
│   ├── jenkins_admin_password
│   ├── booking_webhook_token
│   ├── dockerhub_token
│   ├── seed_admin_password
│   └── github_token          # optional, used only by create-github-webhook.sh
├── backend/
│   ├── app.env
│   └── google-service-account.json
└── frontend/                 # no runtime secrets
```

Compose resolves the secret files relative to each Compose file:

- `booking-infra/compose.yaml` → `../secrets/booking-infra/...`
- `booking-app/compose.yaml` → `../secrets/backend/...`

`scripts/deploy-infra.sh` keeps existing files and ensures mode `600`. For a
first bootstrap it can also write a missing infra file from the matching
environment variable (`POSTGRES_PASSWORD`, `REDIS_PASSWORD`, etc.), but the
preferred source is the `secrets/` tree.

Compose mounts them as Docker secrets under `/run/secrets/`:

- PostgreSQL uses `POSTGRES_PASSWORD_FILE`.
- Redis reads the password inside its startup command.
- The Jenkins entrypoint exports the Jenkins admin password, webhook token,
  and Docker Hub token before starting Jenkins.
- `db-init` reads the PostgreSQL and seed-admin passwords directly.

The `secrets/` tree is gitignored. The passwords/tokens should not be passed to
containers as normal environment variables.

The app stack receives its full environment through the `app_env` Docker
secret at `../secrets/backend/app.env` (relative to `booking-app`). Keep the
PostgreSQL and Redis passwords in that file in sync with
`secrets/booking-infra/`.

## Health and startup order

- PostgreSQL and Redis have healthchecks.
- nginx has an HTTP healthcheck.
- certbot depends on nginx being healthy.
- Jenkins depends on PostgreSQL, Redis, and nginx being healthy.
- The app backend has an HTTP healthcheck through the public company-profile
  endpoint; the frontend has an HTTP healthcheck and depends on the backend.
- The app stack (`booking-app`) is separate; Jenkins deploys it after infra is
  healthy.

nginx does not depend on the app containers because they live in a different
Compose project. It resolves `backend` and `frontend` at request time.

## Prisma first-time seed

Seeding is fully owned by `booking-infra`; it does not use the backend or
frontend containers.

```bash
./scripts/seed-db.sh
```

`seed-db.sh`:

1. Builds a dedicated `booking-db-init:local` image from
   `booking-infra/db-init` plus `backend/prisma` (schema, migrations, seed).
2. Starts PostgreSQL and waits for `pg_isready`.
3. Runs the one-off `db-init` Compose profile service.

The service executes:

```text
npx prisma migrate deploy
npx prisma db seed
```

It uses Docker secrets for the PostgreSQL password and the seed admin password,
and writes generated tour images into the `booking_uploads` volume.

Seed admin values come from:

```env
SEED_ADMIN_EMAIL=admin@booking.local
```

The password is stored in
`secrets/booking-infra/seed_admin_password` and is read by both the
`db-init` seed and the backend `seed.ts` path.

### Master data seed (`db-init/prisma`)

`booking-infra` owns the first-time master-data seed. The files are overlaid on
top of `backend/prisma` by `scripts/seed-db.sh`:

```text
booking-infra/db-init/prisma/
├── seed-data.json     # snapshot exported from the reference PostgreSQL DB
└── seed-infra.ts      # idempotent Prisma seed
```

It seeds:

- 49 permissions, 8 roles and their role-permission mappings;
- 18 users (with roles, provider/hotel links, guide/driver profiles);
- 4 transportation providers and 20 vehicles;
- 1 hotel and 49 hotel pickup coordinates;
- 7 tour categories, 24 tours, 48 type prices, 3 private pax prices, 172
  itinerary rows and 42 category links;
- 9 system settings and the company profile;
- transport-provider tour prices (`RoutePrice`), generated from each tour's
  `adultPrice` (see below).

The seed is safe to re-run: master rows are upserted, role permissions and
tour child rows are refreshed from the snapshot, and bookings/assignments are
never touched.

> **Production note:** the snapshot contains demo users. Local accounts are
> created with `demo123`; the admin uses the password in
> `secrets/booking-infra/seed_admin_password`. Change or deactivate the
> demo accounts after the first deployment. Password hashes from the reference
> database are never copied.

### Fake transportation tour prices

The reference database has no `RoutePrice` rows, so the seed creates a complete
price list for every seeded provider × vehicle × tour:

```text
price = tour.adultPrice × seatFactor × providerFactor × tourTypeFactor
```

- `seatFactor`: 7 seats `1.25`, 12 `1.5`, 16 `1.8`, 29 `2.5`, 45 `3.2`
- `providerFactor`: An Phu `0.92`, Hanoi Travel `1.0`, Mekong Express `1.08`
- `tourTypeFactor`: private tour `1.15`, group tour `1.0`
- Company Fleet is always `0` VND (in-house transport).
- Prices are rounded to the nearest `10,000` VND.

The formula lives in `db-init/prisma/seed-infra.ts` (`fakeRoutePrice`).

### Updating the snapshot

`seed-data.json` was exported from the reference database (local container
`auth_postgres`, database `booking_project`).
To refresh it, point a Prisma client at that database and re-export the same
tables (permissions, roles, users, providers, vehicles, hotels, coordinates,
tour categories, tours, type prices, private pax prices, itineraries,
departures, galleries, company profile and system settings). Do not commit
password hashes: the seed creates local users with `demo123` and the admin
with the password from
`secrets/booking-infra/seed_admin_password`.

## Jenkins

Create/update the `booking-ci` job:

```bash
./scripts/create-jenkins-job.sh
```

Run it once to activate the webhook trigger:

```bash
./scripts/trigger-jenkins.sh
```

Configure the GitHub webhook on the central repository:

```bash
# token read from ../secrets/booking-infra/github_token (or GITHUB_TOKEN)
./scripts/create-github-webhook.sh
./scripts/create-github-webhook.sh --dry-run
```

Webhook URL:

```text
https://quocnhu.online/generic-webhook-trigger/invoke?token=<secrets/booking-infra/booking_webhook_token>
```

The job is a standard **Pipeline script from SCM** job pointing at the root
`Jenkinsfile`. The Jenkins entrypoint reads
`secrets/booking-infra/booking_webhook_token` and
exports it as `BOOKING_WEBHOOK_TOKEN`; the Jenkinsfile uses that to configure
the Generic Webhook Trigger. The token is never committed to Git.

nginx only proxies `/generic-webhook-trigger/`. The native GitHub-plugin path
`/github-webhook/` is disabled with a `404`, because this pipeline uses the
Generic Webhook Trigger plugin instead.

For a private GitHub repository, create a Jenkins credential and set
`GITHUB_CREDENTIALS_ID` in `.env` before running `create-jenkins-job.sh`.

The pipeline:

1. Checks out `GITHUB_REPO_URL` (backend, frontend, booking-infra, booking-app).
2. Builds `backend` and `frontend` images (`latest` + `build-<N>`).
3. Pushes them to Docker Hub.
4. Syncs `booking-app/compose.yaml` into `BOOKING_DEPLOY_DIR`.
5. Runs `prisma migrate deploy`.
6. Recreates only `backend` and `frontend`.
7. Runs an internal nginx/API smoke test.

It never recreates PostgreSQL, Redis, nginx, certbot, or Jenkins.

### Images and retention

There is no root `Dockerfile`. The pipeline uses:

```text
backend/Dockerfile
frontend/Dockerfile
```

It builds both images as `latest` and `build-<N>`, but deploys `build-<N>` — not
`latest`. The mutable `latest` tag is only a convenience alias.

The retention stage keeps the newest `KEEP_IMAGE_VERSIONS` build tags locally and
on Docker Hub (default `3`), plus the `latest` tag. To enable Docker Hub cleanup,
create a Docker Hub personal access token with **Read, Write, Delete** scope and
write it to the secret file:

```bash
printf '%s' '<dockerhub-pat>' > "../secrets/booking-infra/dockerhub_token"
chmod 600 "../secrets/booking-infra/dockerhub_token"
```

`KEEP_IMAGE_VERSIONS` remains in `booking-infra/.env`:

```env
KEEP_IMAGE_VERSIONS=3
```

The Jenkins pipeline requires
`secrets/booking-infra/dockerhub_token` for `docker push`. If it is empty,
pushing fails with a clear error. Remote tag retention is skipped when the
token is unavailable; local old images are still pruned. The host Docker config
is no longer mounted into Jenkins.

The root `Jenkinsfile` declares the Docker Hub user/repository names in its
`environment` block. To bind a Jenkins credential instead of the
`secrets/booking-infra/dockerhub_token` secret, create a Secret text
credential with ID
`dockerhub-token` and uncomment:

```groovy
DOCKERHUB_TOKEN = credentials('dockerhub-token')
```

The GitHub repository URL and SCM credentials are configured on the Jenkins job
by `create-jenkins-job.sh`; a Jenkinsfile cannot configure the SCM that fetches
itself.

Jenkins mounts only the runtime app directory read-write. The source checkout is
the Jenkins workspace, so `docker compose` inside Jenkins uses the host app
directory for the actual deployment.

The checkout uses the Jenkins Git step. If the repository is private, add
Jenkins Git credentials and set `credentialsId` on that step.

Rollback is manual: rerun the deploy with a previous image tag, for example
`BACKEND_IMAGE=nquocnhu95it/booking-backend:build-42` and
`FRONTEND_IMAGE=nquocnhu95it/booking-frontend:build-42`, then run
`docker compose up -d --no-deps backend frontend` in the app directory.

## Backups

```bash
./scripts/backup-db.sh
./scripts/restore-db.sh backups/booking_project-YYYYmmdd-HHMMSS.dump
```

Test a restore before trusting the backup. Uploaded files live in the
`booking_uploads` volume and need a separate backup (or S3/Supabase).

## Updating infrastructure

```bash
cd /srv/booking/src/booking/booking-infra
git pull
./scripts/deploy-infra.sh
```

Do not run `docker compose down -v`: it deletes PostgreSQL, Redis, uploads,
certificates, and Jenkins data.

## Security

- Keep `booking-infra/.env` and the `secrets/` tree at mode `600` for files.
- Keep the `secrets/` root and its subdirectories at mode `700`.
- Jenkins runs as UID `1000` inside its container. Make sure it can read
  `$BOOKING_DEPLOY_DIR` and `secrets/backend` (on a host whose user is
  not UID 1000, use `chown 1000:1000` or an ACL).
- Jenkins has the host Docker socket and is therefore root-equivalent; keep it
  LAN-only or behind a VPN.
- Docker Hub authentication comes from
  `secrets/booking-infra/dockerhub_token`, not from a mounted host
  `~/.docker/config.json`.
- The webhook token is the only application-level protection on the public
  webhook path. nginx adds POST-only enforcement, `30r/m` rate limiting, a
  `5m` body limit, and disables access logging there so the token is not
  written to nginx logs. Put Cloudflare WAF/rate limiting in front as well.
- nginx sends `X-Content-Type-Options`, `X-Frame-Options`,
  `Referrer-Policy`, and `Permissions-Policy` headers, and disables
  `server_tokens`.
- Change the default `admin/admin123` database credentials before exposing this
  host to untrusted users.

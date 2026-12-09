# booking-app

Application-only Compose project. Jenkins owns this stack and recreates only
`backend` and `frontend`; infrastructure is defined in `../booking-infra`.

## Services

- `backend` — NestJS, internal `:4000`
- `frontend` — Next.js, internal `:3000`

Both join the external `booking_net` network and use the external
`booking_uploads` volume created by `booking-infra`.

## Required files on the server

```text
/srv/booking/src/booking/booking-app/
├── compose.yaml
└── (no local secrets/ directory)

/srv/booking/src/booking/secrets/backend/
├── app.env
└── google-service-account.json
```

`compose.yaml` is synced from this repo by Jenkins. App secrets are host-managed
in the monorepo-level `secrets/` tree and never committed.

`secrets/backend/app.env` is the Docker secret used by the backend.

## Environment

Copy `booking-app/.env.example` to `../secrets/backend/app.env` and fill the
real values. The deployment-specific values are already set for
`quocnhu.online`:

```env
DATABASE_URL=postgresql://admin:<postgres-password>@postgres:5432/booking_project
REDIS_URL=redis://:<redis-password>@redis:6379
BASE_URL=https://quocnhu.online
FRONTEND_URL=https://quocnhu.online
CORS_ORIGINS=https://quocnhu.online,https://www.quocnhu.online
COOKIE_SECURE=true
COOKIE_SAME_SITE=lax
UPLOAD_ROOT=/app/uploads
PUBLIC_UPLOADS_BASE=https://quocnhu.online/uploads
GOOGLE_APPLICATION_CREDENTIALS=/app/secrets/google-service-account.json
```

`JWT_SECRET` and `REFRESH_SECRET` must be strong random values. The backend
refuses to start in production if they contain `change-me`.

## Google OAuth redirects

Add both URLs to the Google OAuth client:

```text
https://quocnhu.online/api/auth/google/callback
https://quocnhu.online/api/gmail/callback
```

## Google credentials

Place the service-account JSON used by Gmail Pub/Sub here:

```bash
install -m 600 /path/to/google-service-account.json \
  ../secrets/backend/google-service-account.json
```

The Compose file mounts `../secrets/backend` read-only at `/app/secrets`.

## Manual commands

```bash
cd /srv/booking/src/booking/booking-app

docker compose -f compose.yaml pull backend frontend
docker compose -f compose.yaml run --rm --no-deps backend \
  node -r dotenv/config -e \
  "const {execFileSync}=require('child_process');execFileSync('npx',['prisma','migrate','deploy'],{stdio:'inherit'});"
docker compose -f compose.yaml up -d --no-deps --wait backend frontend
docker compose -f compose.yaml ps
```

First-time database seeding is handled separately by `booking-infra`:

```bash
cd ../booking-infra
./scripts/seed-db.sh
```

The backend receives its production environment through `DOTENV_CONFIG_PATH`
and the `app_env` Docker secret, instead of an `env_file`.

## Notes

- The frontend container receives `API_URL=http://backend:4000/api` so
  server-side page fetches stay inside `booking_net`. Browser-side calls use
  the baked public `NEXT_PUBLIC_API_URL`.
- `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_SOCKET_URL`, `NEXT_PUBLIC_SITE_URL` and
  `NEXT_PUBLIC_GOOGLE_CLIENT_ID` are **build-time** values. Changing the domain
  requires rebuilding and redeploying the frontend image.
- Uploaded files live in the `booking_uploads` volume and are served by nginx
  at `/uploads/`.
- Never run `docker compose down -v` here: it deletes the uploads volume.

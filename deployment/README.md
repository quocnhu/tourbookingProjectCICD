# deployment

Application-only runtime folder. It replaces the old `booking-app/` folder.

One Jenkins pipeline (`application/Jenkinsfile`, job `booking-app-ci`) builds
and deploys both services using these Compose files:

| Compose file | Service |
|---|---|
| `compose.backend.yaml` | `backend` |
| `compose.frontend.yaml` | `frontend` |

Infrastructure (PostgreSQL, Redis, nginx, certbot, db-init, Jenkins) lives in
`../booking-infra/`. Both app stacks join the external `booking_net` network and
use the external `booking_uploads` volume created by the infra stack.

## Runtime secrets

There is no `secrets/` folder in Git. Jenkins creates the runtime secret files
from credentials:

```text
<srv secrets dir>/backend/app.env
<srv secrets dir>/backend/google-service-account.json
```

The default directory is `../secrets` (sibling of this folder). Override it with
`BOOKING_SECRETS_DIR`.

`app.env` is mounted as the `app_env` Docker secret and read through
`DOTENV_CONFIG_PATH`. The Google service-account JSON is mounted read-only at
`/app/secrets/google-service-account.json`.

## Non-secret configuration

Non-secret values (`NODE_ENV`, `TZ`, ports, `API_URL`, healthchecks, image
names) are declared directly in the Compose files. Only credentials stay
outside Git.

## Local check

The local development servers do not use these Compose files:

```bash
cd ../application/backend
npm run start:dev

cd ../application/frontend
npm run dev
```

To run the containers locally, the infra stack must already be up
(`../booking-infra`) and the runtime secret files must exist.

```bash
cd deployment
cp .env.example .env
# create ../secrets/backend/app.env and google-service-account.json
docker compose -f compose.backend.yaml config
docker compose -f compose.frontend.yaml config
docker compose -f compose.backend.yaml pull backend
docker compose -f compose.frontend.yaml pull frontend
docker compose -f compose.backend.yaml up -d --no-deps backend
docker compose -f compose.frontend.yaml up -d --no-deps frontend
```

Do not run `docker compose down -v`; it deletes PostgreSQL, Redis, uploads,
certificates, and Jenkins data.

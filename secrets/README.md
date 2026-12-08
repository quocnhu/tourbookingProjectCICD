# Secrets

This directory is gitignored. It is the single monorepo-level secrets root.

```text
secrets/
├── booking-infra/
│   ├── postgres_password
│   ├── redis_password
│   ├── jenkins_admin_password
│   ├── booking_webhook_token
│   ├── dockerhub_token
│   ├── seed_admin_password
│   └── github_token          # optional
├── backend/
│   ├── app.env
│   └── google-service-account.json
└── frontend/                 # no runtime secrets
```

Directories must be mode `700`; files must be mode `600`.

`SECRETS_ROOT` in `booking-infra/.env` must point to this directory with an
absolute path. The infra stack and the app stack both read from here.

Frontend `NEXT_PUBLIC_*` values are public build-time configuration, not secrets.

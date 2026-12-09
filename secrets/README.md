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

No `SECRETS_ROOT` variable is needed. Both stacks resolve this directory as
`../secrets` relative to their compose files. Keep `BOOKING_DEPLOY_DIR`
(for example `.../booking-app`) next to this directory so the Jenkins mount
`${BOOKING_DEPLOY_DIR}/../secrets` resolves correctly.

Frontend `NEXT_PUBLIC_*` values are public build-time configuration, not secrets.

#!/usr/bin/env bash
set -euo pipefail
umask 077

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [ ! -f .env ]; then
  echo "booking-infra/.env not found. Copy .env.example and fill it first." >&2
  exit 1
fi

set -a
# shellcheck disable=SC1091
. ./.env
set +a

: "${BOOKING_DEPLOY_DIR:?BOOKING_DEPLOY_DIR is required}"
: "${BOOKING_APP_SOURCE_DIR:?BOOKING_APP_SOURCE_DIR is required}"
: "${SECRETS_ROOT:?SECRETS_ROOT is required}"

case "$SECRETS_ROOT" in
  /*) ;;
  *)
    echo "SECRETS_ROOT must be an absolute path." >&2
    exit 1
    ;;
esac

INFRA_SECRETS="$SECRETS_ROOT/booking-infra"
install -d -m 700 "$SECRETS_ROOT" "$INFRA_SECRETS" "$SECRETS_ROOT/backend" "$SECRETS_ROOT/frontend"
chmod 700 "$SECRETS_ROOT" "$INFRA_SECRETS" "$SECRETS_ROOT/backend" "$SECRETS_ROOT/frontend"

write_secret() {
  local name="$1"
  local value="$2"
  printf '%s' "$value" > "$INFRA_SECRETS/$name"
  chmod 600 "$INFRA_SECRETS/$name"
}

# Existing secret files are the source of truth. The matching environment
# variable is only a first-time bootstrap fallback so .env can stay non-secret.
ensure_secret() {
  local name="$1"
  local env_var="$2"
  local requirement="${3:-required}"
  local file="$INFRA_SECRETS/$name"

  if [ -s "$file" ] && grep -q '[^[:space:]]' "$file"; then
    chmod 600 "$file"
    echo "Using existing $file"
    return 0
  fi

  local value="${!env_var:-}"
  if [ -n "$value" ]; then
    write_secret "$name" "$value"
    echo "Wrote $file from $env_var"
    return 0
  fi

  if [ "$requirement" = "required" ]; then
    echo "Missing required secret: $file" >&2
    echo "Create the file with mode 600, or export $env_var for the first bootstrap." >&2
    exit 1
  fi

  : > "$file"
  chmod 600 "$file"
  echo "Optional secret is empty: $file" >&2
}

ensure_secret postgres_password POSTGRES_PASSWORD
ensure_secret redis_password REDIS_PASSWORD
ensure_secret jenkins_admin_password JENKINS_ADMIN_PASSWORD
ensure_secret booking_webhook_token BOOKING_WEBHOOK_TOKEN
ensure_secret seed_admin_password SEED_ADMIN_PASSWORD
ensure_secret dockerhub_token DOCKERHUB_TOKEN optional
ensure_secret github_token GITHUB_TOKEN optional

chmod 600 "$INFRA_SECRETS"/* 2>/dev/null || true

mkdir -p "$BOOKING_DEPLOY_DIR" backups

if [ "$BOOKING_APP_SOURCE_DIR" != "$BOOKING_DEPLOY_DIR" ]; then
  install -m 644 "$BOOKING_APP_SOURCE_DIR/compose.yaml" "$BOOKING_DEPLOY_DIR/compose.yaml"
  install -m 644 "$BOOKING_APP_SOURCE_DIR/.env.example" "$BOOKING_DEPLOY_DIR/.env.example"
  install -m 644 "$BOOKING_APP_SOURCE_DIR/README.md" "$BOOKING_DEPLOY_DIR/README.md"
fi

# The runtime app directory needs the absolute secrets root for Compose.
printf 'SECRETS_ROOT=%s\n' "$SECRETS_ROOT" > "$BOOKING_DEPLOY_DIR/.env"
chmod 600 "$BOOKING_DEPLOY_DIR/.env"

if [ ! -f "$SECRETS_ROOT/backend/app.env" ]; then
  echo "WARNING: $SECRETS_ROOT/backend/app.env is missing." >&2
  echo "         Create it before the first app deploy." >&2
fi
if [ ! -f "$SECRETS_ROOT/backend/google-service-account.json" ]; then
  echo "WARNING: $SECRETS_ROOT/backend/google-service-account.json is missing." >&2
  echo "         Create it before the first app deploy." >&2
fi

docker compose config --quiet

docker compose pull postgres redis certbot
docker compose build --pull nginx jenkins
docker compose up -d --wait --wait-timeout 300

docker compose ps
echo
echo "Infrastructure is up."
echo "Jenkins: ${JENKINS_BASE_URL:-http://127.0.0.1:8082/}"
echo "Next: create the Jenkins job with ./scripts/create-jenkins-job.sh"

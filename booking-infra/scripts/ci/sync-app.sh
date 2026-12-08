#!/usr/bin/env bash
set -euo pipefail

ROOT="${WORKSPACE:-$(pwd)}"
: "${BOOKING_DEPLOY_DIR:?BOOKING_DEPLOY_DIR is required}"
: "${SECRETS_ROOT:?SECRETS_ROOT is required}"

SOURCE="$ROOT/booking-app"
if [ ! -f "$SOURCE/compose.yaml" ]; then
  echo "ERROR: $SOURCE/compose.yaml not found in the checkout." >&2
  exit 1
fi

mkdir -p "$BOOKING_DEPLOY_DIR"

if [ "$SOURCE" != "$BOOKING_DEPLOY_DIR" ]; then
  install -m 644 "$SOURCE/compose.yaml" "$BOOKING_DEPLOY_DIR/compose.yaml"
  install -m 644 "$SOURCE/.env.example" "$BOOKING_DEPLOY_DIR/.env.example"
  install -m 644 "$SOURCE/README.md" "$BOOKING_DEPLOY_DIR/README.md"
fi

if [ ! -f "$SECRETS_ROOT/backend/app.env" ]; then
  echo "ERROR: $SECRETS_ROOT/backend/app.env is missing." >&2
  echo "Create it on the server before the first deploy." >&2
  exit 1
fi

if [ ! -f "$SECRETS_ROOT/backend/google-service-account.json" ]; then
  echo "ERROR: $SECRETS_ROOT/backend/google-service-account.json is missing." >&2
  exit 1
fi

printf 'SECRETS_ROOT=%s\n' "$SECRETS_ROOT" > "$BOOKING_DEPLOY_DIR/.env"
chmod 600 "$BOOKING_DEPLOY_DIR/.env"

echo "Synced booking-app deployment files to $BOOKING_DEPLOY_DIR"

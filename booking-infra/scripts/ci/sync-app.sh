#!/usr/bin/env bash
set -euo pipefail

ROOT="${WORKSPACE:-$(pwd)}"
: "${BOOKING_DEPLOY_DIR:?BOOKING_DEPLOY_DIR is required}"
APP_SECRETS="$BOOKING_DEPLOY_DIR/../secrets/backend"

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

if [ ! -f "$APP_SECRETS/app.env" ]; then
  echo "ERROR: $APP_SECRETS/app.env is missing." >&2
  echo "Create it on the server before the first deploy." >&2
  exit 1
fi

if [ ! -f "$APP_SECRETS/google-service-account.json" ]; then
  echo "ERROR: $APP_SECRETS/google-service-account.json is missing." >&2
  exit 1
fi

echo "Synced booking-app deployment files to $BOOKING_DEPLOY_DIR"

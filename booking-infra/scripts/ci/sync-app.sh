#!/usr/bin/env bash
set -euo pipefail

ROOT="${WORKSPACE:-$(pwd)}"
: "${BOOKING_DEPLOY_DIR:?BOOKING_DEPLOY_DIR is required}"

SOURCE="$ROOT/deployment"
if [ ! -f "$SOURCE/compose.backend.yaml" ] || [ ! -f "$SOURCE/compose.frontend.yaml" ]; then
  echo "ERROR: deployment compose files not found in $SOURCE" >&2
  exit 1
fi

mkdir -p "$BOOKING_DEPLOY_DIR"

if [ "$SOURCE" != "$BOOKING_DEPLOY_DIR" ]; then
  install -m 644 "$SOURCE/compose.backend.yaml" "$BOOKING_DEPLOY_DIR/compose.backend.yaml"
  install -m 644 "$SOURCE/compose.frontend.yaml" "$BOOKING_DEPLOY_DIR/compose.frontend.yaml"
  install -m 644 "$SOURCE/.env.example" "$BOOKING_DEPLOY_DIR/.env.example"
  install -m 644 "$SOURCE/README.md" "$BOOKING_DEPLOY_DIR/README.md"
fi

echo "Synced deployment files to $BOOKING_DEPLOY_DIR"

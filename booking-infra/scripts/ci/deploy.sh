#!/usr/bin/env bash
set -euo pipefail

: "${BOOKING_DEPLOY_DIR:?BOOKING_DEPLOY_DIR is required}"
: "${DOCKERHUB_USER:?DOCKERHUB_USER is required}"

VERSION="${VERSION:-build-${BUILD_NUMBER:-local}}"
BACKEND_REPO="${DOCKERHUB_BACKEND_REPO:-booking-backend}"
FRONTEND_REPO="${DOCKERHUB_FRONTEND_REPO:-booking-frontend}"
export BACKEND_IMAGE="$DOCKERHUB_USER/$BACKEND_REPO:$VERSION"
export FRONTEND_IMAGE="$DOCKERHUB_USER/$FRONTEND_REPO:$VERSION"

cd "$BOOKING_DEPLOY_DIR"

docker compose -f compose.yaml config --quiet

echo "Deploying backend/frontend at $VERSION"
docker compose -f compose.yaml pull backend frontend
docker compose -f compose.yaml up -d --no-deps --wait --wait-timeout 300 backend frontend
docker compose -f compose.yaml ps

#!/usr/bin/env bash
set -euo pipefail

SERVICE="${1:-}"
: "${BOOKING_DEPLOY_DIR:?BOOKING_DEPLOY_DIR is required}"
: "${DOCKERHUB_USER:?DOCKERHUB_USER is required}"

VERSION="${VERSION:-build-${BUILD_NUMBER:-local}}"
BACKEND_REPO="${DOCKERHUB_BACKEND_REPO:-booking-backend}"
FRONTEND_REPO="${DOCKERHUB_FRONTEND_REPO:-booking-frontend}"
export BACKEND_IMAGE="$DOCKERHUB_USER/$BACKEND_REPO:$VERSION"
export FRONTEND_IMAGE="$DOCKERHUB_USER/$FRONTEND_REPO:$VERSION"

case "$SERVICE" in
  backend)
    COMPOSE_FILE="compose.backend.yaml"
    SERVICE_NAME="backend"
    ;;
  frontend)
    COMPOSE_FILE="compose.frontend.yaml"
    SERVICE_NAME="frontend"
    ;;
  *)
    echo "Usage: $0 backend|frontend" >&2
    exit 1
    ;;
esac

cd "$BOOKING_DEPLOY_DIR"

docker compose -f "$COMPOSE_FILE" config --quiet

echo "Deploying $SERVICE_NAME at $VERSION"
docker compose -f "$COMPOSE_FILE" pull "$SERVICE_NAME"
docker compose -f "$COMPOSE_FILE" up -d --no-deps --wait --wait-timeout 300 "$SERVICE_NAME"
docker compose -f "$COMPOSE_FILE" ps

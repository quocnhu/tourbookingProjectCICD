#!/usr/bin/env bash
set -euo pipefail

: "${DOCKERHUB_USER:?DOCKERHUB_USER is required}"

VERSION="${VERSION:-build-${BUILD_NUMBER:-local}}"
BACKEND_REPO="${DOCKERHUB_BACKEND_REPO:-booking-backend}"
FRONTEND_REPO="${DOCKERHUB_FRONTEND_REPO:-booking-frontend}"
BACKEND_IMAGE="$DOCKERHUB_USER/$BACKEND_REPO"
FRONTEND_IMAGE="$DOCKERHUB_USER/$FRONTEND_REPO"

: "${DOCKERHUB_TOKEN:?DOCKERHUB_TOKEN is required ($SECRETS_ROOT/booking-infra/dockerhub_token)}"
printf '%s' "$DOCKERHUB_TOKEN" | docker login -u "$DOCKERHUB_USER" --password-stdin

docker push "$BACKEND_IMAGE:latest"
docker push "$BACKEND_IMAGE:$VERSION"
docker push "$FRONTEND_IMAGE:latest"
docker push "$FRONTEND_IMAGE:$VERSION"

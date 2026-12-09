#!/usr/bin/env bash
set -euo pipefail

INFRA_DIR="${BOOKING_INFRA_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
cd "$INFRA_DIR"

echo "Updating infrastructure services (Jenkins is not recreated by CI)"
docker compose pull postgres redis certbot
docker compose up -d --wait --wait-timeout 300 postgres redis nginx certbot
docker compose ps

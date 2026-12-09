#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

set -a
# shellcheck disable=SC1091
. ./.env
set +a

JENKINS_ADMIN_PASSWORD_FILE="$ROOT/../secrets/booking-infra/jenkins_admin_password"
JENKINS_ADMIN_PASSWORD="${JENKINS_ADMIN_PASSWORD:-}"
if [ -s "$JENKINS_ADMIN_PASSWORD_FILE" ]; then
  JENKINS_ADMIN_PASSWORD="$(cat "$JENKINS_ADMIN_PASSWORD_FILE")"
fi
: "${JENKINS_ADMIN_PASSWORD:?jenkins admin password is missing ($JENKINS_ADMIN_PASSWORD_FILE)}"

docker compose exec -T \
  -e JENKINS_ADMIN_ID="${JENKINS_ADMIN_ID:-admin}" \
  -e JENKINS_ADMIN_PASSWORD="$JENKINS_ADMIN_PASSWORD" \
  jenkins sh -c '
    set -eu
    [ -f /tmp/jenkins-cli.jar ] || curl -fsS http://127.0.0.1:8080/jnlpJars/jenkins-cli.jar -o /tmp/jenkins-cli.jar
    [ -f /tmp/jenkins-cli-auth ] || printf "%s\n" "$JENKINS_ADMIN_ID:$JENKINS_ADMIN_PASSWORD" > /tmp/jenkins-cli-auth
    chmod 600 /tmp/jenkins-cli-auth
    java -jar /tmp/jenkins-cli.jar -s http://127.0.0.1:8080/ \
      -auth @/tmp/jenkins-cli-auth -http build booking-ci
  '

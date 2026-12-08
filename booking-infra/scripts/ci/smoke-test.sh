#!/usr/bin/env bash
set -euo pipefail

: "${APP_DOMAIN:?APP_DOMAIN is required}"

NGINX_IP="$(getent hosts nginx | awk '{print $1; exit}')"
if [ -z "$NGINX_IP" ]; then
  echo "ERROR: could not resolve the nginx container on booking_net" >&2
  exit 1
fi

CURL=(curl -kfsS --max-time 30 --resolve "${APP_DOMAIN}:443:${NGINX_IP}")

"${CURL[@]}" "https://${APP_DOMAIN}/.well-known/health" | grep -q ok
"${CURL[@]}" "https://${APP_DOMAIN}/" >/dev/null
"${CURL[@]}" "https://${APP_DOMAIN}/api/company-profile/public" >/dev/null

echo "Smoke test passed for ${APP_DOMAIN}"

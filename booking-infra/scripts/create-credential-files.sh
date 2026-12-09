#!/usr/bin/env bash
set -euo pipefail
umask 077

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CRED_DIR="${CREDENTIALS_DIR:-$ROOT/credentials}"

install -d -m 700 "$CRED_DIR"

write_if_missing() {
  local file="$1"
  local content="$2"

  if [ -e "$file" ]; then
    echo "Keeping existing $file"
    return 0
  fi

  printf '%s' "$content" > "$file"
  chmod 600 "$file"
  echo "Created $file"
}

# Jenkins Secret text credentials
write_if_missing "$CRED_DIR/dockerhub-token.txt" "CHANGE_ME"
write_if_missing "$CRED_DIR/booking-webhook-token.txt" "CHANGE_ME"
write_if_missing "$CRED_DIR/booking-postgres-password.txt" "CHANGE_ME"
write_if_missing "$CRED_DIR/booking-redis-password.txt" "CHANGE_ME"
write_if_missing "$CRED_DIR/booking-jenkins-admin-password.txt" "CHANGE_ME"
write_if_missing "$CRED_DIR/booking-seed-admin-password.txt" "CHANGE_ME"

# Jenkins Secret file: backend app.env
if [ ! -e "$CRED_DIR/booking-backend-env.txt" ]; then
  TEMPLATE="$ROOT/../application/backend/.env.production.example"
  if [ -f "$TEMPLATE" ]; then
    install -m 600 "$TEMPLATE" "$CRED_DIR/booking-backend-env.txt"
    echo "Created $CRED_DIR/booking-backend-env.txt from .env.production.example"
  else
    printf 'CHANGE_ME\n' > "$CRED_DIR/booking-backend-env.txt"
    chmod 600 "$CRED_DIR/booking-backend-env.txt"
    echo "Created $CRED_DIR/booking-backend-env.txt"
  fi
else
  echo "Keeping existing $CRED_DIR/booking-backend-env.txt"
fi

# Jenkins Secret file: Google service-account JSON
write_if_missing "$CRED_DIR/booking-google-service-account.txt" ""

cat > "$CRED_DIR/README.txt" <<'EOF'
Booking Jenkins credential files (LOCAL ONLY)

This folder is gitignored and must never be committed or pushed.

1. Fill each .txt file with the real value.
2. In Jenkins: Manage Jenkins -> Credentials -> System -> Global credentials.
3. Create the matching credential:

   Secret text:
     dockerhub-token.txt                 -> id: dockerhub-token
     booking-webhook-token.txt           -> id: booking-webhook-token
     booking-postgres-password.txt       -> id: booking-postgres-password
     booking-redis-password.txt          -> id: booking-redis-password
     booking-jenkins-admin-password.txt  -> id: booking-jenkins-admin-password
     booking-seed-admin-password.txt     -> id: booking-seed-admin-password

   Secret file:
     booking-backend-env.txt             -> id: booking-backend-env
     booking-google-service-account.txt  -> id: booking-google-service-account

   For the Google file, paste the complete service-account JSON into the .txt
   file before uploading.

4. After uploading, delete this folder:

   rm -rf booking-infra/credentials
EOF
chmod 600 "$CRED_DIR/README.txt"

echo
echo "Credential files are in: $CRED_DIR"
echo "Read $CRED_DIR/README.txt for the Jenkins IDs."
echo "This folder is gitignored; delete it after uploading to Jenkins."

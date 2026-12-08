#!/usr/bin/env bash
set -euo pipefail
umask 077

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [ ! -f .env ]; then
  echo "booking-infra/.env not found" >&2
  exit 1
fi

set -a
# shellcheck disable=SC1091
. ./.env
set +a

: "${GITHUB_REPO_URL:?GITHUB_REPO_URL is required}"

: "${SECRETS_ROOT:?SECRETS_ROOT is required}"
JENKINS_ADMIN_PASSWORD="${JENKINS_ADMIN_PASSWORD:-}"
if [ -s "$SECRETS_ROOT/booking-infra/jenkins_admin_password" ]; then
  JENKINS_ADMIN_PASSWORD="$(cat "$SECRETS_ROOT/booking-infra/jenkins_admin_password")"
fi
: "${JENKINS_ADMIN_PASSWORD:?jenkins admin password is missing ($SECRETS_ROOT/booking-infra/jenkins_admin_password)}"

JOB_NAME="booking-ci"
JOB_XML="/tmp/${JOB_NAME}.xml"
JENKINSFILE="$ROOT/../Jenkinsfile"
JENKINS_ADMIN_ID="${JENKINS_ADMIN_ID:-admin}"
GITHUB_CREDENTIALS_ID="${GITHUB_CREDENTIALS_ID:-}"

if [ ! -f "$JENKINSFILE" ]; then
  echo "Jenkinsfile not found at $JENKINSFILE" >&2
  exit 1
fi

python3 - "$JOB_XML" "$GITHUB_REPO_URL" "$GITHUB_CREDENTIALS_ID" <<'PY'
import sys
from pathlib import Path
from xml.sax.saxutils import escape

job_xml = Path(sys.argv[1])
repo_url = escape(sys.argv[2])
credentials_id = escape(sys.argv[3]) if sys.argv[3] else ""

credentials = (
    f"          <credentialsId>{credentials_id}</credentialsId>\n"
    if credentials_id
    else ""
)

xml = f'''<?xml version='1.1' encoding='UTF-8'?>
<flow-definition plugin="workflow-job">
  <description>Build, push and deploy the booking app (root Jenkinsfile)</description>
  <keepDependencies>false</keepDependencies>
  <properties/>
  <definition class="org.jenkinsci.plugins.workflow.cps.CpsScmFlowDefinition" plugin="workflow-cps">
    <scm class="hudson.plugins.git.GitSCM" plugin="git">
      <configVersion>2</configVersion>
      <userRemoteConfigs>
        <hudson.plugins.git.UserRemoteConfig>
          <url>{repo_url}</url>
{credentials}        </hudson.plugins.git.UserRemoteConfig>
      </userRemoteConfigs>
      <branches>
        <hudson.plugins.git.BranchSpec>
          <name>*/main</name>
        </hudson.plugins.git.BranchSpec>
      </branches>
      <doGenerateSubmoduleConfigurations>false</doGenerateSubmoduleConfigurations>
      <submoduleCfg class="empty-list"/>
      <extensions/>
    </scm>
    <scriptPath>Jenkinsfile</scriptPath>
    <lightweight>true</lightweight>
  </definition>
  <triggers/>
  <disabled>false</disabled>
</flow-definition>
'''
job_xml.write_text(xml)
print(f"wrote {job_xml}")
PY

for _ in $(seq 1 60); do
  if docker compose exec -T jenkins curl -fsS http://127.0.0.1:8080/login >/dev/null 2>&1; then
    break
  fi
  sleep 5
done

docker compose exec -T \
  -e JENKINS_ADMIN_ID="$JENKINS_ADMIN_ID" \
  -e JENKINS_ADMIN_PASSWORD="$JENKINS_ADMIN_PASSWORD" \
  jenkins sh -c '
    set -eu
    [ -f /tmp/jenkins-cli.jar ] || curl -fsS http://127.0.0.1:8080/jnlpJars/jenkins-cli.jar -o /tmp/jenkins-cli.jar
    printf "%s\n" "$JENKINS_ADMIN_ID:$JENKINS_ADMIN_PASSWORD" > /tmp/jenkins-cli-auth
    chmod 600 /tmp/jenkins-cli-auth
  '

if docker compose exec -T -e JOB_NAME="$JOB_NAME" jenkins sh -c '
  java -jar /tmp/jenkins-cli.jar -s http://127.0.0.1:8080/ \
    -auth @/tmp/jenkins-cli-auth -http get-job "$JOB_NAME" >/dev/null 2>&1
'; then
  ACTION="update-job"
else
  ACTION="create-job"
fi

docker compose exec -T -e JOB_NAME="$JOB_NAME" jenkins sh -c "
  java -jar /tmp/jenkins-cli.jar -s http://127.0.0.1:8080/ \
    -auth @/tmp/jenkins-cli-auth -http $ACTION \"\$JOB_NAME\"
" < "$JOB_XML"

rm -f "$JOB_XML"

echo "Jenkins job '$JOB_NAME' is ready (Pipeline script from SCM)."
echo
echo "Run it once to activate the webhook trigger:"
echo "  ./scripts/trigger-jenkins.sh"
echo
echo "GitHub webhook URL:"
echo "  https://${APP_DOMAIN}/generic-webhook-trigger/invoke?token=<BOOKING_WEBHOOK_TOKEN from .env>"
echo "Repository:"
echo "  ${GITHUB_REPO_URL}"
echo
echo "Jenkins URL: ${JENKINS_BASE_URL:-http://127.0.0.1:8082/}"

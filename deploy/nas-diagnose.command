#!/bin/bash
set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

if [ -f "$SCRIPT_DIR/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  source "$SCRIPT_DIR/.env"
  set +a
fi

NAS_USER="${NAS_USER:-admin}"
NAS_HOST="${NAS_HOST:?NAS_HOST is required. Set it in deploy/.env}"
REMOTE="${NAS_REMOTE_PATH:-/volume1/docker/LogseqOpenClawChannel}"
REMOTE_DOCKER="${REMOTE_DOCKER:-/usr/local/bin/docker}"
REMOTE_DOCKER_COMPOSE="${REMOTE_DOCKER_COMPOSE:-/usr/local/bin/docker-compose}"
NAS="$NAS_USER@$NAS_HOST"

echo "==> Diagnose NAS: $NAS"
echo "==> Remote path: $REMOTE"
echo ""

ssh -tt "$NAS" "REMOTE='$REMOTE' REMOTE_DOCKER='$REMOTE_DOCKER' REMOTE_DOCKER_COMPOSE='$REMOTE_DOCKER_COMPOSE' bash -s" <<'REMOTE_SCRIPT'
set +e

echo "==> Basic"
hostname
uname -a
id
echo ""

echo "==> Remote path"
ls -la "$REMOTE"
echo ""

echo "==> Docker versions"
"$REMOTE_DOCKER" --version
"$REMOTE_DOCKER" compose version
"$REMOTE_DOCKER_COMPOSE" --version
echo ""

echo "==> Gateway container"
sudo "$REMOTE_DOCKER" ps -a --filter name=logseq-openclaw-gateway
echo ""

echo "==> Gateway logs"
sudo "$REMOTE_DOCKER" logs --tail=160 logseq-openclaw-gateway
echo ""

echo "==> Port 8791 listeners"
ss -lntp | grep 8791
netstat -an | grep 8791
echo ""

echo "==> Local health from NAS"
curl -sv --connect-timeout 5 http://127.0.0.1:8791/logseq/health
echo ""

echo "==> Compose config"
cd "$REMOTE" && "$REMOTE_DOCKER_COMPOSE" -f docker-compose.gateway.yml config
REMOTE_SCRIPT

echo ""
read -r -p "Press Enter to close this window..."

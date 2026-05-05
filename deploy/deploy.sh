#!/bin/bash
# Deploy Logseq OpenClaw Gateway to NAS.
# Usage:
#   cp deploy/.env.example deploy/.env
#   bash deploy/deploy.sh
#
# On macOS, double-click deploy/deploy.command if SSH needs password input.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
LOCAL="$(cd "$SCRIPT_DIR/.." && pwd)"
PROJ_NAME="$(basename "$LOCAL")"

if [ -f "$SCRIPT_DIR/.env" ]; then
  # shellcheck disable=SC1091
  set -a
  source "$SCRIPT_DIR/.env"
  set +a
fi

NAS_USER="${NAS_USER:-admin}"
NAS_HOST="${NAS_HOST:?NAS_HOST is required. Set it in deploy/.env}"
REMOTE="${NAS_REMOTE_PATH:?NAS_REMOTE_PATH is required. Set it in deploy/.env}"
BRIDGE_TOKEN="${BRIDGE_TOKEN:?BRIDGE_TOKEN is required. Set it in deploy/.env}"
DOCKER_IMAGE="${DOCKER_IMAGE:-logseq-openclaw-gateway:latest}"
REMOTE_DOCKER="${REMOTE_DOCKER:-/usr/local/bin/docker}"
REMOTE_DOCKER_COMPOSE="${REMOTE_DOCKER_COMPOSE:-/usr/local/bin/docker-compose}"

NAS="$NAS_USER@$NAS_HOST"
ARCHIVE="/tmp/logseq-openclaw-channel-gateway.tgz"
REMOTE_ARCHIVE="$REMOTE/logseq-openclaw-channel-gateway.tgz"

echo "==> Deploy target: $NAS:$REMOTE"
echo "==> Gateway URL after deploy: ws://$NAS_HOST:8791/logseq-bridge"
echo ""

echo "==> [0/6] Verify sudo on NAS"
echo "    Enter the NAS admin sudo password if prompted."
ssh -tt "$NAS" "sudo -v"
echo ""

echo "==> [1/6] Ensure remote directory exists"
ssh -tt "$NAS" "sudo mkdir -p '$REMOTE' && sudo chown -R '$NAS_USER:users' '$REMOTE' || sudo chown -R '$NAS_USER' '$REMOTE'"

echo "==> [2/6] Pack project"
rm -f "$ARCHIVE"
COPYFILE_DISABLE=1 tar -czf "$ARCHIVE" \
  -C "$(dirname "$LOCAL")" \
  --exclude "$PROJ_NAME/.git" \
  --exclude "$PROJ_NAME/.DS_Store" \
  --exclude "$PROJ_NAME/.env" \
  --exclude "$PROJ_NAME/.env.local" \
  --exclude "$PROJ_NAME/deploy/.env" \
  --exclude "$PROJ_NAME/node_modules" \
  --exclude "$PROJ_NAME/packages/shared/node_modules" \
  --exclude "$PROJ_NAME/apps/gateway/node_modules" \
  --exclude "$PROJ_NAME/apps/logseq-plugin/node_modules" \
  --exclude "$PROJ_NAME/apps/openclaw-bridge-client/node_modules" \
  --exclude "$PROJ_NAME/dist" \
  --exclude "$PROJ_NAME/packages/shared/dist" \
  --exclude "$PROJ_NAME/apps/gateway/dist" \
  --exclude "$PROJ_NAME/apps/logseq-plugin/dist" \
  --exclude "$PROJ_NAME/apps/openclaw-bridge-client/dist" \
  "$PROJ_NAME"

echo "==> [3/6] Upload archive to NAS"
scp -O "$ARCHIVE" "$NAS:$REMOTE_ARCHIVE"
rm -f "$ARCHIVE"

echo "==> [4/6] Extract on NAS and write runtime .env"
ssh -tt "$NAS" "sudo tar -xzf '$REMOTE_ARCHIVE' --strip-components=1 -C '$REMOTE' && sudo rm -f '$REMOTE_ARCHIVE'"
ssh -tt "$NAS" "cd '$REMOTE' && printf 'BRIDGE_TOKEN=%s\nHOST=0.0.0.0\nPORT=8791\n' '$BRIDGE_TOKEN' | sudo tee .env >/dev/null"

echo "==> [5/6] Build and restart Gateway container"
ssh -tt "$NAS" "sudo '$REMOTE_DOCKER' builder prune -f || true"
ssh -tt "$NAS" "cd '$REMOTE' && sudo env PATH=/usr/local/bin:/usr/bin:/bin DOCKER_BUILDKIT=0 COMPOSE_DOCKER_CLI_BUILD=0 DOCKER_IMAGE='$DOCKER_IMAGE' '$REMOTE_DOCKER_COMPOSE' -f docker-compose.gateway.yml up -d --build"

echo "==> [6/6] Health check"
ssh -tt "$NAS" "curl -fsS http://127.0.0.1:8791/logseq/health || true"

echo ""
echo "✅ Deployed."
echo "Gateway URL:"
echo "  ws://$NAS_HOST:8791/logseq-bridge"
echo ""
echo "Health check from your Mac:"
echo "  curl http://$NAS_HOST:8791/logseq/health"

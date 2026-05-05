#!/bin/bash
set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR/.."

bash "$SCRIPT_DIR/deploy.sh"

echo ""
read -r -p "Press Enter to close this window..."

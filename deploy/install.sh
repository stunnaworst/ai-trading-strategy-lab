#!/usr/bin/env bash
# Idempotent (re)install of the AI Trading Strategy Lab deployment.
# Safe to re-run after an image update (which wipes /etc symlinks and global packages).
set -euo pipefail

PROJECT_DIR="/home/ubuntu/ai-trading-strategy-lab"
SERVICE="ai-trading-lab"
VHOST="ai-trading-lab-demo.conf"

cd "$PROJECT_DIR"

echo "==> Installing npm dependencies"
npm install --omit=dev

echo "==> Linking systemd unit"
sudo ln -sf "$PROJECT_DIR/deploy/${SERVICE}.service" "/etc/systemd/system/${SERVICE}.service"
sudo systemctl daemon-reload
sudo systemctl enable --now "$SERVICE"

echo "==> Linking nginx vhost"
sudo ln -sf "$PROJECT_DIR/deploy/${VHOST}" "/etc/nginx/conf.d/${VHOST}"
sudo nginx -t
sudo systemctl reload nginx

echo "==> Done. Checking health via nginx:"
curl -s -H 'Host: ai-trading-lab-demo.vm.internal' http://localhost/api/health
echo
echo "Public URL: https://ai-trading-lab-demo.abacusai.cloud"

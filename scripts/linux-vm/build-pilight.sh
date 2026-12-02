#!/bin/bash
# Stops PiLight if it's running, then builds the debug app in ~/PiLight.
#   ssh pilight-linux 'bash ~/pilight-vm/build-pilight.sh'
set -euo pipefail
export PATH="$HOME/.local/node/bin:$HOME/.cargo/bin:$PATH"
systemctl --user stop pilight 2>/dev/null || true
pkill -x pilight 2>/dev/null || true
cd ~/PiLight
[ -d node_modules ] || npm ci
npx tauri build --debug --no-bundle
ls -lh target/debug/pilight

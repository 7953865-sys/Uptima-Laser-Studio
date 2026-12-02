#!/bin/bash
# Installs Node.js (newest LTS, from nodejs.org) and Rust (rustup) for this user only; no sudo.
#   ssh pilight-linux 'bash ~/pilight-vm/linux-setup.sh'
set -euo pipefail
if [ ! -x ~/.local/node/bin/node ]; then
  lts=$(curl -fsSL https://nodejs.org/dist/index.json | python3 -c 'import json,sys; print(next(r["version"] for r in json.load(sys.stdin) if r["lts"]))')
  mkdir -p ~/.local/node
  curl -fsSL "https://nodejs.org/dist/$lts/node-$lts-linux-x64.tar.xz" | tar -xJ -C ~/.local/node --strip-components=1
  grep -q '.local/node/bin' ~/.profile || echo 'export PATH="$HOME/.local/node/bin:$PATH"' >> ~/.profile
  echo "Node $lts installed"
fi
if [ ! -x ~/.cargo/bin/cargo ]; then
  curl -fsSL https://sh.rustup.rs | sh -s -- -y --default-toolchain stable --profile minimal
  echo "Rust installed"
fi
export PATH="$HOME/.local/node/bin:$HOME/.cargo/bin:$PATH"
node --version; npm --version; cargo --version

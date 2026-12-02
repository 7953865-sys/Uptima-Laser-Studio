#!/bin/bash
# Run once on a fresh Ubuntu Desktop test VM (26.04 LTS here), with sudo (asks for the VM password):
#   ssh -t pilight-linux 'sudo bash ~/pilight-vm/first-boot.sh'
# Installs the system libraries PiLight needs to build and run (the same as the Linux CI check).
set -euo pipefail
# If the VM's disk was made bigger on the NAS, grow / to fill it (does nothing otherwise)
growpart /dev/vda 2 && resize2fs /dev/vda2 || true
df -h / | tail -1
apt-get update
apt-get install -y build-essential curl git pkg-config libssl-dev \
  libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf libudev-dev libxdo-dev
# USB lasers show up as serial ports owned by the dialout group
usermod -aG dialout "${SUDO_USER:-$USER}"
echo "System libraries installed."

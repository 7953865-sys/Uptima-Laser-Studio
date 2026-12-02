#!/bin/bash
# Starts the debug PiLight on the VM's desktop (the logged-in session), then reports on it.
#   ssh pilight-linux 'bash ~/pilight-vm/run-pilight.sh'
# systemd-run --user picks up the desktop's display settings, so this works from SSH.
systemctl --user stop pilight 2>/dev/null || true
systemd-run --user --unit=pilight --collect ~/PiLight/target/debug/pilight
sleep 8
if pgrep -x pilight >/dev/null; then
  echo "PiLight is running ($(ps -o rss= -C pilight | awk '{printf "%d MB", $1/1024}'))"
else
  echo "PiLight is NOT running"
fi
journalctl --user -u pilight --no-pager -n 20 | grep -iE 'error|warn|panic' || echo "No errors logged."

#!/bin/zsh
# Save a release's Windows and Linux installers on this Mac and attach them to the GitHub release.
#
#   npm run release-vms             copy from the VMs to dist-win/ and dist-linux/, then upload
#   npm run release-vms -- --check  only compare the saved files with the ones on GitHub
#
# Run it after `npm run release`, with this version already built on both VMs (CLAUDE.md ▸ Windows installer, Linux
# packages). Like dist-mac/, both folders are kept out of git and keep every version.
set -euo pipefail
cd "$(dirname "$0")/.."

version=$(node -p 'require("./src-tauri/tauri.conf.json").version')
tag="v$version"
exe="PiLight_${version}_x64-setup.exe"
deb="PiLight_${version}_amd64.deb"
app="PiLight_${version}_amd64.AppImage"
files=("dist-win/$exe" "dist-linux/$deb" "dist-linux/$app")
gh release view "$tag" >/dev/null || { echo "$tag isn't released yet: npm run release first."; exit 1; }

if [[ "${1:-}" != --check ]]; then
  mkdir -p dist-win dist-linux
  scp -q "pilight-win:PiLight/target/release/bundle/nsis/$exe" dist-win/
  scp -q "pilight-linux:PiLight/target/release/bundle/deb/$deb" "pilight-linux:PiLight/target/release/bundle/appimage/$app" dist-linux/
  chmod 644 "dist-win/$exe" "dist-linux/$deb"
  chmod 755 "dist-linux/$app"
  gh release upload "$tag" "${files[@]}"
fi

# the saved files are the ones people download
for f in "dist-mac/PiLight_${version}_universal.dmg" "${files[@]}"; do
  there=$(gh release view "$tag" --json assets --jq ".assets[] | select(.name == \"${f:t}\") | .digest")
  here="sha256:$(shasum -a 256 "$f" | cut -d' ' -f1)"
  [[ "$here" == "$there" ]] || { echo "$f doesn't match the one on GitHub (${there:-missing there})"; exit 1; }
  echo "$f matches $tag"
done

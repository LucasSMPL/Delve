#!/bin/sh
# Builds the app and puts its files in release/<version>/, named after the
# version in src-tauri/Cargo.toml. Cargo insists on 1.0.0; people see 1.0.
#
# With the signing key it also makes the two files that installed copies update
# from. Everything in the folder goes on the GitHub release, tagged v<version>.
set -e
cd "$(dirname "$0")/.."
key=${DELVE_SIGNING_KEY:-$HOME/.tauri/delve.key}
version=$(sed -n 's/^version = "\(.*\)"/\1/p' src-tauri/Cargo.toml | head -1)
short=${version%.0}
arch=$(uname -m | sed 's/arm64/aarch64/')
bundle=src-tauri/target/release/bundle
out=release/$short
mkdir -p "$out"

if [ -f "$key" ]; then
  export TAURI_SIGNING_PRIVATE_KEY="$key" TAURI_SIGNING_PRIVATE_KEY_PASSWORD="${TAURI_SIGNING_PRIVATE_KEY_PASSWORD:-}"
  tauri build --config '{"bundle":{"createUpdaterArtifacts":true}}'
  cp "$bundle/macos/Delve.app.tar.gz" "$out/Delve_${short}_$arch.app.tar.gz"
  cat > "$out/latest.json" <<JSON
{
  "version": "$version",
  "pub_date": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "platforms": {
    "darwin-$arch": {
      "url": "https://github.com/LucasSMPL/Delve/releases/download/v$short/Delve_${short}_$arch.app.tar.gz",
      "signature": "$(cat "$bundle/macos/Delve.app.tar.gz.sig")"
    }
  }
}
JSON
else
  echo "No signing key at $key, so this build can't be used as an update."
  tauri build
fi
cp "$bundle/dmg/Delve_${version}_$arch.dmg" "$out/Delve_${short}_$arch.dmg"
echo "Ready in $out, for a release tagged v$short:"
ls "$out"

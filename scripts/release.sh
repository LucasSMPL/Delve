#!/bin/sh
# Builds the app and puts its DMG in release/, named after the version in
# src-tauri/Cargo.toml. Cargo insists on 1.0.0; people see 1.0.
set -e
cd "$(dirname "$0")/.."
version=$(sed -n 's/^version = "\(.*\)"/\1/p' src-tauri/Cargo.toml | head -1)
tauri build
mkdir -p release
for dmg in src-tauri/target/release/bundle/dmg/Delve_"$version"_*.dmg; do
  arch=${dmg##*_}
  cp "$dmg" "release/Delve_${version%.0}_$arch"
  echo "Ready: release/Delve_${version%.0}_$arch"
done

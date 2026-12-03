#!/bin/sh
# Resolve the userscript version from a release tag.
#
#   (empty)              -> chrome/package.json, e.g. 0.4.36
#   v0.4.36              -> 0.4.36        (formal release)
#   v0.4.36.20261203     -> 0.4.36.20261203 (nightly, base + date)
#   nightly-20261203     -> 0.4.36.20261203 (nightly, base + date)
#   v0.4.36-nightly.20261203 -> 0.4.36.20261203
set -eu
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
base=$(node -e 'process.stdout.write(require(process.argv[1]).version)' "$root/chrome/package.json")
tag=${1:-}
[ -n "$tag" ] || { printf '%s\n' "$base"; exit 0; }
tag=${tag#v}

if printf '%s' "$tag" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
  version=$tag
elif printf '%s' "$tag" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]{8}$'; then
  version=$tag
elif printf '%s' "$tag" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+-nightly\.[0-9]{8}$'; then
  version=${tag%-nightly.*}.${tag##*.}
elif printf '%s' "$tag" | grep -Eq '^nightly-[0-9]{8}$'; then
  version="$base.${tag#nightly-}"
else
  echo "unsupported release tag: $1" >&2
  exit 1
fi
printf '%s\n' "$version"

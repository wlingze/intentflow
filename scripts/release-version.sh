#!/bin/sh
# Resolve the CLI release version from a release tag.
#
#   (empty)                  -> latest formal tag, e.g. v0.4.0 -> 0.4.0
#   v0.4.0                   -> 0.4.0        (formal release)
#   v0.4.0.20261203          -> 0.4.0.20261203 (nightly, base + date)
#   v0.4.0-nightly.20261203  -> 0.4.0.20261203 (nightly, base + date)
#
# 末尾日期段的 tag 是 nightly；release.yml 把它们标为 prerelease，不占 Latest。
set -eu
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
cd "$root"
tag=${1:-}
if [ -z "$tag" ]; then
  # 只取正式 tag：nightly（日期后缀或 -nightly.*）不参与默认版本。
  tag=$(git describe --tags --abbrev=0 --match 'v[0-9]*' \
    --exclude 'v*-nightly.*' \
    --exclude 'v*.[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]' 2>/dev/null || true)
  [ -n "$tag" ] || { echo "no formal release tag found" >&2; exit 1; }
fi
tag=${tag#v}

if printf '%s' "$tag" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
  version=$tag
elif printf '%s' "$tag" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]{8}$'; then
  version=$tag
elif printf '%s' "$tag" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+-nightly\.[0-9]{8}$'; then
  version=${tag%-nightly.*}.${tag##*.}
else
  echo "unsupported release tag: $1" >&2
  exit 1
fi
printf '%s\n' "$version"

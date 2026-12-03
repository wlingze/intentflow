#!/bin/sh
# Verify the built userscript header before a release is published.
#   scripts/assert-userscript.sh FILE EXPECTED_VERSION
set -eu
file=${1:?usage: assert-userscript.sh FILE EXPECTED_VERSION}
expected=${2:?usage: assert-userscript.sh FILE EXPECTED_VERSION}
[ -f "$file" ] || { echo "missing userscript: $file" >&2; exit 1; }
[ "$(head -n 1 "$file")" = '// ==UserScript==' ] || {
  echo "userscript header is missing: $file" >&2
  exit 1
}
version=$(sed -n 's|^// @version[[:space:]]*||p' "$file" | head -n 1)
[ "$version" = "$expected" ] || {
  echo "userscript @version=$version, expected $expected" >&2
  exit 1
}
for key in updateURL downloadURL; do
  grep -Eq "^// @${key}[[:space:]]+https://github[.]com/wlingze/intentflow/releases/download/userscript/intentflow[.]user[.]js$" "$file" || {
    echo "userscript @$key is missing or wrong" >&2
    exit 1
  }
done
for pair in \
  'author wlingze' \
  'homepageURL https://wlingze[.]github[.]io/intentflow/' \
  'supportURL https://github[.]com/wlingze/intentflow/issues' \
  'license Apache-2[.]0'; do
  key=${pair%% *}
  value=${pair#* }
  grep -Eq "^// @${key}[[:space:]]+${value}$" "$file" || {
    echo "userscript @$key is missing or wrong" >&2
    exit 1
  }
done
echo "userscript ok: @version $version, @author wlingze"

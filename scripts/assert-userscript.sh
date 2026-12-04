#!/bin/sh
# Verify the built userscript header before a release is published.
#   scripts/assert-userscript.sh FILE EXPECTED_VERSION [PUBLISHED_FILE]
#
# 传 PUBLISHED_FILE 时额外校验发布的单调性：新版本不能低于线上版本；版本相同
# 时字节必须完全一致。否则已安装的脚本收不到更新（版本没变），或者线上内容
# 被静默替换（同样的版本、不同的字节）。
set -eu
file=${1:?usage: assert-userscript.sh FILE EXPECTED_VERSION [PUBLISHED_FILE]}
expected=${2:?usage: assert-userscript.sh FILE EXPECTED_VERSION [PUBLISHED_FILE]}
published=${3:-}
[ -f "$file" ] || { echo "missing userscript: $file" >&2; exit 1; }
[ "$(head -n 1 "$file")" = '// ==UserScript==' ] || {
  echo "userscript header is missing: $file" >&2
  exit 1
}
version_of() {
  sed -n 's|^// @version[[:space:]]*||p' "$1" | head -n 1
}
version=$(version_of "$file")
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

# 数字段比较，缺省段按 0：0.4.9 < 0.4.10 < 0.4.10.3。
version_at_least() {
  awk -v a="$1" -v b="$2" 'BEGIN {
    na = split(a, x, "."); nb = split(b, y, ".")
    n = (na > nb) ? na : nb
    for (i = 1; i <= n; i++) {
      av = (i <= na) ? x[i] + 0 : 0
      bv = (i <= nb) ? y[i] + 0 : 0
      if (av > bv) exit 0
      if (av < bv) exit 1
    }
    exit 0
  }'
}

if [ -n "$published" ] && [ -f "$published" ]; then
  before=$(version_of "$published")
  [ -n "$before" ] || { echo "published userscript has no @version: $published" >&2; exit 1; }
  version_at_least "$version" "$before" || {
    echo "userscript @version=$version is older than the published $before" >&2
    exit 1
  }
  if [ "$version" = "$before" ] && ! cmp -s "$file" "$published"; then
    echo "userscript @version=$version differs from the published copy; bump the version" >&2
    exit 1
  fi
fi

echo "userscript ok: @version $version, @author wlingze"

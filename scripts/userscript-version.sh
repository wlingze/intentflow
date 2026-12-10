#!/bin/sh
# Pick the userscript version for a rolling publish.
#   scripts/userscript-version.sh BASE RUN_NUMBER [PUBLISHED_FILE]
#
# 版本下限有两个：CI 构建号与线上已发布版本。本地构建也会用更大的 patch 发布
# 同一个滚动 release，只看构建号会算出旧版本；发布守卫随后以「同版本不同字节」
# 或「版本回退」拒绝构建。这里取两者中较大的一个，保证已安装的副本能收到更新。
set -eu
usage='usage: userscript-version.sh BASE RUN_NUMBER [PUBLISHED_FILE]'
base=${1:?$usage}
run=${2:?$usage}
published=${3:-}
printf '%s\n' "$base" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || {
  echo "invalid base version: $base" >&2
  exit 1
}
case "$run" in
  '' | *[!0-9]*) echo "invalid run number: $run" >&2; exit 1 ;;
esac
candidate="${base}.${run}"
[ -n "$published" ] || {
  echo "$candidate"
  exit 0
}
[ -f "$published" ] || { echo "missing published userscript: $published" >&2; exit 1; }
before=$(sed -n 's|^// @version[[:space:]]*||p' "$published" | head -n 1)
[ -n "$before" ] || { echo "published userscript has no @version: $published" >&2; exit 1; }

# 数字段比较，缺省段按 0：0.4.9 < 0.4.10 < 0.4.10.3。
version_gt() {
  awk -v a="$1" -v b="$2" 'BEGIN {
    na = split(a, x, "."); nb = split(b, y, ".")
    n = (na > nb) ? na : nb
    for (i = 1; i <= n; i++) {
      av = (i <= na) ? x[i] + 0 : 0
      bv = (i <= nb) ? y[i] + 0 : 0
      if (av > bv) exit 0
      if (av < bv) exit 1
    }
    exit 1
  }'
}

if version_gt "$candidate" "$before"; then
  echo "$candidate"
  exit 0
fi
case "$before" in
  "$base".*)
    patch=${before#"$base".}
    case "$patch" in
      '' | *[!0-9]*) echo "unsupported published version: $before" >&2; exit 1 ;;
    esac
    echo "${base}.$((patch + 1))"
    ;;
  *)
    echo "published userscript $before is newer than base $base; bump chrome/package.json" >&2
    exit 1
    ;;
esac

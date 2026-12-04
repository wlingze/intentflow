#!/bin/sh
# Cover the release guard in scripts/assert-userscript.sh.
#   scripts/test-assert-userscript.sh
set -eu
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
assert="$root/scripts/assert-userscript.sh"
tmp=$(mktemp -d "${TMPDIR:-/tmp}/assert-userscript.XXXXXX")
cleanup() {
  for f in "$tmp"/*; do [ ! -e "$f" ] || unlink "$f"; done
  rmdir "$tmp"
}
trap cleanup EXIT

write_script() {
  # write_script FILE VERSION [BODY]
  {
    printf '// ==UserScript==\n'
    printf '// @name         intentflow PR review\n'
    printf '// @version      %s\n' "$2"
    printf '// @author       wlingze\n'
    printf '// @homepageURL  https://wlingze.github.io/intentflow/\n'
    printf '// @supportURL   https://github.com/wlingze/intentflow/issues\n'
    printf '// @license      Apache-2.0\n'
    printf '// @updateURL    https://github.com/wlingze/intentflow/releases/download/userscript/intentflow.user.js\n'
    printf '// @downloadURL  https://github.com/wlingze/intentflow/releases/download/userscript/intentflow.user.js\n'
    printf '// ==/UserScript==\n'
    printf '%s\n' "${3:-console.log('intentflow')}"
  } > "$1"
}

pass() {
  printf 'ok   %s\n' "$1"
}
fail() {
  printf 'FAIL %s\n' "$1" >&2
  exit 1
}

write_script "$tmp/current.user.js" 0.4.41.7

# 没有线上副本：首次发布必须通过。
sh "$assert" "$tmp/current.user.js" 0.4.41.7 >/dev/null || fail 'first publish'
pass 'first publish'

# 线上更旧：允许发布。
write_script "$tmp/older.user.js" 0.4.41.6
sh "$assert" "$tmp/current.user.js" 0.4.41.7 "$tmp/older.user.js" >/dev/null || fail 'newer than published'
pass 'newer than published'

# 版本相同、字节相同：允许重跑。
sh "$assert" "$tmp/current.user.js" 0.4.41.7 "$tmp/current.user.js" >/dev/null || fail 'idempotent rerun'
pass 'idempotent rerun'

# 版本相同、字节不同：拒绝静默替换。
write_script "$tmp/changed.user.js" 0.4.41.7 "console.log('changed')"
if sh "$assert" "$tmp/changed.user.js" 0.4.41.7 "$tmp/current.user.js" >/dev/null 2>&1; then
  fail 'same version with different bytes must fail'
fi
pass 'same version with different bytes is rejected'

# 线上更新：拒绝回退。
write_script "$tmp/newer.user.js" 0.4.41.8
if sh "$assert" "$tmp/current.user.js" 0.4.41.7 "$tmp/newer.user.js" >/dev/null 2>&1; then
  fail 'older than published must fail'
fi
pass 'older than published is rejected'

# 期望版本不符。
if sh "$assert" "$tmp/current.user.js" 0.4.42 >/dev/null 2>&1; then
  fail 'version mismatch must fail'
fi
pass 'version mismatch is rejected'

# 缺少 UserScript 头。
printf 'console.log(1)\n' > "$tmp/noheader.user.js"
if sh "$assert" "$tmp/noheader.user.js" 0.4.41.7 >/dev/null 2>&1; then
  fail 'missing header must fail'
fi
pass 'missing header is rejected'

# 数字段比较：0.4.9 < 0.4.10，缺省段按 0。
write_script "$tmp/bump.user.js" 0.4.10
write_script "$tmp/published-bump.user.js" 0.4.9
sh "$assert" "$tmp/bump.user.js" 0.4.10 "$tmp/published-bump.user.js" >/dev/null || fail 'numeric segment ordering'
pass 'numeric segment ordering'

echo 'all assert-userscript cases passed'

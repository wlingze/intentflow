#!/bin/sh
# Cover the release guards in scripts/assert-userscript.sh and
# scripts/userscript-version.sh.
#   scripts/test-assert-userscript.sh
set -eu
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
assert="$root/scripts/assert-userscript.sh"
version_script="$root/scripts/userscript-version.sh"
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

# 版本选择：构建号是下限，线上已发布版本是另一个下限。
expect_version() {
  # expect_version LABEL EXPECTED [ARGS...]
  label=$1 expected=$2
  shift 2
  got=$(sh "$version_script" "$@") || fail "$label"
  [ "$got" = "$expected" ] || fail "$label: got $got, want $expected"
  pass "$label"
}

expect_version 'version follows the run number' 0.4.41.13 0.4.41 13
write_script "$tmp/published-run-lower.user.js" 0.4.41.9
expect_version 'higher run number wins over a lower published patch' 0.4.41.13 0.4.41 13 "$tmp/published-run-lower.user.js"
write_script "$tmp/published-same.user.js" 0.4.41.13
expect_version 'version bumps when run number matches the published patch' 0.4.41.14 0.4.41 13 "$tmp/published-same.user.js"
write_script "$tmp/published-ahead.user.js" 0.4.41.20
expect_version 'version follows an ahead published patch' 0.4.41.21 0.4.41 13 "$tmp/published-ahead.user.js"
write_script "$tmp/published-old-base.user.js" 0.4.40.99
expect_version 'older published base does not raise the version' 0.4.41.13 0.4.41 13 "$tmp/published-old-base.user.js"

write_script "$tmp/published-new-base.user.js" 0.4.42.1
if sh "$version_script" 0.4.41 13 "$tmp/published-new-base.user.js" >/dev/null 2>&1; then
  fail 'newer published base must require a package bump'
fi
pass 'newer published base requires a package bump'

printf 'console.log(1)\n' > "$tmp/noversion.user.js"
if sh "$version_script" 0.4.41 13 "$tmp/noversion.user.js" >/dev/null 2>&1; then
  fail 'published copy without @version must fail'
fi
pass 'published copy without @version is rejected'

if sh "$version_script" 0.4 13 >/dev/null 2>&1; then
  fail 'base without three segments must fail'
fi
pass 'base without three segments is rejected'

# 选出的版本必须能通过发布守卫。
bumped=$(sh "$version_script" 0.4.41 13 "$tmp/published-same.user.js")
write_script "$tmp/bumped.user.js" "$bumped"
sh "$assert" "$tmp/bumped.user.js" "$bumped" "$tmp/published-same.user.js" >/dev/null || fail 'selected version passes the release guard'
pass 'selected version passes the release guard'

echo 'all assert-userscript cases passed'

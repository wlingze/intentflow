/**
 * 版本号比较。只比较数字段，缺省段按 0，因此：
 *   0.4.9 < 0.4.10
 *   0.4.36 < 0.4.36.20261203 < 0.4.37
 * 允许 `v` 前缀、prerelease 与 build 元数据：它们不参与比较，
 * 但 nightly 构建号会被当成额外的数字段，顺序仍然正确。
 */
export function compareVersions(left: string, right: string): number {
  const a = segments(left);
  const b = segments(right);
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index++) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference > 0 ? 1 : -1;
  }
  return 0;
}

export function isNewer(latest: string, current: string): boolean {
  return compareVersions(latest, current) > 0;
}

/** 规范成纯数字点号版本；无法解析时返回空串。 */
export function normalizeVersion(value: string): string {
  const parts = segments(value);
  return parts.length ? parts.join('.') : '';
}

function segments(value: string): number[] {
  const clean = String(value ?? '').trim().replace(/^v/i, '');
  // 只取主干：0.4.36-nightly.1 → 0.4.36；0.4.36+abc → 0.4.36。
  const main = clean.split(/[-+]/, 1)[0] ?? '';
  if (!main) return [];
  return main
    .split('.')
    .map((part) => Number.parseInt(part, 10))
    .filter((part) => Number.isFinite(part));
}

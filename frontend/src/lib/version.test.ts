import { describe, expect, it } from 'vitest';
import { compareVersions, isNewer, normalizeVersion } from './version';

describe('compareVersions', () => {
  it('orders numeric segments, not strings', () => {
    expect(compareVersions('0.4.10', '0.4.9')).toBe(1);
    expect(compareVersions('0.4.9', '0.4.10')).toBe(-1);
    expect(compareVersions('0.10.0', '0.9.99')).toBe(1);
  });

  it('treats a missing segment as zero', () => {
    expect(compareVersions('0.4.36.0', '0.4.36')).toBe(0);
    expect(compareVersions('0.4.36.20261203', '0.4.36')).toBe(1);
    expect(compareVersions('0.4.37', '0.4.36.20261203')).toBe(1);
  });

  it('accepts a v prefix and build metadata', () => {
    expect(compareVersions('v0.4.36', '0.4.36')).toBe(0);
    expect(compareVersions('0.4.36+abc', '0.4.36')).toBe(0);
  });

  it('compares the main part of a nightly tag', () => {
    expect(compareVersions('0.4.36-nightly.20261203', '0.4.36')).toBe(0);
  });

  it('treats empty and unparsable input as zero', () => {
    expect(compareVersions('', '0.0.0')).toBe(0);
    expect(compareVersions(undefined as unknown as string, '0.0.0')).toBe(0);
  });
});

describe('isNewer', () => {
  it('reports a real upgrade only', () => {
    expect(isNewer('0.4.37', '0.4.36')).toBe(true);
    expect(isNewer('0.4.36', '0.4.36')).toBe(false);
    expect(isNewer('0.4.35', '0.4.36')).toBe(false);
    expect(isNewer('0.4.36.20261203', '0.4.36')).toBe(true);
    expect(isNewer('0.4.9', '0.4.10')).toBe(false);
  });
});

describe('normalizeVersion', () => {
  it('strips the v prefix and prerelease suffix', () => {
    expect(normalizeVersion('v0.4.36-nightly.20261203')).toBe('0.4.36');
    expect(normalizeVersion(' 0.4.10 ')).toBe('0.4.10');
  });

  it('returns an empty string for empty input', () => {
    expect(normalizeVersion('')).toBe('');
    expect(normalizeVersion(undefined as unknown as string)).toBe('');
  });
});

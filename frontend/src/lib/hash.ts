// cyrb53: stable, fast string hash. Only used to detect whether a reviewed
// mark still points at the same diff content; it is not a security hash.
export function hashText(input: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let index = 0; index < input.length; index++) {
    const code = input.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

export function fileDigest(path: string, before: string, after: string): string {
  return hashText(`${path}\u0000${before}\u0000${after}`);
}

// 原生 Web Crypto 在浏览器线程池计算，长文件不会占住主线程。
export async function fileDigestAsync(path: string, before: string, after: string): Promise<string> {
  const input = `${path}\u0000${before}\u0000${after}`;
  if (globalThis.crypto?.subtle) {
    const bytes = new TextEncoder().encode(input);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  }
  return fileDigest(path, before, after);
}

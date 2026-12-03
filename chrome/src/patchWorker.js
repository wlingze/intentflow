import { parsePatch } from './patch.js';

self.onmessage = (event) => {
  const { id, diff } = event.data || {};
  try {
    const parsed = parsePatch(diff);
    self.postMessage({ id, files: parsed.files });
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
};

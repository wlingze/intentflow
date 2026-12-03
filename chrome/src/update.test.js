import assert from 'node:assert/strict';
import test from 'node:test';
import { UPDATE_URL, fetchLatestVersion, parseVersion } from './update.js';

const HEADER = `// ==UserScript==
// @name         intentflow PR review
// @version      0.4.36
// @description  demo
// ==/UserScript==
`;

test('parseVersion reads the header version', () => {
  assert.equal(parseVersion(HEADER), '0.4.36');
  assert.equal(parseVersion('// @version   0.4.36.20261203\n'), '0.4.36.20261203');
});

test('parseVersion returns an empty string without a version', () => {
  assert.equal(parseVersion(''), '');
  assert.equal(parseVersion('// @name intentflow\n'), '');
  assert.equal(parseVersion(undefined), '');
});

test('the update URL is the stable release asset', () => {
  assert.equal(UPDATE_URL, 'https://github.com/wlingze/intentflow/releases/download/userscript/intentflow.user.js');
});

test('fetchLatestVersion returns the parsed version', async () => {
  const version = await fetchLatestVersion({
    gm: (options) => {
      assert.equal(options.url, UPDATE_URL);
      assert.match(options.headers.Range, /^bytes=0-4095$/);
      options.onload({ status: 200, responseText: HEADER });
      return { abort() {} };
    },
  });
  assert.equal(version, '0.4.36');
});

test('fetchLatestVersion rejects on HTTP errors', async () => {
  await assert.rejects(fetchLatestVersion({
    gm: (options) => {
      options.onload({ status: 404, responseText: 'not found' });
      return { abort() {} };
    },
  }), /HTTP 404/);
});

test('fetchLatestVersion rejects without the GM API', async () => {
  await assert.rejects(fetchLatestVersion({ gm: undefined }), /GM 请求不可用/);
});

test('fetchLatestVersion resolves null when the header has no version', async () => {
  const version = await fetchLatestVersion({
    gm: (options) => {
      options.onload({ status: 200, responseText: '// @name intentflow\n' });
      return { abort() {} };
    },
  });
  assert.equal(version, null);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPayload, buildPreviewPayload } from './payload.js';

const files = [
  { path: 'a.txt', status: 'modified', before: 'a\n', after: 'b\n' },
  { path: 'b.txt', status: 'added', before: '', after: 'new\n' },
];
const meta = {
  repository: 'github.com/o/r', branch: 'pull/7', before: 'main', after: 'feat',
  baseRef: 's1', headRef: 's2', title: 'Demo',
  comparisonKey: 'github.com/o/r#7:s1:s2',
};

test('preview and loaded payloads share one comparison id', async () => {
  const preview = buildPreviewPayload(files.map((file) => ({ ...file, before: '', after: '' })), meta);
  const loaded = await buildPayload(files, meta);
  assert.equal(preview.payload.session.context.comparison_id, loaded.payload.session.context.comparison_id);
  assert.match(preview.payload.session.context.comparison_id, /^[0-9a-f]{24}$/);
  // 预览是同步的：点击时就能拿到完整 payload 形状。
  assert.equal(preview.payload.code.files.length, 2);
  assert.equal(preview.revisions.revisions[0].files, 2);
  assert.equal(loaded.payload.code.files[0].partial, true);
  assert.equal(preview.payload.code.files[0].partial, true);
});

test('UTF-8 file paths survive payload assembly and JSON round-trip', async () => {
  const path = 'src/目录/éclair-🚦.yak';
  const payload = await buildPayload([{ path, status: 'modified', before: '旧\n', after: '新\n' }], meta);
  const decoded = JSON.parse(JSON.stringify(payload));
  assert.equal(decoded.payload.code.files.length, 1);
  assert.equal(decoded.payload.code.files[0].path, path);
  assert.equal(decoded.payload.code.files[0].after, '新\n');
});

test('without a comparison key the id still follows the content', async () => {
  const first = await buildPayload(files, { ...meta, comparisonKey: '' });
  const second = await buildPayload(files, { ...meta, comparisonKey: '' });
  assert.equal(first.payload.session.context.comparison_id, second.payload.session.context.comparison_id);
  const changed = await buildPayload([{ ...files[0], after: 'c\n' }], { ...meta, comparisonKey: '' });
  assert.notEqual(first.payload.session.context.comparison_id, changed.payload.session.context.comparison_id);
});

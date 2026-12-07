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

test('without a comparison key the id still follows the content', async () => {
  const first = await buildPayload(files, { ...meta, comparisonKey: '' });
  const second = await buildPayload(files, { ...meta, comparisonKey: '' });
  assert.equal(first.payload.session.context.comparison_id, second.payload.session.context.comparison_id);
  const changed = await buildPayload([{ ...files[0], after: 'c\n' }], { ...meta, comparisonKey: '' });
  assert.notEqual(first.payload.session.context.comparison_id, changed.payload.session.context.comparison_id);
});

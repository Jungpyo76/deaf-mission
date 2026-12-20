import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBulkFiles, BULK_MAX_IMG, BULK_MAX_N } from '../../js/files.js';

const f = (name, type, size = 1000) => ({ name, type, size });

test('사진 일괄 등록: 유형·크기 검사', () => {
  const { ok, bad } = checkBulkFiles([
    f('a.jpg', 'image/jpeg'), f('b.png', 'image/png'), f('c.json', 'application/json'),
    f('d.heic', ''), f('e.pdf', 'application/pdf'), f('f.svg', 'image/svg+xml'),
    f('big.jpg', 'image/jpeg', BULK_MAX_IMG + 1), f('zero.jpg', 'image/jpeg', 0),
  ]);
  assert.deepEqual(ok.map((x) => x.name), ['a.jpg', 'b.png', 'c.json', 'd.heic']);
  assert.deepEqual(bad.map((x) => x.name), ['e.pdf', 'f.svg', 'big.jpg', 'zero.jpg']);
  assert.ok(bad.every((b) => b.why));
});

test('사진 일괄 등록: 개수 제한', () => {
  const many = Array.from({ length: BULK_MAX_N + 3 }, (_, i) => f(`${i}.jpg`, 'image/jpeg'));
  const { ok, bad } = checkBulkFiles(many);
  assert.equal(ok.length, BULK_MAX_N);
  assert.equal(bad.length, 3);
});

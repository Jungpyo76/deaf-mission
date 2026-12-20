import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeBackup, readBackup, previewImport, writesFor, same } from '../../js/backup.js';

const cur = {
  members: [{ id: 'm1', name: '가상1' }, { id: 'm2', name: '가상2' }],
  attendance: [{ id: 'a1', date: '2026-12-13', service: '주일 말씀', present: ['m1'] }],
};

test('v2 백업: 버전·개수 포함, 권한·토큰·이력 제외', () => {
  const b = makeBackup({ ...cur, allowed: [{ id: 'x' }], pushSubs: [{ id: 't' }], audit: [{ id: 'z' }] }, new Date('2026-12-20T00:00:00Z'));
  assert.equal(b.schemaVersion, 2);
  assert.equal(b.counts.members, 2);
  assert.equal(b.data.allowed, undefined);
  assert.equal(b.data.pushSubs, undefined);
  assert.equal(b.data.audit, undefined);
  const r = readBackup(JSON.parse(JSON.stringify(b)));
  assert.deepEqual(r.errors, []);
  assert.equal(r.data.members.length, 2);
});

test('예전(v1) 백업도 읽음, 권한 정보는 무시', () => {
  const r = readBackup({ app: 'deaf-mission', exportedAt: 'x', members: [{ id: 'm1', name: 'a' }], allowed: [{ id: 'q' }] });
  assert.equal(r.version, 1);
  assert.deepEqual(r.errors, []);
  assert.equal(r.data.allowed, undefined);
  assert.deepEqual(r.ignored, ['allowed']);
});

test('T08: 잘못된 파일 거부', () => {
  assert.ok(readBackup(null).errors.length);
  assert.ok(readBackup([]).errors.length);
  assert.ok(readBackup({ app: 'other', members: [] }).errors.length);
  assert.ok(readBackup({ schemaVersion: 9, data: { members: [] } }).errors.length);
  assert.ok(readBackup({ schemaVersion: 2, counts: { members: 3 }, data: { members: [{ id: 'a', name: 'x' }] } }).errors.length, '개수 불일치');
  assert.ok(readBackup({ members: 'x' }).errors.length);
});

test('T08: 미리보기 — 추가/같음/충돌/오류 분류, 기본은 충돌 건너뜀', () => {
  const data = {
    members: [
      { id: 'm1', name: '가상1' }, // 같음
      { name: '가상2', id: 'm2', phone: '000' }, // 충돌
      { id: 'm3', name: '가상3' }, // 추가
      { id: 'm3', name: '중복' }, // 파일 안 중복
      { name: 'ID 없음' }, // 오류
      { id: 'a/b', name: '나쁜 ID' }, // 오류
      { id: 'm9' }, // 이름 없음
    ],
    attendance: [{ id: 'a2', date: '2026/12/20', service: 'x' }, { id: 'a3', date: '2026-12-20', service: '주일 말씀', present: ['zz'] }],
  };
  const p = previewImport(data, cur);
  assert.deepEqual(p.summary.members, { add: 1, same: 1, conflict: 1, error: 4 });
  assert.deepEqual(p.summary.attendance, { add: 1, same: 0, conflict: 0, error: 1 });
  assert.equal(p.warnings.length, 1);
  assert.deepEqual(writesFor(p).map((w) => w.id), ['m3', 'a3']);
  assert.deepEqual(writesFor(p, { overwrite: true }).map((w) => w.id), ['m2', 'm3', 'a3']);
});

test('같은 백업을 두 번 가져와도(재실행) 새로 쓸 것 없음', () => {
  const b = makeBackup(cur);
  const p = previewImport(readBackup(b).data, cur);
  assert.equal(writesFor(p, { overwrite: true }).length, 0);
  assert.ok(same({ a: 1, b: [1, { c: 2, d: 3 }] }, { b: [1, { d: 3, c: 2 }], a: 1 }));
});

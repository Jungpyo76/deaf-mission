import { test } from 'node:test';
import assert from 'node:assert/strict';
import { serviceKey, sessionId, findSession, mergeAttendance, duplicateReport } from '../../js/attendance.js';

test('예배 이름이 바뀌어도 같은 키', () => {
  assert.equal(serviceKey('주일 말씀'), serviceKey('주일예배'));
  assert.equal(serviceKey('오후 교제'), serviceKey('오후예배'));
  assert.equal(sessionId('2026-12-20', '주일 말씀'), '2026-12-20_sun');
  assert.ok(!serviceKey('새/예배').includes('/'));
});

test('세션 찾기: 고정 ID 우선, 없으면 가장 오래된 예전 문서', () => {
  const recs = [
    { id: 'rB', date: '2026-12-13', service: '주일예배', createdAt: 5 },
    { id: 'rA', date: '2026-12-13', service: '주일 말씀', createdAt: 1 },
    { id: 'rC', date: '2026-12-13', service: '오후 교제' },
  ];
  let s = findSession(recs, '2026-12-13', '주일 말씀');
  assert.equal(s.id, 'rA');
  assert.deepEqual(s.dups.map((d) => d.id), ['rB']);
  s = findSession([...recs, { id: '2026-12-13_sun', date: '2026-12-13', service: '주일 말씀', createdAt: 9 }], '2026-12-13', '주일 말씀');
  assert.equal(s.id, '2026-12-13_sun');
  s = findSession(recs, '2026-12-20', '주일 말씀');
  assert.equal(s.id, '2026-12-20_sun');
  assert.equal(s.primary, null);
  assert.equal(findSession([{ id: 'd', date: '2026-12-27', service: '기타', deleted: true }], '2026-12-27', '기타').primary, null);
});

test('T03: 두 담당자가 서로 다른 성도를 체크 → 둘 다 반영', () => {
  const base = { present: ['a'], guests: 0, note: '' };
  const server = { present: ['a', 'b'], guests: 0, note: '' }; // 다른 사람이 b 추가
  const r = mergeAttendance(server, base, { present: ['a', 'c'], guests: 0, note: '' });
  assert.deepEqual(r.next.present.sort(), ['a', 'b', 'c']);
  assert.equal(r.othersChanged, 1);
  assert.equal(r.conflicts.length, 0);
});

test('T03: 체크 해제도 변경분만 반영', () => {
  const base = { present: ['a', 'b'] };
  const server = { present: ['a', 'b', 'd'] };
  const r = mergeAttendance(server, base, { present: ['b'] });
  assert.deepEqual(r.next.present.sort(), ['b', 'd']);
});

test('T04: 첫 저장 경쟁 — 서버에 이미 다른 사람 기록이 있으면 합침', () => {
  const r1 = mergeAttendance(null, null, { present: ['a'], guests: 2, note: '' });
  assert.deepEqual(r1.next, { present: ['a'], guests: 2, note: '' });
  const r2 = mergeAttendance(r1.next, null, { present: ['b'], guests: 0, note: '' });
  assert.deepEqual(r2.next.present.sort(), ['a', 'b']);
  assert.equal(r2.next.guests, 2); // 나는 방문자 수를 안 바꿈
});

test('T05: 방문자 수·메모를 둘 다 다르게 바꾸면 충돌, 선택에 따라 처리', () => {
  const base = { present: [], guests: 1, note: '가' };
  const server = { present: [], guests: 3, note: '나' };
  const mine = { present: [], guests: 2, note: '가' };
  let r = mergeAttendance(server, base, mine);
  assert.deepEqual(r.conflicts.map((c) => c.field), ['guests']);
  assert.equal(r.next.guests, 3);
  assert.equal(r.next.note, '나');
  r = mergeAttendance(server, base, mine, { guests: 'mine' });
  assert.equal(r.conflicts.length, 0);
  assert.equal(r.next.guests, 2);
  r = mergeAttendance({ ...server, guests: 2 }, base, mine);
  assert.equal(r.conflicts.length, 0, '같은 값으로 바꾼 것은 충돌 아님');
});

test('삭제된 서버 기록은 빈 기록으로 보고 내 값으로 새로 씀', () => {
  const r = mergeAttendance({ present: ['x'], deleted: true }, { present: ['x'] }, { present: ['x', 'y'] });
  assert.deepEqual(r.next.present, ['y']);
});

test('중복 보고서: 같은 날·같은 예배(예전 이름 포함)만, 자동 처리 없음', () => {
  const rep = duplicateReport([
    { id: 'r1', date: '2026-12-13', service: '주일예배', present: ['a', 'b'] },
    { id: 'r2', date: '2026-12-13', service: '주일 말씀', present: ['b', 'c'] },
    { id: 'r3', date: '2026-12-13', service: '오후 교제', present: [] },
    { id: 'r4', date: '2026-12-06', service: '주일 말씀', present: [], deleted: true },
    { id: 'r5', date: '2026-12-06', service: '주일 말씀', present: [] },
  ]);
  assert.equal(rep.length, 1);
  assert.equal(rep[0].docs.length, 2);
  assert.equal(rep[0].union, 3);
});

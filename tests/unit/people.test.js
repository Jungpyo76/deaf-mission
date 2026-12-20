import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitNames, labelOf, resolveOne, resolveMany, displayNames, isMine, doubleBooked, linkReport, readiness } from '../../js/people.js';

const M = [
  { id: 'a', name: '가상갑', group: '1구역' },
  { id: 'b', name: '가상을', group: '1구역' },
  { id: 'c', name: '가상을', group: '2구역' },
  { id: 'd', name: '가상병', deleted: true },
];

test('이름 나누기', () => assert.deepEqual(splitNames('가, 나，다、 라'), ['가', '나', '다', '라']));

test('유일 일치·동명이인·외부 구별 (동명이인 자동 확정 없음)', () => {
  assert.deepEqual(resolveOne('가상갑', M), { name: '가상갑', id: 'a', status: 'ok' });
  assert.equal(resolveOne('가상을', M).status, 'ambiguous');
  assert.equal(resolveOne('외부강사', M).status, 'external');
  assert.equal(resolveOne('가상병', M).status, 'external', '삭제된 성도는 새 배정 대상 아님');
  assert.equal(labelOf(M[2], M), '가상을 · 2구역');
  assert.deepEqual(resolveOne('가상을 · 2구역', M), { name: '가상을', id: 'c', status: 'ok' });
  const r = resolveMany('가상갑, 가상을', M);
  assert.deepEqual(r.ids, ['a', null]);
  assert.deepEqual(r.ambiguous, ['가상을']);
});

test('개명: ID가 있으면 현재 이름으로 표시', () => {
  assert.deepEqual(displayNames(['옛이름', '외부'], ['a', null], M), ['가상갑', '외부']);
});

test('내 할 일: ID 우선, ID 없을 때만 이름', () => {
  const me = { id: 'b', name: '가상을' };
  assert.equal(isMine(['가상을'], ['c'], me), false, '동명이인의 다른 사람');
  assert.equal(isMine(['가상을'], ['b'], me), true);
  assert.equal(isMine(['가상을'], [], me), true);
  assert.equal(isMine(['가상을'], [], null), false);
});

test('겸임: 같은 날 한 사람이 여러 역할', () => {
  const d = doubleBooked([{ role: '찬송', names: ['가상갑'], ids: ['a'] }, { role: '광고', names: ['가상갑'], ids: ['a'] }, { role: '설교', names: ['가상을'], ids: ['b'] }, { role: '통역', names: ['가상을'], ids: ['c'] }]);
  assert.deepEqual(d, [{ who: '가상갑', roles: ['찬송', '광고'] }]);
});

test('기존 기록 연결 점검: 유일 일치만 연결 후보, 동명이인·외부는 따로', () => {
  const r = linkReport([
    { ref: 'r1', names: ['가상갑'] },
    { ref: 'r2', names: ['가상을'] },
    { ref: 'r3', names: ['가상갑', '외부'] },
    { ref: 'r4', names: ['가상갑'], ids: ['a'] },
  ], M);
  assert.deepEqual(r.linkable, [{ ref: 'r1', ids: ['a'] }, { ref: 'r3', ids: ['a', null] }]);
  assert.deepEqual(r.ambiguous, [{ ref: 'r2', name: '가상을' }]);
  assert.deepEqual(r.external, [{ ref: 'r3', name: '외부' }]);
  assert.equal(r.linked, 1);
});

test('준비 상태: 실제 기록으로만', () => {
  const items = readiness({
    off: false, order: ['찬송', '설교'], persons: { 찬송: ['가상갑'] },
    entries: [{ role: '찬송', names: ['가상갑'], ids: ['a'] }, { role: '광고', names: ['가상갑'], ids: ['a'] }],
    transport: [{ label: '아침 둔산', driver: '' }, { label: '아침 상인동', driver: '가상을' }],
    todos: [{ text: 'x', due: '2026-12-01' }, { text: 'y', due: '2026-12-01', done: true }, { text: 'z' }], today: '2026-12-20',
  });
  assert.deepEqual(items.map((i) => i.kind), ['unassigned', 'double', 'driver', 'overdue']);
  assert.match(items[0].text, /설교/);
  assert.match(items[3].text, /1$/);
  assert.deepEqual(readiness({ off: true, order: ['찬송'], today: '2026-12-20' }), [], '특별 일정 주일은 순서 점검 안 함');
});

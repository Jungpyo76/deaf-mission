import test from 'node:test';
import assert from 'node:assert/strict';
import { hymnNo, itemText, matchItem, usageList, usageStats, safeUrl } from '../../js/praise.js';

const lib = [
  { id: 'h1', kind: '찬송', no: '288', title: '예수를 나의 구주 삼고' },
  { id: 'h2', kind: '찬송', no: '28', title: '복의 근원 강림하사' },
  { id: 'v1', kind: '암송', ref: '시편 23:1', title: '여호와는 나의 목자시니' },
  { id: 'v2', kind: '암송', ref: '시편 23:1-3' },
  { id: 'x', kind: '찬송', no: '1', title: '지운 곡', deleted: true },
];

test('찬송 번호 찾기', () => {
  assert.equal(hymnNo('288장 예수를 나의'), '288');
  assert.equal(hymnNo('새찬송가 28장'), '28');
  assert.equal(hymnNo('288 예수를'), '288');
  assert.equal(hymnNo('시편 23:1'), '');
  assert.equal(hymnNo('예수를 나의 구주'), '');
});

test('기록 → 목록 연결: 번호·장절·제목, 288과 28 혼동 없음, 지운 항목 제외', () => {
  assert.equal(matchItem('찬송', '288장 예수를 나의 구주 삼고', lib).id, 'h1');
  assert.equal(matchItem('찬송', '28장', lib).id, 'h2');
  assert.equal(matchItem('찬송', '복의 근원 강림하사', lib).id, 'h2');
  assert.equal(matchItem('찬송', '1장', lib), null);
  assert.equal(matchItem('암송', '시편 23:1-3', lib).id, 'v2'); // 더 긴 장절 우선
  assert.equal(matchItem('암송', '시편23:1', lib).id, 'v1');
  assert.equal(matchItem('암송', '요한복음 3:16', lib), null);
});

test('기록 모음·사용 횟수', () => {
  const sundays = [
    { id: '2026-12-20', details: { 찬송: '288장', 암송: '시편 23:1' } },
    { id: '2027-01-03', details: { 찬송: '288장 예수를' } },
    { id: '2027-01-10', details: { 설교: 'x' } },
  ];
  const roles = [{ date: '2027-01-03', role: '찬송', person: '가상A' }];
  const u = usageList(sundays, roles, lib);
  assert.deepEqual(u.map((x) => `${x.date}:${x.kind}:${x.who}`), ['2027-01-03:찬송:가상A', '2026-12-20:찬송:', '2026-12-20:암송:']);
  const st = usageStats(u, 2027);
  assert.deepEqual(st.h1, { count: 2, last: '2027-01-03', year: 1 });
  assert.equal(st.v1.count, 1);
  assert.equal(usageList(sundays, roles, lib, { from: '2027-01-01' }).length, 1);
});

test('편집 칸 글자, 영상 주소 검사', () => {
  assert.equal(itemText(lib[0]), '288장 예수를 나의 구주 삼고');
  assert.equal(itemText(lib[3]), '시편 23:1-3');
  assert.equal(safeUrl('https://youtu.be/abc'), 'https://youtu.be/abc');
  assert.equal(safeUrl('javascript:alert(1)'), '');
  assert.equal(safeUrl('http://x.y/"onerror'), '');
});

test('암송 장절만 보이기', async () => {
  const { verseRef } = await import('../../js/praise.js');
  assert.equal(verseRef('벧전 1:8-9 예수를 너희가 보지 못하였으나'), '벧전 1:8-9');
  assert.equal(verseRef('시편 23:1'), '시편 23:1');
  assert.equal(verseRef('요한복음 3:16 하나님이 세상을'), '요한복음 3:16');
  assert.equal(verseRef('요일 1:7, 9 빛 가운데'), '요일 1:7, 9');
  assert.equal(verseRef('고린도후서 5장 17절 그런즉'), '고린도후서 5장 17절');
  assert.equal(verseRef('주기도문'), '주기도문');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { sundaySessions, absenceStreak, effectiveStatus } from '../../js/absence.js';

const att = [
  { date: '2027-01-03', service: '주일 말씀', present: ['a', 'b'] },
  { date: '2027-01-10', service: '주일 말씀', present: ['b'] },
  { date: '2027-01-17', service: '말씀 예배', present: ['b'] }, // 예전 이름도 주일 말씀
  { date: '2027-01-17', service: '주일 말씀', present: ['c'] }, // 같은 날 두 문서는 합침
  { date: '2027-01-20', service: '수요말씀', present: [] }, // 다른 예배는 세지 않음
  { date: '2027-01-24', service: '주일 말씀', present: ['b'] },
  { date: '2027-01-31', service: '주일 말씀', present: [] },
  { date: '2027-02-07', service: '주일 말씀', present: ['x'], deleted: true },
];

test('연속 결석: 기록한 주일만, 같은 날 합침, 등록 전 제외, 마지막 출석일', () => {
  const ss = sundaySessions(att, '2027-02-07');
  assert.deepEqual(ss.map((s) => s.date), ['2027-01-31', '2027-01-24', '2027-01-17', '2027-01-10', '2027-01-03']);
  assert.deepEqual(absenceStreak({ id: 'a' }, ss), { n: 4, last: '2027-01-03' });
  assert.deepEqual(absenceStreak({ id: 'b' }, ss), { n: 1, last: '2027-01-24' });
  assert.deepEqual(absenceStreak({ id: 'c' }, ss), { n: 2, last: '2027-01-17' });
  assert.deepEqual(absenceStreak({ id: 'n', status: '새가족', registered: '2027-01-20' }, ss), { n: 2, last: '' });
  // 새가족이 아니면 등록일(앱에 입력한 날일 수 있음)과 상관없이 셈: 기록이 아예 없으면 기록된 주일 전체
  assert.deepEqual(absenceStreak({ id: 'n', status: '출석', registered: '2027-01-20' }, ss), { n: 5, last: '' });
  assert.deepEqual(absenceStreak({ id: 'z' }, sundaySessions(att, '2027-01-10')), { n: 2, last: '' });
});

test('자동 장기결석: 출석·새가족만, 기준 이상, 0이면 끔, 직접 정한 상태 유지', () => {
  assert.deepEqual(effectiveStatus({ status: '출석' }, { n: 4 }, 4), { status: '장기결석', auto: true });
  assert.deepEqual(effectiveStatus({}, { n: 5 }, 4), { status: '장기결석', auto: true });
  assert.deepEqual(effectiveStatus({ status: '새가족' }, { n: 3 }, 4), { status: '새가족', auto: false });
  assert.deepEqual(effectiveStatus({ status: '이사·전출' }, { n: 9 }, 4), { status: '이사·전출', auto: false });
  assert.deepEqual(effectiveStatus({ status: '장기결석' }, { n: 0 }, 4), { status: '장기결석', auto: false });
  assert.deepEqual(effectiveStatus({ status: '출석' }, { n: 9 }, 0), { status: '출석', auto: false });
});

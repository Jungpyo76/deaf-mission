// 장기결석 자동 판단 (순수 함수 — 브라우저와 Node 테스트에서 함께 씀)
// - 주일 말씀 출석 기록(serviceKey 'sun')이 있는 주일만 셈 (출석을 안 부른 주는 세지 않음)
// - 가장 최근 기록부터 거슬러 올라가 연속으로 빠진 주일 수 (출석 기록이 아예 없으면 기록된 주일 수 전체)
// - 저장된 상태가 '출석'·'새가족'인데 기준 주 이상 연속 결석이면 '장기결석'으로 보여 줌(저장 값은 바꾸지 않음)
import { serviceKey } from './attendance.js';

export const ABSENCE_DEFAULT = 4;
export const AUTO_FROM = ['출석', '새가족'];

/** 주일 출석 세션: [{ date, present:Set }] 최신순 (같은 날 여러 문서는 합침) */
export function sundaySessions(attendance, until) {
  const by = new Map();
  for (const a of attendance || []) {
    if (!a?.date || a.date > until || a.deleted || serviceKey(a.service) !== 'sun') continue;
    const s = by.get(a.date) || new Set();
    for (const id of a.present || []) s.add(id);
    by.set(a.date, s);
  }
  return [...by.entries()].sort((x, y) => (x[0] < y[0] ? 1 : -1)).map(([date, present]) => ({ date, present }));
}

/** 연속 결석 수와 마지막 출석일 */
export function absenceStreak(member, sessions) {
  let n = 0;
  for (const s of sessions) {
    // 새가족만 등록일 전 주일을 세지 않음. (다른 성도의 등록일은 앱에 입력한 날로 채워진 경우가 많아 쓰지 않음)
    if (member.status === '새가족' && member.registered && s.date < member.registered) break;
    if (s.present.has(member.id)) return { n, last: s.date };
    n++;
  }
  return { n, last: '' };
}

/** 화면에 보일 상태 { status, auto } */
export function effectiveStatus(member, streak, weeks) {
  const base = member.status || '출석';
  if (weeks > 0 && AUTO_FROM.includes(base) && streak.n >= weeks) return { status: '장기결석', auto: true };
  return { status: base, auto: false };
}

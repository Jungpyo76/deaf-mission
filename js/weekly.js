// 주중 고정 일정의 날짜별 변경 (config 'weeklyEx': { 'YYYY-MM-DD|이름': { title, time, place, note, off } })
// 앱(js/app.js)과 알림(tools/notify-core.mjs)이 같이 씀
export const exKey = (day, title) => `${day}|${title}`;

/** 수요말씀 담당 (역할표 roles 문서: 수요일 날짜 + 아래 역할) */
export const WED_ROLES = ['말씀준비', '통역'];
export const isWedRole = (r) => WED_ROLES.includes(r?.role) && new Date(`${r.date}T00:00:00Z`).getUTCDay() === 3;
/** 그날 수요말씀 담당 한 줄: '말씀준비 ○○ · 통역 ○○' (없으면 '') */
export function dutyText(roles, day, namesOf = (r) => [r.person]) {
  const rs = (roles || []).filter((r) => r.date === day && isWedRole(r));
  return WED_ROLES.map((k) => {
    const n = rs.filter((r) => r.role === k).flatMap((r) => namesOf(r)).filter(Boolean).join(', ');
    return n ? `${k} ${n}` : '';
  }).filter(Boolean).join(' · ');
}

/** 그날(요일 dow)의 주중 고정 일정. off(쉼)는 keepOff일 때만 남김(앱 표시용) */
export function weeklyItems(cfg, ex, day, dow, { keepOff = false } = {}) {
  const out = [];
  (cfg || []).forEach((w, i) => {
    if (Number(w.dow) !== dow) return;
    const x = (ex || {})[exKey(day, w.title)];
    if (x?.off && !keepOff) return;
    out.push({ idx: i, base: w, title: x?.title || w.title, time: x?.time ?? w.time, place: x?.place || '', note: x?.note || '', off: !!x?.off, changed: !!x });
  });
  return out;
}
